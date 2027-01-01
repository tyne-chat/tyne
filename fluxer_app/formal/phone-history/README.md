# No holes in the history on phones: a proof

The phone app (`tyne-chat/tyne-mobile`) shows a stretch of a channel's history, as the web app does, but gets it in
more ways. It keeps messages in a database, and notes for which stretches it has them all. What is on the screen comes
from there, from pages, and from the gateway's news, and a window that the reader leaves is put away and brought back.
Whatever happens, in any order: is a message ever missing between two that are shown?

`Phone.lean` is a model of that in [Veil](https://github.com/verse-lab/veil), which is Lean 4 with a language like
TLA+'s. The answer is proved, for any number of messages, requests, sessions and steps (tyne-chat/tyne#1425).
`../history/README.md` explains the web app's model, how to read one, and what the proof believes; this one follows
it. `docs/veil.md` has what to know about Veil, and what its messages mean.

And tyne-mobile's own tests write down what the real app does in random orders, for `Runs.lean` to say whether the
model allows it.

```bash
fluxer_app/formal/phone-history/run.sh                      # the proof, the questions and the recorded examples
fluxer_app/formal/phone-history/run.sh proof                # do the theorems hold? five minutes
fluxer_app/formal/phone-history/run.sh kernel               # the same, but nothing the solver says is believed
fluxer_app/formal/phone-history/run.sh questions no-placed  # one question
fluxer_app/formal/phone-history/run.sh story no-placed      # the steps that led to its failure
fluxer_app/formal/phone-history/run.sh runs file...         # does the model allow these recorded runs?
```

## The theorems

The last two are about the database. The others, except the first, are about a channel that is on the screen or put
away, and not `stale`: when a session is lost, the window is from then on not to be trusted, until a page has checked
it. Every new session starts that check, and `../phone-rest/` asks whether it is always made.

| Theorem | In words |
|---|---|
| `in_order` | What is shown is in the order of the messages' ids. |
| `no_hole` | Between two messages that are shown, no message is missing. |
| `end_is_the_end` | If the app says that nothing newer follows, nothing newer is missing. |
| `start_is_the_start` | If it says that nothing older comes before, nothing older is missing. |
| `empty_is_empty` | If it says both, everything is there, also when nothing is shown. |
| `blank_is_empty` | If nothing is shown although there is something, a page is on its way, or has to be asked for: at once, or by the button to try again. |
| `nothing_gone` | No message is shown after the chat has heard that it was deleted. |
| `known_whole` | Where the database says that it has every message, it has. |
| `known_true` | And none there is deleted, except where that news is still on its way. |

"Missing" means: the server has it, and the phone has been told of it, or never will be, and the chat has looked at
the news (`due`).

## The rules

Each is a switch, so that it can be taken out again. The proof has them all on. The app of before tyne-chat/tyne#1425
had none of them.

| Rule | In words | In the app (`lib/features/chat/`) |
|---|---|---|
| `placed`, tyne-chat/tyne#1425, #1466 | News goes to its place, or is left out where the window does not reach. | `utils/messages/fork_message_place.dart` |
| `placedAside`, #1425, #1466 | The same for a window that is put away. | `providers/core/parked_windows.dart` |
| `dropsGone`, #1428 | What the phone knows to be deleted is neither shown nor stored. | `ForkMessageNews.withoutGone` and `isGone`; `MessageDao.upsertMessages` |
| `joinsNews`, #1429 | News that belongs to a page goes into the window with it. | `ForkMessageNews.withTold`, in `providers/core/pagination.dart` |
| `sparesNews`, #1429 | A page does not take what the phone was told of out of the database. | the same, in `data/message_repository.dart` |
| `clearsAll`, #1430 | A page clears the database up to the message that it was asked from. | `_forkPruneToCursor`, there |
| `ownSession`, #1430 | While online, only what this session has seen counts as known. | `data/fork_session_history.dart` |
| `dropsOld`, #1430, #1436, #1464 | What was asked or heard in an earlier session does not mix with this one's. | `beganSince`, in `message_repository.dart` and `pagination.dart`; `RealtimeSync.forkIsOfEarlierSession` |
| `liftsBan`, #1430 | News of a message, or a new session, ends its ban from the database. | `MessageDao.forkHearCreated`, `forkBeginSession` |
| `writesFirst`, #1431 | What the phone has heard is written before the database is read. | `Pagination.forkWriteNews` |
| `lastAtOnce`, #1431, #1463 | The channel's last message counts at once, not when it is written. | `MessageDao.forkLastId`, which lists, news and read marks all ask |
| `backKnown`, #1432 | The last message's id goes back only over a stretch that is known. | `ForkSessionHistory.lostLast` and `lastId`, asked by `MessageDao.forkLastId` |
| `refills`, #1433 | A list that runs empty though the channel is not asks for a page. | `providers/core/fork_refill.dart` |
| `seesStart`, #1435 | A reload of the window sees that there is something above it. | `providers/core/message_sync.dart` |

`questions.txt` has a question for each: without the rule a theorem must break. Some need thirteen steps, and there
are too many ways to go thirteen steps with all 29 actions, so those questions name the actions that may happen.

## What is different from the web's model

- **Two copies.** `row` is the database and `shown` the window. `known` is where the database has every message:
  upstream notes it in `message_segments`, for good, and the fork also for the session.
- **Writes wait.** The gateway's news reaches the database a moment later, in one go (`unwritten`, `write`).
- **News waits** while a page is to replace the window (`armed`), and is looked at in the order in which it came
  (`queued`, `sooner`). The chat hears of a deletion the same way.
- **A window is checked, not replaced,** after a lost session: the page `check` takes out what is gone in the stretch
  that is shown, puts in what is missing, and leaves alone what has come since (`kept`).
- **The channel's last message** is a number that the phone keeps (`last`). It says whether a window reaches the end.
- **A ban** keeps a deleted message out of the database for two minutes (`banned`, `expire`), as upstream does.

## Why it holds

Most of the invariants say what a page of this session is worth when it comes: it has all that the server had in its
stretch, except what the phone was told of since (`later`). News of the latter kind either waits, if the page is to
replace the window, or goes in with the page. The next group is about a check on its way, while an older or newer page
may still be added to the window: what was added is right on its own. `queue_order` says that all that is newer than a
message which was the newest came after it.

If you change something, change the model first, as in "Changing something" in `../history/README.md`. When a
condition fails, the solver gives a state from which the step breaks it. That is an error in the model or the app only
if such a state can come up. If not, an invariant is missing that says so.

This is about as large as a model in Veil can get without further care: "When Lean gives up, or never ends" in
`docs/veil.md` says why there is an option around `#gen_spec`, and why `covers` says "there is a message in the page"
once and in front.

## Recorded runs

`test/features/chat/providers/core/chat_view_model_history_runs_fork_test.dart` in tyne-mobile is an ordinary test. It
drives the real gateway handler, database, repository and view model, with pages of fifty messages, and lets
everything happen in a random order. It asserts the theorems itself, after every step. With `HISTORY_OUT` it also
writes down what happened (`test/helpers/fork_history_recorder.dart`), in the model's words, with what the app shows
after it:

```bash
# In a checkout of tyne-mobile, with Flutter; 300 runs take five minutes.
HISTORY_RUNS=300 HISTORY_OUT=build/phone.txt flutter test test/features/chat/providers/core/chat_view_model_history_runs_fork_test.dart
# Here, on the host; two minutes, and as long again as the proof takes if the model is not built yet:
fluxer_app/formal/phone-history/run.sh runs ../tyne-mobile/build/phone.txt
```

`HISTORY_RUNS` is how many runs (60 if not given) and `HISTORY_SEED` the first one's seed.
`HISTORY_OFTEN=leave=8,session=0` makes some steps likelier or leaves them out; the test lists their names. A line of
a recording is

    hearCreate 7 5, store 0 | open moreAbove | 3 4 5 7

The phone heard of message 7, and the page of request 0 went into the database. After that the channel is open, the
app says that older messages come before, and it shows 3, 4, 5 and 7. A line without a step is something that the
model does not know. `stale` means that the window still has to be checked, `closed` that another channel is open, and
`waits` that the app is in the background, where news reaches the window only once the app is back: Flutter draws no
frames there.

| Step | |
|---|---|
| `post 7`, `delete 7` | on the server |
| `hearCreate 7 5`, `hearDelete 7` | the gateway tells the phone. Until then it took 5 for the channel's last message, or knew of `none`; older recordings do not say |
| `write` | all news that waits for the database goes there |
| `newSession 7` | the connection was lost and a new session begins; the channel's last message is 7 |
| `ask 0 older 3`, `ask 0 newer 7`, `ask 0 latest`, `ask 0 around`, `ask 0 check` | the app asks for a page; `check` is a reload of the window |
| `peek 0` | it asks for the newest page only to see whether there is something |
| `read 0 3 7` | the server puts the answer to request 0 together: messages 3 to 7 |
| `store 0`, `fail 0` | the database has the page; it did not come |
| `open`, `leave`, `reload`, `forget` | the reader opens the channel, goes to another, reloads it; the app forgets the window that was put away |

Two things are not as in the web's recordings:

- **The recorder only says what can be seen from outside.** What the app does by itself, such as putting a page into
  the list or taking a stretch from the database, is not in the recording, and the app has no code for it. `Runs.lean`
  tries every way in which the model can get from one line to the next. A run is refused when there is none.
- **A message in the recording can stand for many.** Messages that are neighbours and share all that happens become
  one, as the model has room for 24. A run that needs more is not written down; about one in eight does.

A recording ends early where the model has no word for what happens, such as two that share one request (below).

When a run is refused, `run.sh` prints the shortest ones up to that line, and what the model would show instead.
Either the app or the model is wrong: "When the model refuses a run" in `../README.md` says how to go on.

**What it refuses,** as a check that never refuses says nothing. Here one rule at a time was taken out of the app of
2026-12-29, for 300 runs (seed 1), and the model was left as it is:

| Rule taken out of the app | Runs in which the test sees a hole, a wrong order or a deleted message | Runs that the model refuses |
|---|---|---|
| none (530 runs, other seeds) | 0 | 0 |
| `placed` | 44 | 70 |
| `placedAside` | 0 | 0 |
| `dropsGone` | 3 | 2 |
| `joinsNews` | 0 | 3 |
| `sparesNews` | 0 | 0 |
| `clearsAll` | 0 | 0 |
| `ownSession` | 1 | 4 |
| `dropsOld` | 1 | 8 |

So most of these runs never come to the order in which a rule matters, and a rule that no run needed is not shown to be
of no use: its question in `questions.txt` finds what goes wrong without it. The rules that are not in the table were not
tried in this way. Ordinary tests are to notice each of them
(`test/features/chat/providers/core/chat_view_model_rules_fork_test.dart` in tyne-mobile, whose groups have the rules'
names): "Take each rule out, one place at a time" in `docs/formal-verification.md`.

`recorded/` has a few of the runs, for `run.sh examples`: those in `phone.txt` must be allowed, and those in
`phone-before.txt`, one for each rule that a run was refused for, refused.

## What it takes for granted

The same three things about the server as the web's model: pages are complete, they are read after they were asked for, and
no news is lost within a session (`../history/README.md`).

## What this does not say

- **Not that the message comes at all**, as for the web: only that the window never claims what is not so.
- **Sizes are left out.** A page may be any stretch, and the window may be cut anywhere.
- **Reloads are one page here.** The app asks for several pages around the messages of a long window, then once or
  twice for what lies beyond it. One gap is known: with more than 100 messages loaded and the start of the channel
  shown, a message that came late right above the first is not found by the check.
- **Sharing of requests** (tyne-chat/tyne#1436): in the app, two that ask for the same page get one request. If the
  server has read it before the second asked, the model has no word for that, and a recording ends there.
- **The register of news** remembers the last 1,000 messages; in the model it forgets nothing within a session.
- **Unsent messages** are not in the model, nor are search results, pins, and lists of forum posts.
- **What a message says** is in the other model, `../tla/Shown.tla`.
- **What happens after a rule is broken** is only roughly right: once a list is out of order, the model says no more
  than that. So `--without placed` still refuses a few runs of an app that does not have that rule.

## What it found

The web's model had already shown that late news goes to the end of the list (tyne-chat/tyne#1425). Writing down how
the phone does everything else, and asking why a theorem failed, led to nine more bugs: tyne-chat/tyne#1428 to
tyne-chat/tyne#1436. Each was seen in a test on the real code before it was called a bug, and all of them are
upstream's too.

Random runs of the app found two more, both in what the model leaves out: a list that showed as loading for good
(tyne-chat/tyne#1437), and one from an earlier visit that came back (tyne-chat/tyne#1438). In the model there is only
one window, and nothing is lost in between.

The recorded runs corrected the model in several places, each time because the app may do more than the model let it:
say "more below" when it is not sure, take a deletion out of the list with the next page, or bring back a window that
is still to be checked. The last was the end of the history: the app also knows it from a newer page with nothing in it,
if it had seen the same end before (`nothing` in `applyNewer`). Other refusals were mistakes of the recorder's. New orders kept turning them up for a long
time: the first 303 runs were all allowed, and of the next 211, six were not.

And they found what neither the proof nor the test could. Of 1,041 runs of the repaired app the model still refused
four. Twice it was too strict, and once the recorder had written down a failure too early. The fourth run showed
nothing wrong, but the app had compared late news with a last message that had gone back past one that the phone never
got, which `backKnown` forbids. A test that went on from there lost a message (tyne-chat/tyne#1432).

**One run shows one way to a wrong step, and there can be more.** So for the three that only the runs had found, the
code was read again, for everything that could take the same step ("When the code is wrong, close every way to that
step" in `docs/formal-verification.md`). All three had other ways, and each failed a test before it was closed:

- tyne-chat/tyne#1432: the last message also went back when the phone had stored nothing of the channel.
- tyne-chat/tyne#1437: a jump to another message overtook the check after a lost connection, and nobody checked again.
- tyne-chat/tyne#1438: a stored window that was still being put together missed what came meanwhile, before a visit and
  after a first page that failed.

Two more came later, while `../phone-rest/` was written and its random runs played with a finger on the list. Both are
again in what this model takes for granted:

- tyne-chat/tyne#1461: the list from an earlier visit came back once more, as a page with nothing in it had not taken its
  place.
- tyne-chat/tyne#1462: here every page is read by the server after it was asked for. The app gave a page that was on its
  way already to a second load that asked the same, and that one took it for newer than it was.

**Asking of each rule whether a test notices that it is gone led to three more.** Each breaks a rule of this model, but no
run had come to it, or the recording did not show it:

- tyne-chat/tyne#1463, `lastAtOnce`: when news came, the app asked the database for the channel's last message, which did
  not have all the phone had been told of. The recordings did not say what the app took for the last one, so nothing was
  refused. Now they do, and four more runs showed the same with a message that was deleted before it was written.
- tyne-chat/tyne#1464, `dropsOld`: in the background news waits until the reader comes back, and then the app took it for
  news of the new session. The recorder had always let the app draw a frame after each event.
- tyne-chat/tyne#1466, `placed`: a list that lacks messages at its end took the second of two that came at once. A
  recorded run was refused for it, as soon as the recordings had the last message and the background.
