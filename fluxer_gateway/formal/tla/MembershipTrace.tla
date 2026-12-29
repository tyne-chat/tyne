\* SPDX-License-Identifier: AGPL-3.0-or-later
--------------------------- MODULE MembershipTrace ---------------------------
(* Does Membership.tla allow what the gateway did? Traces.tla, which           *)
(* formal/trace/gw_trace.erl writes, has recorded moves, each a sequence of    *)
(* lines. A line is a step of the model, or something that must be true by     *)
(* then. Steps nobody writes down may happen between two lines (Unseen). TLC   *)
(* looks for a way through each trace and prints how far it got; one that does *)
(* not reach its end did something the model does not allow.                   *)
EXTENDS Membership, TLC, Traces

(* All traces of one file are of one kind, which is the constant UntilDrain. *)
MoveAtDrain == Traces[1].drain
ASSUME \A i \in 1..Len(Traces) : Traces[i].drain = MoveAtDrain

VARIABLES t,            \* which trace
          next, ahead   \* its first line not done yet, and later ones that are
trace == <<t, next, ahead>>

Lines == Traces[t].lines
People == Traces[t].people

(* Membership's Init, from what the old node had when the new one came. *)
TraceInit ==
  /\ t \in 1..Len(Traces) /\ next = 1 /\ ahead = {} /\ TLCSet(t, 0)
  /\ seesA = FALSE /\ seesB = FALSE
  /\ p = Traces[t].p /\ mail = <<>> /\ held = {} /\ idle = FALSE
  /\ passes = 9 /\ mover = "idle" /\ gaveUp = FALSE /\ abortB = FALSE
  /\ shard = "none" /\ xfer = FALSE /\ c = "absent" /\ q = "absent" /\ queue = <<>>
  /\ link = [s \in Sessions |-> IF s \notin People THEN "nobody" ELSE IF p = "loading" THEN "waitA"
                               ELSE IF p = "serving" THEN "P" ELSE "out"]
  /\ req = [e \in Events |-> "new"] /\ at = [e \in Events |-> "-"]
  /\ got = [e \in Events |-> [s \in Sessions |-> 0]]
  /\ owed = [e \in Events |-> {}]

(* A request that is no event, such as a read, finds or starts the community like an event does. *)
Looks == /\ shard = "none" /\ seesA /\ shard' = "probing"
         /\ UNCHANGED <<seesA, seesB, aSide, abortB, xfer, c, q, queue, link, apiSide>>

(* One line. *)
Seen(l) ==
  CASE l.o = "A sees B" -> l.ok /\ SeeB
    [] l.o = "B sees A" -> l.ok /\ SeeA
    [] l.o = "A loads"  -> p = "stopped" /\ ~seesB /\ p' = "loading"
         /\ UNCHANGED <<seesA, seesB, mail, held, idle, passes, mover, gaveUp, abortB, bSide, link, apiSide>>
    [] l.o = "A loaded" -> PLoaded
    [] l.o = "A dropped" -> PDropped
    [] l.o = "P stops" -> PStops
    [] l.o = "P freeze" -> PTakes /\ Head(mail) = "Freeze"
    [] l.o = "P unfreeze" -> PTakes /\ Head(mail) = "Unfreeze"
    [] l.o = "P moved"  -> PTakes /\ Head(mail) = "Moved"
    [] l.o = "P takes"  -> PTakes /\ Head(mail) = l.e
    [] l.o = "Q replay" -> Replay
    [] l.o = "enter"    -> Enter(l.e, l.n) /\ (l.to = "B") = (req'[l.e] = "atB")
    [] l.o = "asks again" -> req[l.e] \notin {"new", "waitA", "failed"} /\ UNCHANGED vars
    [] l.o = "B loads"  -> ProbeReturns /\ shard' = "loading"
    [] l.o \in {"B start_or_lookup", "B join"} ->
         /\ (\E e \in Events : OwnerRuns(e)) \/ (\E s \in Sessions : Join(s)) \/ Looks
         /\ shard' \in l.is /\ xfer' = l.x
    [] l.o = "B running_elsewhere" -> ProbeReturns /\ shard' \in l.is /\ xfer' = l.x
    [] l.o = "B started" -> (ColdLoaded \/ Started) /\ shard' \in l.is /\ xfer' = l.x
    [] l.o = "B start_transferred" -> MoverSends /\ shard' \in l.is /\ xfer' = l.x
    [] l.o = "B abort_transfer" -> AbortArrives /\ shard' \in l.is /\ xfer' = l.x
    [] l.o = "ran"      -> (l.ok => req[l.e] = "acked") /\ UNCHANGED vars
    [] l.o = "gives up" -> req[l.e] = "failed" /\ UNCHANGED vars
    [] l.o \in {"Q takes", "C takes"} -> req[l.e] = "acked" /\ UNCHANGED vars
    [] l.o = "frame"    -> got[l.e][l.s] > 0 /\ UNCHANGED vars
    [] OTHER            -> FALSE

(* Steps that nobody writes down. *)
Unseen ==
  \/ Pass \/ MoverCommits \/ MoverGivesUp \/ (PStarts /\ UNCHANGED p)
  \/ \E s \in Sessions : Join(s) /\ UNCHANGED shard
  \/ \E e \in Events : (OwnerRuns(e) /\ UNCHANGED shard)
                       \/ FormerOwnerRuns(e) \/ TiresOfWaiting(e) \/ Send(e)

RECURSIVE FirstNot(_, _)
FirstNot(k, done) == IF k \in done THEN FirstNot(k + 1, done) ELSE k

ReadLine(i) ==
  /\ i \notin ahead /\ \A j \in next..(i - 1) : j \in ahead \/ j \in Lines[i].w
  /\ Seen(Lines[i])
  /\ LET done == ahead \cup {i} IN
       next' = FirstNot(next, done) /\ ahead' = {j \in done : j >= FirstNot(next, done)}
  /\ UNCHANGED t

AtEnd ==
  /\ mail = <<>> /\ ~abortB /\ mover \in {"idle", "done"} /\ ~xfer /\ shard \in {"none", "running"}
  /\ \A e \in DOMAIN Traces[t].ends :
       /\ req[e] = IF Traces[t].ends[e].ok THEN "acked" ELSE "refused"
       /\ \A s \in People : got[e][s] = Traces[t].ends[e].got[s]

TraceNext ==
  \/ next <= Len(Lines) /\ \E i \in next..Lines[next].u : ReadLine(i)
  \/ Unseen /\ UNCHANGED trace
  \/ next = Len(Lines) + 1 /\ AtEnd /\ next' = next + 1 /\ UNCHANGED <<t, ahead, vars>>

(* Prints each trace's progress; done with a trace once one way through it is found. *)
Progress ==
  /\ IF next > TLCGet(t) THEN TLCSet(t, next) /\ PrintT(<<"reached", t, next, Len(Lines) + 2>>) ELSE TRUE
  /\ next < Len(Lines) + 2

TraceSpec == TraceInit /\ [][TraceNext]_<<vars, trace>>
=============================================================================
