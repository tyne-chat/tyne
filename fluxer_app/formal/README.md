# Formal checks of a message on the screen

The server changes a message. An app hears of it in three ways: by live events, by the answer to its own send or
edit, and in a page of the channel. Answers and pages are pictures of the past, and may arrive after newer news. Once
everything has arrived, does the app show what the server has?

`tla/Shown.tla` is a model of that in TLA+, for the web and desktop app and for the phone app. TLC tries every order in
which things can happen in it. And both apps' own tests write down what the real code did, for TLC to say whether
the model allows it. So the model cannot drift from the apps, nor the apps from the model, without somebody noticing
(tyne-chat/tyne#1405 has the history and what is left to do; `docs/formal-verification.md` is the wider view).

```bash
fluxer_app/formal/run.sh tla                    # the model and the recorded examples, under a minute
fluxer_app/formal/run.sh tla long               # the model with one more of everything, seven minutes
fluxer_app/formal/run.sh tla before-1402        # one configuration
fluxer_app/formal/run.sh story before-1402      # the steps that led to its failure, one line each
fluxer_app/formal/run.sh runs file...           # does the model allow these recorded runs?
```

It needs Docker, Python and the gateway's folder, whose version of TLC it uses, and keeps TLC and the results in
`~/.cache/tyne-gateway-formal` (`FORMAL_WORK`), in `message/`. Each result is compared with the one that is written down
for it, and some must fail. `UNEXPECTED` marks one that differs. The exit status is 1 then, and 3 when a check could not run.

## The model

For a first look, read the header of `Shown.tla`, `VARIABLES`, "What the phone does differently" and the last page,
"What should hold".

| Property | Kind | In words |
|---|---|---|
| `SettledRight` | safety | Once nothing is on its way any more, the app shows what the server has. |
| `KeptRight` | safety | Then the phone's database has what the server has, too. It is what a restarted app shows first. |
| `StaysDeleted` | safety, of a step | A message that was deleted, and has left the screen, does not come back. |
| `NeverOlder` | safety, of a step | A newer copy never gives way to an older one, not even for a moment. |
| `EndsRight` | liveness | Whatever happens, in the end the app shows and keeps what the server has, and goes on doing so. |

What an app does with news is a rule, and the rules are switches, so that a fix can be taken out again. Below, the first
value is what the apps do. "Which copy of a message is newer" in the guides of both apps says it in words
(`fluxer_app/src/features/messaging/AGENTS.md`, tyne-mobile's `lib/features/chat/AGENTS.md`).

| Rule | Values | In the model | In the web app | In the phone app |
|---|---|---|---|---|
| `EventRule` | `newer`; `last` | `AfterEvent` | `forkHearUpdate` | `ForkMessageNews` |
| `AnswerRule` | `version`; `same edit`, `always` | `Answered` | `forkHandleSendAnswer`, `Message.withUpdates` | `forkSettleEdit`, `MessageRepository` |
| `PageRule` | `version`; `replay`, `replace` | `Paged` | `forkWithoutDeletedMessages`, `forkNewsForPage` | `_forkCatchUpPage` |
| `OwnEdits` | `on top`; `mixed in` | `Mixed`, `LayMine` | no such thing | `ForkOwnEdits` |
| `Adds` | nothing; `edit`, `update` | `StoredAnswer`, `StoredEvent` | no such thing: it has no database | `forkUpsertMessagesIfAllowed`, `forkUpdateMessage` |
| `LateSend` | `asks`; `shown` | `Doubtful` | no such thing: `forkHandleSendAnswer` leaves it to the page | `ForkOvertakenSends` |

Each `tla/*.cfg` is one question. Its first line is the expected result: `pass`, or the property that must fail.
`long` in the second line keeps it out of a plain `run.sh tla`.

- `web` and `phone` are the apps as they are, with up to three changes to the message, three requests and one loss of
  connection. `-large` has four, four and two, without the liveness property.
- `before-<issue>` switches the fix of tyne-chat/tyne#`<issue>` off and must fail. If one passes, the model no longer
  sees that bug. `run.sh story` tells how it happened; compare that with the issue.
- `*-reached` must fail: they show that the checks do get to the end of a run in which everything happened.

**Reading the notation.** `x' = ...` is `x` after the step, and `UNCHANGED` lists what stays as it is. An action
(`Announce`, `HearLive`) is a condition for a step and what the step changes; `Next` lists them all.
`[request EXCEPT ![r].stage = "done"]` is `request` with one field of entry `r` changed. `WF_vars(HearLive)` (weak
fairness) says that what can go on happening does happen in the end; without it, "the event never arrives" would be a
way to fail. A copy of the message is `[v, text, there]`: how many changes it has seen, which of them last touched its
text, and whether it exists. In a story that is `v3(text 2)`, and `-` is no message.

## Recorded runs

| Recorded | By | What is played |
|---|---|---|
| the web app's event handlers, commands, send queue and message store | `src/features/messaging/state/ForkShownRuns.test.ts` | the server, by the test |
| the phone app's gateway handler, view model, repository and database | tyne-mobile, `test/features/chat/providers/core/chat_view_model_shown_runs_fork_test.dart` | the server, by the test |
| the real server and the real web app in a browser | the maintainers' `scripts/record_message_runs.mjs`, against their dev stack | nothing |
| examples of all three, in `tla/recorded/` | the same | |

The first two are ordinary tests. They let everything that can happen to one message happen in a random order, and fail
when the app comes to rest with something else on the screen than the server has. With `SHOWN_OUT` they also write every
step down, in the model's words, with what the app showed after it and what the phone's database had:

```bash
# In the dev container, in fluxer_app; two thousand runs take a second.
SHOWN_OUT=formal/.runs pnpm exec vitest run --config vitest.fork.config.ts src/features/messaging/state/ForkShownRuns.test.ts
fluxer_app/formal/run.sh runs fluxer_app/formal/.runs/web.tla
# In tyne-mobile; a thousand runs take a minute and a half.
SHOWN_RUNS=1000 SHOWN_OUT=build/shown flutter test test/features/chat/providers/core/chat_view_model_shown_runs_fork_test.dart
<tyne>/fluxer_app/formal/run.sh runs build/shown/phone.tla
```

`SHOWN_RUNS` is how many runs, `SHOWN_SEED` which ones: the same seed gives the same orders. `ShownTrace.tla` takes one step of
the model for each line, so there is nothing to guess. What was seen of the real server is less: what was asked,
answered, delivered and shown, but not when it stored a change or announced it. There TLC looks for an order of those
hidden steps that explains the rest (`ServerTrace.tla`).

**When the model refuses a run**, `run.sh` prints the shortest ones up to the line that the model has no way past. This is
the web app before tyne-chat/tyne#1403 was fixed (`tla/recorded/web-before.tla`):

        1 ask k=page   not open
        2 change k=send   not open
        3 reread v=1   not open
        4 announce v=1   not open
        5 serve r=1   not open
        6 change k=embed   not open
        7 hear   not open
        8 change k=delete   not open
        9 announce v=3   not open
       10 hear   not open
       11 hear   not open
       12 answer r=1   shows v1(text 1)
          ^ the model has no way past this line

The app asks for a page, which the server reads (5, `serve`) while the message exists. The message gets an embed and is
deleted, and the app hears of all that (7, 10, 11) before the page arrives (12). It shows the message; the model shows none.

Either the app or the model is wrong. Say what the model would have shown there, then read that place in the app's code.

- **The app is wrong:** write an ordinary test with those steps, see it fail, and repair the app. Then look for every
  other way to the same step ([`docs/formal-verification.md`](../../docs/formal-verification.md), "When the code is
  wrong, close every way to that step").
- **The model is wrong:** then all it has shown so far is about some other app. Correct it and run `run.sh tla`, with
  `long`. A step that it lacked can bring out a bug that nobody recorded.
- **Nearly every run is refused:** suspect the recorder, or `Seen` in `ShownTrace.tla`, before either.

**A check that never refuses says nothing**, so here is what it does with a wrong rule (seed 1, 2026-12-28):

| Rule in place of the apps' | Web, 2,000 runs | Phone, 1,000 runs | Real server, 75 runs |
|---|---|---|---|
| none | all allowed | all allowed | all allowed |
| `EventRule = "last"` | 1,044 refused | 418 | 15 |
| `AnswerRule = "same edit"` | 29 | 31 | 4 |
| `AnswerRule = "always"` | 65 | 44 | not tried |
| `PageRule = "replay"` | 8 | 6 | not tried |
| `PageRule = "replace"` | 340 | 146 | 13 |
| `OwnEdits = "mixed in"` | | 187 | |
| `LateSend = "shown"` | | 42 | |
| `Adds = {"update"}` (2026-12-30, like the next) | | 27 | |
| `Adds = {"edit"}` | | none; 1 in each of four other thousands | |

So a few hundred phone runs may miss a small difference. Record a thousand after a change to a rule, and a few thousand,
with other seeds, after one to what the database takes. If a rule can be taken out of the model and no recording is
refused, read the app's code for it again: one of those rules was wrong.

**And the runs themselves may never get to the bug.** In 27 of a thousand runs the phone before tyne-chat/tyne#1475
stored a message that the rule keeps out, and yet all thousand ended with the right thing stored. The model tries every
order, and needed seconds.

**All runs allowed can also mean that what you changed never happened in them.** For tyne-chat/tyne#1413 the first thousand runs were
allowed although the recorder had missed the phone's new question in every one. Count the steps you care about, and
try the old rule on the same recording.

**The examples** in `tla/recorded/` keep the model honest where no app can be run. Each file names its model and its expected
result in the first lines. `*-before` come from the apps before the fixes, and every run in them must be refused.
To renew the others after a change to the recorders' format or the apps' rules, record again, take a few short runs with every
kind of step in them, and copy the header.

## Changing something

- **A rule for which copy counts:** change the model first and run `run.sh tla`. Then the apps, both of them, and
  compare recorded runs. For a rule that replaces another, keep the old one as a value of its switch and add a
  `before-<issue>.cfg`.
- **The apps, without a change to the rules:** record and compare. The maintainers' check before a push does it for a
  change to the code that is recorded.
- **When the server announces, answers or counts versions** (`fluxer_api/src/api/channel/AGENTS.md`): the apps' tests play
  the server by the model's rules, so only the recorder with the real server notices. Look at "The server" in
  `Shown.tla`, and ask a maintainer to record.

## What this does not say

- One message, in one app, with the reader at the newest message. No reactions, and nothing about which stretch of the
  history is loaded. That is in `history/` for the web app and in `phone-history/` for the phone app, each with a
  model and a proof of its own: no message is missing between two that are shown. And `phone-rest/` asks whether the
  phone's loads and checks ever end, and end well.
- The phone's question about a send from before a new session (`LateSend`) is always answered in the model. When the phone
  cannot find out, or the member may not read the channel's history, it shows the send's answer, and a message that was
  deleted meanwhile is back until the next reload.
- Lists with requests of their own (pins, search results, mentions, saved messages) are not in it (tyne-chat/tyne#1412),
  though on the phone their answers go into the same database. Nor is the end of a call (tyne-chat/tyne#1414).
- That the model passes is about its rules, at these sizes. That recorded runs fit is about those runs. Neither is a
  proof about the code.
- The apps are recorded below the screen: the web app's message store and the phone's view model. Only the browser's runs
  look at the page. And the recorded phone stores each new message at once, where the app collects them for a moment
  (`MessageWriteBatcher`).

## What it found

The model alone, before any of it was recorded, showed tyne-chat/tyne#1402, tyne-chat/tyne#1403 and tyne-chat/tyne#1404: late
answers, pages and announcements that undo newer news. Recording the real code, and asking why the model refused a run,
showed tyne-chat/tyne#1406 to tyne-chat/tyne#1411, and more than a dozen things that the model had wrong. The first recording
of the repaired phone app had 476 of 1,000 runs refused: one mistake in the comparison, three in the model, and five in the
repair itself. Then the model refused the first idea for tyne-chat/tyne#1413 before it was written: "ask only if the database
does not have the message" fails when a pin is announced after the deletion, which stored the message again then.
tyne-chat/tyne#1412 and tyne-chat/tyne#1414 are open.

That last remark was a bug of its own, and stood here for two days before anybody asked. No property looked at the
phone's database, no recording wrote down what was in it, and the recorder had an imitation of the phone's gateway handler.
With `KeptRight`, TLC showed tyne-chat/tyne#1475 in seconds. Recordings that say what is stored, and one more look at the
app's code, showed five things that the model had wrong about the database.
