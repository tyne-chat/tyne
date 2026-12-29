# The phone's chat comes to rest

`../phone-history/` proves that what the phone shows is right, as long as nothing is loading and nothing has to be
checked. That leaves a question open: does it get there? A chat that loads for ever, or that never asks the server
what it missed, breaks no theorem of that model.

`Rest.lean` is a model of the other half in [Veil](https://github.com/verse-lab/veil), a language like TLA+'s in
Lean 4: once the network stays up and the reader does nothing more, does all loading end, with a list that was checked
since the last lost connection? What the messages are does not matter here. What matters is who ends what. The app can
have several loads on their way (opening the channel, a check, a jump to a message), and each can take the turn from the
one before (`armWindowSwap`), which then leaves the rest to it.

It is proved for any number of loads at once, and checked besides with two, where a failure shows the steps that lead to
it (tyne-chat/tyne#1425). `docs/veil.md` has what to know about Veil.

```bash
fluxer_app/formal/phone-rest/run.sh                              # the proof, and all questions
fluxer_app/formal/phone-rest/run.sh proof                        # the proof only
fluxer_app/formal/phone-rest/run.sh kernel                       # the invariants again, without believing the solver
fluxer_app/formal/phone-rest/run.sh questions no-keepsLooking    # one question
fluxer_app/formal/phone-rest/run.sh story no-keepsLooking        # the steps that led to its failure
```

## The theorems

| Theorem | In words | With two loads | With any number |
|---|---|---|---|
| `ends_well` | When nothing goes on any more, the chat is at rest: nothing shows as loading, the list was checked since the last lost connection, or the server refused, and an empty list means that the channel has no messages, or shows the button to try again. | `at-rest`, `#model_check` | `#check_invariants` |
| `comes_to_rest`, `always_comes_to_rest` | Once the outside is quiet, it gets there and stays there. So it does not go on for ever either. | `in-the-end`, `#temporal_check` | `Settles.lean` |

The outside is the network, the server's messages and the reader. They may do anything, until the step `calm`. After
it, only what the app does by itself goes on, and all that is assumed is that something does, for as long as something
can. The proof for any number also takes for granted that a new load has a name that no other has, as with numbers
(`room` in `Descent.lean`).

## The proof

| File | What is in it |
|---|---|
| `Rest.lean` | The model, its theorems, and what is always true of it (the invariants). |
| `Steps.lean` | Fifteen facts about a single step. The solver answers them. |
| `Descent.lean` | Ordinary Lean, about numbers only: what gets less again and again comes to an end. |
| `Settles.lean` | The last theorem, from the other three. No solver. |

Why it cannot go on for ever: every step makes something less. The first of these that changes gets less, whatever the
later ones do:

1. The list has to be checked, or not any more.
2. The reader scrolls, or not any more.
3. How many loads are on their way whose end can ask for another one. All can, but for a probe, and for a check of the
   newest messages that was asked for since the last lost connection.
4. No check is on its way that will bring the answer, or there is one.
5. If there is none, something is in the way of asking for it, or nothing is.
6. How many steps all loads are from their end, together with the ones that are sure to come.

The solver is believed for the fifteen facts. `run.sh kernel` checks its proofs of the invariants only. For the facts it is
too much: the one that every step makes something less (`gets_less`) does not fit into 16 GB then.

The rules are needed for it. Without `leavesIt`, all else still holds, but not `gets_less` in `Steps.lean`: a check that
has lost its turn asks for another one, and as much is to come as before. That is tyne-chat/tyne#1459.

## The rules

Each is a switch, and `questions.txt` has a question for each: without it, a theorem must break.

| Rule | In words | In the app (`lib/features/chat/providers/core/`) |
|---|---|---|
| `endsLoading`, tyne-chat/tyne#1437 | A load that lost its turn still ends the loading that it began. | `_forkSpinnerToken` in `message_sync.dart` |
| `refills`, tyne-chat/tyne#1433 | A list that runs empty though the channel is not asks for a page. | `fork_refill.dart` |
| `keepsLooking`, tyne-chat/tyne#1460 | What was not checked is checked as soon as nothing goes on. The state decides, and not an event that may come at a bad moment. | `fork_owed_check.dart` |
| `leavesIt`, tyne-chat/tyne#1459 | A check that lost its turn asks for no other. | `ownsSwap` in `message_sync.dart` |
| `dropsOld`, tyne-chat/tyne#1461 | Once a page is shown, the list from an earlier visit is dropped. | `refreshMessagesFromNetwork`, there |
| `keepsNew` | What an opening has read from the database does not go over a page that came meanwhile. | **not kept**, see below |

## What it found

- **Two checks that start each other without end** (tyne-chat/tyne#1459). Upstream's check asks for another one when it
  loses its turn, also when it lost it to a check. Only `in-the-end` sees this.
- **A check that never comes** (tyne-chat/tyne#1460), when the reader goes to a message while the channel opens. The
  repair, `keepsLooking`, took the place of what tyne-chat/tyne#1437 had added for one such way.
- **A mistake in that repair,** before it was released: after an empty page, a stored list that was shown next counted as
  checked (`seen`). The model had it as soon as it knew of `seen`, and a test on the app then failed too.
- **Not at first: the list from an earlier visit** (tyne-chat/tyne#1461). A random run of the app found it. The model
  knew only one list for each channel. With `asideOld` in it, it finds the same by itself.

Most of what it said at first were mistakes of its own, for example an opening that took the place of a list that was
shown already. Each was compared with the code, and the bugs above with a test on the app's real code
(`chat_view_model_settles_fork_test.dart` in tyne-mobile), before anything was changed.

## What it does not say

- **That the app does all this.** Tests on its real code go the ways that the model showed, but no recorded runs are
  compared with this model yet, as they are with `../phone-history/`.
- **`keepsNew` is not true of the app.** A channel that is opened again reads its stored messages, and shows them. If a
  page with nothing in it came during that moment, they would go over it. From reading only: we could not bring it
  about, as the database answers in a few milliseconds and the page would have to be asked for after the opening began.
- **No answer comes between two steps of the phone's own** (`answers`). They are microtasks, so an answer waits for them.
- **Time.** How long a pause between two tries is, is not in it, nor that it gets longer. The app's tests count the
  requests.
