\* SPDX-License-Identifier: AGPL-3.0-or-later
------------------------------ MODULE Account ------------------------------
(* One account while the new gateway node B takes over from A: its sessions   *)
(* (one for each open app) and its presence, the process that passes on what  *)
(* is sent to the account. They move by themselves, in any order, and each    *)
(* has to find the other again. Membership.tla has the communities.           *)
(* Written by hand from session/server.gleam (HandOff, arrive, settle),       *)
(* session/departure.gleam, session/presence_link.gleam,                      *)
(* presence/client.gleam, presence/server.gleam and state.gleam (moves),      *)
(* presence/manager.gleam, presence/route.gleam,                              *)
(* fork/presence_elsewhere.gleam and fork/late_presence_inputs.gleam as they  *)
(* were on 2026-12-31. A change to one of them belongs here too, first.       *)
(* Messages from one process to another arrive in order and take any time.    *)
(* Time limits: one that only makes a process stay around for a while, or     *)
(* forget what is gone, runs out when nothing is on its way any more. The     *)
(* others, which give up on an answer, never do: nothing should need them.    *)
(* A session is two processes: O on A and, after its move, N on B. Presences  *)
(* are numbered as they start: 1 is the one A has at first.                   *)
EXTENDS Naturals, Sequences, FiniteSets

CONSTANTS Events, Sessions, MaxP,
          AtJoin,          \* the account is B's from the join; else until A drains
          Opens,           \* sessions that are opened meanwhile, on either node
          AtOnce,          \* also just before and while the tables disagree
          Leaves,          \* apps that are closed meanwhile
          Returns,         \* apps whose connection breaks, and that come back with RESUME
          TakesMoved,      \* tyne#1337's fix: a leaving session takes the news of
                           \* its presence's move, or end, for the answer it needs
          SessionStays,    \* its second half: the old session's process passes on
                           \* what still arrives after it is done
          PresenceStays,   \* tyne#1342's: a presence that has moved does the same
          AsksAll,         \* tyne#905's: who finds no presence asks each node
          PassesAnswer,    \* tyne#1369's: a leaving session that is given the
                           \* presence it had asked for tells it who has taken over
          AwaitsAnswer,    \* tyne#1370's: a session told that its presence has moved
                           \* before it has that one's answer waits for it, then asks anew
          StaysLinked,     \* tyne#1373's: one that hears of the move late, linked to
                           \* the new presence already, stays with that
          AsksOnce         \* tyne#1380's: one whose app comes back while it waits for
                           \* an answer does not ask once more

Nodes == {"A", "B"}
Roles == {"O", "N"}
Pres == 1..MaxP
NodeOf(r) == IF r = "O" THEN "A" ELSE "B"

VARIABLES
  view, own, prev,  \* per node: what it knows (0 itself, 1 both, 2 that A leaves);
                    \* the account's owner by its table, and by the table before
  row,              \* per node: the presence it finds for the account, or 0
  pres,             \* per presence: st, node, ent (which process of each session it
                    \* sends to), lost (is that one gone, and how: "lost" when it had
                    \* ended before the presence watched it, "handed" when it ended
                    \* because the session has moved; the presence keeps both for a
                    \* while), del (events it has had), stash (kept while it moves)
  move,             \* per presence: how far its move is, and where to
  proc,             \* per session and role: st, link (presence or 0), wait, held
  conn,             \* the same: its attempts to connect to a presence
  sp, ps, pp, so,   \* on the way: session to presence, back, presence to presence,
                    \* and O to N
  ready, closed,    \* sessions that have had a presence; and whose app was closed
  ask, sent,        \* a request with an event looks for the presence; on the way
  got, owed,
  flash             \* the account was shown as offline while an app was connected

vars == <<view, own, prev, row, pres, move, proc, conn, sp, ps, pp, so, ready, closed, ask,
          sent, got, owed, flash>>

Range(q) == {q[i] : i \in 1..Len(q)}
Without(q, i) == SubSeq(q, 1, i - 1) \o SubSeq(q, i + 1, Len(q))

(* A handler may do several things. It is written as a function from the state *)
(* (a record of what it may change) to the next.                              *)
World == [row |-> row, pres |-> pres, move |-> move, proc |-> proc, conn |-> conn, sp |-> sp, ps |-> ps,
          pp |-> pp, so |-> so, ready |-> ready, got |-> got, flash |-> flash]
Become(w) ==
  /\ row' = w.row /\ pres' = w.pres /\ move' = w.move /\ proc' = w.proc /\ conn' = w.conn
  /\ sp' = w.sp /\ ps' = w.ps /\ pp' = w.pp /\ so' = w.so /\ ready' = w.ready /\ got' = w.got
  /\ flash' = w.flash
