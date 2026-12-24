\* SPDX-License-Identifier: AGPL-3.0-or-later
----------------------------- MODULE Membership -----------------------------
(* One community moving from the old gateway node A to the new node B in      *)
(* membership mode, which production runs. Side by side with Bouncer.tla:     *)
(* same events, same sessions, same properties.                               *)
(* Written by hand from cluster/handoff.gleam, guild/handoff.gleam (pass),    *)
(* guild/handoff/freeze.gleam, guild/manager/shard.gleam, guild/server.gleam, *)
(* guild/rpc/infra.gleam, rpc/server.gleam (execute_guild),                   *)
(* fork/guild_still_here.gleam and fork/late_guild_events.gleam as they were  *)
(* on 2026-12-24. Nothing keeps it in step with them: a change to one of them *)
(* belongs here too, first.                                                   *)
(* No clock: an action that waits for a timer may run at any moment. Copies:  *)
(* P the process on A, C a cold copy B loads itself, Q the copy B gets from A.*)
EXTENDS Naturals, Sequences, FiniteSets

CONSTANTS Events, Sessions,
          StartLoading,    \* A is still loading the community as B joins
          GivesUp,         \* A may give up waiting for B's answer, once
          Drains,          \* A also makes its drain pass (else only the join's)
          StillHere,       \* tyne#1163's fix: A runs what B refuses, if it can
          LateForward,     \* tyne#1341's: P passes on what comes after `Moved`
          DropAfterLoad,   \* tyne#1340's: A drops a community it finishes loading
                           \* once it counts B as up; who waited asks again
          MoveAfterLoad    \* not in the gateway: A moves that community instead

VARIABLES seesA, seesB,                   \* B counts A as up; A counts B
          p, mail,                        \* P and its mailbox
          passes, mover, gaveUp, abortB,  \* A's export passes; Abort in flight
          shard, xfer, c, q, queue,       \* B's shard entry; pending transfer
          link,                           \* what each session is connected to
          req, at, got, owed

vars == <<seesA, seesB, p, mail, passes, mover, gaveUp, abortB, shard, xfer,
          c, q, queue, link, req, at, got, owed>>
aSide == <<p, mail, passes, mover, gaveUp>>
bSide == <<shard, xfer, c, q, queue>>
apiSide == <<req, at, got, owed>>

Range(s) == {s[i] : i \in 1..Len(s)}
Linked(x) == {s \in Sessions : link[s] = x}
Deliver(g, es, ss) == [e \in Events |-> [s \in Sessions |->
                        IF e \in es /\ s \in ss THEN g[e][s] + 1 ELSE g[e][s]]]
ReqFrom(a, b) == [e \in Events |-> IF req[e] = a THEN b ELSE req[e]]
LinkFrom(a, b) == [s \in Sessions |-> IF link[s] = a THEN b ELSE link[s]]
(* A session whose process dies tells its client that the community is        *)
(* unavailable and reloads it: visible, so nothing is owed to it any more.    *)
Forgive(ss) == [e \in Events |-> owed[e] \ ss]

Init ==
  /\ seesA = FALSE /\ seesB = FALSE
  /\ p = (IF StartLoading THEN "loading" ELSE "serving") /\ mail = <<>>
  /\ passes = (IF Drains THEN 2 ELSE 1)
  /\ mover = "idle" /\ gaveUp = FALSE /\ abortB = FALSE
  /\ shard = "none" /\ xfer = FALSE /\ c = "absent" /\ q = "absent"
  /\ queue = <<>>
  /\ link = [s \in Sessions |-> IF StartLoading THEN "waitA" ELSE "P"]
  /\ req = [e \in Events |-> "new"] /\ at = [e \in Events |-> "-"]
  /\ got = [e \in Events |-> [s \in Sessions |-> 0]]
  /\ owed = [e \in Events |-> {}]
----------------------------------------------------------------------------
SeeA == ~seesA /\ seesA' = TRUE
        /\ UNCHANGED <<seesB, aSide, abortB, bSide, link, apiSide>>
SeeB == ~seesB /\ seesB' = TRUE
        /\ UNCHANGED <<seesA, aSide, abortB, bSide, link, apiSide>>

PLoaded ==
  /\ p = "loading" /\ ~(DropAfterLoad /\ seesB) /\ p' = "serving"
  /\ passes' = IF MoveAfterLoad /\ seesB THEN passes + 1 ELSE passes
  /\ link' = LinkFrom("waitA", "P") /\ req' = ReqFrom("waitA", "hasP")
  /\ UNCHANGED <<seesA, seesB, mail, mover, gaveUp, abortB, bSide, at, got,
                 owed>>

(* The copy was only just read from the database and nobody has used it: those *)
(* who waited are told "unavailable, retry", which the router does (0.5-2.5 s),*)
(* so a request goes back to asking the owner and a session joins again.      *)
PDropped ==
  /\ p = "loading" /\ DropAfterLoad /\ seesB /\ p' = "stopped"
  /\ link' = LinkFrom("waitA", "out") /\ req' = ReqFrom("waitA", "atB")
  /\ UNCHANGED <<seesA, seesB, mail, mover, passes, gaveUp, abortB, bSide, at,
                 got, owed>>

(* The API's request enters at a node; it goes to the owner that node counts. *)
Enter(e, n) ==
  /\ req[e] = "new" /\ (n = "B" => seesA)
  /\ at' = [at EXCEPT ![e] = n]
  /\ owed' = [owed EXCEPT ![e] = {s \in Sessions : link[s] \in {"P","Q","C"}}]
  /\ req' = [req EXCEPT ![e] =
       IF n = "A" /\ ~seesB
       THEN IF p = "loading" THEN "waitA" ELSE "hasP"
       ELSE "atB"]
  /\ UNCHANGED <<seesA, seesB, aSide, abortB, bSide, link, got>>

OnA(e) == StillHere /\ at[e] = "A" /\ p \in {"serving", "frozen"}
Holder == IF q \in {"waiting", "serving"} THEN "Q" ELSE "C"
Has(x) == IF x = "Q" THEN "hasQ" ELSE "hasC"

OwnerRuns(e) ==
  /\ req[e] = "atB"
  /\ CASE shard = "running" ->
            req' = [req EXCEPT ![e] = Has(Holder)] /\ UNCHANGED shard
       [] shard \in {"probing", "loading", "arriving", "abandoned"} ->
            req' = [req EXCEPT ![e] = "waitB"] /\ UNCHANGED shard
       [] shard = "none" /\ seesA ->
            req' = [req EXCEPT ![e] = "waitB"] /\ shard' = "probing"
       [] OTHER ->                                    \* start_allowed refuses
            req' = [req EXCEPT ![e] = IF OnA(e) THEN "hasP" ELSE "refused"]
            /\ UNCHANGED shard
  /\ UNCHANGED <<seesA, seesB, aSide, abortB, xfer, c, q, queue, link, at, got,
                 owed>>

(* A session without a link asks the owner, from either node. *)
Join(s) ==
  /\ link[s] = "out"
  /\ \/ /\ ~seesB /\ p \in {"loading", "serving"}
        /\ link' = [link EXCEPT ![s] = IF p = "loading" THEN "waitA" ELSE "P"]
        /\ UNCHANGED shard
     \/ /\ (seesA \/ seesB)
        /\ \/ shard = "running" /\ link' = [link EXCEPT ![s] = Holder]
              /\ UNCHANGED shard
           \/ shard \in {"probing", "loading", "arriving", "abandoned"}
              /\ link' = [link EXCEPT ![s] = "waitB"] /\ UNCHANGED shard
           \/ shard = "none" /\ seesA
              /\ link' = [link EXCEPT ![s] = "waitB"] /\ shard' = "probing"
  /\ UNCHANGED <<seesA, seesB, aSide, abortB, xfer, c, q, queue, apiSide>>

(* cold_start's worker: does another node run it? A loading copy says no.     *)
ProbeReturns ==
  /\ shard = "probing"
  /\ IF xfer THEN shard' = "arriving" /\ xfer' = FALSE /\ UNCHANGED <<req, link>>
     ELSE IF p \in {"serving", "frozen"}
          THEN shard' = "none" /\ req' = ReqFrom("waitB", "hasP")
               /\ link' = LinkFrom("waitB", "P") /\ UNCHANGED xfer
          ELSE shard' = "loading" /\ UNCHANGED <<xfer, req, link>>
  /\ UNCHANGED <<seesA, seesB, aSide, abortB, c, q, queue, at, got, owed>>
ColdLoaded ==
  /\ shard = "loading"
  /\ IF xfer THEN shard' = "arriving" /\ xfer' = FALSE /\ UNCHANGED <<c, req, link>>
     ELSE shard' = "running" /\ c' = "serving" /\ req' = ReqFrom("waitB", "hasC")
          /\ link' = LinkFrom("waitB", "C") /\ UNCHANGED xfer
  /\ UNCHANGED <<seesA, seesB, aSide, abortB, q, queue, at, got, owed>>

(* infra.dispatch sends to the handle it was given and answers true. *)
Send(e) ==
  /\ req[e] \in {"hasP", "hasQ", "hasC"}
  /\ req' = [req EXCEPT ![e] = "acked"]
  /\ CASE req[e] = "hasP" /\ p # "stopped" ->
            mail' = Append(mail, e) /\ UNCHANGED <<queue, got>>
       [] (req[e] = "hasQ" \/ (req[e] = "hasP" /\ LateForward)) /\ q = "waiting" ->
            queue' = Append(queue, e) /\ UNCHANGED <<mail, got>>
       [] (req[e] = "hasQ" \/ (req[e] = "hasP" /\ LateForward)) /\ q = "serving" ->
            got' = Deliver(got, {e}, Linked("Q")) /\ UNCHANGED <<mail, queue>>
       [] req[e] = "hasC" /\ c = "serving" ->
            got' = Deliver(got, {e}, Linked("C")) /\ UNCHANGED <<mail, queue>>
       [] OTHER -> UNCHANGED <<mail, queue, got>>     \* to a dead process
  /\ UNCHANGED <<seesA, seesB, p, passes, mover, gaveUp, abortB, shard, xfer, c,
                 q, link, at, owed>>
----------------------------------------------------------------------------
(* guild/handoff.gleam pass: only communities already in the registry. *)
Pass ==
  /\ mover \in {"idle", "done"} /\ seesB /\ passes > 0 /\ ~abortB
  /\ passes' = passes - 1
  /\ IF p = "serving" THEN mover' = "freezing" /\ mail' = Append(mail, "Freeze")
                      ELSE UNCHANGED <<mover, mail>>
  /\ UNCHANGED <<seesA, seesB, p, gaveUp, abortB, bSide, link, apiSide>>
MoverSends ==                                          \* StartTransferred
  /\ mover = "frozen" /\ mover' = "starting"
  /\ CASE shard \in {"probing", "loading"} ->
            xfer' = TRUE /\ UNCHANGED <<shard, c, link, owed>>
       [] shard = "running" ->                         \* retire_running
            shard' = "arriving" /\ c' = "stopped" /\ link' = LinkFrom("C", "out")
            /\ owed' = Forgive(Linked("C")) /\ UNCHANGED xfer
       [] OTHER -> shard' = "arriving" /\ UNCHANGED <<xfer, c, link, owed>>
  /\ UNCHANGED <<seesA, seesB, p, mail, passes, gaveUp, abortB, q, queue, req,
                 at, got>>
Started ==
  /\ shard \in {"arriving", "abandoned"}
  /\ IF shard = "arriving"
     THEN shard' = "running" /\ q' = "waiting" /\ req' = ReqFrom("waitB", "hasQ")
          /\ link' = LinkFrom("waitB", "Q")
     ELSE shard' = "none" /\ link' = LinkFrom("waitB", "out") /\ UNCHANGED q
          /\ req' = [e \in Events |-> IF req[e] # "waitB" THEN req[e]
                                      ELSE IF OnA(e) THEN "hasP" ELSE "refused"]
  /\ UNCHANGED <<seesA, seesB, aSide, abortB, xfer, c, queue, at, got, owed>>
MoverCommits ==
  /\ mover = "starting" /\ shard = "running" /\ q = "waiting"
  /\ mover' = "moving" /\ mail' = Append(mail, "Moved")
  /\ UNCHANGED <<seesA, seesB, p, passes, gaveUp, abortB, bSide, link, apiSide>>
MoverGivesUp ==                                        \* no answer in time
  /\ GivesUp /\ ~gaveUp /\ mover = "starting"
  /\ gaveUp' = TRUE /\ mover' = "idle" /\ passes' = passes + 1
  /\ abortB' = TRUE /\ mail' = Append(mail, "Unfreeze")
  /\ UNCHANGED <<seesA, seesB, p, bSide, link, apiSide>>
AbortArrives ==
  /\ abortB /\ abortB' = FALSE
  /\ CASE shard \in {"probing", "loading"} ->
            xfer' = FALSE /\ UNCHANGED <<shard, q, queue, link, owed>>
       [] shard = "arriving" ->
            shard' = "abandoned" /\ UNCHANGED <<xfer, q, queue, link, owed>>
       [] shard = "running" /\ q = "waiting" ->
            shard' = "none" /\ q' = "stopped" /\ queue' = <<>>
            /\ link' = LinkFrom("Q", "out") /\ owed' = Forgive(Linked("Q"))
            /\ UNCHANGED xfer
       [] OTHER -> UNCHANGED <<shard, xfer, q, queue, link, owed>>
  /\ UNCHANGED <<seesA, seesB, aSide, c, req, at, got>>
Replay ==
  /\ mover = "replaying" /\ mover' = "done" /\ q' = "serving" /\ queue' = <<>>
  /\ got' = Deliver(got, Range(queue), Linked("Q"))
  /\ UNCHANGED <<seesA, seesB, p, mail, passes, gaveUp, abortB, shard, xfer, c,
                 link, req, at, owed>>

PTakes ==
  /\ p # "stopped" /\ mail # <<>>
  /\ LET m == Head(mail) IN
     CASE m = "Freeze" ->
            p' = "frozen" /\ mover' = "frozen" /\ mail' = Tail(mail)
            /\ UNCHANGED <<link, got, queue>>
       [] m = "Unfreeze" ->
            p' = "serving" /\ mail' = Tail(mail)
            /\ UNCHANGED <<link, got, queue, mover>>
       [] m = "Moved" ->      \* answers, tells its sessions to rejoin, stops
            p' = "stopped" /\ mover' = "replaying" /\ mail' = <<>>
            /\ link' = LinkFrom("P", "Q")
            /\ queue' = (IF LateForward THEN queue \o Tail(mail) ELSE queue)
            /\ UNCHANGED got
       [] OTHER ->
            got' = Deliver(got, {m}, Linked("P")) /\ mail' = Tail(mail)
            /\ UNCHANGED <<p, link, queue, mover>>
  /\ UNCHANGED <<seesA, seesB, passes, gaveUp, abortB, shard, xfer, c, q, req,
                 at, owed>>

Step == SeeA \/ SeeB \/ PLoaded \/ PDropped \/ ProbeReturns \/ ColdLoaded \/ Pass
        \/ MoverSends \/ Started \/ MoverCommits \/ AbortArrives \/ Replay
        \/ PTakes \/ (\E s \in Sessions : Join(s))
        \/ \E e \in Events : Enter(e, "A") \/ Enter(e, "B") \/ OwnerRuns(e)
                             \/ Send(e)
Next == Step \/ MoverGivesUp
Spec == Init /\ [][Next]_vars /\ WF_vars(Step)
----------------------------------------------------------------------------
Quiet == /\ \A e \in Events : req[e] \in {"acked", "refused"}
         /\ mail = <<>> /\ passes = 0 /\ mover \in {"idle", "done"} /\ ~abortB
         /\ p # "loading" /\ shard \in {"none", "running"}
         /\ \A s \in Sessions : link[s] \in {"P", "Q", "C"}

(* The community runs somewhere throughout, so nobody should hear "no". *)
NeverRefused == \A e \in Events : req[e] # "refused"
(* Everything the API was told is delivered reached every session that was    *)
(* connected, unless that session was told to reload.                         *)
NothingLost == Quiet => \A e \in Events : req[e] = "acked" =>
                          \A s \in owed[e] : got[e][s] >= 1
NothingTwice == \A e \in Events, s \in Sessions : got[e][s] <= 1
OneCopy == Quiet => Cardinality({x \in {<<"P", p>>, <<"C", c>>, <<"Q", q>>} :
                                  x[2] = "serving"}) <= 1
Settles == <>Quiet
(* Must FAIL: shows the checks above are not empty. *)
NeverQuiet == ~Quiet
=============================================================================
