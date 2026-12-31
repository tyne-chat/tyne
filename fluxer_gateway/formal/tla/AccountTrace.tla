\* SPDX-License-Identifier: AGPL-3.0-or-later
---------------------------- MODULE AccountTrace ----------------------------
(* Does Account.tla allow what the gateway did? As MembershipTrace.tla, for    *)
(* the traces of one account that formal/trace/gw_accounts.erl writes. Nearly  *)
(* every step of the model is a line of the trace: what a process takes, and   *)
(* what it starts or ends. No time limit is taken for granted (Still is        *)
(* Anytime in trace-account.cfg): the trace says when a process went.          *)
EXTENDS Account, TLC, Traces

VARIABLES t,            \* which trace
          next, ahead,  \* its first line not done yet, and later ones that are
          num           \* the model's number for each presence of the trace, or 0
trace == <<t, next, ahead, num>>

Lines == Traces[t].lines
Anytime == TRUE

TraceInit ==
  /\ t \in 1..Len(Traces) /\ next = 1 /\ ahead = {} /\ TLCSet(t, 0)
  /\ num = [i \in Pres |-> IF i = 1 /\ Traces[t].old # {} THEN 1 ELSE 0]
  /\ view = [n \in Nodes |-> 0] /\ own = [n \in Nodes |-> n] /\ prev = [n \in Nodes |-> "-"]
  /\ StartsWith(Traces[t].old)

(* The table of a node. Whose the account is follows from the nodes in it, so *)
(* both nodes say the same once they know each other, and B once A leaves.    *)
Table(n, v, o) ==
  /\ v = view[n] + 1 /\ o = (IF v = 1 /\ ~Traces[t].join THEN "A" ELSE "B")
  /\ v = 2 => MayLeave
  /\ view' = [view EXCEPT ![n] = v] /\ own' = [own EXCEPT ![n] = o] /\ prev' = [prev EXCEPT ![n] = own[n]]
  /\ UNCHANGED <<row, pres, move, proc, conn, sp, ps, pp, so, ready, closed, ask, sent, got, owed, flash>>

(* Does the line l tell of this message? *)
Is(l, m) ==
  /\ l.k = m.k
  /\ l.k = "ev" => l.e = m.e
  /\ l.k \in {"done", "rebound"} => l.kept = m.kept
  /\ (l.k \in {"repoint", "disconnect", "down"} /\ "s" \in DOMAIN l) => l.s = m.s
  /\ (l.k \in {"disconnect", "down"} /\ "s" \in DOMAIN l) => l.r = m.r
  /\ (l.k = "down" /\ "s" \in DOMAIN l) => l.how = m.how

(* A session's process takes a message: of a presence, of the old process, or *)
(* one that it had put aside.                                                 *)
Hearing(l) ==
  \/ \E i \in Pres : /\ ps[<<i, l.on, l.r>>] # <<>> /\ Is(l, Head(ps[<<i, l.on, l.r>>]))
                     /\ l.k = "down" => num[l.p] = i
                     /\ SessionTakes(l.on, l.r, i)
  \/ l.r = "N" /\ proc[<<l.on, "N">>].held # <<>> /\ Is(l, Head(proc[<<l.on, "N">>].held)) /\ NewTakesHeld(l.on)
Answered(l) == \E a \in 1..Len(conn[<<l.s, l.r>>]) :
  conn[<<l.s, l.r>>][a].st = "ok" /\ conn[<<l.s, l.r>>][a].i = num[l.p] /\ Attempt(l.s, l.r, a)

(* A presence takes a message. *)
Taking(l, i) ==
  \/ \E s \in Sessions, r \in Roles : sp[<<s, r, i>>] # <<>> /\ Is(l, Head(sp[<<s, r, i>>])) /\ TakesOfSession(i, s, r)
  \/ \E j \in Pres : pp[<<j, i>>] # <<>> /\ Is(l, Head(pp[<<j, i>>])) /\ TakesOfPresence(i, j)
  \/ l.k = "ev" /\ TakesEvent(i, l.e)
  \/ pres[i].stash # <<>> /\ Is(l, Head(pres[i].stash)) /\ PresenceTakesKept(i)
Connecting(l, i) == \E a \in 1..Len(conn[<<l.s, l.r>>]) :
  conn[<<l.s, l.r>>][a].st = "sent" /\ conn[<<l.s, l.r>>][a].i = i /\ pres[i].st # "gone" /\ Attempt(l.s, l.r, a)
Born(l) == num[l.p] = 0 /\ num' = [num EXCEPT ![l.p] = Next1]

(* One line. A line may be tried before the one it follows from, so that the  *)
(* presence that it names is not known yet.                                   *)
Known(l) == ("p" \in DOMAIN l /\ l.o \notin {"arrives", "starts", "handed"}) => l.p # 0 /\ num[l.p] # 0
Seen(l) == Known(l) /\
  CASE l.o = "table"   -> Table(l.n, l.v, l.own) /\ UNCHANGED num
    [] l.o = "opens"   -> Opened(l.s, l.r) /\ UNCHANGED num
    [] l.o = "arrives" -> /\ HandOff(l.s) /\ UNCHANGED num
                          /\ proc'[<<l.s, "N">>].link = (IF l.p = 0 THEN 0 ELSE num[l.p])
    [] l.o = "leaves"  -> Departs(l.s) /\ UNCHANGED num
    [] l.o = "goes"    -> OldEnds(l.s) /\ UNCHANGED num
    [] l.o = "closes"  -> Closed(l.s, l.r) /\ UNCHANGED num
    [] l.o = "resumes" -> (Returned(l.s, l.r) \/ UNCHANGED vars) /\ UNCHANGED num
    [] l.o = "hears"   -> Hearing(l) /\ UNCHANGED num
    [] l.o = "relayed" -> so[l.s] # <<>> /\ Is(l, Head(so[l.s])) /\ NewTakes(l.s) /\ UNCHANGED num
    [] l.o = "answer"  -> Answered(l) /\ UNCHANGED num
    [] l.o = "starts"  -> /\ Born(l) /\ row'[l.n] = Next1
                          /\ \E s \in Sessions, r \in Roles : \E a \in 1..Len(conn[<<s, r>>]) : Attempt(s, r, a)
    [] l.o = "takes" /\ l.k = "connect" -> Connecting(l, num[l.p]) /\ UNCHANGED num
    [] l.o = "takes" /\ l.k = "adopt"   -> /\ UNCHANGED num
                                           /\ \E i \in Pres : move[i].st = "adopt" /\ move[i].to = num[l.p] /\ Adopts(i)
    [] l.o = "takes"   -> Taking(l, num[l.p]) /\ UNCHANGED num
    [] l.o = "moves"   -> MoveStarts(num[l.p]) /\ UNCHANGED num
    [] l.o = "refused" -> \E i \in Pres : MoveArrives(i) /\ move'[i].st = "no" /\ UNCHANGED num
    [] l.o = "meets"   -> \E i \in Pres : MoveArrives(i) /\ move'[i] = [st |-> "adopt", to |-> num[l.p]] /\ UNCHANGED num
    [] l.o = "handed"  -> Born(l) /\ \E i \in Pres : MoveArrives(i) /\ move'[i].st = "yes"
    [] l.o = "moved"   -> /\ MoveEnds(num[l.p]) /\ UNCHANGED num
                          /\ IF l.to = 0 THEN move[num[l.p]].st = "no"
                             ELSE move[num[l.p]].st = "yes" /\ move[num[l.p]].to = num[l.to]
    [] l.o = "ends"    -> MovedEnds(num[l.p]) /\ UNCHANGED num
    [] l.o = "forgets" -> (Forgets(num[l.p]) \/ UNCHANGED vars) /\ UNCHANGED num
    [] l.o = "idles"   -> (Idles(num[l.p]) \/ UNCHANGED vars) /\ UNCHANGED num
    [] l.o = "asked"   -> Asked(l.e, l.n) /\ UNCHANGED num
    [] l.o = "found"   -> ask[l.e].found = {num[p] : p \in l.ps} /\ Sends(l.e) /\ UNCHANGED num
    [] OTHER           -> FALSE

(* Steps that nobody writes down: who looks for a presence, how the old       *)
(* process tells the new one that it is done, and messages that nobody reads. *)
Unseen ==
  \/ \E e \in Events : Looks(e)
  \/ \E s \in Sessions : Departed(s) \/ (proc[<<s, "N">>].st = "gone" /\ NewTakes(s))
  \/ \E s \in Sessions, r \in Roles : \E a \in 1..Len(conn[<<s, r>>]) :
       /\ conn[<<s, r>>][a].st = "look" \/ (conn[<<s, r>>][a].st = "sent" /\ pres[conn[<<s, r>>][a].i].st = "gone")
       /\ Attempt(s, r, a) /\ UNCHANGED pres
  \/ \E i \in Pres, e \in Events : pres[i].st = "gone" /\ TakesEvent(i, e)
  \/ \E i \in Pres : move[i].st = "adopt" /\ pres[move[i].to].st = "gone" /\ Adopts(i)
  \/ \E s \in Sessions, r \in Roles, i \in Pres :
       /\ ps[<<i, s, r>>] # <<>> /\ SessionTakes(s, r, i)
       /\ LET k == Head(ps[<<i, s, r>>]).k
              st == proc[<<s, r>>].st
          IN \/ k = "down" /\ (st \in {"departing", "passing"} \/ proc[<<s, r>>].link # i)
             \/ k = "rebound" /\ st = "passing"
  \/ \E s \in Sessions, r \in Roles, i \in Pres :
       pres[i].st = "passing" /\ sp[<<s, r, i>>] # <<>> /\ Head(sp[<<s, r, i>>]).k = "down" /\ TakesOfSession(i, s, r)

RECURSIVE FirstNot(_, _)
FirstNot(k, done) == IF k \in done THEN FirstNot(k + 1, done) ELSE k

ReadLine(i) ==
  /\ i \notin ahead /\ \A j \in next..(i - 1) : j \in ahead \/ j \in Lines[i].w
  /\ Seen(Lines[i])
  /\ LET done == ahead \cup {i} IN
       next' = FirstNot(next, done) /\ ahead' = {j \in done : j >= FirstNot(next, done)}
  /\ UNCHANGED t

(* Nothing that matters is on its way any more, everybody is connected, and   *)
(* what the API was told is delivered is.                                     *)
AtEnd ==
  /\ sent = {} /\ \A e \in Events : ask[e].st \in {"new", "ok"}
  /\ \A s \in Sessions : /\ so[s] = <<>> /\ proc[<<s, "N">>].held = <<>>
                         /\ proc[<<s, "O">>].st \notin {"handing", "departing"}
  /\ \A x \in Sessions \X Roles : proc[x].st \in {"up", "arriving"} =>
       /\ conn[x] = <<>> /\ proc[x].st = "up"
       /\ LET i == proc[x].link IN i # 0 /\ pres[i].st = "serving" /\ pres[i].ent[x[1]] = x[2] /\ Has(World, i, x[1])
       /\ \A i \in Pres : ps[<<i, x[1], x[2]>>] = <<>>
  /\ \A e \in Events : \A s \in owed[e] \ closed : got[e][s] > 0
  /\ \A e \in DOMAIN Traces[t].got : got[e]["s1"] = Traces[t].got[e]   \* recorded for who has one app

TraceNext ==
  \/ next <= Len(Lines) /\ \E i \in next..Lines[next].u : ReadLine(i)
  \/ Unseen /\ UNCHANGED trace
  \/ next = Len(Lines) + 1 /\ AtEnd /\ next' = next + 1 /\ UNCHANGED <<t, ahead, num, vars>>

(* Prints each trace's progress; done with a trace once one way through it is found. *)
Progress ==
  /\ IF next > TLCGet(t) THEN TLCSet(t, next) /\ PrintT(<<"reached", t, next, Len(Lines) + 2>>) ELSE TRUE
  /\ next < Len(Lines) + 2

TraceSpec == TraceInit /\ [][TraceNext]_<<vars, trace>>
=============================================================================
