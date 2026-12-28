---------------------------- MODULE ServerTrace ----------------------------
(* Does Shown.tla allow what the real server and the real web app did?     *)
(* ServerTraces.tla holds runs that were watched from outside: what was    *)
(* asked, what came back, what was delivered, and what the page showed.    *)
(* When the server stored a change, when it announced it and when it read  *)
(* a page is not in there. TLC looks for an order of those hidden steps    *)
(* that explains everything that was seen. If there is none, the model is  *)
(* wrong, or the server is.                                                *)
EXTENDS Shown, TLC, ServerTraces

VARIABLES t,         \* which trace
          next,      \* its first line that is not done yet
          looks,     \* what version v of the message looks like: its text, pinned, with an embed
          begun,     \* changes by others that have started and are not stored yet
          stored,    \* those that are: their number in the trace, and the version they made
          texts,     \* the text of each of the app's requests
          forwarded, \* the app's requests that have been let through to the server
          wired      \* how many of the live events have left the server

seenVars == <<t, next, looks, begun, stored, texts, forwarded, wired>>
Lines    == Traces[t]
Line     == Lines[next]

TraceInit ==
  /\ t \in 1..Len(Traces) /\ next = 1 /\ TLCSet(t, 0)
  /\ looks = <<>> /\ begun = {} /\ stored = {} /\ texts = [r \in Requests |-> 0] /\ forwarded = {} /\ wired = 0
  /\ Init

NothingSeen == [there |-> FALSE, text |-> 0, pinned |-> FALSE, embed |-> FALSE]
Look(c)     == IF c.there THEN looks[c.v] ELSE NothingSeen

\* What the message looks like after a change. The server drops the embeds of the old text.
\* A new text has its embed at once when the server still knows the link's preview.
Known(kind) == IF Links /\ kind \in {"send", "edit"} THEN BOOLEAN ELSE {FALSE}
LookAfter(kind, text, known) ==
  LET old == looks[Len(looks)] IN
  CASE kind = "send"   -> [there |-> TRUE, text |-> text, pinned |-> FALSE, embed |-> known]
    [] kind = "edit"   -> [old EXCEPT !.text = text, !.embed = known]
    [] kind = "pin"    -> [old EXCEPT !.pinned = ~@]
    [] kind = "embed"  -> [old EXCEPT !.embed = TRUE]
    [] kind = "delete" -> old

----------------------------------------------------------------------------
(* The hidden steps                                                        *)

HiddenChange == \E b \in begun :
  /\ ChangeByOthers(b.k)
  /\ \E known \in Known(b.k) : looks' = Append(looks, LookAfter(b.k, b.text, known))
  /\ begun' = begun \ {b} /\ stored' = stored \cup {[n |-> b.n, v |-> row'.v]}
  /\ UNCHANGED <<texts, forwarded, wired>>

HiddenEmbed ==
  /\ Links /\ looks /= <<>> /\ ~looks[Len(looks)].embed
  /\ ChangeByOthers("embed")
  /\ looks' = Append(looks, LookAfter("embed", 0, FALSE))
  /\ UNCHANGED <<begun, stored, texts, forwarded, wired>>

HiddenAnnounce == \E d \in due : (ReadAgain(d) \/ Announce(d)) /\ UNCHANGED <<looks, begun, stored, texts, forwarded, wired>>

HiddenServe == \E r \in forwarded :
  /\ Serve(r)
  /\ \E known \in Known(request[r].kind) :
       looks' = IF row' = row THEN looks ELSE Append(looks, LookAfter(request[r].kind, texts[r], known))
  /\ UNCHANGED <<begun, stored, texts, forwarded, wired>>

Hidden == (HiddenChange \/ HiddenEmbed \/ HiddenAnnounce \/ HiddenServe) /\ UNCHANGED <<t, next>>

----------------------------------------------------------------------------
(* The lines of the trace                                                  *)

Shows == opened' = Line.open /\ (opened' => Look(screen') = Line.seen)

Seen ==
  /\ next <= Len(Lines) /\ next' = next + 1 /\ UNCHANGED <<t, looks>>
  /\ CASE Line.o = "begin" ->
            /\ begun' = begun \cup {[n |-> Line.n, k |-> Line.k, text |-> Line.text]}
            /\ UNCHANGED <<vars, stored, texts, forwarded, wired>>
       [] Line.o = "end" ->                        \* answered: stored and announced, or refused
            /\ IF Line.ok
                 THEN /\ \E s \in stored : s.n = Line.n /\ \A d \in due : d.made /= s.v
                      /\ UNCHANGED begun
                 ELSE \E b \in begun : b.n = Line.n /\ begun' = begun \ {b}
            /\ UNCHANGED <<vars, stored, texts, forwarded, wired>>
       [] Line.o = "ask" ->
            /\ Ask(Line.k)
            /\ texts' = [r \in Requests |-> IF request'[r] /= request[r] THEN Line.text ELSE texts[r]]
            /\ UNCHANGED <<begun, stored, forwarded, wired>>
       [] Line.o = "forward" ->
            /\ forwarded' = forwarded \cup {Line.r}
            /\ UNCHANGED <<vars, begun, stored, texts, wired>>
       [] Line.o = "back" ->                       \* the server's answer to the app, still on its way
            /\ IF Line.ok
                 THEN request[Line.r].stage = "answered" /\ Look(request[Line.r].copy) = Line.copy
                 ELSE request[Line.r].stage = "done"
            /\ UNCHANGED <<vars, begun, stored, texts, forwarded, wired>>
       [] Line.o = "wire" ->                       \* a live event has left the server
            /\ wired < Len(live) /\ Look(live[wired + 1]) = Line.copy /\ wired' = wired + 1
            /\ UNCHANGED <<vars, begun, stored, texts, forwarded>>
       [] Line.o = "hear" ->
            /\ wired > 0 /\ wired' = wired - 1 /\ HearLive /\ Shows
            /\ UNCHANGED <<begun, stored, texts, forwarded>>
       [] Line.o = "answer" ->
            /\ IF request[Line.r].stage = "done" THEN UNCHANGED vars ELSE HearAnswer(Line.r)
            /\ Shows
            /\ UNCHANGED <<begun, stored, texts, forwarded, wired>>
       [] Line.o = "look" -> UNCHANGED <<vars, begun, stored, texts, forwarded, wired>> /\ Shows
       [] Line.o = "row" ->                        \* the end: what the server has
            /\ due = {} /\ live = <<>> /\ Look(row) = Line.copy
            /\ UNCHANGED <<vars, begun, stored, texts, forwarded, wired>>

Progress ==
  /\ IF next > TLCGet(t) THEN TLCSet(t, next) /\ PrintT(<<"reached", t, next, Len(Lines) + 1>>) ELSE TRUE
  /\ next = Len(Lines) + 1 /\ ~SettledRight => PrintT(<<"wrong", t, next - 1>>)

TraceSpec == TraceInit /\ [][Hidden \/ Seen]_<<vars, seenVars>>
=============================================================================
