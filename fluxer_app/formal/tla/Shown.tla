------------------------------- MODULE Shown -------------------------------
(***************************************************************************)
(* One message, and what one open app shows of it.                         *)
(*                                                                         *)
(* The server changes the message. The app hears of it in three ways:      *)
(*   - live events, over the gateway, in the order they were announced;    *)
(*   - the answer to its own request (a send, an edit), over HTTP;         *)
(*   - a page of the channel, over HTTP.                                   *)
(* Answers and pages are pictures of the past: true when the server made   *)
(* them, and possibly old when they arrive.                                *)
(*                                                                         *)
(* The question: once everything has arrived, does the app show what the   *)
(* server has?                                                             *)
(*                                                                         *)
(* Messages do not influence each other here, so one is enough. What it    *)
(* says is not modelled: every change gives it a new number, `v`.          *)
(*                                                                         *)
(* The apps' rules are switches, so that a fix can be taken out again. The *)
(* apps as they are: "newer" events, "version" for answers and pages, and  *)
(* "on top" for the phone's own edits.                                     *)
(***************************************************************************)
EXTENDS Naturals, Sequences, FiniteSets

CONSTANTS
  App,          \* "web" or "phone"
  Changes,      \* how often the message changes, its sending included
  Requests,     \* the app's requests, as numbers: 1..3
  Breaks,       \* how often the connection breaks so long that events are lost
  Happens,      \* the kinds of change that others make, and "refusal"; the app itself can send and edit
  EventRule,    \* what the app does with a live event: "last" (the last one counts) or "newer"
  AnswerRule,   \* what it does with an answer: "always", "same edit" or "version"
  PageRule,     \* what it does with a page: "replace", "replay" or "version"
  OwnEdits,     \* the phone's own unanswered edits: "mixed in" with the server's copy, or "on top" of it
  LateSend,     \* what the phone does with the answer to a send from before a new session: "asks" the server whether it still
                \* has the message, or "shown"
  Adds          \* what may put a message into the phone's database that is not there, besides a page, the answer to a send, and
                \* the event that says it was sent: "edit", the answer to an edit, and "update", an event that says it changed

VARIABLES
  row,          \* the message in the server's database
  due,          \* changes that are stored but not announced yet
  live,         \* live events on their way to the app, first in, first out
  online,       \* the app has a gateway connection
  breaks,       \* how often it broke so far
  request,      \* the app's requests
  screen,       \* what the app shows of the message
  store,        \* the copy in the phone's database; the web has none
  latest,        \* the newest copy that the phone has heard of in this session, and whether it heard that the message was sent
  opened,       \* the channel is open: a page has arrived
  gone          \* whether the app has heard that the message was deleted: "no", "yes", or "forgotten" with a new session

vars == <<row, due, live, online, breaks, request, screen, store, latest, opened, gone>>

----------------------------------------------------------------------------
(* A copy of the message.  v: how many changes it has seen.  text: the     *)
(* change that last touched its text, which is what `edited_timestamp`     *)
(* tells the app.  An embed or a pin raises v and leaves text alone.       *)

Copy    == [v: 1..Changes, text: 1..Changes, there: BOOLEAN]
Nothing == [v |-> 0, text |-> 0, there |-> FALSE]   \* no such message
Unheard == [copy |-> Nothing, sent |-> FALSE]

Kinds   == {"send", "edit", "embed", "pin", "delete"}
\* What the app asks: "page", "send", "edit". On the phone also "look": it asks for the one message as it is now, before it
\* believes the answer to a send, which ends as this request.
\* news: the live events that came while the request was out.
\* away: the app started a new session meanwhile.
\* The phone only.  was: the text that my edit replaced.  edits: my edits that were answered while the page was out.
\* again: the connection was lost meanwhile, so another page is asked for after this one.
\* had: the database had the message when the page was asked for.
Idle    == [kind |-> "none", stage |-> "free", copy |-> Nothing, news |-> <<>>, was |-> 0,
            edits |-> {}, again |-> FALSE, had |-> FALSE, away |-> FALSE]

\* A request that is done. The rest of it is not needed any more: without this, TLC looks at many times more situations.
Closed(q) == [Idle EXCEPT !.kind = q.kind, !.stage = "done", !.copy = q.copy]

\* Requests that are still out.
Out     == {r \in Requests : request[r].stage \in {"asked", "stored", "answered"}}
PageOut == \E r \in Out : request[r].kind = "page"

\* The phone shows my edit at once, before the server has it. This is the text of my edit `r` until then.
Mine(r) == Changes + r

Init ==
  /\ row = Nothing /\ due = {} /\ live = <<>>
  /\ online = TRUE /\ breaks = 0
  /\ request = [r \in Requests |-> Idle]
  /\ screen = Nothing /\ store = Nothing /\ latest = Unheard /\ opened = FALSE /\ gone = "no"

----------------------------------------------------------------------------
(* What the phone does differently                                         *)
(*   - It shows my edit at once, "on top" of the server's copy. `screen`  *)
(*     is that copy: what is on top goes with the answer. Upstream writes  *)
(*     my edit into the message ("mixed in"), lays it over every page      *)
(*     until it is answered, and takes it back when it is refused.         *)
(*   - It holds live events back while a page is out.                      *)
(*   - It has a database, and prefers that copy to an answer's. Versions   *)
(*     are not in it: the phone remembers the newest copy that it heard    *)
(*     of, and a new session forgets that, and what was deleted.           *)
(*   - After a lost connection it keeps what it shows, and lets a page     *)
(*     that is still out arrive before it asks for another.                *)

Mixed == App = "phone" /\ OwnEdits = "mixed in"

\* My edits that a page `p` gets on top: those without an answer when it was asked. The last one counts.
Over(p) == {r \in Out : request[r].kind = "edit"} \cup request[p].edits
LayMine(c, p) ==
  IF ~Mixed \/ ~c.there \/ Over(p) = {} THEN c
  ELSE [c EXCEPT !.text = Mine(CHOOSE r \in Over(p) : \A s \in Over(p) : s <= r)]

\* A later edit of mine is on its way, or a page is that it must be laid over.
MineAfter(r) ==
  \E s \in Requests : /\ s > r
                      /\ \/ s \in Out /\ request[s].kind = "edit"
                         \/ \E p \in Out : s \in request[p].edits

\* When my edit is refused, the text from before it comes back.
Refused(r) ==
  IF Mixed /\ screen.there /\ screen.text = Mine(r) /\ ~MineAfter(r)
    THEN [screen EXCEPT !.text = request[r].was] ELSE screen

Newer(a, b) == IF b.v > a.v THEN b ELSE a
Gone        == gone = "yes"

\* What the phone knows once it has heard of `c`: by an event, or by an answer or a page.
LatestBy(c, event) ==
  IF App = "web" \/ ~c.there THEN latest ELSE [copy |-> Newer(latest.copy, c), sent |-> latest.sent \/ (event /\ c.v = 1)]

\* The database after a copy was written to it. It keeps a newer text, and takes no message that is gone.
Put(c) == IF App = "web" \/ Gone \/ (store.there /\ store.text > c.text) THEN store ELSE c

----------------------------------------------------------------------------
(* The server                                                              *)

After(kind) ==
  [v     |-> row.v + 1,
   text  |-> IF kind \in {"send", "edit"} THEN row.v + 1 ELSE row.text,
   there |-> kind /= "delete"]

Possible(kind) ==
  /\ row.v < Changes
  \* Nobody knows of the message before it is announced.
  \* (Somebody who loads a page just then does. That is left out.)
  /\ IF kind = "send" THEN row = Nothing ELSE row.there /\ \A d \in due : d.made /= 1
  \* The worker that adds the embed gets its job once the text is announced.
  /\ kind = "embed" => \A d \in due : d.made /= row.text

\* `r` is the app's request that made the change, or 0 when somebody else did.
Store(kind, r) ==
  /\ Possible(kind)
  /\ row' = After(kind)
  /\ IF kind = "embed"                              \* the embed is announced while the message is still locked
       THEN /\ live' = IF online THEN Append(live, After(kind)) ELSE live
            /\ UNCHANGED due
       ELSE /\ due' = due \cup {[made |-> row.v + 1, copy |-> After(kind), read |-> FALSE, by |-> r]}
            /\ UNCHANGED live

ChangeByOthers(kind) ==
  /\ Store(kind, 0)
  /\ kind = "send" => \A r \in Out : request[r].kind /= "send"      \* there is one message: mine or theirs
  /\ UNCHANGED <<online, breaks, request, screen, store, latest, opened, gone>>

\* Everything else is announced later, when others may have changed the message again. A pin or a delete announces the copy
\* it made. A send or an edit handles the mentions first, then reads the message again, and announces that copy a little later.
MustRead(d) == d.copy.there /\ d.made = d.copy.text

ReadAgain(d) ==
  /\ MustRead(d) /\ ~d.read
  /\ LET c == IF row.there THEN row ELSE d.copy IN
     /\ due' = (due \ {d}) \cup {[d EXCEPT !.copy = c, !.read = TRUE]}
     \* The request is answered with the same copy.
     /\ request' = IF d.by = 0 THEN request ELSE [request EXCEPT ![d.by].copy = c]
  /\ UNCHANGED <<row, live, online, breaks, screen, store, latest, opened, gone>>

Announce(d) ==
  /\ d.read \/ ~MustRead(d)
  /\ due' = due \ {d}
  /\ live' = IF online THEN Append(live, d.copy) ELSE live
  \* The request is answered after its announcement.
  /\ request' = IF d.by = 0 THEN request
                ELSE [request EXCEPT ![d.by].stage = "answered"]
  /\ UNCHANGED <<row, online, breaks, screen, store, latest, opened, gone>>

Serve(r) ==
  /\ request[r].stage = "asked"
  /\ \/ /\ request[r].kind \in {"page", "look"}
        /\ request' = [request EXCEPT ![r].stage = "answered", ![r].copy = row]
        /\ UNCHANGED <<row, due, live, screen>>
     \/ /\ request[r].kind \in {"send", "edit"}
        /\ Store(request[r].kind, r)
        /\ request' = [request EXCEPT ![r].copy = After(request[r].kind), ![r].stage = "stored"]
        /\ UNCHANGED screen
     \/ \* An edit can be refused: the message is gone, or there were too many requests.
        /\ request[r].kind = "edit" /\ "refusal" \in Happens
        /\ request' = [request EXCEPT ![r] = Closed(@)]
        /\ screen' = Refused(r)
        /\ UNCHANGED <<row, due, live>>
  /\ UNCHANGED <<online, breaks, store, latest, opened, gone>>

----------------------------------------------------------------------------
(* The app asks                                                            *)

Fresh(kind, stored) == [Idle EXCEPT !.kind = kind, !.stage = "asked", !.had = kind = "page" /\ App = "phone" /\ stored.there]
Asked(r, kind)      == [request EXCEPT ![r] = Fresh(kind, store)]

\* Requests are taken in order, as it does not matter which one is which.
\* One stays free for each break to come, as the app asks for a page after it.
Free  == {r \in Requests : request[r].stage = "free"}
Spare == Cardinality(Free) > Breaks - breaks + (IF online THEN 0 ELSE 1) + Cardinality({r \in Out : request[r].again})
Next1 == {r \in Requests : /\ request[r].stage = "free"
                           /\ \A s \in Requests : s < r => request[s].stage /= "free"}

Ask(kind) ==
  /\ Spare
  /\ CASE kind = "page" -> online /\ ~PageOut
       [] kind = "send" -> opened /\ row.v = 0 /\ \A s \in Out : request[s].kind /= "send"
       [] kind = "edit" -> screen.there /\ row.v < Changes
  /\ \E r \in Next1 :
       IF Mixed /\ kind = "edit"
         THEN /\ request' = [Asked(r, kind) EXCEPT ![r].was = screen.text]
              /\ screen' = [screen EXCEPT !.text = Mine(r)]
         ELSE request' = Asked(r, kind) /\ UNCHANGED screen
  /\ UNCHANGED <<row, due, live, online, breaks, store, latest, opened, gone>>

----------------------------------------------------------------------------
(* The app hears                                                           *)

\* What the screen shows after a live event. An event always carries the whole message.
AfterEvent(shown, c) ==
  IF ~c.there THEN Nothing                          \* MESSAGE_DELETE
  ELSE IF c.v = 1 /\ shown.there /\ App = "phone" THEN shown      \* MESSAGE_CREATE of a message that is shown
  ELSE IF c.v > 1 /\ ~shown.there THEN shown        \* MESSAGE_UPDATE of a message that is not shown
  ELSE IF EventRule = "last" THEN c                 \* before #1404
  ELSE Newer(IF App = "phone" /\ ~shown.there THEN latest.copy ELSE shown, c)

RECURSIVE Replay(_, _)
Replay(shown, events) ==
  IF events = <<>> THEN shown ELSE Replay(AfterEvent(shown, Head(events)), Tail(events))

\* The database after a live event.
StoredEvent(c) ==
  CASE ~c.there -> Nothing
    [] c.there /\ c.v = 1 -> Put(Newer(c, latest.copy))
    [] c.there /\ c.v > 1 ->
         IF (EventRule = "newer" /\ latest.copy.v > c.v) \/ (~store.there /\ "update" \notin Adds) THEN store
         \* An event says nothing of the time of an edit if the message was never edited, and then nothing is compared.
         ELSE IF c.text = 1 /\ ~Gone /\ App = "phone" THEN c ELSE Put(c)

\* The app hears that the message is now `c`, or that it is gone.
Hear(c) ==
  /\ gone' = IF c.there THEN gone ELSE "yes"
  \* A look can have found the message gone before its MESSAGE_CREATE comes.
  /\ screen' = IF ~opened \/ (App = "phone" /\ PageOut) \/ (c.there /\ Gone) THEN screen ELSE AfterEvent(screen, c)
  /\ store' = StoredEvent(c)
  /\ latest' = LatestBy(c, TRUE)
Heard(c) == [r \in Requests |-> IF r \in Out THEN [request[r] EXCEPT !.news = Append(@, c)] ELSE request[r]]

HearLive ==
  /\ live /= <<>>
  /\ live' = Tail(live) /\ Hear(Head(live)) /\ request' = Heard(Head(live))
  /\ UNCHANGED <<row, due, online, breaks, opened>>

\* The phone has heard of a newer copy than the answer's.
Late(q) == App = "phone" /\ AnswerRule = "version" /\ latest.copy.v > q.copy.v

\* The phone's database has what the answer tells already, and maybe something newer: it keeps its copy.
Has(q) ==
  /\ App = "phone" /\ store.there /\ q.kind /= "look"
  /\ AnswerRule = "version" => latest.copy.v \in {0, q.copy.v}
  /\ q.kind = "send" \/ store.text = q.copy.text \/ (AnswerRule = "version" /\ store.text > q.copy.text)

\* The database after such an answer. An edit's answer is about a message that the app had, so if it is not there any more,
\* it was deleted.
StoredAnswer(q) ==
  IF Late(q) \/ Has(q) \/ (q.kind = "edit" /\ ~store.there /\ "edit" \notin Adds) THEN store ELSE Put(q.copy)

\* The message was sent before a new session began, which may have cost the phone the news that it was deleted. A copy in
\* the database proves nothing: that news would have removed it.
Doubtful(q) == App = "phone" /\ LateSend = "asks" /\ q.kind \in {"send", "look"} /\ q.copy.there /\ q.away

\* The answer to a send, a look or an edit.
Answered(q) ==
  LET told == IF Has(q) THEN store ELSE q.copy
      \* The phone also knows of the events that it holds back for a page.
      c == IF App = "phone" /\ AnswerRule = "version" THEN Newer(told, latest.copy) ELSE told
      \* Nothing is shown in a channel that is not open, nor does an edit bring back a message that is not shown.
      mayShow == IF q.kind = "edit" THEN screen.there ELSE opened
  IN
  CASE AnswerRule = "always" ->                     \* before #1285, #1286 and #1287
         IF mayShow THEN c ELSE screen
    [] AnswerRule = "same edit" ->                  \* before #1402
         IF q.kind = "send"
           THEN IF ~mayShow \/ Gone \/ screen.there THEN screen ELSE c
           ELSE IF ~mayShow \/ screen.text = c.text THEN screen ELSE c
    [] AnswerRule = "version" ->
         \* The message is not shown. It was deleted, if a live event had brought it before. It can be, if the app was
         \* away meanwhile; the web leaves it to the page then. Otherwise the answer is the first to bring it.
         LET lost == App = "web" /\ (q.news /= <<>> \/ q.away) IN
         IF ~mayShow \/ (~screen.there /\ (Gone \/ lost)) THEN screen ELSE Newer(screen, c)

\* A page, which has the message or lacks it.
Paged(r) ==
  LET q == request[r]
      c == IF q.copy.there THEN q.copy ELSE Nothing
      new == \E i \in 1..Len(q.news) : q.news[i].v = 1    \* sent while the page was on its way
  IN
  CASE PageRule = "replace" -> c                    \* the web, before #1403
    [] PageRule = "replay"  -> Replay(LayMine(c, r), q.news)    \* the phone, before #1402
    [] PageRule = "version" ->
         IF Gone THEN Nothing
         ELSE Replay(IF c.there \/ new THEN Newer(screen, c) ELSE Nothing, q.news)

\* The database after a page. The phone drops what the page lacks, unless it only came while the page was out, or an event of
\* this session said that it was sent. A page from before a new session changes nothing: another one follows it.
StoredPage(q) ==
  IF App = "web" \/ q.away THEN store
  ELSE IF q.copy.there THEN Put(IF PageRule = "version" THEN Newer(q.copy, latest.copy) ELSE q.copy)
  ELSE IF q.had /\ ~(latest.sent /\ ~Gone) THEN Nothing ELSE store

HearAnswer(r) ==
  /\ request[r].stage = "answered"
  /\ LET q == request[r] IN
     IF q.kind = "page"
       THEN /\ screen' = Paged(r)
            /\ store' = StoredPage(q)
            /\ latest' = LatestBy(q.copy, FALSE)
            /\ opened' = TRUE
            /\ request' = [s \in Requests |->
                 IF s = r THEN Closed(q) ELSE IF q.again /\ s \in Next1 THEN Fresh("page", store') ELSE request[s]]
            /\ UNCHANGED gone
     ELSE IF Doubtful(q)
       THEN request' = Asked(r, "look") /\ UNCHANGED <<screen, store, latest, opened, gone>>
     ELSE IF ~q.copy.there                          \* the look finds no message: as good as a MESSAGE_DELETE
       THEN Hear(q.copy) /\ request' = [Heard(q.copy) EXCEPT ![r] = Closed(q)] /\ UNCHANGED opened
       ELSE /\ screen' = IF Mixed /\ q.kind = "edit" /\ MineAfter(r) THEN screen ELSE Answered(q)
            /\ store' = StoredAnswer(q)
            /\ latest' = LatestBy(q.copy, FALSE)
            /\ UNCHANGED <<opened, gone>>
            /\ request' = [s \in Requests |->
                 IF s = r THEN Closed(q)
                 ELSE IF Mixed /\ q.kind = "edit" /\ s \in Out /\ request[s].kind = "page"
                   THEN [request[s] EXCEPT !.edits = @ \cup {r}] ELSE request[s]]
  /\ UNCHANGED <<row, due, live, online, breaks>>

----------------------------------------------------------------------------
(* A short break loses nothing: RESUME brings the rest, so it is no more   *)
(* than a delay. After a long one the web empties the channel and loads it *)
(* again, and gives up a page that it asked for before.                    *)

Break ==
  /\ online /\ breaks < Breaks
  /\ online' = FALSE /\ breaks' = breaks + 1 /\ live' = <<>>
  /\ UNCHANGED <<row, due, request, screen, store, latest, opened, gone>>

ReconnectWeb ==
  /\ \E r \in Next1 :
       request' = [q \in Requests |->
         IF q = r THEN [Idle EXCEPT !.kind = "page", !.stage = "asked"]
         ELSE IF q \in Out /\ request[q].kind = "page" THEN Closed(request[q])
         ELSE IF q \in Out THEN [request[q] EXCEPT !.away = TRUE] ELSE request[q]]
  /\ opened' = FALSE /\ screen' = Nothing
  /\ UNCHANGED <<latest, gone>>

\* That a message was sent, as heard before the connection was lost, says nothing about a page that lacks it: the news that
\* it was deleted may be among what was lost (tyne-chat/tyne#1430).
Unsure(events) == SelectSeq(events, LAMBDA c : c.v /= 1)

ReconnectPhone ==
  /\ LET left == [q \in Requests |-> IF q \in Out THEN [request[q] EXCEPT !.away = TRUE] ELSE request[q]] IN
     IF PageOut
       THEN request' = [q \in Requests |-> IF q \in Out /\ request[q].kind = "page"
                                             THEN [left[q] EXCEPT !.again = TRUE, !.news = Unsure(@)] ELSE left[q]]
     ELSE IF opened THEN \E r \in Next1 : request' = [left EXCEPT ![r] = Fresh("page", store)]
     ELSE request' = left
  /\ latest' = Unheard /\ gone' = IF Gone THEN "forgotten" ELSE gone
  /\ UNCHANGED <<opened, screen>>

Reconnect ==
  /\ ~online /\ online' = TRUE
  /\ IF App = "web" THEN ReconnectWeb ELSE ReconnectPhone
  /\ UNCHANGED <<row, due, live, breaks, store>>

----------------------------------------------------------------------------
ServerReadsAgain == \E d \in due : ReadAgain(d)
ServerAnnounces  == \E d \in due : Announce(d)

Next ==
  \/ \E kind \in Happens \cap Kinds : ChangeByOthers(kind)
  \/ ServerReadsAgain \/ ServerAnnounces
  \/ \E kind \in {"page", "send", "edit"} : Ask(kind)
  \/ \E r \in Requests : Serve(r)
  \/ \E r \in Requests : HearAnswer(r)
  \/ HearLive \/ Break \/ Reconnect

\* Whatever is on its way arrives in the end.
Spec == Init /\ [][Next]_vars
             /\ WF_vars(ServerReadsAgain \/ ServerAnnounces) /\ WF_vars(\E r \in Requests : Serve(r))
             /\ WF_vars(HearLive) /\ WF_vars(\E r \in Requests : HearAnswer(r)) /\ WF_vars(Reconnect)

----------------------------------------------------------------------------
(* What should hold                                                        *)

Quiet == due = {} /\ live = <<>> /\ online /\ Out = {}
\* My own text counts as the text that the server stored for it.
Text(c) == IF c.text > Changes THEN request[c.text - Changes].copy.text ELSE c.text
Now   == IF row.there THEN row ELSE Nothing
Right == [screen EXCEPT !.text = Text(screen)] = Now
Kept  == App = "web" \/ store = Now

\* Safety: once nothing is on its way any more, the app shows what the server has.
SettledRight == (opened /\ Quiet) => Right

\* Safety: and so does the phone's database. What it has is shown when the channel is opened again, until a page arrives.
KeptRight == (opened /\ Quiet) => Kept

\* Safety: a message that was deleted, and has left the screen, does not come back, not even for a moment.
StaysDeleted == [][(gone /= "no" /\ ~screen.there) => ~screen'.there]_vars

\* Safety: a newer copy on the screen never gives way to an older one, not even for a moment.
NeverOlder == [][(screen.there /\ screen'.there) => screen'.v >= screen.v]_vars

\* Liveness: whatever happens, in the end the app shows and keeps what the server has, and goes on doing so.
EndsRight == [](opened => <>[](Right /\ Kept))

\* Must fail. Shows that the checks above get as far as they should.
NotReached == ~(opened /\ Quiet /\ row.v = Changes /\ breaks = Breaks
                /\ \A r \in Requests : request[r].stage = "done")

TypeOK ==
  /\ row \in Copy \cup {Nothing} /\ store \in Copy \cup {Nothing}
  /\ latest \in [copy : Copy \cup {Nothing}, sent : BOOLEAN] /\ gone \in {"no", "yes", "forgotten"}
  /\ screen.v \in 0..Changes /\ screen.text \in 0..Changes + Cardinality(Requests)
  /\ \A d \in due : d.copy \in Copy /\ d.by \in Requests \cup {0}
=============================================================================
