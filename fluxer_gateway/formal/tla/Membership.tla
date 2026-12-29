\* SPDX-License-Identifier: AGPL-3.0-or-later
----------------------------- MODULE Membership -----------------------------
(* One community moving from the old gateway node A to the new node B in      *)
(* membership mode, which production runs. Side by side with Bouncer.tla:     *)
(* same events, same sessions, same properties.                               *)
(* Written by hand from cluster/handoff.gleam, guild/handoff.gleam (pass),    *)
(* guild/handoff/freeze.gleam, guild/manager/shard.gleam, guild/server.gleam, *)
(* guild/rpc/infra.gleam, rpc/server.gleam (execute_guild),                   *)
(* fork/guild_still_here.gleam and fork/late_guild_events.gleam as they were  *)
(* on 2026-12-25, with fork/guild_moved_on.gleam. A change to one of them     *)
(* belongs here too, first. MembershipTrace.tla checks what the gateway did   *)
(* against this model.                                                        *)
(* No clock: an action that waits for a timer may run at any moment. Copies:  *)
(* P the process on A, C a cold copy B loads itself, Q the copy B gets from A.*)
EXTENDS Naturals, Sequences, FiniteSets

CONSTANTS Events, Sessions,
          UntilDrain,      \* the community stays A's when B joins, until A drains
                           \* (else it is B's from the join): half of them each
          StartLoading,    \* A is still loading the community as B joins
          IdleStops,       \* a community that nobody is connected to may stop,
                           \* and starts again when somebody asks for it
          GivesUp,         \* A may give up waiting for B's answer, once
          Drains,          \* A also makes its drain pass (else only the join's)
          StillHere,       \* tyne#1163's fix: A runs what B refuses, if it can
          LateForward,     \* tyne#1341's: P passes on what comes after `Moved`
          DropAfterLoad,   \* tyne#1340's: A drops a community it finishes loading
                           \* once it counts B as up; who waited asks again
          MoveAfterLoad    \* not in the gateway: A moves that community instead

VARIABLES seesA, seesB,                   \* B may start it: it counts A as up, or
                                          \* knows that A drains; A sends to B
          p, mail, held,                  \* P, its mailbox, and the events it
                                          \* took while frozen
          idle,                           \* nobody may have used P for long
          passes, mover, gaveUp, abortB,  \* A's export passes; Abort in flight
          shard, xfer, c, q, queue,       \* B's shard entry; pending transfer
          link,                           \* what each session is connected to
          req, at, got, owed

vars == <<seesA, seesB, p, mail, held, idle, passes, mover, gaveUp, abortB, shard, xfer,
          c, q, queue, link, req, at, got, owed>>
aSide == <<p, mail, held, idle, passes, mover, gaveUp>>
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
  /\ held = {} /\ idle = IdleStops
  /\ passes = (IF Drains THEN 2 ELSE 1)
  /\ mover = "idle" /\ gaveUp = FALSE /\ abortB = FALSE
  /\ shard = "none" /\ xfer = FALSE /\ c = "absent" /\ q = "absent"
  /\ queue = <<>>
  /\ link \in [Sessions -> IF StartLoading THEN {"waitA"}
                          ELSE IF IdleStops THEN {"P", "out"} ELSE {"P"}]
  /\ req = [e \in Events |-> "new"] /\ at = [e \in Events |-> "-"]
  /\ got = [e \in Events |-> [s \in Sessions |-> 0]]
  /\ owed = [e \in Events |-> {}]
----------------------------------------------------------------------------
SeeA == ~seesA /\ seesA' = TRUE
        /\ UNCHANGED <<seesB, aSide, abortB, bSide, link, apiSide>>
SeeB == ~seesB /\ seesB' = TRUE
        /\ UNCHANGED <<seesA, aSide, abortB, bSide, link, apiSide>>

(* The node that took the request counts B as the owner by now. *)
MovedOn(e) == IF at[e] = "A" THEN seesB ELSE seesA

PLoaded ==
  /\ p = "loading" /\ ~(DropAfterLoad /\ seesB) /\ p' = "serving"
  /\ passes' = IF MoveAfterLoad /\ seesB THEN passes + 1 ELSE passes
  /\ link' = LinkFrom("waitA", "P") /\ req' = ReqFrom("waitA", "hasP")
  /\ UNCHANGED <<seesA, seesB, idle, held, mail, mover, gaveUp, abortB, bSide, at, got,
                 owed>>

(* The copy was only just read from the database and nobody has used it: those *)
(* who waited are told "unavailable, retry": a session joins again, and a     *)
(* request asks the owner once more if its node counts another one by now.    *)
PDropped ==
  /\ p = "loading" /\ DropAfterLoad /\ seesB /\ p' = "stopped"
  /\ link' = LinkFrom("waitA", "out")
  /\ req' = [e \in Events |-> IF req[e] # "waitA" THEN req[e]
                              ELSE IF MovedOn(e) THEN "atB" ELSE "refused"]
  /\ UNCHANGED <<seesA, seesB, idle, held, mail, mover, passes, gaveUp, abortB, bSide, at,
                 got, owed>>

(* The API waits 5 s for an answer. A request that still waits for a load then *)
(* does not ask the owner any more: newer changes may have come there         *)
(* (tyne#1457).                                                               *)
TiresOfWaiting(e) ==
  /\ req[e] = "waitA" /\ req' = [req EXCEPT ![e] = "failed"]
  /\ UNCHANGED <<seesA, seesB, aSide, abortB, bSide, link, at, got, owed>>

(* stop_if_idle: 30 s after the last session left, or 600 s after a start.    *)
(* Left out: that the time is up in the few ms in which P is frozen.          *)
PStops ==
  /\ p = "serving" /\ mail = <<>> /\ p' = "stopped"
  /\ link' = LinkFrom("P", "out")
  /\ UNCHANGED <<seesA, seesB, idle, held, mail, passes, mover, gaveUp, abortB, bSide,
                 apiSide>>
PIdles == idle /\ Linked("P") = {} /\ PStops
(* Somebody asks A for a community that has stopped. *)
PStarts ==
  /\ p = "stopped"
  /\ (\E e \in Events : req[e] = "waitA") \/ Linked("waitA") # {}
  /\ IF seesB
     THEN /\ link' = LinkFrom("waitA", "out") /\ UNCHANGED <<p, idle>>
          /\ req' = [e \in Events |-> IF req[e] # "waitA" THEN req[e]
                                      ELSE IF MovedOn(e) THEN "atB" ELSE "refused"]
     ELSE p' = "loading" /\ idle' = FALSE /\ UNCHANGED <<link, req>>
  /\ UNCHANGED <<seesA, seesB, mail, held, passes, mover, gaveUp, abortB, bSide, at,
                 got, owed>>

(* The API's request enters at a node; it goes to the owner that node counts. *)
(* B takes requests once it has joined.                                       *)
Enter(e, n) ==
  /\ req[e] = "new" /\ (n = "B" => seesA \/ UntilDrain)
  /\ at' = [at EXCEPT ![e] = n]
  /\ owed' = [owed EXCEPT ![e] = {s \in Sessions : link[s] \in {"P","Q","C"}}]
  /\ req' = [req EXCEPT ![e] =
       IF n = "A" /\ ~seesB
       THEN IF p \in {"loading", "stopped"} THEN "waitA" ELSE "hasP"
       ELSE IF n = "B" /\ ~seesA THEN "atA" ELSE "atB"]
  /\ UNCHANGED <<seesA, seesB, aSide, abortB, bSide, link, got>>

OnA(e) == StillHere /\ at[e] = "A" /\ p \in {"serving", "frozen"}
Holder == IF q \in {"waiting", "serving"} THEN "Q" ELSE "C"
Has(x) == IF x = "Q" THEN "hasQ" ELSE "hasC"

(* B did not know yet that A drains. A runs what it still has; what it refuses *)
(* B runs, if the community has come.                                         *)
FormerOwnerRuns(e) ==
  /\ req[e] = "atA"
  /\ req' = [req EXCEPT ![e] = IF p \in {"serving", "frozen"} THEN "hasP"
                               ELSE IF p = "loading" \/ ~seesB THEN "waitA"
                               ELSE IF StillHere /\ shard = "running" THEN Has(Holder)
                               ELSE IF MovedOn(e) THEN "atB" ELSE "refused"]
  /\ UNCHANGED <<seesA, seesB, aSide, abortB, bSide, link, at, got, owed>>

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
  /\ \/ /\ ~seesB \/ (UntilDrain /\ ~seesA)
        /\ p \in {"loading", "serving", "frozen"}
        /\ link' = [link EXCEPT ![s] = IF p = "loading" THEN "waitA" ELSE "P"]
        /\ UNCHANGED shard
     \/ /\ ~seesB /\ p = "stopped"
        /\ link' = [link EXCEPT ![s] = "waitA"] /\ UNCHANGED shard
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
  /\ CASE req[e] = "hasP" /\ p \in {"serving", "frozen"} ->
            mail' = Append(mail, e) /\ UNCHANGED <<queue, got>>
       [] (req[e] = "hasQ" \/ (req[e] = "hasP" /\ LateForward)) /\ q = "waiting" ->
            queue' = Append(queue, e) /\ UNCHANGED <<mail, got>>
       [] (req[e] = "hasQ" \/ (req[e] = "hasP" /\ LateForward)) /\ q = "serving" ->
            got' = Deliver(got, {e}, Linked("Q")) /\ UNCHANGED <<mail, queue>>
       [] req[e] = "hasC" /\ c = "serving" ->
            got' = Deliver(got, {e}, Linked("C")) /\ UNCHANGED <<mail, queue>>
       [] OTHER -> UNCHANGED <<mail, queue, got>>     \* to a dead process
  /\ UNCHANGED <<seesA, seesB, idle, held, p, passes, mover, gaveUp, abortB, shard, xfer, c,
                 q, link, at, owed>>
----------------------------------------------------------------------------
(* guild/handoff.gleam pass: only communities already in the registry. *)
Pass ==
  /\ mover \in {"idle", "done"} /\ seesB /\ passes > 0 /\ ~abortB
  /\ passes' = passes - 1
  /\ IF p = "serving" THEN mover' = "freezing" /\ mail' = Append(mail, "Freeze")
                      ELSE UNCHANGED <<mover, mail>>
  /\ UNCHANGED <<seesA, seesB, idle, held, p, gaveUp, abortB, bSide, link, apiSide>>
MoverSends ==                                          \* StartTransferred
  /\ mover = "frozen" /\ mover' = "starting"
  /\ CASE shard \in {"probing", "loading"} ->
            xfer' = TRUE /\ UNCHANGED <<shard, c, link, owed>>
       [] shard = "running" ->                         \* retire_running
            shard' = "arriving" /\ c' = "stopped" /\ link' = LinkFrom("C", "out")
            /\ owed' = Forgive(Linked("C")) /\ UNCHANGED xfer
       [] OTHER -> shard' = "arriving" /\ UNCHANGED <<xfer, c, link, owed>>
  /\ UNCHANGED <<seesA, seesB, idle, held, p, mail, passes, gaveUp, abortB, q, queue, req,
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
  /\ UNCHANGED <<seesA, seesB, idle, held, p, passes, gaveUp, abortB, bSide, link, apiSide>>
MoverGivesUp ==                                        \* no answer in time
  /\ GivesUp /\ ~gaveUp /\ mover = "starting"
  /\ gaveUp' = TRUE /\ mover' = "idle" /\ passes' = passes + 1
  /\ abortB' = TRUE /\ mail' = Append(mail, "Unfreeze")
  /\ UNCHANGED <<seesA, seesB, idle, held, p, bSide, link, apiSide>>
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
(* Q first gets what P took while frozen. P's own sessions have had that, and *)
(* rejoin later than the replay (tyne#1364); one that joined Q itself has not. *)
Replay ==
  /\ mover = "replaying" /\ mover' = "done" /\ q' = "serving" /\ queue' = <<>>
  /\ held' = {}
  /\ got' = [e \in Events |-> [s \in Sessions |->
              IF link[s] = "Q" /\ (e \in Range(queue) \/ (e \in held /\ got[e][s] = 0))
              THEN got[e][s] + 1 ELSE got[e][s]]]
  /\ UNCHANGED <<seesA, seesB, idle, p, mail, passes, gaveUp, abortB, shard, xfer, c,
                 link, req, at, owed>>

PTakes ==
  /\ p # "stopped" /\ mail # <<>>
  /\ LET m == Head(mail) IN
     CASE m = "Freeze" ->
            p' = "frozen" /\ mover' = "frozen" /\ mail' = Tail(mail)
            /\ UNCHANGED <<link, got, queue, held>>
       [] m = "Unfreeze" ->
            p' = "serving" /\ mail' = Tail(mail) /\ held' = {}
            /\ UNCHANGED <<link, got, queue, mover>>
       [] m = "Moved" ->      \* answers, tells its sessions to rejoin, stops
            p' = "stopped" /\ mover' = "replaying" /\ mail' = <<>>
            /\ link' = LinkFrom("P", "Q")
            /\ queue' = (IF LateForward THEN queue \o Tail(mail) ELSE queue)
            /\ UNCHANGED <<got, held>>
       [] OTHER ->
            got' = Deliver(got, {m}, Linked("P")) /\ mail' = Tail(mail)
            /\ held' = (IF p = "frozen" THEN held \cup {m} ELSE held)
            /\ UNCHANGED <<p, link, queue, mover>>
  /\ UNCHANGED <<seesA, seesB, idle, passes, gaveUp, abortB, shard, xfer, c, q, req,
                 at, owed>>

Step == SeeA \/ SeeB \/ PLoaded \/ PDropped \/ PIdles \/ PStarts \/ ProbeReturns \/ ColdLoaded \/ Pass
        \/ MoverSends \/ Started \/ MoverCommits \/ AbortArrives \/ Replay
        \/ PTakes \/ (\E s \in Sessions : Join(s))
        \/ \E e \in Events : Enter(e, "A") \/ Enter(e, "B") \/ OwnerRuns(e)
                             \/ FormerOwnerRuns(e) \/ TiresOfWaiting(e) \/ Send(e)
Next == Step \/ MoverGivesUp
Spec == Init /\ [][Next]_vars /\ WF_vars(Step)
----------------------------------------------------------------------------
Quiet == /\ \A e \in Events : req[e] \in {"acked", "refused", "failed"}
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
