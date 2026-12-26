\* SPDX-License-Identifier: AGPL-3.0-or-later
------------------------------- MODULE Session -------------------------------
(* One client's session moving from the old node A to the new node B while a  *)
(* community it is in moves too, and while the client's connection may drop   *)
(* and come back with RESUME. Membership.tla has the community's own move and *)
(* Account.tla the presence; both are kept as simple as possible here.        *)
(* Written by hand from session/server.gleam, session/departure.gleam,        *)
(* session/guilds.gleam, session/manager/shard.gleam (resume),                *)
(* session/manager/transfer.gleam, fork/rejoined_first.gleam,                 *)
(* gateway/socket.gleam, guild/sessions/connect.gleam and                     *)
(* guild/handoff/catch_up.gleam as they were on 2026-12-25. A change to one   *)
(* of them belongs here too, first.                                           *)
(* No clock: an action that waits for a timer may run at any moment, except   *)
(* that a process that lingers for a second outlives what is on its way to it *)
(* and that nobody gives up on an answer that is on its way.                  *)
(* Processes: S1 and S2 the session on A and B, P and Q the community there.  *)
EXTENDS Naturals, Sequences, FiniteSets

CONSTANTS Events,
          Sockets,         \* 1..n: the client connects at most n times
          SessionFirst,    \* the session moves at the join and the community at
                           \* the drain (else the community first, as in one pass)
          Lingers,         \* tyne#1342's fix: S1 stays for a second once it is done
          LateAnswer,      \* tyne#1369's: and passes on a late join
          Waits,           \* sessions move once they are back in their communities
          HoldsMoved       \* a socket that waits for its RESUME keeps `Moved`

VARIABLES p, q, held, record, missed,     \* the community: P's and Q's state, what P
                                          \* took while frozen, what Q has sent out
                                          \* since it started, and whether it still
                                          \* owes that to the session
          entry,                          \* whom P and Q take the session to be
          s1, s2, link, join, reply,      \* the two processes, their links, joins
                                          \* on their way, and the answers
          moves,                          \* SessionMoved on its way to P or Q
          toS1, toS2, relay,              \* what P and Q send them; S1 to S2
          dep,                            \* S1's departure: what it waits for
          out, at, exported,              \* the frames, numbered; who has a socket
          wire,                           \* frames on their way to each socket
          sock, cur, seen, resume,        \* the client's sockets, the last one, how
                                          \* far the client has got, its requests
          sent, excused,                  \* events so far; those that the client
                                          \* need not see as it reloaded them
          invalid, twice, skipped         \* what must not happen

com == <<p, q, held, record, missed, entry>>
ses == <<s1, s2, link, join, reply, moves, relay, dep, exported>>
cli == <<sock, cur, seen, resume, invalid, twice, skipped>>
vars == <<com, ses, cli, toS1, toS2, out, at, wire, sent, excused>>

S == {"S1", "S2"}
None == "none"
Free == [on |-> None, pending |-> "idle", open |-> FALSE, moved |-> FALSE]
NoResume == [stage |-> "no", node |-> None, who |-> None, seq |-> 0, try |-> 0]

Init ==
  /\ p = "serving" /\ q = "none" /\ held = {} /\ record = <<>> /\ missed = FALSE
  /\ entry = [x \in {"P", "Q"} |-> IF x = "P" THEN "S1" ELSE None]
  /\ s1 = "live" /\ s2 = "none"
  /\ link = [x \in S |-> IF x = "S1" THEN "P" ELSE None]
  /\ join = {} /\ reply = [x \in S |-> {}] /\ moves = {}
  /\ toS1 = [x \in {"P", "Q"} |-> <<>>] /\ toS2 = [x \in {"P", "Q"} |-> <<>>]
  /\ relay = <<>> /\ dep = [guild |-> None, socket |-> 0, kept |-> FALSE]
  /\ out = <<>> /\ at = [x \in S |-> IF x = "S1" THEN 1 ELSE 0] /\ exported = 0
  /\ wire = [x \in S |-> [k \in Sockets |-> <<>>]]
  /\ sock = [k \in Sockets |-> IF k = 1 THEN [Free EXCEPT !.on = "S1", !.open = TRUE]
                                        ELSE Free]
  /\ cur = 1 /\ seen = 0 /\ resume = [k \in Sockets |-> NoResume]
  /\ sent = {} /\ excused = {}
  /\ invalid = FALSE /\ twice = FALSE /\ skipped = FALSE
----------------------------------------------------------------------------
(* What x sends to socket k. Nobody reads what a closed one is sent, nor the   *)
(* answer to its RESUME: neither is kept, so that states do not differ by it. *)
Put(w, x, k, items) == IF sock[k].open THEN [w EXCEPT ![x][k] = @ \o items] ELSE w
Shut(w, k) == [x \in S |-> [w[x] EXCEPT ![k] = <<>>]]
Forgotten(r) == IF r.stage \in {"answered", "refused"} THEN NoResume ELSE r
(* x gives its client one more frame, or several.                             *)
Frames(from, to) == [i \in 1..(to - from) |-> [is |-> "frame", n |-> from + i]]
Emit(x, items) ==
  /\ out' = out \o items
  /\ wire' = IF at[x] = 0 THEN wire ELSE Put(wire, x, at[x], Frames(Len(out), Len(out) + Len(items)))

Event(e) == [is |-> "event", e |-> e]
To(x, from, msgs) ==      \* the community's process `from` sends to session x
  /\ toS1' = IF x = "S1" THEN [toS1 EXCEPT ![from] = @ \o msgs] ELSE toS1
  /\ toS2' = IF x = "S2" THEN [toS2 EXCEPT ![from] = @ \o msgs] ELSE toS2

(* What moves first. SessionTrace.tla does without, as the trace says it.     *)
MayFreeze == SessionFirst => s1 \notin {"live", "handing", "adopted"}
MayExport == SessionFirst \/ (p \in {"moved", "gone"} /\ q = "serving")
----------------------------------------------------------------------------
(* The community.                                                             *)
Dispatch(e) ==
  /\ e \notin sent /\ sent' = sent \cup {e}
  /\ \/ /\ p \in {"serving", "frozen"} /\ To(entry["P"], "P", <<Event(e)>>)
        /\ held' = IF p = "frozen" THEN Append(held, e) ELSE held
        /\ UNCHANGED record
     \/ /\ q = "serving" /\ To(entry["Q"], "Q", <<Event(e)>>)
        /\ record' = Append(record, e) /\ UNCHANGED held
  /\ UNCHANGED <<p, q, missed, entry, ses, cli, out, at, wire, excused>>

(* Freeze, and Q started from what P had. *)
Freeze ==
  /\ p = "serving" /\ MayFreeze
  /\ p' = "frozen" /\ q' = "waiting" /\ missed' = (entry["P"] # None)
  /\ held' = <<>>
  /\ UNCHANGED <<record, entry, ses, cli, toS1, toS2, out, at, wire, sent, excused>>
Moved ==
  /\ p = "frozen" /\ p' = "moved"
  /\ To(entry["P"], "P", <<[is |-> "down"]>>)
  /\ UNCHANGED <<q, held, record, missed, entry, ses, cli, out, at, wire, sent, excused>>
Replay ==
  /\ p \in {"moved", "gone"} /\ q = "waiting" /\ q' = "serving"
  /\ To(entry["Q"], "Q", [i \in 1..Len(held) |-> Event(held[i])])
  /\ UNCHANGED <<p, held, record, missed, entry, ses, cli, out, at, wire, sent, excused>>
PGone ==
  /\ p = "moved" /\ q = "serving" /\ ~\E m \in moves : m.at = "P"
  /\ "P" \notin {j.at : j \in join} /\ p' = "gone"
  /\ UNCHANGED <<q, held, record, missed, entry, ses, cli, toS1, toS2, out, at, wire, sent,
                 excused>>

(* A session asks to join; the answer describes the community as it is now.   *)
(* Whoever P knew is sent what Q has sent out without it.                     *)
Joins(j) ==
  /\ j \in join
  /\ \/ j.at = "P" /\ p \in {"serving", "frozen"}
     \/ j.at = "Q" /\ q # "none"
  /\ join' = join \ {j}
  /\ entry' = [entry EXCEPT ![j.at] = j.who]
  /\ reply' = [reply EXCEPT ![j.who] = @ \cup {[at |-> j.at, knows |-> sent]}]
  /\ IF j.at = "Q" /\ missed
     THEN /\ missed' = FALSE
          /\ To(j.who, "Q", [i \in 1..Len(record) |-> Event(record[i])])
     ELSE UNCHANGED <<missed, toS1, toS2>>
  /\ UNCHANGED <<p, q, held, record, s1, s2, link, moves, relay, dep, exported, cli, out, at,
                 wire, sent, excused>>
(* A join that P did not get to goes to the new owner. *)
JoinsElsewhere(j) ==
  /\ j \in join /\ j.at = "P" /\ p \in {"moved", "gone"}
  /\ join' = (join \ {j}) \cup {[j EXCEPT !.at = "Q"]}
  /\ UNCHANGED <<com, s1, s2, link, reply, moves, relay, dep, exported, cli, toS1, toS2, out,
                 at, wire, sent, excused>>

(* SessionMoved(S2, S1): connect.moved, or P's linger says no. *)
Rebinds(m) ==
  /\ m \in moves /\ moves' = moves \ {m}
  /\ LET kept == (m.at = "Q" \/ p \in {"serving", "frozen"}) /\ entry[m.at] \in S IN
     /\ entry' = IF kept THEN [entry EXCEPT ![m.at] = "S2"] ELSE entry
     /\ To("S1", m.at, <<[is |-> "rebound", kept |-> kept]>>)
  /\ (m.at = "P" => p # "gone")
  /\ UNCHANGED <<p, q, held, record, missed, s1, s2, link, join, reply, relay, dep, exported,
                 cli, out, at, wire, sent, excused>>
(* The community notices that a process it is connected to has ended. *)
EntryDown(x) ==
  /\ entry[x] = "S1" /\ s1 = "gone" /\ entry' = [entry EXCEPT ![x] = None]
  /\ (x = "P" => p \in {"serving", "frozen"})
  /\ UNCHANGED <<p, q, held, record, missed, ses, cli, toS1, toS2, out, at, wire, sent,
                 excused>>
----------------------------------------------------------------------------
(* What both session processes do.                                            *)
Runs(x) == IF x = "S1" THEN s1 = "live" ELSE s2 \in {"arriving", "live"}

(* ConnectGuild: after a quiet "moved, rejoin" not before the replay          *)
(* (tyne#1364), after "unavailable" at once.                                  *)
Connects(x) ==
  /\ Runs(x) /\ link[x] \in {"quiet", "lossy"} /\ ~\E j \in join : j.who = x
  /\ reply[x] = {} /\ (link[x] = "quiet" => q = "serving")
  /\ join' = join \cup {[who |-> x, at |-> IF p = "serving" THEN "P" ELSE "Q"]}
  /\ UNCHANGED <<com, s1, s2, link, reply, moves, relay, dep, exported, cli, toS1, toS2, out,
                 at, wire, sent, excused>>
Joined(x) ==
  /\ Runs(x) /\ \E r \in reply[x] :
       /\ reply' = [reply EXCEPT ![x] = @ \ {r}]
       /\ IF link[x] \in {"quiet", "lossy"}
          THEN /\ link' = [link EXCEPT ![x] = r.at] /\ Emit(x, <<"back">>)
               /\ excused' = IF link[x] = "lossy" THEN excused \cup r.knows ELSE excused
          ELSE UNCHANGED <<link, out, wire, excused>>
  /\ UNCHANGED <<com, s1, s2, join, moves, relay, dep, exported, cli, toS1, toS2, at, sent>>

(* Messages from the community. S2 leaves them until S1 is done.              *)
Hears(x, from) ==
  /\ IF x = "S1" THEN s1 = "live" ELSE s2 = "live"
  /\ LET box == IF x = "S1" THEN toS1[from] ELSE toS2[from] IN
     /\ box # <<>>
     /\ toS1' = IF x = "S1" THEN [toS1 EXCEPT ![from] = Tail(@)] ELSE toS1
     /\ toS2' = IF x = "S2" THEN [toS2 EXCEPT ![from] = Tail(@)] ELSE toS2
     /\ CASE Head(box).is = "event" -> Emit(x, <<Head(box).e>>) /\ UNCHANGED link
          [] Head(box).is = "down" ->
               /\ link' = [link EXCEPT ![x] = IF @ \in {"P", "Q"} THEN "quiet" ELSE @]
               /\ UNCHANGED <<out, wire>>
          [] OTHER -> UNCHANGED <<out, wire, link>>
  /\ UNCHANGED <<com, s1, s2, join, reply, moves, relay, dep, exported, cli, at, sent,
                 excused>>

SocketEnds(x) ==
  /\ Runs(x) /\ at[x] # 0 /\ ~sock[at[x]].open /\ at' = [at EXCEPT ![x] = 0]
  /\ UNCHANGED <<com, ses, cli, toS1, toS2, out, wire, sent, excused>>
----------------------------------------------------------------------------
(* HandOff: export, commit, and then the departure.                           *)
Export ==
  /\ s1 = "live" /\ MayExport
  /\ Waits => link["S1"] = IF p \in {"moved", "gone"} THEN "Q" ELSE "P"
  /\ s1' = "handing" /\ exported' = Len(out)
  /\ UNCHANGED <<com, s2, link, join, reply, moves, relay, dep, cli, toS1, toS2, out, at,
                 wire, sent, excused>>
(* What S1 was not linked to, S2 calls unavailable, and joins at once. *)
Adopt ==
  /\ s1 = "handing" /\ s1' = "adopted" /\ s2' = "arriving"
  /\ IF link["S1"] \in {"P", "Q"}
     THEN link' = [link EXCEPT !["S2"] = link["S1"]] /\ UNCHANGED <<out, wire>>
     ELSE link' = [link EXCEPT !["S2"] = "lossy"] /\ Emit("S2", <<"gone">>)
  /\ UNCHANGED <<com, join, reply, moves, relay, dep, exported, cli, toS1, toS2, at, sent,
                 excused>>
Depart ==
  /\ s1 = "adopted" /\ s1' = "leaving"
  /\ LET guild == IF link["S1"] \in {"P", "Q"} THEN link["S1"] ELSE None IN
     /\ dep' = [guild |-> guild, socket |-> at["S1"], kept |-> FALSE]
     /\ moves' = IF guild = None THEN moves ELSE moves \cup {[at |-> guild]}
  /\ wire' = IF at["S1"] = 0 THEN wire
             ELSE Put(wire, "S1", at["S1"], <<[is |-> "moved"]>>)
  /\ at' = [at EXCEPT !["S1"] = 0]
  /\ UNCHANGED <<com, s2, link, join, reply, relay, exported, cli, toS1, toS2, out, sent,
                 excused>>

Leaving == s1 \in {"leaving", "lingering"}
(* What the community still sends to S1. A lingering S1 drops it. *)
LeavingHears(from) ==
  /\ Leaving /\ toS1[from] # <<>> /\ toS1' = [toS1 EXCEPT ![from] = Tail(@)]
  /\ LET m == Head(toS1[from]) IN
     IF s1 = "lingering" THEN UNCHANGED <<relay, dep>>
     ELSE IF m.is = "rebound"
          THEN /\ dep' = IF dep.guild = from
                         THEN [dep EXCEPT !.guild = None, !.kept = m.kept] ELSE dep
               /\ UNCHANGED relay
          ELSE relay' = Append(relay, m) /\ UNCHANGED dep
  /\ UNCHANGED <<com, s1, s2, link, join, reply, moves, exported, cli, toS2, out, at, wire,
                 sent, excused>>
LeavingJoined ==
  /\ Leaving /\ \E r \in reply["S1"] :
       /\ reply' = [reply EXCEPT !["S1"] = @ \ {r}]
       /\ moves' = IF LateAnswer THEN moves \cup {[at |-> r.at]} ELSE moves
  /\ UNCHANGED <<com, s1, s2, link, join, relay, dep, exported, cli, toS1, toS2, out, at,
                 wire, sent, excused>>
(* The socket has moved on, is gone, or did not answer for 2 s. One that ends *)
(* may have said so, which is taken for having moved on.                      *)
Reattach(k) == [is |-> "reattach", k |-> k]
SocketMovedOn ==
  /\ s1 = "leaving" /\ dep.socket # 0 /\ dep' = [dep EXCEPT !.socket = 0]
  /\ LET k == dep.socket IN
     \/ /\ ~sock[k].open /\ UNCHANGED relay
     \/ /\ ~sock[k].open \/ sock[k].on = "S2"
        /\ relay' = Append(relay, Reattach(k))
     \/ /\ sock[k].open /\ sock[k].on # "S2" /\ wire["S1"][k] = <<>>
        /\ resume[k].stage # "answered"
        /\ relay' = Append(relay, Reattach(k))
  /\ UNCHANGED <<com, s1, s2, link, join, reply, moves, exported, cli, toS1, toS2, out, at,
                 wire, sent, excused>>
Done ==
  /\ s1 = "leaving" /\ dep.guild = None /\ dep.socket = 0 /\ s1' = "lingering"
  /\ relay' = Append(relay, [is |-> "done", kept |-> dep.kept])
  /\ UNCHANGED <<com, s2, link, join, reply, moves, dep, exported, cli, toS1, toS2, out, at,
                 wire, sent, excused>>
S1Gone ==
  /\ s1 = "lingering"
  /\ Lingers => /\ toS1["P"] = <<>> /\ toS1["Q"] = <<>> /\ reply["S1"] = {} /\ moves = {}
                /\ ~\E j \in join : j.who = "S1"
                /\ ~\E k \in Sockets : resume[k].who = "S1" /\ sock[k].open
                                      /\ resume[k].stage \in {"asking", "asked", "answered"}
  /\ s1' = "gone"
  /\ join' = {j \in join : j.who = "S2"} /\ reply' = [reply EXCEPT !["S1"] = {}]
  /\ toS1' = [x \in {"P", "Q"} |-> <<>>]
  /\ UNCHANGED <<com, s2, link, moves, relay, dep, exported, cli, toS2, out, at, wire, sent,
                 excused>>
----------------------------------------------------------------------------
(* RESUME. x takes socket k: the one it had is told to reconnect; the client  *)
(* gets what it missed.                                                       *)
TakeSocket(x, k, seq) ==
  /\ at' = [at EXCEPT ![x] = k]
  /\ wire' = LET w == IF at[x] \in {0, k} THEN wire ELSE Put(wire, x, at[x], <<[is |-> "reconnect"]>>)
             IN Put(w, x, k, Frames(seq, Len(out)))
Ends(k, r) == resume' = [resume EXCEPT ![k] = IF sock[k].open THEN r ELSE Forgotten(r)]
Answer(k, x, try) ==
  IF resume[k].try = try /\ resume[k].stage = "asked"
  THEN Ends(k, [resume[k] EXCEPT !.stage = "answered", !.who = x]) ELSE UNCHANGED resume

Hosts(node) == IF node = "A" THEN IF s1 \in {"live", "handing", "adopted"} THEN "S1" ELSE None
                             ELSE IF s2 # "none" THEN "S2" ELSE None
Other(node) == IF node = "A" THEN "B" ELSE "A"
(* The owner looks at home, then elsewhere, then once more at home; each time *)
(* it asks the process that it found, and goes on if that ends first.         *)
Looks(k) ==
  /\ resume[k].stage = "look"
  /\ LET r == resume[k]
         found == Hosts(IF r.try = 2 THEN Other(r.node) ELSE r.node) IN
     Ends(k, IF found # None THEN [r EXCEPT !.stage = "asking", !.who = found]
             ELSE IF r.try < 3 THEN [r EXCEPT !.try = @ + 1] ELSE [r EXCEPT !.stage = "refused"])
  /\ UNCHANGED <<com, ses, sock, cur, seen, invalid, twice, skipped, toS1, toS2, out, at,
                 wire, sent, excused>>
Vanished(k) ==
  /\ resume[k].stage \in {"asking", "asked"} /\ resume[k].who = "S1" /\ s1 = "gone"
  /\ LET r == resume[k] IN
     Ends(k, IF r.try < 3 THEN [r EXCEPT !.stage = "look", !.try = @ + 1] ELSE [r EXCEPT !.stage = "refused"])
  /\ UNCHANGED <<com, ses, sock, cur, seen, invalid, twice, skipped, toS1, toS2, out, at,
                 wire, sent, excused>>
(* The session takes the request; one that is leaving passes it on. *)
TakesResume(k) ==
  /\ resume[k].stage = "asking"
  /\ LET x == resume[k].who IN
     \/ /\ Runs(x) /\ TakeSocket(x, k, resume[k].seq)
        /\ Ends(k, [resume[k] EXCEPT !.stage = "answered"]) /\ UNCHANGED relay
     \/ /\ x = "S1" /\ Leaving /\ resume' = [resume EXCEPT ![k].stage = "asked"]
        /\ relay' = Append(relay, [is |-> "resume", k |-> k, seq |-> resume[k].seq,
                                   try |-> resume[k].try])
        /\ UNCHANGED <<at, wire>>
  /\ UNCHANGED <<com, s1, s2, link, join, reply, moves, dep, exported, sock, cur, seen,
                 invalid, twice, skipped, toS1, toS2, out, sent, excused>>

(* What S1 passes on to S2, which takes it at once. *)
Relayed ==
  /\ s2 # "none" /\ relay # <<>> /\ relay' = Tail(relay)
  /\ LET m == Head(relay) IN
     CASE m.is = "event" ->
            Emit("S2", <<m.e>>) /\ UNCHANGED <<s2, link, at, resume>>
       [] m.is = "down" ->
            /\ link' = [link EXCEPT !["S2"] = IF @ \in {"P", "Q"} THEN "quiet" ELSE @]
            /\ UNCHANGED <<s2, out, wire, at, resume>>
       [] m.is = "resume" ->
            /\ TakeSocket("S2", m.k, m.seq) /\ Answer(m.k, "S2", m.try)
            /\ UNCHANGED <<s2, link, out>>
       [] m.is = "reattach" ->
            /\ IF at["S2"] = m.k THEN UNCHANGED <<at, wire>>
               ELSE IF at["S2"] # 0
               THEN /\ wire' = Put(wire, "S2", m.k, <<[is |-> "reconnect"]>>)
                    /\ UNCHANGED at
               ELSE /\ at' = [at EXCEPT !["S2"] = m.k]
                    /\ wire' = Put(wire, "S2", m.k,
                                   Frames(exported, Len(out)) \o <<[is |-> "reattached"]>>)
            /\ UNCHANGED <<s2, link, out, resume>>
       [] m.is = "done" ->        \* what did not follow is joined afresh
            /\ s2' = "live"
            /\ IF link["S2"] \in {"P", "Q"} /\ ~m.kept
               THEN link' = [link EXCEPT !["S2"] = "lossy"] /\ Emit("S2", <<"gone">>)
               ELSE UNCHANGED <<link, out, wire>>
            /\ UNCHANGED <<at, resume>>
  /\ UNCHANGED <<com, s1, join, reply, moves, dep, exported, sock, cur, seen, invalid, twice,
                 skipped, toS1, toS2, sent, excused>>
----------------------------------------------------------------------------
(* The client and its sockets.                                                *)
Rebinding(k) ==
  sock' = [sock EXCEPT ![k].on = "S2", ![k].pending = "rebinding", ![k].moved = FALSE]
SocketTakes(k, x) ==
  /\ sock[k].open /\ wire[x][k] # <<>>
  /\ LET m == Head(wire[x][k]) IN
     /\ wire' = IF m.is = "reconnect" THEN Shut(wire, k) ELSE [wire EXCEPT ![x][k] = Tail(@)]
     /\ resume' = IF m.is = "reconnect" THEN [resume EXCEPT ![k] = Forgotten(@)] ELSE resume
     /\ CASE m.is = "frame" ->
            /\ seen' = m.n /\ twice' = (twice \/ m.n <= seen)
            /\ skipped' = (skipped \/ m.n > seen + 1) /\ UNCHANGED sock
       [] m.is = "moved" ->
            /\ IF sock[k].on = "S1" /\ sock[k].pending = "idle" THEN Rebinding(k)
               ELSE IF HoldsMoved /\ sock[k].pending = "resuming"
               THEN sock' = [sock EXCEPT ![k].moved = TRUE] ELSE UNCHANGED sock
            /\ UNCHANGED <<seen, twice, skipped>>
       [] m.is = "reattached" ->
            /\ sock' = [sock EXCEPT ![k].pending = IF @ = "rebinding" THEN "idle" ELSE @]
            /\ UNCHANGED <<seen, twice, skipped>>
       [] m.is = "reconnect" ->
            /\ sock' = [sock EXCEPT ![k] = Free] /\ UNCHANGED <<seen, twice, skipped>>
  /\ UNCHANGED <<com, ses, cur, invalid, toS1, toS2, out, at, sent, excused>>
ResumeAnswered(k) ==
  /\ sock[k].open /\ sock[k].pending = "resuming" /\ resume[k].stage = "answered"
  /\ resume' = [resume EXCEPT ![k].stage = "no"]
  /\ IF sock[k].moved /\ resume[k].who = "S1" THEN Rebinding(k)
     ELSE sock' = [sock EXCEPT ![k].on = resume[k].who, ![k].pending = "idle"]
  /\ UNCHANGED <<com, ses, cur, seen, invalid, twice, skipped, toS1, toS2, out, at, wire,
                 sent, excused>>
(* The client is told that its session is gone, and has to load everything.   *)
Invalid(k) ==
  /\ sock[k].open /\ ~invalid
  /\ \/ sock[k].pending = "resuming" /\ resume[k].stage = "refused"
     \/ sock[k].on = "S1" /\ s1 = "gone" /\ wire["S1"][k] = <<>>
  /\ invalid' = TRUE
  /\ UNCHANGED <<com, ses, sock, cur, seen, resume, twice, skipped, toS1, toS2, out, at, wire,
                 sent, excused>>

Drop ==
  /\ cur + 1 \in Sockets /\ sock[cur].open /\ sock' = [sock EXCEPT ![cur] = Free]
  /\ wire' = Shut(wire, cur) /\ resume' = [resume EXCEPT ![cur] = Forgotten(@)]
  /\ UNCHANGED <<com, ses, cur, seen, invalid, twice, skipped, toS1, toS2, out, at, sent, excused>>
(* It connects to either node, whichever takes itself or the other for the    *)
(* session's owner.                                                           *)
Resumes(node) ==
  /\ ~sock[cur].open /\ cur + 1 \in Sockets /\ cur' = cur + 1
  /\ sock' = [sock EXCEPT ![cur + 1] = [Free EXCEPT !.open = TRUE, !.pending = "resuming"]]
  /\ resume' = [resume EXCEPT ![cur + 1] =
                 [stage |-> "look", node |-> node, who |-> None, seq |-> seen, try |-> 1]]
  /\ UNCHANGED <<com, ses, seen, invalid, twice, skipped, toS1, toS2, out, at, wire, sent,
                 excused>>
----------------------------------------------------------------------------
Step == \/ \E e \in Events : Dispatch(e)
        \/ Freeze \/ Moved \/ Replay \/ PGone
        \/ \E j \in join : Joins(j) \/ JoinsElsewhere(j)
        \/ \E m \in moves : Rebinds(m)
        \/ \E x \in {"P", "Q"} : EntryDown(x) \/ LeavingHears(x)
        \/ \E x \in S : Connects(x) \/ Joined(x) \/ SocketEnds(x)
                        \/ \E from \in {"P", "Q"} : Hears(x, from)
        \/ Export \/ Adopt \/ Depart \/ LeavingJoined \/ SocketMovedOn \/ Done \/ S1Gone
        \/ Relayed
        \/ \E k \in Sockets : Looks(k) \/ Vanished(k) \/ TakesResume(k) \/ ResumeAnswered(k)
                              \/ Invalid(k) \/ \E x \in S : SocketTakes(k, x)
        \/ \E node \in {"A", "B"} : Resumes(node)
Next == Step \/ Drop
Spec == Init /\ [][Next]_vars /\ WF_vars(Step)
----------------------------------------------------------------------------
Boxes(x) == IF x = "S1" THEN toS1 ELSE toS2
(* The client ran out of connections before it was told to reconnect: not an  *)
(* end that says anything.                                                    *)
OutOfSockets == ~sock[cur].open /\ cur + 1 \notin Sockets
Quiet == /\ sent = Events /\ p = "gone" /\ s1 = "gone" /\ s2 = "live" /\ relay = <<>>
         /\ join = {} /\ moves = {} /\ reply["S2"] = {} /\ link["S2"] \in {"P", "Q"}
         /\ toS2["P"] = <<>> /\ toS2["Q"] = <<>>
         /\ ~OutOfSockets => /\ sock[cur].open /\ sock[cur].pending = "idle"
                             /\ sock[cur].on # None /\ wire["S1"][cur] = <<>>
                             /\ wire["S2"][cur] = <<>>

Times(e) == Cardinality({i \in 1..Len(out) : out[i] = e})
(* The session is held throughout, so no RESUME is refused and no socket is   *)
(* told that its session is gone.                                             *)
NeverInvalid == ~invalid
(* Each frame once, in order. *)
NoFrameTwice == ~twice
NoFrameSkipped == ~skipped
(* The client is sent every event, unless it was told that the community was  *)
(* unavailable and loaded it again after the event.                           *)
NothingLost == Quiet => \A e \in Events : Times(e) >= 1 \/ e \in excused
NothingTwice == \A e \in Events : Times(e) <= 1
(* The community takes the live process for the session, and the live process *)
(* has the client's connection.                                               *)
Connected == Quiet => /\ link["S2"] = "Q" /\ entry["Q"] = "S2"
                      /\ ~OutOfSockets => /\ at["S2"] = cur /\ sock[cur].on = "S2"
                                          /\ seen = Len(out)
(* Nobody is told that a community is unavailable, which it is not. *)
NeverUnavailable == \A i \in 1..Len(out) : out[i] # "gone"
Settles == <>(Quiet \/ invalid \/ OutOfSockets)
(* Must FAIL: shows the checks above are not empty. *)
NeverQuiet == ~Quiet
=============================================================================
