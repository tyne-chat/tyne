\* SPDX-License-Identifier: AGPL-3.0-or-later
---------------------------- MODULE SessionTrace ----------------------------
(* Does Session.tla allow what the gateway did? As MembershipTrace.tla, for    *)
(* the traces of one session, with one of its communities and its client's     *)
(* connections, that formal/trace/gw_sessions.erl writes. What moves first,    *)
(* and when the old process goes, is taken from the trace (trace-session.cfg). *)
EXTENDS Session, TLC, Traces

VARIABLES t,            \* which trace
          next, ahead   \* its first line not done yet, and later ones that are
trace == <<t, next, ahead>>

Lines == Traces[t].lines
Anytime == TRUE

TraceInit == t \in 1..Len(Traces) /\ next = 1 /\ ahead = {} /\ TLCSet(t, 0) /\ Init

(* Does the line l tell of this message? *)
Is(l, m) == /\ l.k = m.is
            /\ l.k = "event" => l.e = m.e
            /\ l.k \in {"rebound", "done"} => l.kept = m.kept
            /\ l.k \in {"resume", "reattach"} => l.i = m.k
Shows(l, m) == IF m.is = "frame" THEN out[m.n] = (IF l.k = "event" THEN l.e ELSE l.k) ELSE l.k = m.is

Hearing(l) ==
  \/ \E from \in {"P", "Q"} : LET box == (IF l.x = "S1" THEN toS1 ELSE toS2)[from] IN
       /\ box # <<>> /\ Is(l, Head(box))
       /\ Hears(l.x, from) \/ (l.x = "S1" /\ s1 = "leaving" /\ LeavingHears(from))
  \/ l.k = "resume" /\ resume[l.i].who = l.x /\ TakesResume(l.i)

(* A socket that has ended without knowing it still takes what it is sent. *)
Getting(l) ==
  IF ~sock[l.i].open THEN (l.lost \/ l.k \in {"moved", "reattached", "reconnect"}) /\ UNCHANGED vars
  ELSE IF l.lost THEN l.i = cur /\ Drop
  ELSE \E x \in S : wire[x][l.i] # <<>> /\ Shows(l, Head(wire[x][l.i])) /\ SocketTakes(l.i, x)

Seen(l) ==
  CASE l.o = "takes"      -> Dispatch(l.e) /\ (l.c = "Q" <=> record' # record)
    [] l.o = "freeze"     -> Freeze
    [] l.o = "moved"      -> Moved
    [] l.o = "replay"     -> Replay
    [] l.o = "lets in"    -> \E j \in join : j.who = l.x /\ j.at = l.c /\ Joins(j)
    [] l.o = "is told"    -> \E m \in moves : m.at = l.c /\ Rebinds(m)
    [] l.o = "joins"      -> Connects(l.x)
    [] l.o = "let in"     -> /\ \E r \in reply[l.x] : r.at = l.c
                             /\ Joined(l.x) \/ (l.x = "S1" /\ LeavingJoined)
    [] l.o = "exports"    -> Export
    [] l.o = "arrives"    -> Adopt /\ l.linked = (link'["S2"] \in {"P", "Q"})
    [] l.o = "leaves"     -> Depart
    [] l.o = "goes"       -> S1Gone
    [] l.o = "hears"      -> Hearing(l)
    [] l.o = "relayed"    -> relay # <<>> /\ Is(l, Head(relay)) /\ Relayed
    [] l.o = "comes back" -> (\E owner \in {"A", "B"} : Resumes(owner)) /\ cur' = l.k
    [] l.o = "answered"   -> IF l.x = "refused" THEN resume[l.i].stage = "refused" /\ UNCHANGED vars
                             ELSE resume[l.i].who = l.x /\ ResumeAnswered(l.i)
    [] l.o = "gets"       -> Getting(l)
    [] l.o = "hangs up"   -> IF sock[l.i].open THEN l.i = cur /\ Drop ELSE UNCHANGED vars
    [] l.o = "told gone"  -> Invalid(l.i)
    [] OTHER              -> FALSE

(* Steps that nobody writes down: a join that finds the community gone, a     *)
(* process that notices another's end, the search for a session, what S1 waits *)
(* for as it leaves, what it no longer reads, and a client that comes back    *)
(* before its old connection is known to have ended.                          *)
Unseen ==
  \/ \E j \in join : JoinsElsewhere(j)
  \/ \E x \in {"P", "Q"} : EntryDown(x) \/ (s1 = "lingering" /\ LeavingHears(x))
  \/ \E x \in S : SocketEnds(x)
  \/ \E k \in Sockets : Looks(k) \/ Vanished(k)
  \/ SocketMovedOn \/ Done
  \/ next <= Len(Lines) /\ Lines[next].o = "comes back" /\ Drop

RECURSIVE FirstNot(_, _)
FirstNot(k, done) == IF k \in done THEN FirstNot(k + 1, done) ELSE k

ReadLine(i) ==
  /\ i \notin ahead /\ \A j \in next..(i - 1) : j \in ahead \/ j \in Lines[i].w
  /\ Seen(Lines[i])
  /\ LET done == ahead \cup {i} IN
       next' = FirstNot(next, done) /\ ahead' = {j \in done : j >= FirstNot(next, done)}
  /\ UNCHANGED t

(* The session, moved or not, is in the community, nothing is on its way to    *)
(* it or its client, and the client has everything, once.                     *)
AtEnd ==
  LET x    == IF s1 = "live" THEN "S1" ELSE "S2"
      box  == IF x = "S1" THEN toS1 ELSE toS2
      home == IF p \in {"moved", "gone"} THEN "Q" ELSE "P"
  IN /\ (x = "S2" => s2 = "live") /\ relay = <<>> /\ box["P"] = <<>> /\ box["Q"] = <<>>
     /\ link[x] = home /\ entry[home] = x
     /\ sock[cur].open => /\ sock[cur].on = x /\ sock[cur].pending = "idle" /\ at[x] = cur
                          /\ \A y \in S : wire[y][cur] = <<>>
                          /\ seen = Len(out)
     /\ \A e \in sent : Times(e) = 1 \/ (Times(e) = 0 /\ e \in excused)
     /\ ~twice /\ ~skipped /\ ~invalid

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
