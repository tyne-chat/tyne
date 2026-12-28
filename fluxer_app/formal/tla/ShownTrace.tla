----------------------------- MODULE ShownTrace -----------------------------
(* Does Shown.tla allow what an app really did?  Traces.tla holds runs     *)
(* that the apps' own tests wrote down (../README.md).  Every line is one  *)
(* step of the model, with what the app showed after it: nothing is left   *)
(* to guess, so there is at most one way through a trace.                  *)
EXTENDS Shown, TLC, Traces

VARIABLES t,       \* which trace
          next,    \* its first line that is not done yet
          bare     \* the message came back with the late answer to its send

Lines == Traces[t]

\* What is seen. With my own edits "on top", that is my newest unanswered edit over the server's copy, which is `screen`.
\* One that I made before an edit that has been answered is not on top of that answer.
OnTop == {r \in Out : /\ request[r].kind = "edit"
                      /\ \A s \in Requests : s > r /\ request[s].kind = "edit" /\ request[s].stage = "done" => ~request[s].copy.there}
Seen ==
  IF App = "phone" /\ OwnEdits = "on top" /\ screen.there /\ OnTop /= {}
    THEN [screen EXCEPT !.text = Mine(CHOOSE r \in OnTop : \A s \in OnTop : s <= r)] ELSE screen

\* KNOWN GAP (tyne-chat/tyne#1413): a message that a page has taken away can come back with the late answer to its send, and
\* then my unanswered edits may be missing on top of it.
CameBack(l) == l.o = "answer" /\ request[l.r].kind = "send" /\ ~screen.there

TraceInit == t \in 1..Len(Traces) /\ next = 1 /\ bare = FALSE /\ TLCSet(t, 0) /\ Init

Step(l) ==
  CASE l.o = "change"    -> ChangeByOthers(l.k)
    [] l.o = "announce"  -> \E d \in due : d.made = l.v /\ Announce(d)
    [] l.o = "reread"    -> \E d \in due : d.made = l.v /\ ReadAgain(d)
    [] l.o = "ask"       -> Ask(l.k)
    [] l.o = "serve"     -> Serve(l.r) /\ request'[l.r].stage /= "done"
    [] l.o = "refuse"    -> Serve(l.r) /\ request'[l.r].stage = "done"
    [] l.o = "hear"      -> HearLive
    [] l.o = "answer"    -> HearAnswer(l.r)
    [] l.o = "break"     -> Break
    [] l.o = "reconnect" -> Reconnect

TraceNext ==
  /\ next <= Len(Lines)
  /\ Step(Lines[next])
  /\ opened' = Lines[next].open
  /\ bare' = (screen'.there /\ (bare \/ CameBack(Lines[next])))
  /\ opened' => Seen' = Lines[next].seen \/ (App = "phone" /\ bare' /\ screen' = Lines[next].seen)
  /\ next' = next + 1 /\ UNCHANGED t

\* Prints how far each trace gets, and where the app came to rest with something wrong on its screen.
Progress ==
  /\ IF next > TLCGet(t) THEN TLCSet(t, next) /\ PrintT(<<"reached", t, next, Len(Lines) + 1>>) ELSE TRUE
  /\ IF SettledRight THEN TRUE ELSE PrintT(<<"wrong", t, next - 1>>)

TraceSpec == TraceInit /\ [][TraceNext]_<<vars, t, next, bare>>
=============================================================================