others == <<view, own, prev, closed, ask, sent, owed>>

Dead(w, s, r) == w.proc[<<s, r>>].st = "gone"
Lives(s) == s \notin closed /\ \E r \in Roles : proc[<<s, r>>].st \notin {"absent", "gone"}
----------------------------------------------------------------------------
(* What a session's process does. *)

ToPresence(w, s, r, i, m) ==
  IF w.pres[i].st = "gone" THEN w ELSE [w EXCEPT !.sp[<<s, r, i>>] = Append(@, m)]
ToSession(w, i, s, r, m) ==
  IF Dead(w, s, r) THEN w ELSE [w EXCEPT !.ps[<<i, s, r>>] = Append(@, m)]

(* It asks the owner, the owner before that one and its own node, one after   *)
(* the other; then all; then the owner starts one, if it still has none.      *)
Asks(n) == LET t == own[n] IN
  <<t>> \o (IF prev[n] \notin {t, n, "-"} THEN <<prev[n]>> ELSE <<>>) \o (IF n # t THEN <<n>> ELSE <<>>)
Rest(n) == IF ~AsksAll \/ Cardinality(Range(Asks(n))) = 2 THEN <<>>
           ELSE <<CHOOSE m \in Nodes : m \notin Range(Asks(n))>>
Connects(w, s, r) ==
  LET n == NodeOf(r)
      first == IF own[n] = n THEN Asks(n) ELSE Tail(Asks(n))
  IN [w EXCEPT !.conn[<<s, r>>] = Append(@, [st |-> "look", todo |-> first \o Rest(n), i |-> 0, at |-> own[n],
                                                 void |-> FALSE])]

(* force_reconnect *)
Reconnects(w, s, r) ==
  LET i == w.proc[<<s, r>>].link
      w1 == IF i = 0 THEN w ELSE ToPresence(w, s, r, i, [k |-> "disconnect", s |-> s, r |-> r])
  IN Connects([w1 EXCEPT !.proc[<<s, r>>].link = 0], s, r)

Emits(w, s, e) == [w EXCEPT !.got[e][s] = @ + 1]
Links(w, s, r, i) ==
  LET w1 == [w EXCEPT !.proc[<<s, r>>].link = i, !.ready = @ \cup {s}]
  IN IF w.pres[i].st = "gone" THEN ToSession(w1, i, s, r, [k |-> "down"]) ELSE w1

(* What a presence tells a session, in a process that is in charge of it. *)
Hears(w, s, r, i, m) ==
  CASE m.k = "ev" -> Emits(w, s, m.e)
    [] m.k = "moved" ->
         IF AwaitsAnswer /\ w.proc[<<s, r>>].link = 0 /\ w.conn[<<s, r>>] # <<>>
         THEN [w EXCEPT !.conn[<<s, r>>] = [a \in DOMAIN @ |-> [@[a] EXCEPT !.void = TRUE]]]
         ELSE IF StaysLinked /\ LET j == w.proc[<<s, r>>].link IN
                   j # 0 /\ w.pres[j].node = NodeOf(r) /\ own[NodeOf(r)] = NodeOf(r)
         THEN w ELSE Reconnects(w, s, r)
    [] m.k = "down" -> IF w.proc[<<s, r>>].link = i
                       THEN Connects([w EXCEPT !.proc[<<s, r>>].link = 0], s, r) ELSE w
    [] OTHER -> w

Exits(w, s, r, how) ==
  LET holders == {i \in Pres : w.pres[i].st \notin {"unborn", "gone"} /\ w.pres[i].ent[s] = r}
  IN [w EXCEPT !.proc[<<s, r>>] = [st |-> "gone", link |-> 0, wait |-> "no", held |-> <<>>],
               !.sp = [x \in DOMAIN @ |-> IF x[1] = s /\ x[2] = r /\ x[3] \in holders
                                          THEN Append(@[x], [k |-> "down", s |-> s, r |-> r, how |-> how]) ELSE @[x]],
               !.ps = [x \in DOMAIN @ |-> IF x[2] = s /\ x[3] = r THEN <<>> ELSE @[x]]]
----------------------------------------------------------------------------
(* What a presence does. *)

None == [s \in Sessions |-> "-"]
NoneLost == [s \in Sessions |-> "no"]
Has(w, i, s) == w.pres[i].ent[s] # "-" /\ w.pres[i].lost[s] = "no"

(* No session is left: it says that the account is offline, and ends. *)
Ends(w, i) ==
  [w EXCEPT !.pres[i].st = "gone", !.pres[i].ent = None, !.pres[i].lost = NoneLost, !.pres[i].stash = <<>>,
            !.row = [n \in Nodes |-> IF @[n] = i THEN 0 ELSE @[n]],
            !.sp = [x \in DOMAIN @ |-> IF x[3] = i THEN <<>> ELSE @[x]],
            !.pp = [x \in DOMAIN @ |-> IF x[2] = i THEN <<>> ELSE @[x]],
            !.ps = [x \in DOMAIN @ |-> IF x[1] = i /\ w.proc[<<x[2], x[3]>>].link = i
                                       THEN Append(@[x], [k |-> "down"]) ELSE @[x]]]
Forgetting(w, i, ss) ==
  [w EXCEPT !.pres[i].ent = [s \in Sessions |-> IF s \in ss THEN "-" ELSE @[s]],
            !.pres[i].lost = [s \in Sessions |-> IF s \in ss THEN "no" ELSE @[s]]]
SignOff(w, i, ss) ==
  LET w1 == Forgetting(w, i, ss) IN
  IF w1.pres[i].ent = None THEN [Ends(w1, i) EXCEPT !.flash = @ \/ \E x \in w.ready : Lives(x)] ELSE w1

Tells(w, i, m) ==
  [w EXCEPT !.ps = [x \in DOMAIN @ |-> IF x[1] = i /\ w.pres[i].ent[x[2]] = x[3] /\ ~Dead(w, x[2], x[3])
                                       THEN Append(@[x], m) ELSE @[x]]]
(* It watches the process it adds. When that has ended already, however it    *)
(* did, Erlang says what it says of a node that is gone (`Unreachable`).      *)
Adds(w, i, s, r) ==
  LET w1 == [w EXCEPT !.pres[i].ent[s] = r, !.pres[i].lost[s] = "no"] IN
  IF Dead(w, s, r) THEN [w1 EXCEPT !.sp[<<s, r, i>>] = Append(@, [k |-> "down", s |-> s, r |-> r, how |-> "lost"])]
  ELSE w1
(* Whoever connects makes it forget those that it lost like this. *)
Admits(w, i, s, r) == Adds(Forgetting(w, i, {x \in Sessions : w.pres[i].lost[x] = "lost"}), i, s, r)

Passes(w, i, m) == LET j == w.move[i].to IN
  IF w.pres[j].st = "gone" THEN w ELSE [w EXCEPT !.pp[<<i, j>>] = Append(@, m)]

Serves(w, i, m) ==
  CASE m.k = "ev" ->
         IF m.e \in w.pres[i].del THEN w
         ELSE Tells([w EXCEPT !.pres[i].del = @ \cup {m.e}], i, m)
    [] m.k = "repoint" ->                              \* from O to N
         IF w.pres[i].ent[m.s] = "O" /\ w.pres[i].lost[m.s] = "no"
         THEN ToSession(Adds(w, i, m.s, "N"), i, m.s, "O", [k |-> "rebound", kept |-> TRUE])
         ELSE ToSession(w, i, m.s, "O", [k |-> "rebound", kept |-> FALSE])
    [] m.k = "disconnect" ->
         IF w.pres[i].ent[m.s] = m.r THEN SignOff(w, i, {m.s}) ELSE w
    [] m.k = "down" ->
         IF w.pres[i].ent[m.s] # m.r THEN w
         ELSE IF m.how = "closed" THEN SignOff(w, i, {m.s}) ELSE [w EXCEPT !.pres[i].lost[m.s] = m.how]

(* One message, whatever the presence is doing (while_moving, pass_on). *)
Takes(w, i, m) ==
  CASE w.pres[i].st = "serving" -> Serves(w, i, m)
    [] w.pres[i].st = "moving" ->
         IF m.k = "ev" /\ m.e \in w.pres[i].del THEN w ELSE [w EXCEPT !.pres[i].stash = Append(@, m)]
    [] w.pres[i].st = "passing" -> IF m.k = "ev" THEN Passes(w, i, m) ELSE w
    [] OTHER -> w
CanTake(i) == pres[i].st \in {"moving", "passing", "gone"} \/ (pres[i].st = "serving" /\ pres[i].stash = <<>>)

NewPresence(n, ent, del) ==
  [st |-> "serving", node |-> n, ent |-> ent, lost |-> NoneLost, del |-> del, stash |-> <<>>]
Unborn == {i \in Pres : pres[i].st = "unborn"}
Next1 == CHOOSE i \in Unborn : \A j \in Unborn : i <= j
(* What another presence had, lost ones too: nothing says so when they move. *)
RECURSIVE Watch(_, _, _, _)
Watch(w, i, ent, ss) == IF ss = {} THEN w ELSE LET s == CHOOSE s \in ss : TRUE IN
  Watch(IF ent[s] # "-" THEN Adds(w, i, s, ent[s]) ELSE w, i, ent, ss \ {s})
----------------------------------------------------------------------------
(* These sessions and their presence are on A, and nothing is on its way. *)
StartsWith(old) ==
  /\ row = [n \in Nodes |-> IF n = "A" /\ old # {} THEN 1 ELSE 0]
  /\ pres = [i \in Pres |-> IF i = 1 /\ old # {}
              THEN NewPresence("A", [s \in Sessions |-> IF s \in old THEN "O" ELSE "-"], {})
              ELSE [NewPresence("-", None, {}) EXCEPT !.st = "unborn"]]
  /\ proc = [x \in Sessions \X Roles |->
              IF x[1] \in old /\ x[2] = "O" THEN [st |-> "up", link |-> 1, wait |-> "no", held |-> <<>>]
              ELSE [st |-> "absent", link |-> 0, wait |-> "no", held |-> <<>>]]
  /\ ready = old
  /\ move = [i \in Pres |-> [st |-> "none", to |-> 0]]
  /\ conn = [x \in Sessions \X Roles |-> <<>>]
  /\ sp = [x \in Sessions \X Roles \X Pres |-> <<>>] /\ ps = [x \in Pres \X Sessions \X Roles |-> <<>>]
  /\ pp = [x \in Pres \X Pres |-> <<>>] /\ so = [s \in Sessions |-> <<>>]
  /\ closed = {}
  /\ ask = [e \in Events |-> [st |-> "new", todo |-> <<>>, found |-> {}, rest |-> <<>>]] /\ sent = {}
  /\ got = [e \in Events |-> [s \in Sessions |-> 0]] /\ owed = [e \in Events |-> {}]
  /\ flash = FALSE
Init ==
  /\ view = [n \in Nodes |-> 0] /\ own = [n \in Nodes |-> n] /\ prev = [n \in Nodes |-> "-"]
  /\ StartsWith(Sessions \ Opens)

(* presence/route.gleam: a node's table follows the cluster up to 1 s later.  *)
(* A deploy lets A leave some seconds after B has joined: by then the tables  *)
(* agree, and no presence is on the move because of the join. (One may be on  *)
(* the move because A leaves, when the second node hears of that.)            *)
MayLeave == /\ \A m \in Nodes : view[m] >= 1
            /\ (\A m \in Nodes : view[m] = 1) => \A i \in Pres : pres[i].st # "moving"
OwnerIn(n, v) == IF v = 0 THEN n ELSE IF v = 1 /\ ~AtJoin THEN "A" ELSE "B"
Learns(n) ==
  \E v \in {view[n] + 1} \cap 1..2 :
     /\ v = 2 => MayLeave
     /\ AtOnce \/ \A x \in DOMAIN conn : conn[x] = <<>> \/ x[1] \notin Opens
     /\ view' = [view EXCEPT ![n] = v] /\ own' = [own EXCEPT ![n] = OwnerIn(n, v)]
     /\ prev' = [prev EXCEPT ![n] = own[n]]
     /\ UNCHANGED <<row, pres, move, proc, conn, sp, ps, pp, so, ready, closed, ask, sent, got, owed, flash>>
----------------------------------------------------------------------------
(* A session moves (transfer.push and commit). What it had to do with its     *)
(* presence goes with it; an attempt to connect does not.                     *)
HandOff(s) ==
  /\ proc[<<s, "O">>].st = "up" /\ s \notin closed
  /\ LET i == proc[<<s, "O">>].link
         w == [World EXCEPT !.proc[<<s, "O">>].st = "handing",
                            !.proc[<<s, "N">>].st = IF s \in ready THEN "arriving" ELSE "up"]
     IN Become(IF s \in ready /\ i # 0 THEN Links(w, s, "N", i) ELSE Connects(w, s, "N"))
  /\ UNCHANGED others
(* departure.run *)
Departs(s) ==
  /\ proc[<<s, "O">>].st = "handing"
  /\ LET i == proc[<<s, "O">>].link
         w == [World EXCEPT !.proc[<<s, "O">>].st = "departing"]
     IN Become(IF s \in ready /\ i # 0
               THEN ToPresence([w EXCEPT !.proc[<<s, "O">>].wait = "yes"], s, "O", i, [k |-> "repoint", s |-> s])
               ELSE w)
  /\ UNCHANGED others
(* What a presence sends to the old process while that is leaving. *)
Relays(w, s, i, m) ==
  LET on == [w EXCEPT !.so[s] = Append(@, m)]
      answer(v, k) == IF v.proc[<<s, "O">>].wait = "yes" THEN [v EXCEPT !.proc[<<s, "O">>].wait = k] ELSE v
  IN CASE m.k = "ev" -> on
       [] m.k = "moved" -> IF TakesMoved THEN answer(on, "kept") ELSE on
       [] m.k = "rebound" -> answer(w, IF m.kept THEN "kept" ELSE "lost")
       [] m.k = "down" -> IF TakesMoved /\ w.proc[<<s, "O">>].link = i THEN answer(w, "lost") ELSE w
Departed(s) ==
  /\ proc[<<s, "O">>].st = "departing" /\ proc[<<s, "O">>].wait # "yes"
  /\ LET w == [World EXCEPT !.so[s] = Append(@, [k |-> "done", kept |-> proc[<<s, "O">>].wait # "lost"])]
     IN Become(IF SessionStays THEN [w EXCEPT !.proc[<<s, "O">>].st = "passing", !.proc[<<s, "O">>].wait = "no"]
               ELSE Exits(w, s, "O", "handed"))
  /\ UNCHANGED others

(* A session's process takes a message of a presence. *)
SessionTakes(s, r, i) ==
  LET x == proc[<<s, r>>]
      m == Head(ps[<<i, s, r>>])
      w == [World EXCEPT !.ps[<<i, s, r>>] = Tail(@)]
  IN /\ ps[<<i, s, r>>] # <<>> /\ x.st \notin {"handing", "gone"}
     /\ x.st = "up" => x.held = <<>>
     /\ Become(CASE x.st = "up" -> Hears(w, s, r, i, m)
                 [] x.st = "arriving" -> IF m.k = "down" THEN Hears(w, s, r, i, m)
                                         ELSE [w EXCEPT !.proc[<<s, r>>].held = Append(@, m)]
                 [] OTHER -> Relays(w, s, i, m))
     /\ UNCHANGED others
(* N takes what O passes on. *)
NewTakes(s) ==
  LET m == Head(so[s])
      w == [World EXCEPT !.so[s] = Tail(@)]
      n == proc[<<s, "N">>]
  IN /\ so[s] # <<>> /\ (n.st = "up" => n.held = <<>>)
     /\ Become(CASE n.st = "gone" -> w
                 [] m.k # "done" -> Hears(w, s, "N", 0, m)
                 [] n.st = "up" -> w
                 [] OTHER -> LET w1 == [w EXCEPT !.proc[<<s, "N">>].st = "up"]
                             IN IF m.kept \/ n.link = 0 THEN w1 ELSE Reconnects(w1, s, "N"))
     /\ UNCHANGED others
(* What was sent to N directly waited until O was done. *)
NewTakesHeld(s) ==
  LET n == proc[<<s, "N">>] IN
  /\ n.st = "up" /\ n.held # <<>>
  /\ Become(Hears([World EXCEPT !.proc[<<s, "N">>].held = Tail(@)], s, "N", 0, Head(n.held)))
  /\ UNCHANGED others
----------------------------------------------------------------------------
(* An attempt to connect, in a process of its own (presence/client.gleam). *)
Attempt(s, r, a) ==
  LET x == <<s, r>>
      c == conn[x][a]
      set(w, v) == [w EXCEPT !.conn[x][a] = v]
      drop == [World EXCEPT !.conn[x] = Without(@, a)]
      again == Connects(drop, s, r)
      to(i) == [st |-> "sent", todo |-> <<>>, i |-> i, at |-> "-", void |-> c.void]
  IN /\ \/ /\ c.st = "look" /\ c.todo # <<>>
           /\ LET i == row[Head(c.todo)] IN
              Become(set(World, IF i # 0 THEN to(i) ELSE [c EXCEPT !.todo = Tail(@)]))
        \/ /\ c.st = "look" /\ c.todo = <<>>           \* StartOrLookup at the owner
           /\ IF row[c.at] # 0 THEN Become(set(World, to(row[c.at])))
              ELSE /\ Unborn # {}
                   /\ Become(set([World EXCEPT !.row[c.at] = Next1,
                                   !.pres[Next1] = NewPresence(c.at, None, {})], to(Next1)))
        \/ /\ c.st = "sent"
           /\ CASE pres[c.i].st = "gone" -> Become(again)
                [] pres[c.i].st = "passing" -> Become(set(World, to(move[c.i].to)))
                [] pres[c.i].st = "moving" -> Become(set(World, [c EXCEPT !.st = "held"]))
                [] OTHER -> /\ pres[c.i].stash = <<>>
                            /\ Become(set(Admits(World, c.i, s, r), [c EXCEPT !.st = "ok"]))
        \/ /\ c.st = "ok"                              \* on_reply
           /\ proc[x].st # "handing"
           /\ LET now == proc[x].link IN
              Become(IF proc[x].st = "gone" THEN drop
                     ELSE IF proc[x].st \in {"departing", "passing"}
                          THEN IF PassesAnswer /\ now = 0
                               THEN ToPresence(drop, s, r, c.i, [k |-> "repoint", s |-> s]) ELSE drop
                     ELSE IF now = 0 /\ c.void THEN again
                     ELSE IF now = 0 THEN Links(drop, s, r, c.i)
                     ELSE IF now = c.i THEN drop
                     ELSE ToPresence(drop, s, r, c.i, [k |-> "disconnect", s |-> s, r |-> r]))
     /\ UNCHANGED others
----------------------------------------------------------------------------
(* A presence whose owner is the other node moves there (MoveTo, start_move). *)
(* After a refusal it tries again, and again until the other node agrees.     *)
MoveStarts(i) ==
  /\ pres[i].st = "serving" /\ pres[i].stash = <<>>
  /\ own[pres[i].node] # pres[i].node
  /\ move[i].st \in {"none", "refused"}
  /\ Become([World EXCEPT !.pres[i].st = "moving", !.move[i] = [st |-> "asks", to |-> 0]])
  /\ UNCHANGED others
(* accept_handoff, on the other node *)
MoveArrives(i) ==
  LET n == CHOOSE n \in Nodes : n # pres[i].node IN
  /\ move[i].st = "asks"
  /\ IF own[n] # n THEN Become([World EXCEPT !.move[i].st = "no"])
     ELSE IF row[n] # 0 THEN Become([World EXCEPT !.move[i] = [st |-> "adopt", to |-> row[n]]])
     ELSE /\ Unborn # {}
          /\ LET j == Next1 IN
             Become(Watch([World EXCEPT !.row[n] = j, !.move[i] = [st |-> "yes", to |-> j],
                                        !.pres[j] = NewPresence(n, None, pres[i].del)], j, pres[i].ent, Sessions))
  /\ UNCHANGED others
(* The node had one already, which takes over what this one has. *)
Adopts(i) ==
  LET j == move[i].to IN
  /\ move[i].st = "adopt"
  /\ CASE pres[j].st = "gone" -> Become([World EXCEPT !.move[i].st = "no"])
       [] pres[j].st = "passing" -> Become([World EXCEPT !.move[i].to = move[j].to])
       [] pres[j].st = "moving" -> Become([World EXCEPT !.move[i].st = "held"])
       [] OTHER ->
            /\ pres[j].stash = <<>>
            /\ LET w == [World EXCEPT !.pres[j].del = @ \cup pres[i].del, !.move[i].st = "yes"]
               IN Become(Watch(w, j, pres[i].ent, {s \in Sessions : ~Has(World, j, s)}))
  /\ UNCHANGED others
(* move_finished *)
MoveEnds(i) ==
  /\ move[i].st \in {"yes", "no"} /\ pres[i].st = "moving"
  /\ LET j == move[i].to
         yes == move[i].st = "yes"
         target == IF yes THEN j ELSE i
         (* A session that had ended signs off at the new presence. *)
         portable == [a \in 1..Len(pres[i].stash) |->
                        LET m == pres[i].stash[a] IN
                        IF m.k = "down" /\ m.how = "closed" THEN [k |-> "disconnect", s |-> m.s, r |-> m.r] ELSE m]
         on == SelectSeq(portable, LAMBDA m : m.k # "down")
         w == [World EXCEPT
                !.conn = [x \in DOMAIN @ |-> [a \in DOMAIN @[x] |->
                            IF @[x][a].st = "held" /\ @[x][a].i = i
                            THEN [@[x][a] EXCEPT !.st = "sent", !.i = target] ELSE @[x][a]]],
                !.move = [x \in Pres |-> IF @[x].st = "held" /\ @[x].to = i THEN [st |-> "adopt", to |-> target]
                                         ELSE IF x = i /\ ~yes THEN [st |-> "refused", to |-> 0] ELSE @[x]]]
     IN Become(IF ~yes THEN [w EXCEPT !.pres[i].st = "serving"]
               ELSE LET w1 == [w EXCEPT !.pp[<<i, j>>] = IF pres[j].st = "gone" THEN @ ELSE @ \o on]
                        w2 == [Tells(w1, i, [k |-> "moved"]) EXCEPT
                                 !.pres[i].st = "passing", !.pres[i].stash = <<>>,
                                 !.row = [n \in Nodes |-> IF @[n] = i THEN 0 ELSE @[n]]]
                    IN IF PresenceStays THEN w2 ELSE Ends(w2, i))
  /\ UNCHANGED others

(* A presence takes a message: of a session, of one that has moved, or an event. *)
TakesOfSession(i, s, r) == LET y == <<s, r, i>> IN
  /\ CanTake(i) /\ sp[y] # <<>> /\ Become(Takes([World EXCEPT !.sp[y] = Tail(@)], i, Head(sp[y])))
  /\ UNCHANGED others
TakesOfPresence(i, j) == LET y == <<j, i>> IN
  /\ CanTake(i) /\ pp[y] # <<>> /\ Become(Takes([World EXCEPT !.pp[y] = Tail(@)], i, Head(pp[y])))
  /\ UNCHANGED others
TakesEvent(i, e) ==
  /\ CanTake(i) /\ <<e, i>> \in sent /\ sent' = sent \ {<<e, i>>}
  /\ Become(Takes(World, i, [k |-> "ev", e |-> e]))
  /\ UNCHANGED <<view, own, prev, closed, ask, owed>>
(* After a refused move it first does what it kept. *)
PresenceTakesKept(i) ==
  /\ pres[i].st = "serving" /\ pres[i].stash # <<>>
  /\ Become(Serves([World EXCEPT !.pres[i].stash = Tail(@)], i, Head(pres[i].stash)))
  /\ UNCHANGED others
----------------------------------------------------------------------------
(* presence.dispatch: looks the account up on one node after the other, sends *)
(* the event to every presence found, and answers "ok" in any case.           *)
Asked(e, n) ==
  /\ ask[e].st = "new"
  /\ ask' = [ask EXCEPT ![e] = [st |-> "asks", todo |-> Asks(n), found |-> {},
                                rest |-> IF AsksAll THEN Rest(n) \o <<own[n]>> ELSE <<>>]]
  /\ owed' = [owed EXCEPT ![e] = {s \in ready : Lives(s)}]
  /\ UNCHANGED <<view, own, prev, closed, sent>> /\ Become(World)
Looks(e) ==
  LET q == ask[e]
      n == Head(q.todo)
      all == q.found \cup (IF row[n] = 0 THEN {} ELSE {row[n]})
  IN /\ q.st = "asks" /\ q.todo # <<>>
     /\ ask' = [ask EXCEPT ![e] = IF q.rest = <<>> /\ all # {} /\ AsksAll
                                  THEN [st |-> "sends", todo |-> <<>>, found |-> all, rest |-> <<>>]
                                  ELSE IF Len(q.todo) > 1 THEN [q EXCEPT !.todo = Tail(@), !.found = all]
                                  ELSE IF all = {} /\ q.rest # <<>> THEN [q EXCEPT !.todo = q.rest, !.rest = <<>>]
                                  ELSE [st |-> "sends", todo |-> <<>>, found |-> all, rest |-> <<>>]]
     /\ UNCHANGED <<view, own, prev, closed, sent, owed>> /\ Become(World)
Sends(e) ==
  /\ ask[e].st = "sends"
  /\ ask' = [ask EXCEPT ![e] = [st |-> "ok", todo |-> <<>>, found |-> {}, rest |-> <<>>]]
  /\ sent' = sent \cup {<<e, i>> : i \in {j \in ask[e].found : pres[j].st # "gone"}}
  /\ UNCHANGED <<view, own, prev, closed, owed>> /\ Become(World)
----------------------------------------------------------------------------
(* People open and close the app. Which node runs a session follows from the *)
(* session's own number, whichever node its app is connected to, and that     *)
(* table changes by itself: A may be given one after this one has it left.    *)
Opened(s, r) ==
  /\ s \in Opens /\ \A x \in Roles : proc[<<s, x>>].st = "absent"
  /\ AtOnce \/ (view["A"] = view["B"] /\ view["A"] >= 1)
  /\ Become(Connects([World EXCEPT !.proc[<<s, r>>].st = "up"], s, r))
  /\ UNCHANGED others
Closed(s, r) ==
  /\ s \in Leaves /\ s \notin closed /\ proc[<<s, r>>].st \in {"up", "arriving"}
  /\ closed' = closed \cup {s}
  /\ LET i == proc[<<s, r>>].link
         w == IF i = 0 THEN World ELSE ToPresence(World, s, r, i, [k |-> "disconnect", s |-> s, r |-> r])
     IN Become(Exits(w, s, r, "closed"))
  /\ UNCHANGED <<view, own, prev, ask, sent, owed>>
(* A session that is told of RESUME and has no presence just then asks for one *)
(* (session/server.gleam, `resume`).                                           *)
Returned(s, r) ==
  /\ s \in Returns /\ proc[<<s, r>>].st \in {"up", "arriving"} /\ proc[<<s, r>>].link = 0
  /\ AsksOnce => conn[<<s, r>>] = <<>>
  /\ Become(Connects(World, s, r)) /\ UNCHANGED others
----------------------------------------------------------------------------
(* Nothing is on its way or due: only now may a time limit run out. *)
Still ==
  /\ \A x \in DOMAIN sp : sp[x] = <<>>
  /\ \A x \in DOMAIN ps : ps[x] = <<>>
  /\ \A x \in DOMAIN pp : pp[x] = <<>>
  /\ \A s \in Sessions : so[s] = <<>>
  /\ sent = {} /\ \A e \in Events : ask[e].st \in {"new", "ok"}
  /\ \A x \in DOMAIN conn : conn[x] = <<>> /\ proc[x].st \notin {"handing", "departing", "arriving"} /\ proc[x].held = <<>>
  /\ \A i \in Pres : /\ pres[i].st # "moving" /\ pres[i].stash = <<>>
                     /\ pres[i].st = "serving" => own[pres[i].node] = pres[i].node

(* `linger`, 1 s *)
OldEnds(s) == /\ Still /\ proc[<<s, "O">>].st = "passing"
              /\ Become(Exits(World, s, "O", "handed")) /\ UNCHANGED others
(* `late_presence_inputs`, 1 s *)
MovedEnds(i) == Still /\ pres[i].st = "passing" /\ Become(Ends(World, i)) /\ UNCHANGED others
(* grace_expired, 15 s: the sessions that were lost and did not come back. *)
AllEnded == (\A x \in DOMAIN proc : proc[x].st # "passing") /\ (\A i \in Pres : pres[i].st # "passing")
Forgets(i) ==
  /\ Still /\ AllEnded /\ pres[i].st = "serving"
  /\ pres[i].lost # NoneLost /\ Become(SignOff(World, i, {s \in Sessions : pres[i].lost[s] # "no"}))
  /\ UNCHANGED others
(* idle_check, 30 s *)
Idles(i) ==
  /\ Still /\ AllEnded /\ pres[i].st = "serving" /\ pres[i].ent = None
  /\ Become(Ends(World, i)) /\ UNCHANGED others

Step ==
  \/ \E n \in Nodes : Learns(n)
  \/ \E s \in Sessions : HandOff(s) \/ Departs(s) \/ Departed(s) \/ NewTakes(s) \/ NewTakesHeld(s) \/ OldEnds(s)
       \/ \E r \in Roles : Opened(s, r) \/ Closed(s, r) \/ (\E i \in Pres : SessionTakes(s, r, i))
                           \/ (Len(conn[<<s, r>>]) < 2 /\ Returned(s, r))
                           \/ (\E a \in 1..Len(conn[<<s, r>>]) : Attempt(s, r, a))
  \/ \E i \in Pres : MoveStarts(i) \/ MoveArrives(i) \/ Adopts(i) \/ MoveEnds(i) \/ PresenceTakesKept(i)
       \/ MovedEnds(i) \/ Forgets(i) \/ Idles(i) \/ (\E j \in Pres : TakesOfPresence(i, j))
       \/ (\E e \in Events : TakesEvent(i, e)) \/ (\E s \in Sessions, r \in Roles : TakesOfSession(i, s, r))
  \/ \E e \in Events : Looks(e) \/ Sends(e) \/ \E n \in Nodes : Asked(e, n)
----------------------------------------------------------------------------
Quiet ==
  /\ Still /\ \A n \in Nodes : view[n] = 2
  /\ \A e \in Events : ask[e].st = "ok"
  /\ \A s \in Sessions : proc[<<s, "O">>].st \in {"absent", "gone"}
                         /\ (s \notin closed => proc[<<s, "N">>].st = "up" /\ proc[<<s, "N">>].link # 0)
  /\ \A i \in Pres : pres[i].st = "gone" \/ pres[i].st = "unborn"
                     \/ (pres[i].st = "serving" /\ pres[i].node = "B" /\ pres[i].lost = NoneLost)
Next == Step \/ (Quiet /\ UNCHANGED vars)
(* Who is up gets around, however often a presence is refused meanwhile. *)
Spec == Init /\ [][Next]_vars /\ WF_vars(Step) /\ \A n \in Nodes : WF_vars(Learns(n))

(* Every session that was connected got what the API was told is delivered. *)
NothingLost == Quiet => \A e \in Events, s \in Sessions : s \in owed[e] \ closed => got[e][s] >= 1
NothingTwice == \A e \in Events, s \in Sessions \ Opens : got[e][s] <= 1
(* One presence is left, which knows exactly the sessions that are left. *)
OnePresence == Quiet =>
  \E i \in Pres \cup {0} :
     /\ \A j \in Pres : pres[j].st = "serving" => j = i
     /\ \A s \in Sessions : IF s \in closed THEN i = 0 \/ pres[i].ent[s] = "-"
                            ELSE i # 0 /\ pres[i].ent[s] = "N" /\ proc[<<s, "N">>].link = i
NeverOffline == ~flash
(* There are always enough numbers for another presence. *)
Enough == Unborn # {}
(* Must FAIL: shows that runs do reach the end the other checks look at. *)
NeverQuiet == ~Quiet
Settles == <>Quiet
=============================================================================
