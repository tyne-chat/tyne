------------------------------- MODULE Lists -------------------------------
(***************************************************************************)
(* The message of Shown.tla, and one more place that shows it: a list with *)
(* requests of its own, such as the pins of a channel or my mentions. The  *)
(* list asks for the message once more, over HTTP, so its answer is a      *)
(* picture of the past like any other. On the phone the answer also goes   *)
(* into the database that the chat reads.                                  *)
(*                                                                         *)
(* The question is that of Shown.tla: once everything has arrived, does    *)
(* the list show what the server has, and is the database right?           *)
(*                                                                         *)
(* My own sends and edits are left out here: Shown.tla has them, and a     *)
(* list learns of them as it learns of everybody else's.                   *)
(*                                                                         *)
(* A "pin" pins the message or unpins it. The server tells of it twice:    *)
(* that the channel's pins have changed, and then that the message has.    *)
(* The web empties its list at the first and asks again. The phone does    *)
(* not hear it: its open list follows neither pins nor unpins              *)
(* (tyne-chat/tyne#1483), only the messages that it has.                   *)
(***************************************************************************)
EXTENDS Shown

CONSTANTS
  ListKind,     \* "pins", which takes no message that is sent while it is open, or "mentions", which does
  ListSlips     \* what an app does wrong, none in the rule:
                \*   "as answered"  the answer is shown as it came, without the news that came meanwhile
                \*   "stored"       the phone also stores it like that, whatever happened since it was asked for
                \*   "before"       a further page puts back the list as it was when that page was asked for
                \*   "stays"        a new session does not ask again: for an open list (the phone), or if an answer from
                \*                  before is still on its way
                \*   "tap"          the phone stores the list's copy when somebody jumps to the message
                \*   "since"        an answer without a mention takes it out, unless the gateway told of it after the question
                \*   "unheard"      the phone does not remember the copy that a list told it of, so an older event counts as news
                \*   "on top"       a change to a pinned message that is not on the list puts it there
                \*   "old unpins"   a change from before the message was pinned, announced after it, takes the message off the list

\* open: somebody looks at it.  loaded: an answer has come since it was last empty.  shown: its copy.  stage: of its request, "free", "asked" or "answered".  more: the request is
\* for a further page.  copy: the answer.  was: the list when it was asked for.  news: the live events since.  away: a new
\* session has begun since.  told: the gateway has said in this session that the message was sent.  filed: the server has put the
\* message on the list it reads. For my mentions a worker does that, some time after it was sent, maybe after it was announced.
\* beyond: what is further down than the list is loaded, "nothing", "others" or "it", the message.  next: the same, in the answer.
\* pinned: the server's; the changes after which the message was pinned.
\* late: on the phone, the requests that do not count any more. What their answers bring, the app still hears of.
VARIABLE list

NoList == [open |-> FALSE, loaded |-> FALSE, shown |-> Nothing, stage |-> "free", more |-> FALSE, copy |-> Nothing, was |-> Nothing,
           news |-> <<>>, away |-> FALSE, told |-> FALSE, filed |-> ListKind = "pins", beyond |-> "nothing",
           next |-> "nothing", pinned |-> {}, late |-> {}]
Chat   == <<row, due, live, online, breaks, request, screen, opened, gone>>
Slip(s) == s \in ListSlips

\* The phone's mentions are a list of ids, and show the database's copies. Every other list has copies of its own.
OwnCopies == App = "web" \/ ListKind = "pins"
Listed    == [v |-> 1, text |-> 1, there |-> TRUE]
In(c)     == IF ~c.there THEN Nothing ELSE IF OwnCopies THEN c ELSE Listed
ListShows == IF OwnCopies THEN list.shown ELSE IF list.shown.there THEN store ELSE Nothing

TakesNew  == ListKind = "mentions"
Follows   == App = "web" /\ ListKind = "pins"
Pinned(c) == c.there /\ c.v \in list.pinned

\* The message is on the list that the server reads.
OnServer == row.there /\ list.filed /\ (ListKind = "pins" => Pinned(row))

ListInit == Init /\ list = NoList

----------------------------------------------------------------------------
(* The list asks                                                           *)

AskedAnew(l) == [l EXCEPT !.stage = "asked", !.more = FALSE, !.copy = Nothing, !.was = Nothing, !.news = <<>>, !.away = FALSE,
                          !.next = "nothing"]
Settled(l)   == [AskedAnew(l) EXCEPT !.stage = "free"]
Emptied(l)   == [l EXCEPT !.loaded = FALSE, !.shown = Nothing, !.beyond = "nothing"]
\* The request does not count any more. An answer without the message changes nothing. The web does not look at it at all.
\* A set has nothing twice, so the second of two that are alike is marked as a twin.
WithLate(late, q) == late \cup {IF q \in late THEN [q EXCEPT !.twin = TRUE] ELSE q}
Overtaken(l) == IF App = "web" \/ l.stage = "free" \/ (l.stage = "answered" /\ ~l.copy.there) THEN l
                ELSE [l EXCEPT !.late = WithLate(@, [stage |-> l.stage, copy |-> l.copy, away |-> l.away, twin |-> FALSE])]

\* The web keeps its lists when nobody looks at them, and so does the phone its mentions. A request outlives the list. My
\* mentions are asked for again when somebody comes back before the answer, and the phone's pins too.
\* To keep the number of situations small, only one request at a time is overtaken by another like that.
OpenList ==
  /\ online /\ ~list.open /\ list.late = {}
  /\ LET l == [list EXCEPT !.open = TRUE] IN
     list' = IF list.loaded \/ (Follows /\ list.stage /= "free") THEN l ELSE AskedAnew(Overtaken(l))
  /\ UNCHANGED vars

CloseList ==
  /\ list.open /\ (App = "web" \/ ListKind = "pins")
  /\ list' = [(IF App = "web" THEN list ELSE Emptied(list)) EXCEPT !.open = FALSE]
  /\ UNCHANGED vars

\* Somebody pulls the phone's mentions down, or comes back to them before the first answer.
AskAgain ==
  /\ online /\ list.open /\ App = "phone" /\ TakesNew /\ list.late = {}
  /\ list' = AskedAnew(Overtaken(list))
  /\ UNCHANGED vars

AskMore ==
  /\ online /\ list.open /\ list.stage = "free" /\ list.beyond /= "nothing"
  /\ list' = [AskedAnew(list) EXCEPT !.more = TRUE, !.was = IF Slip("before") THEN list.shown ELSE @]
  /\ UNCHANGED vars

\* The list begins with what came last, so the message can be on it, or further down. A further page has what is further down.
\* A mention that is still to be announced is not older than a whole page of others.
Old == (\A d \in due : d.made /= 1) /\ (\A i \in 1..Len(live) : live[i].v /= 1)

ServeList(next) ==
  /\ list.stage = "asked"
  /\ next = "it" => ~list.more /\ OnServer /\ (TakesNew => Old)
  /\ list.more => next = "nothing"
  /\ list' = [list EXCEPT !.stage = "answered", !.next = next,
                          !.copy = IF OnServer /\ next /= "it" /\ (list.more => list.beyond = "it") THEN row ELSE Nothing]
  /\ UNCHANGED vars

ServeLate(q) ==
  /\ q.stage = "asked"
  /\ list' = [list EXCEPT !.late = IF OnServer THEN WithLate(@ \ {q}, [q EXCEPT !.stage = "answered", !.copy = row, !.twin = FALSE])
                               ELSE @ \ {q}]
  /\ UNCHANGED vars

File ==
  /\ row.v > 0 /\ ~list.filed
  /\ list' = [list EXCEPT !.filed = TRUE]
  /\ UNCHANGED vars

----------------------------------------------------------------------------
(* The server pins, unpins and announces                                   *)

ListChange(kind) ==
  /\ ChangeByOthers(kind)
  /\ list' = [list EXCEPT !.pinned = IF ListKind = "pins" /\ Pinned(row) /= (kind = "pin") THEN @ \cup {row.v + 1} ELSE @]

\* The event that says that the channel's pins have changed. Only the web listens, so only its events have it.
PinsNews    == [v |-> 0, text |-> 1, there |-> FALSE]
Tells       == live /= <<>> /\ Head(live) = PinsNews
IsPin(d)    == d.copy.there /\ (d.made \in list.pinned) /= (d.made - 1 \in list.pinned)
LostAPin(d) == ~d.copy.there /\ d.made - 1 \in list.pinned

\* `read` says that a pin or unpin has been told of like that.
AnnouncePins(d) ==
  /\ Follows /\ IsPin(d) /\ ~d.read
  /\ due' = (due \ {d}) \cup {[d EXCEPT !.read = TRUE]}
  /\ live' = IF online THEN Append(live, PinsNews) ELSE live
  /\ UNCHANGED <<row, online, breaks, request, screen, store, latest, opened, gone, list>>

\* A deleted pin is followed by the same news, unless many messages were deleted at once.
AnnounceLost(d) ==
  /\ Follows /\ LostAPin(d)
  /\ due' = due \ {d} /\ live' = IF online THEN live \o <<d.copy, PinsNews>> ELSE live
  /\ UNCHANGED <<row, online, breaks, request, screen, store, latest, opened, gone, list>>

ListAnnounce(d) == Announce(d) /\ (Follows /\ IsPin(d) => d.read) /\ UNCHANGED list

----------------------------------------------------------------------------
(* The list hears                                                          *)

Has1(events, P(_)) == \E i \in 1..Len(events) : P(events[i])
RECURSIVE Newest(_, _)
Newest(c, events) == IF events = <<>> THEN c ELSE Newest(Newer(c, Head(events)), Tail(events))

\* The answer, in the newest copy that the app has heard of. One that is gone is not in it. A mention that the gateway has told
\* of stays, as the list has it: the server can have read its list too early, also when it was asked only after that.
Caught(q) ==
  LET c == Newest(IF App = "phone" THEN Newer(q.copy, latest.copy) ELSE q.copy, q.news) IN
  IF Gone \/ Has1(q.news, LAMBDA n : ~n.there) THEN Nothing
  ELSE IF q.copy.there THEN c
  ELSE IF TakesNew /\ q.next /= "it" /\ (IF Slip("since") THEN Has1(q.news, LAMBDA n : n.v = 1) ELSE q.told) THEN q.shown
  ELSE Nothing

\* What the phone stores of the answer to `q`, and remembers of it.
Stored(q) ==
  IF ~q.copy.there THEN store
  ELSE IF Slip("stored") THEN Put(q.copy)
  ELSE IF q.away THEN store ELSE Put(Newer(q.copy, latest.copy))
Learned(q) == IF Slip("stored") \/ Slip("unheard") THEN latest ELSE LatestBy(q.copy, FALSE)

HearList ==
  /\ list.stage = "answered"
  /\ LET new == In(IF Slip("as answered") THEN list.copy ELSE Caught(list))
         old == IF Slip("before") THEN list.was ELSE list.shown
     IN list' = IF ~list.open /\ App = "phone" THEN Settled(Emptied(list))
                ELSE [Settled(list) EXCEPT !.loaded = TRUE, !.beyond = list.next,
                                           !.shown = IF list.more /\ old.there THEN old ELSE new]
  /\ store' = Stored(list) /\ latest' = Learned(list)
  /\ UNCHANGED Chat

HearLate(q) ==
  /\ q.stage = "answered"
  /\ list' = [list EXCEPT !.late = @ \ {q}]
  /\ store' = Stored(q) /\ latest' = Learned(q)
  /\ UNCHANGED Chat

\* A live event reaches the list as well as the chat. A new mention goes on it also when nobody has looked at it yet. Nothing puts
\* a pin on it but an answer: the news that the pins have changed comes first, and the list asks again. The web compares the
\* event with the copy on the list, and the phone with the newest copy it has heard of.
Shows(shown, c) ==
  CASE ~c.there -> Nothing
    [] shown.there /\ ~OwnCopies -> shown
    [] shown.there /\ App = "phone" -> IF latest.copy.v > c.v THEN shown ELSE c
    [] shown.there /\ Follows /\ ~Pinned(c) -> IF shown.v > c.v /\ ~Slip("old unpins") THEN shown ELSE Nothing
    [] shown.there -> Newer(shown, c)
    [] TakesNew /\ c.v = 1 /\ ~Gone -> In(c)
    [] Slip("on top") /\ Follows /\ Pinned(c) -> c
    [] OTHER -> shown

ListHears(c) ==
  [list EXCEPT !.news = IF list.stage = "free" THEN @ ELSE Append(@, c),
               !.told = @ \/ (TakesNew /\ c.there /\ c.v = 1),
               !.shown = Shows(@, c)]

\* The channel's pins have changed. An answer that is on its way does not count any more.
HearPins ==
  /\ Tells /\ live' = Tail(live)
  /\ list' = IF list.open THEN AskedAnew(Emptied(list)) ELSE Settled(Emptied(list))
  /\ UNCHANGED <<row, due, online, breaks, request, screen, store, latest, opened, gone>>

\* A new session. The web empties its lists and asks again. The phone shows what it has until the answer comes. An answer from
\* before does not count, and my mentions are asked for again also when nobody looks at them any more.
Renewed ==
  LET Away(l) == [l EXCEPT !.away = TRUE, !.late = {[q EXCEPT !.away = TRUE] : q \in @}]
      kept == Away([IF App = "web" THEN Emptied(list) ELSE list EXCEPT !.told = FALSE])
      out  == list.stage /= "free"
  IN
  IF Slip("stays") /\ out THEN kept
  ELSE IF Slip("stays") /\ App = "phone" /\ ListKind = "pins" THEN [list EXCEPT !.late = kept.late]
  ELSE IF list.open \/ (TakesNew /\ out /\ ~list.more) THEN AskedAnew(Overtaken(kept))
  ELSE Settled(Overtaken(kept))

\* Somebody taps the message in the list, to see it in its channel.
Tap ==
  /\ App = "phone" /\ OwnCopies /\ Slip("tap") /\ list.open /\ list.shown.there
  /\ store' = Put(list.shown)
  /\ UNCHANGED <<Chat, latest, list>>

----------------------------------------------------------------------------
ListNext ==
  \/ ~Tells /\ HearLive /\ list' = ListHears(Head(live))
  \/ HearPins
  \/ \E kind \in Happens \cap Kinds : ListChange(kind)
  \/ \E d \in due : AnnouncePins(d) \/ AnnounceLost(d) \/ ListAnnounce(d)
  \* By the time the phone is back, the server has filed what was sent meanwhile. If not, nobody could tell the app of it.
  \/ (row.v = 0 \/ list.filed) /\ Reconnect /\ list' = Renewed
  \/ /\ \/ ServerReadsAgain
        \/ Ask("page") \/ (\E r \in Requests : Serve(r)) \/ (\E r \in Requests : HearAnswer(r))
        \/ Break
     /\ UNCHANGED list
  \/ OpenList \/ CloseList \/ AskAgain \/ AskMore \/ File \/ (\E next \in {"nothing", "others", "it"} : ServeList(next)) \/ HearList \/ Tap
  \/ \E q \in list.late : ServeLate(q) \/ HearLate(q)

ListSpec == ListInit /\ [][ListNext]_<<vars, list>>

----------------------------------------------------------------------------
(* What should hold, besides what Shown.tla asks                           *)

\* Safety: once nothing is on its way any more, a list has the message if the server's has it, as the server has it, unless it is
\* further down than the list is loaded. The phone's open list of pins may miss one that was pinned since, or have one that was
\* unpinned (tyne-chat/tyne#1483).
ListRight ==
  (list.loaded /\ list.stage = "free" /\ due = {} /\ live = <<>> /\ online) =>
    IF ListShows.there THEN ListShows = Now /\ list.beyond /= "it" /\ (Follows => Pinned(row))
    ELSE list.beyond = "it" \/ ~OnServer \/ (App = "phone" /\ ~TakesNew)

\* Safety: nobody looks at an empty list that waits for nothing.
ListLoads == list.open => list.loaded \/ list.stage /= "free"

\* Must fail. Shows that the checks get as far as they should: a list that was loaded twice, over a lost connection, with the
\* message changed as often as it can be.
ListNotReached == ~(/\ list.open /\ list.stage = "free" /\ ListShows.there /\ opened /\ Quiet
                    /\ row.there /\ row.v = Changes /\ breaks = Breaks)

ListTypeOK == /\ TypeOK /\ list.shown \in Copy \cup {Nothing} /\ list.stage \in {"free", "asked", "answered"}
              /\ list.beyond \in {"nothing", "others", "it"} /\ list.pinned \subseteq 1..Changes
=============================================================================
