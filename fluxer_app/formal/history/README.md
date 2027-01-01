# No holes in the history: a proof, and what compares it with the app

The web app keeps a stretch of a channel's history on the screen. Pages of older and newer messages come over HTTP,
news comes over the gateway, in any order, and the app cuts the stretch when it gets long and keeps what it cut off.
Whatever happens: is a message ever missing between two that are shown?

`History.lean` is a model of that in [Veil](https://github.com/verse-lab/veil), which is Lean 4 with a language like
TLA+'s. The answer is proved, for any number of messages, requests and steps. `ForkHistoryRuns.test.ts` writes down
what the real app does in random orders, and `Runs.lean` says whether the model allows it. So a proof about the model
says something about the app (tyne-chat/tyne#1405; `docs/formal-verification.md` is the wider view, and
`docs/veil.md` has what to know about Veil).

```bash
fluxer_app/formal/history/run.sh                         # the proof, the questions and the examples: eight minutes
fluxer_app/formal/history/run.sh proof                   # do the theorems hold? two minutes
fluxer_app/formal/history/run.sh kernel                  # the same, without believing the solver: six minutes
fluxer_app/formal/history/run.sh questions before-1424   # one question
fluxer_app/formal/history/run.sh story before-1424       # the steps that led to its failure
fluxer_app/formal/history/run.sh runs file...            # does the model allow these recorded runs?
```

It needs Docker and Python. The first run builds an image with Lean and then Veil, about five minutes and 7 GB, of
which 2 GB are in `~/.cache/tyne-lean/veil` (`LEAN_WORK`). `tools/formal/veil/veil.sh` does that, and any other model in
Veil shares it. Nothing of it lands in the checkout. The versions are pinned in `lean-toolchain`, `lake-manifest.json` and
that folder's `Dockerfile`. Each result is compared with the one that is
written down for it. `UNEXPECTED` marks one that differs; the exit status is 1 then, and 3 when a check could not run.

## The theorems

All are about a window that is `ready`, that is, not waiting for a page.

| Theorem | In words |
|---|---|
| `no_hole` | Between two messages that are shown, no message is missing. |
| `end_is_the_end` | If the app says that nothing newer follows, nothing newer is missing. |
| `start_is_the_start` | If it says that nothing older comes before, nothing older is missing. |
| `empty_is_empty` | If it says both, everything is there, also when nothing is shown. |
| `in_order` | What is shown is in the order of the messages' ids. |
| `nothing_gone` | No message is shown after the app has heard that it was deleted (this one always holds). |

"Missing" means: the server has it, and the app has been told of it, or never will be (`due`). A message whose news is
still on the way is not missing yet.

The rules that the fork added are switches, so that each can be taken out again. The proof has them all on.

| Rule | In words | In the app |
|---|---|---|
| `pageMustFit`, tyne-chat/tyne#212 | A page is dropped if the window has moved on since it was asked for. | `commands/ForkMessagePageFit.ts` |
| `pageKeepsNews`, tyne-chat/tyne#1403 | A page gets what was created while it was on its way. | `forkNewsForPage` in `state/ForkLateAnswers.ts` |
| `pageKeepsGone`, tyne-chat/tyne#1403 | A page loses what was deleted meanwhile. | `forkWithoutDeletedMessages`, there |
| `oldPagesDropped`, tyne-chat/tyne#1406 | A page that an earlier session asked for is dropped. | `cacheGeneration`, in `fetchMessages` |
| `placed`, tyne-chat/tyne#1424 | A message goes to its place, or is left out where the window does not reach. | `state/ForkMessagePlace.ts` |
| `presentChecks`, tyne-chat/tyne#1426 | "Jump to present" uses the buffer only if the window is ready, and keeps "there is more above". | `jumpToLiveEdge`, in `MessageCommands.tsx` and `ChannelMessages.ts` |

`questions.txt` has a question for each: without the rule a theorem must break, with no more than three messages and
one request, and `run.sh story` tells how. The model checker looks for the shortest way.

## Reading the model

Start with the head of `History.lean`, "The window", and "The theorems". If you know TLA+:

- `relation shown : msg → Bool` is a set, and `individual ready : Bool` a variable. An `immutable individual` is a
  constant.
- An `action` is a step. `require` is its condition; `:=` is what `'` is in TLA+, but one line comes after the other:
  a line sees what those above it have changed. Whatever is not named stays as it is.
- A capital letter stands for all: `below M := false` empties the set, and `safety [nothing_gone] shown M → ¬ gone M`
  holds for every message.
- `le a b` is "a is not newer than b". Nothing else is known of messages, so there can be any number.
- A `ghost relation` is a definition. A `procedure` is a piece that several actions share.
- An `invariant` is a help for the proof: what else always holds, from which the theorems follow. For each action the
  solver shows that if everything holds before the step, it holds after it: 672 conditions, for 20 actions and the
  start.

**What is believed.** `run.sh proof` believes the solver (cvc5), and Veil's translation for it. `run.sh kernel`
believes neither: Lean checks the solver's proofs step by step, and then no theorem uses anything but Lean's three
usual axioms. It is there for the day the model or Veil's version changes; the solver has not been wrong so far. What
no proof can tell is whether the model is about the app. That is what the recorded runs are for.

## Recorded runs

`src/features/messaging/state/ForkHistoryRuns.test.ts` is an ordinary test. It drives the real event handlers,
commands and message store with pages of four messages, and lets everything happen in a random order: messages arrive
late, pages overtake them, the reader scrolls and jumps, the connection drops. It asserts the theorems itself. With
`HISTORY_OUT` it also writes down every step, in the model's words, and the window after it:

```bash
# In the dev container, in fluxer_app; two thousand runs take three seconds.
HISTORY_RUNS=2000 HISTORY_OUT=formal/history/.runs/web.txt pnpm exec vitest run --config vitest.fork.config.ts src/features/messaging/state/ForkHistoryRuns.test.ts
# On the host, from the repository's root; twenty seconds:
fluxer_app/formal/history/run.sh runs fluxer_app/formal/history/.runs/web.txt
```

`HISTORY_RUNS` is how many runs (1,000 if not given) and `HISTORY_SEED` which: the same seed gives the same orders. A
line of a recording is

    applyOlder 1 | ready moreAbove moreBelow belowEnd | 3 4 5 6 | 2 | 7 8

The page of request 1 is put above the window. After that the window is ready, the channel goes on at both ends, and
the lower buffer reaches the channel's end. Messages 3 to 6 are shown, 2 is in the upper buffer, 7 and 8 in the lower
one. Messages have the numbers of their order. Several steps, with commas, are one where nobody can look in between; a
line without a step is something that the model does not know, after which the window must be the same.

`Runs.lean` lets the model take these steps and compares. It uses the very steps that the theorems are about, which
Veil also makes into a program. What a recording does not say (whether the app took a page to be the last one, where
it cut) is tried out. **When the model refuses a run,** the shortest ones are printed up to that line, and what the
model would show instead. This is the app without the rule `placed`, that is, as it was before tyne-chat/tyne#1424:

    run 1832
        1  post 0 false | moreAbove |  |  |
        2  post 1 false | moreAbove |  |  |
        3  post 15 false | moreAbove |  |  |
        4  newSession | moreAbove |  |  |
        5  ask 0 whole 0 | moreAbove |  |  |
        6  read 0 0 15 | moreAbove |  |  |
        7  post 9 false | moreAbove |  |  |
        8  applyWhole 0 | ready | 0 1 15 |  |
        9  hearCreate 9 | ready | 0 1 15 9 |  |
           ^ the model has no way past this line. It would show
             ready | 0 1 9 15 |  |

Either the app or the model is wrong; "When the model refuses a run" in `../README.md` says how to go on.

**What it refuses,** as a check that never refuses says nothing. Here one rule at a time was taken out of the app of
2026-12-28, for 2,000 runs (seed 1), and the model was left as it is:

| Rule taken out of the app | Runs in which the test sees a hole, a wrong order or a deleted message | Runs that the model refuses |
|---|---|---|
| none | none | none |
| `pageMustFit` | 1,210 | 994 |
| `pageKeepsNews` | 439 | 708 |
| `pageKeepsGone` | 84 | 72 |
| `oldPagesDropped` | 11 | 114 |
| `placed` | 1,816 | 1,594 |
| `presentChecks` | 8 | 19 |

The two see different things. The test asks about what is shown, up to the end of the run. The model also refuses a
step that has done no harm yet, but a recording ends earlier (unsent messages, below). For the two rarest, a thousand
runs may show only two or three: record two thousand after a change.

`run.sh runs --without placed file` asks the other way round, about a model without that rule. With `presentChecks`
out of both, all is allowed again. But a model without a rule can also just allow more: it takes nothing amiss without
`pageMustFit`, for one, as dropping a page is always allowed.

`recorded/` has a few of these runs, for `run.sh examples`: `web.txt` must be allowed, and every run in
`web-before.txt`, one for each rule, refused. To renew them after a change to the recorder's format, record again. For
`web.txt`, take a few runs that have every kind of step.

## Changing something

1. **Change the model first,** and run `run.sh proof`. If a condition fails, the log says which one, after which
   action. Either the change opens a hole (ask for the steps: add a line to `questions.txt`), or an invariant is
   missing.
2. A new rule gets a switch and a question of its own, which must fail.
3. Then the app, with an ordinary test for the case, and recorded runs of it.
4. `run.sh kernel` once, before the change is pushed.

- **A step that the model does not have** shows as a refused run, or as `no such step`. Count the kinds of steps in
  the second line of the log: what the recorder never does is not compared.
- **A new version of Veil** changes `lean-toolchain`, `lakefile.toml` and `lake-manifest.json` here and Lean's version in
  `tools/formal/veil/Dockerfile` together, and those of every other model with them. `Runs.lean` uses names that are Veil's own business.
- **An action with a mistake in it is left out by Veil,** which goes on with the others. `run.sh` calls that `broken`,
  but an editor shows ticks below the error.
- Everything that an action assigns comes one after the other: `again M := … ¬ kept M` below `shown M := …` asks about
  the new window.

## What it takes for granted

The proof says nothing if one of these is not so. Who has to keep them, and what checks that, is in
`docs/proof-assumptions.md`.

- **A page has every message in its stretch** that the server had at one moment (`read`).
- **That moment is after the app asked.** So a page that it asks for after a reconnect was read after the reconnect, too.
  A slow server can break this (tyne-chat/tyne#1504, from reading).
- **No news is lost within a session:** what the app has not heard is still on its way, unless a new session begins.

## What this does not say

- **It is about the web and desktop app.** The phone app has other code and a model of its own, `../phone-history/`.
- **Not that the message comes at all.** The theorems say that the window never claims what is not so. That the app
  goes on to ask for a page, and that everything arrives in the end, is not proved.
- **Sizes are left out:** a page may be any stretch, and the window may be cut anywhere. So nothing here says that it
  is cut at the right length.
- **Unsent messages** are not in the model. The recorder writes them down as nothing, and ends a recording when one
  gets into a buffer.
- **The connection:** a loss only delays what comes, unless a new session begins. What the gateway replays after a
  loss is taken to be complete. Members of a community with more than 250 online members may miss some
  (tyne-chat/tyne#1427, a theory).
- **Windows restored from disk,** marked `cached` until a page confirms them, and the very first connection are left
  out, as is who owns a load (`loadGeneration`).
- **What a message says** is in the other model, `../tla/Shown.tla`: edits, embeds, and which copy is newer.
- Recorded runs show that the app fits the model in those runs. They are no proof about the code.

## What it found

The model had the rules of #212, #1403 and #1406 when it was first written, as the app had them, and the theorems did
not hold: news was put at the end of the list whatever its place (tyne-chat/tyne#1424 on the web, tyne-chat/tyne#1425
on phones), and "jump to present" could take an old buffer for the newest messages (tyne-chat/tyne#1426). Each was
then seen in a test on the real code. The recorded runs found nothing more in the app, but corrected the model in
several places while the recorder was written.
