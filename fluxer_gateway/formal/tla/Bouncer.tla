\* SPDX-License-Identifier: AGPL-3.0-or-later
------------------------------- MODULE Bouncer -------------------------------
(* The same move as Membership.tla, in bouncer mode: a separate service (the  *)
(* bouncer, "home") holds the record of who owns the community's bucket,      *)
(* carries the state and every late message, and decides whether the move     *)
(* happened. One bouncer, or a quorum taken as one atomic register.           *)
(* Written by hand from the bouncer's core.gleam, leases.gleam,               *)
(* handoff/{move,source,arrival,inbound}.gleam, cluster/buckets.gleam,        *)
(* guild/manager/{shard,ownership}.gleam and guild/server.gleam as they were  *)
(* on 2026-12-24. Production does not run this mode (tyne#1339).              *)
(* rec: 1 A holds it; 2 it moves, this community still on A; 3 it moves, this *)
(* community counts as B's; 4 B holds it. Channels keep their order.          *)
EXTENDS Naturals, Sequences, FiniteSets

CONSTANTS Events, Sessions,
          StartLoading,   \* A is still loading the community as its bucket closes
          Aborts,         \* the bouncer may call a move off, once
          Restart,        \* "no", "crash", "graceful": the only bouncer restarts
          StillHere       \* fork/guild_still_here, which also runs in this mode

VARIABLES rec, vA, vB,                   \* the record, and what A and B know of it
          p, mail, held, src, tries,     \* P, its mailbox, what it holds; mover
          home, buf,                     \* the bouncer's side of the move
          toHome, toA, toB, fromB,       \* messages under way
          shard, c, q, stash,            \* B's shard entry and copies
          restarted, aborted,
          link, req, at, got, owed

vars == <<rec, vA, vB, p, mail, held, src, tries, home, buf, toHome, toA, toB,
          fromB, shard, c, q, stash, restarted, aborted, link, req, at, got, owed>>
views == <<vA, vB>>
aSide == <<p, mail, held, src, tries>>
homeSide == <<rec, home, buf>>
wires == <<toHome, toA, toB, fromB>>
bSide == <<shard, c, q, stash>>
faults == <<restarted, aborted>>
apiSide == <<req, at, got, owed>>

Range(s) == {s[i] : i \in 1..Len(s)}
Linked(x) == {s \in Sessions : link[s] = x}
Deliver(g, es, ss) == [e \in Events |-> [s \in Sessions |->
                        IF e \in es /\ s \in ss THEN g[e][s] + 1 ELSE g[e][s]]]
ReqFrom(a, b) == [e \in Events |-> IF req[e] = a THEN b ELSE req[e]]
LinkFrom(a, b) == [s \in Sessions |-> IF link[s] = a THEN b ELSE link[s]]
Forgive(ss) == [e \in Events |-> owed[e] \ ss]
Forwards(es) == [i \in 1..Len(es) |-> <<"F", es[i]>>]
Releases(es) == [i \in 1..Len(es) |-> <<"R", es[i]>>]

Init ==
  /\ rec = 1 /\ vA = 1 /\ vB = 1
  /\ p = (IF StartLoading THEN "loading" ELSE "serving")
  /\ mail = <<>> /\ held = <<>> /\ src = "idle" /\ tries = 2
  /\ home = "none" /\ buf = <<>>
  /\ toHome = <<>> /\ toA = <<>> /\ toB = <<>> /\ fromB = FALSE
  /\ shard = "none" /\ c = "absent" /\ q = "absent" /\ stash = <<>>
  /\ restarted = FALSE /\ aborted = FALSE
  /\ link = [s \in Sessions |-> IF StartLoading THEN "waitA" ELSE "P"]
  /\ req = [e \in Events |-> "new"] /\ at = [e \in Events |-> "-"]
  /\ got = [e \in Events |-> [s \in Sessions |-> 0]]
  /\ owed = [e \in Events |-> {}]

Alive(x) == x \in {"serving", "frozen", "handing", "passing"}
OwnerSeenBy(n) == IF (IF n = "A" THEN vA ELSE vB) <= 2 THEN "A" ELSE "B"
LeaseA == vA < 4
LeaseB == vB >= 2
----------------------------------------------------------------------------
(* The record's changes reach each worker on their own. *)
LearnA == vA < rec /\ vA' = rec
          /\ UNCHANGED <<rec, vB, aSide, home, buf, wires, bSide, faults, link, apiSide>>
LearnB == vB < rec /\ vB' = rec
          /\ UNCHANGED <<rec, vA, aSide, home, buf, wires, bSide, faults, link, apiSide>>

(* run_bucket: close lists the communities in A's registry as pending. *)
CloseBucket ==
  /\ rec = 1 /\ rec' = (IF p = "serving" THEN 2 ELSE 3)
  /\ UNCHANGED <<views, aSide, home, buf, wires, bSide, faults, link, apiSide>>
EmptyBucket ==
  /\ rec = 3 /\ src \in {"idle", "done"} /\ rec' = 4
  /\ UNCHANGED <<views, aSide, home, buf, wires, bSide, faults, link, apiSide>>

PLoaded ==
  /\ p = "loading" /\ p' = "serving"
  /\ link' = LinkFrom("waitA", "P") /\ req' = ReqFrom("waitA", "hasP")
  /\ UNCHANGED <<rec, views, mail, held, src, tries, home, buf, wires, bSide,
                 faults, at, got, owed>>
(* The sweep: A's lease is gone, so a copy left here is stopped, and its       *)
(* sessions are told that the community was lost (GuildLost, lossy).           *)
Sweep ==
  /\ p = "serving" /\ vA = 4 /\ src = "idle"
  /\ p' = "stopped" /\ mail' = <<>>
  /\ link' = LinkFrom("P", "out") /\ owed' = Forgive(Linked("P"))
  /\ UNCHANGED <<rec, views, held, src, tries, home, buf, wires, bSide, faults,
                 req, at, got>>
----------------------------------------------------------------------------
Enter(e, n) ==
  /\ req[e] = "new" /\ (n = "A" /\ vA <= 2 => LeaseA)
  /\ at' = [at EXCEPT ![e] = n]
  /\ owed' = [owed EXCEPT ![e] = {s \in Sessions : link[s] \in {"P","Q","C"}}]
  /\ req' = [req EXCEPT ![e] =
       IF OwnerSeenBy(n) = "A" THEN "atA" ELSE "atB"]
  /\ UNCHANGED <<rec, views, aSide, home, buf, wires, bSide, faults, link, got>>
Has == IF q \in {"arriving", "serving"} THEN "Q" ELSE "C"

(* The node the request was sent to runs it: registry, else a start. *)
RunsAtA(e) ==
  /\ req[e] = "atA"
  /\ req' = [req EXCEPT ![e] = CASE p = "loading" -> "waitA"
                                 [] Alive(p) -> "hasP"
                                 [] OTHER -> IF vA = 4 THEN "refused" ELSE "atA"]
  /\ req' # req
  /\ UNCHANGED <<rec, views, aSide, home, buf, wires, bSide, faults, link, at,
                 got, owed>>
OnA(e) == StillHere /\ at[e] = "A" /\ Alive(p)
RunsAtB(e) ==
  /\ req[e] = "atB"
  /\ CASE shard = "running" ->
            req' = [req EXCEPT ![e] = IF Has = "Q" THEN "hasQ" ELSE "hasC"]
            /\ UNCHANGED shard
       [] shard \in {"probing", "loading", "arriving"} ->
            req' = [req EXCEPT ![e] = "waitB"] /\ UNCHANGED shard
       [] shard = "none" /\ vB >= 3 ->
            req' = [req EXCEPT ![e] = "waitB"] /\ shard' = "probing"
       [] OTHER ->                                    \* start_allowed refuses
            req' = [req EXCEPT ![e] = IF OnA(e) THEN "hasP" ELSE "refused"]
            /\ UNCHANGED shard
  /\ UNCHANGED <<rec, views, aSide, home, buf, wires, c, q, stash, faults, link,
                 at, got, owed>>
Join(s) ==
  /\ link[s] = "out"
  /\ \/ vA <= 2 /\ p \in {"loading", "serving"}
        /\ link' = [link EXCEPT ![s] = IF p = "loading" THEN "waitA" ELSE "P"]
        /\ UNCHANGED shard
     \/ shard = "running" /\ link' = [link EXCEPT ![s] = Has] /\ UNCHANGED shard
     \/ shard \in {"probing", "loading", "arriving"}
        /\ link' = [link EXCEPT ![s] = "waitB"] /\ UNCHANGED shard
     \/ shard = "none" /\ vB >= 3
        /\ link' = [link EXCEPT ![s] = "waitB"] /\ shard' = "probing"
  /\ UNCHANGED <<rec, views, aSide, home, buf, wires, c, q, stash, faults, apiSide>>
ProbeReturns ==
  /\ shard = "probing"
  /\ IF Alive(p) /\ LeaseA                 \* lookup: a copy A still owns
     THEN shard' = "none" /\ req' = ReqFrom("waitB", "hasP")
          /\ link' = LinkFrom("waitB", "P")
     ELSE shard' = "loading" /\ UNCHANGED <<req, link>>
  /\ UNCHANGED <<rec, views, aSide, home, buf, wires, c, q, stash, faults, at,
                 got, owed>>
ColdLoaded ==
  /\ shard = "loading" /\ shard' = "running" /\ c' = "serving"
  /\ req' = ReqFrom("waitB", "hasC") /\ link' = LinkFrom("waitB", "C")
  /\ UNCHANGED <<rec, views, aSide, home, buf, wires, q, stash, faults, at, got,
                 owed>>

Send(e) ==
  /\ req[e] \in {"hasP", "hasQ", "hasC"}
  /\ req' = [req EXCEPT ![e] = "acked"]
  /\ CASE req[e] = "hasP" /\ p # "stopped" ->
            mail' = Append(mail, e) /\ UNCHANGED <<stash, got>>
       [] req[e] = "hasQ" /\ q = "arriving" ->
            stash' = Append(stash, e) /\ UNCHANGED <<mail, got>>
       [] req[e] = "hasQ" /\ q = "serving" ->
            got' = Deliver(got, {e}, Linked("Q")) /\ UNCHANGED <<mail, stash>>
       [] req[e] = "hasC" /\ c = "serving" ->
            got' = Deliver(got, {e}, Linked("C")) /\ UNCHANGED <<mail, stash>>
       [] OTHER -> UNCHANGED <<mail, stash, got>>
  /\ UNCHANGED <<rec, views, p, held, src, tries, home, buf, wires, shard, c, q,
                 faults, link, at, owed>>
----------------------------------------------------------------------------
(* BeginMove and its answer in one step: the bouncer admits the move. *)
Begin ==
  /\ rec = 2 /\ src = "idle" /\ p = "serving" /\ tries > 0 /\ LeaseA
  /\ home \in {"none", "aborted"} /\ toHome = <<>> /\ toB = <<>> /\ toA = <<>>
  /\ src' = "moving" /\ tries' = tries - 1 /\ home' = "open" /\ buf' = <<>>
  /\ mail' = Append(mail, "Freeze")
  /\ fromB' = FALSE          \* an answer to the last move carries its id: ignored
  /\ UNCHANGED <<rec, views, p, held, toHome, toA, toB, bSide, faults, link, apiSide>>

PTakes ==
  /\ p \in {"serving", "frozen", "handing", "passing"} /\ mail # <<>>
  /\ mail' = Tail(mail)
  /\ LET m == Head(mail) IN
     CASE m = "Freeze" ->
            p' = "frozen" /\ toHome' = Append(toHome, <<"Tail">>)
            /\ UNCHANGED <<held, got, stash>>
       [] m # "Freeze" /\ p = "serving" ->
            got' = Deliver(got, {m}, Linked("P"))
            /\ UNCHANGED <<p, held, toHome, stash>>
       [] m # "Freeze" /\ p \in {"frozen", "handing"} ->
            held' = Append(held, m) /\ toHome' = Append(toHome, <<"F", m>>)
            /\ UNCHANGED <<p, got, stash>>
       [] OTHER ->                           \* passing: straight to the new copy
            /\ IF q = "serving"
               THEN got' = Deliver(got, {m}, Linked("Q")) /\ UNCHANGED stash
               ELSE stash' = Append(stash, m) /\ UNCHANGED got
            /\ UNCHANGED <<p, held, toHome>>
  /\ UNCHANGED <<rec, views, src, tries, home, buf, toA, toB, fromB, shard, c, q,
                 faults, link, req, at, owed>>

HomeTakes ==
  /\ toHome # <<>> /\ toHome' = Tail(toHome)
  /\ LET m == Head(toHome) IN
     CASE home = "open" /\ m[1] = "Tail" ->
            toB' = Append(toB, <<"Install">>) /\ UNCHANGED buf
       [] home = "open" /\ m[1] = "F" ->
            buf' = Append(buf, m[2]) /\ UNCHANGED toB
       [] home = "committed" /\ m[1] = "F" ->
            toB' = Append(toB, <<"R", m[2]>>) /\ UNCHANGED buf
       [] home = "committed" /\ m[1] = "Seal" ->
            toB' = Append(toB, <<"Seal">>) /\ UNCHANGED buf
       [] OTHER -> UNCHANGED <<toB, buf>>    \* a move it does not know (any more)
  /\ UNCHANGED <<rec, views, aSide, home, toA, fromB, bSide, faults, link, apiSide>>
(* on_installed: writing the commit row decides the move. *)
HomeCommits ==
  /\ fromB /\ fromB' = FALSE
  /\ IF home = "open"
     THEN /\ home' = "committed" /\ rec' = 3 /\ buf' = <<>>
          /\ toA' = Append(toA, "Committed") /\ toB' = toB \o Releases(buf)
     ELSE UNCHANGED <<home, rec, buf, toA, toB>>
  /\ UNCHANGED <<views, aSide, toHome, bSide, faults, link, apiSide>>
HomeAborts ==
  /\ Aborts /\ ~aborted /\ home = "open" /\ p = "frozen"
  /\ aborted' = TRUE /\ home' = "aborted" /\ buf' = <<>>
  /\ toA' = Append(toA, "Aborted") /\ toB' = Append(toB, <<"Abort">>)
  /\ UNCHANGED <<rec, views, aSide, toHome, fromB, bSide, restarted, link, apiSide>>

ATakes ==
  /\ toA # <<>> /\ toA' = Tail(toA)
  /\ IF Head(toA) = "Committed" /\ p = "frozen"
     THEN /\ p' = "handing" /\ link' = LinkFrom("P", "Q")     \* GuildRebind
          /\ UNCHANGED <<src, held, got>>
     ELSE IF Head(toA) = "Aborted" /\ p = "frozen"
     THEN /\ p' = "serving" /\ src' = "idle" /\ held' = <<>>  \* Thaw
          /\ got' = Deliver(got, Range(held), Linked("P")) /\ UNCHANGED link
     ELSE UNCHANGED <<p, src, held, got, link>>
  /\ UNCHANGED <<rec, views, mail, tries, home, buf, toHome, toB, fromB, bSide,
                 faults, req, at, owed>>
PSeals ==
  /\ p = "handing" /\ p' = "passing" /\ toHome' = Append(toHome, <<"Seal">>)
  /\ src' = "done"
  /\ UNCHANGED <<rec, views, mail, held, tries, home, buf, toA, toB, fromB, bSide,
                 faults, link, apiSide>>
(* After 10 s of passing on. Assumed: no request takes that long between      *)
(* choosing A and sending to the process it finds there, and both nodes learn *)
(* of the change by then.                                                     *)
PStops ==
  /\ p = "passing" /\ mail = <<>> /\ vA >= 3 /\ vB >= 3
  /\ \A e \in Events : req[e] \notin {"atA", "hasP"}
  /\ p' = "stopped"
  /\ UNCHANGED <<rec, views, mail, held, src, tries, home, buf, wires, bSide,
                 faults, link, apiSide>>
(* A's lease on the bucket is gone while the move is undecided for it.        *)
Fenced ==
  /\ p = "frozen" /\ ~LeaseA /\ toA = <<>> /\ p' = "stopped" /\ src' = "done"
  /\ mail' = <<>> /\ link' = LinkFrom("P", "out") /\ owed' = Forgive(Linked("P"))
  /\ UNCHANGED <<rec, views, held, tries, home, buf, wires, bSide, faults, req,
                 at, got>>

BTakes ==
  /\ toB # <<>> /\ toB' = Tail(toB)
  /\ LET m == Head(toB) IN
     CASE m[1] = "Install" /\ shard = "none" ->
            shard' = "arriving" /\ UNCHANGED <<q, stash, got, link, req>>
       [] m[1] = "R" /\ q = "arriving" ->
            got' = Deliver(got, {m[2]}, Linked("Q") \cup Linked("P"))
            /\ UNCHANGED <<shard, q, stash, link, req>>
       [] m[1] = "Seal" /\ q = "arriving" ->
            q' = "serving" /\ got' = Deliver(got, Range(stash), Linked("Q"))
            /\ stash' = <<>> /\ UNCHANGED <<shard, link, req>>
       [] m[1] = "Abort" ->
            q' = "stopped" /\ shard' = "none" /\ stash' = <<>>
            /\ link' = LinkFrom("waitB", "out")
            /\ req' = ReqFrom("waitB", "refused") /\ UNCHANGED got
       [] OTHER -> UNCHANGED <<shard, q, stash, got, link, req>>
  /\ UNCHANGED <<rec, views, aSide, home, buf, toHome, toA, fromB, c, faults, at,
                 owed>>
Installed ==
  /\ shard = "arriving" /\ shard' = "running" /\ q' = "arriving" /\ fromB' = TRUE
  /\ req' = ReqFrom("waitB", "hasQ") /\ link' = LinkFrom("waitB", "Q")
  /\ UNCHANGED <<rec, views, aSide, home, buf, toHome, toA, toB, c, stash, faults,
                 at, got, owed>>

(* The bouncer restarts and has nothing on disk. Once B has its grant, the    *)
(* workers' claims rebuild the record as "B holds the bucket" (its epoch is   *)
(* the higher one). The move itself is forgotten: both sides ask for its      *)
(* status, hear "unknown", and act on that only before B has installed it.    *)
BouncerRestarts ==
  /\ Restart # "no" /\ ~restarted /\ vB >= 2 /\ restarted' = TRUE
  /\ rec' = 4 /\ home' = "none" /\ buf' = <<>> /\ toHome' = <<>> /\ fromB' = FALSE
  /\ IF Restart = "graceful" /\ home = "open"            \* leave aborts open moves
     THEN toA' = Append(toA, "Aborted") /\ toB' = Append(toB, <<"Abort">>)
     ELSE UNCHANGED <<toA, toB>>
  /\ UNCHANGED <<views, aSide, bSide, aborted, link, apiSide>>

Step == LearnA \/ LearnB \/ CloseBucket \/ EmptyBucket \/ PLoaded \/ Sweep
        \/ ProbeReturns \/ ColdLoaded \/ Begin \/ PTakes \/ HomeTakes
        \/ HomeCommits \/ ATakes \/ PSeals \/ PStops \/ Fenced \/ BTakes
        \/ Installed \/ (\E s \in Sessions : Join(s))
        \/ \E e \in Events : Enter(e, "A") \/ Enter(e, "B") \/ RunsAtA(e)
                             \/ RunsAtB(e) \/ Send(e)
Next == Step \/ HomeAborts \/ BouncerRestarts
Spec == Init /\ [][Next]_vars /\ WF_vars(Step)
----------------------------------------------------------------------------
Quiet == /\ \A e \in Events : req[e] \in {"acked", "refused"}
         /\ mail = <<>> /\ toHome = <<>> /\ toA = <<>> /\ toB = <<>> /\ ~fromB
         /\ rec = 4 /\ vA = 4 /\ vB = 4
         /\ p = "stopped" /\ shard \in {"none", "running"} /\ q # "arriving"
         /\ \A s \in Sessions : link[s] \in {"Q", "C"}
NeverRefused == \A e \in Events : req[e] # "refused"
NothingLost == Quiet => \A e \in Events : req[e] = "acked" =>
                          \A s \in owed[e] : got[e][s] >= 1
NothingTwice == \A e \in Events, s \in Sessions : got[e][s] <= 1
OneCopy == Quiet => Cardinality({x \in {<<"P", p>>, <<"C", c>>, <<"Q", q>>} :
                                  x[2] = "serving"}) <= 1
Settles == <>Quiet
NeverQuiet == ~Quiet
=============================================================================
