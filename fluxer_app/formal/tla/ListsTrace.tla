----------------------------- MODULE ListsTrace -----------------------------
(* Does Lists.tla allow what an app really did?  Traces.tla holds runs     *)
(* that the apps' own tests wrote down (../README.md), as for              *)
(* ShownTrace.tla: every line is one step of the model, with what the list *)
(* had after it, and nothing is left to guess.                             *)
EXTENDS Lists, TLC, Traces

VARIABLES t,       \* which trace
          next     \* its first line that is not done yet

Lines == Traces[t]

TraceInit == t \in 1..Len(Traces) /\ next = 1 /\ TLCSet(t, 0) /\ ListInit

Step(l) ==
  CASE l.o = "change"    -> ListChange(l.k)
    [] l.o = "reread"    -> \E d \in due : d.made = l.v /\ ReadAgain(d) /\ UNCHANGED list
    [] l.o = "announce"  -> \E d \in due : d.made = l.v /\ ListAnnounce(d)
    [] l.o = "pins"      -> \E d \in due : d.made = l.v /\ (AnnouncePins(d) \/ AnnounceLost(d))
    [] l.o = "file"      -> File
    [] l.o = "hear"      -> IF Tells THEN HearPins ELSE HearLive /\ list' = ListHears(Head(live))
    [] l.o = "open"      -> OpenList
    [] l.o = "close"     -> CloseList
    [] l.o = "again"     -> AskAgain
    [] l.o = "more"      -> AskMore
    [] l.o = "serve"     -> ServeList(l.next)
    [] l.o = "answer"    -> HearList
    \* The answer to a request that does not count any more, with the message after `v` changes, or 0 without it. The web's says
    \* nothing of that.
    [] l.o = "late"      -> IF App = "web" \/ l.v = 0 THEN UNCHANGED <<vars, list>>
                            ELSE \E q \in list.late : q.copy.v = l.v /\ HearLate(q)
    [] l.o = "serve late" -> \E q \in list.late : ServeLate(q)
    [] l.o = "break"     -> Break /\ UNCHANGED list
    [] l.o = "reconnect" -> (row.v = 0 \/ list.filed) /\ Reconnect /\ list' = Renewed

TraceNext ==
  /\ next <= Len(Lines)
  /\ Step(Lines[next])
  /\ list'.open = Lines[next].open /\ list'.loaded = Lines[next].loaded
  /\ ListShows' = Lines[next].seen
  /\ "stored" \in DOMAIN Lines[next] => store' = Lines[next].stored
  /\ next' = next + 1 /\ UNCHANGED t

\* Prints how far each trace gets, and where the app came to rest with something wrong in its list.
Progress ==
  /\ IF next > TLCGet(t) THEN TLCSet(t, next) /\ PrintT(<<"reached", t, next, Len(Lines) + 1>>) ELSE TRUE
  /\ IF ListRight THEN TRUE ELSE PrintT(<<"wrong", t, next - 1>>)

TraceSpec == TraceInit /\ [][TraceNext]_<<vars, list, t, next>>
=============================================================================
