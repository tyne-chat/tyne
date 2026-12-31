# Formal verification in Tyne

A test tries one order of events, or one input. The checks here try many of them, or all up to a limit. This page says
when that is worth it in Tyne, which tools we use or plan to use, what we learnt about each, and where to look next.
It assumes that you know the tools in general and holds only what is particular to this project. Veil, which needs
more explaining, has a page of its own: [`veil.md`](veil.md).

It covers this repository and [tyne-mobile](https://github.com/tyne-chat/tyne-mobile). How to run the gateway's checks
and read a failure is in `fluxer_gateway/formal/README.md`, for a message on the screen in
`fluxer_app/formal/README.md`, for the history around it in `fluxer_app/formal/history/README.md`. What is left to do
there is on tyne-chat/tyne#1339 and tyne-chat/tyne#1405.

**Keep it up to date:** when you try a tool, add a check or rule something out, change the tables below in the
same commit.

## Look for it, as you look for lint rules

When you design a feature, fix a bug, review a change or audit code, ask whether the shape is one of these. In
December 2026 this way of looking led to about 15 confirmed bugs, nearly all in code that had tests and was in
daily use.

**It fits when**

- **the bug needs an order.** You explain it, or the fix, with "if B arrives between ...". So do most bugs that
  "cannot be reproduced", and those that were fixed once and came back.
- **state changes hands or has two copies:** gateway nodes in a deploy, two windows or devices, an optimistic
  row and its echo, a cache and its source.
- **something is read, awaited and then written,** without a transaction, a lock or a condition on the write.
- **answers can come late.** The commonest bug in our clients is a late answer that overwrites newer state.
- **a pure function has a reference to compare with:** decode undoes encode, a fast query equals a slow one, a
  reducer equals a plain set, a parser never panics.
- **the code argues instead of checking:** "this cannot happen, because ...", or a delay that is "long enough".

**It does not fit when**

- one ordinary test shows the bug. Write that test.
- the bug has a shape in the source (a missing guard, a wrong call). A lint rule finds every other place too
  (`AGENTS.md`, "Reviews and fixes").
- the cause is in what a model has to assume: an operating system, a real network, a renderer, a driver, a
  timeout chosen too short. That needs a device, a rehearsal or a fault injected on purpose.
- the database already decides in one statement with a condition.
- the requirement was wrong, or the text, the layout or the design.
- it is a thin layer over somebody else's library (libvips, FFmpeg, system APIs). Use a fuzzer or a sanitizer.
- we do not run the code: upstream's bouncer mode, for one.
- a failure is harmless, is seen at once and heals by itself.

When nothing fits, that is the usual result, and there is no need to mention it.

**When something fits,** take the cheapest step that can show the bug, in this order:

1. An ordinary test that tries every order of a few steps.
2. A property test against a small reference.
3. The real code under a scheduler or simulator that chooses the order.
4. A model, when several parties hold state and messages can be late or lost, or when the design is not written
   yet.

Steps 1 and 2 belong in the change itself. For 3 and 4, or for a tool that the repository does not have, write a
proposal on the issue: the property in one sentence, who takes part, the tool, and which past bug it would have
caught. A new dependency needs a maintainer's yes first. What you do not follow up goes in "Where to look next".

## The tools

### In use

| Question | Tool | Where |
|---|---|---|
| Is this design of a move or a protocol right, before it is written? | TLA+ with TLC | `fluxer_gateway/formal/tla/` |
| Does the gateway still do what the model says? | recorded moves, checked by TLC | `fluxer_gateway/formal/trace/`; from eta and from the real nodes of the maintainers' handover rehearsal |
| Does an app show what the server has, in the channel, its pins and my mentions, in whatever order its news arrives? | TLA+ with TLC, and recorded runs of both apps and of the real server | `fluxer_app/formal/` |
| Does a rule hold for any number of messages, and is that rule what the app does? | Veil: a model in Lean 4 with a proof, and recorded runs of the app, which the same model checks as a program | no message is missing between two that are shown: `fluxer_app/formal/history/` for the web app (tyne-chat/tyne#1405), `fluxer_app/formal/phone-history/` for the phone app (tyne-chat/tyne#1425) |
| Does it ever end, and end well? | Veil's `#model_check` and `#temporal_check` (Lasso) up to a size, and a proof for any | the phone's chat comes to rest after a lost connection, however many loads are on their way: `fluxer_app/formal/phone-rest/` |
| What goes wrong with the whole gateway, on two nodes, in orders nobody thought of? | eta | `fluxer_gateway/formal/eta/` |
| Is every order of a few processes on one shared table right? | Concuerror | `fluxer_gateway/formal/concuerror/` |
| Does a state machine equal a small reference, one step after the other? | Gleam: `test/property/` with `gen.gleam` (upstream's; `FLUXER_PROPERTY_SEED`, `FLUXER_PROPERTY_CASES`). Rust: proptest | `fluxer_gateway/test/property/`, `fluxer_gateway/rust/crates/*/tests/` |
| Can two async operations in the app lose each other's write? | start the second one 0, 1, 2 ... turns after the first, on the real code | tyne-mobile, `test/core/database/daos/*_dao_fork_test.dart` |
| Does a small pure function with a clear rule keep it for every input, and do its copies in two languages agree? | Lean 4: a model with proofs, which writes a table of cases that the tests of both copies must match | `fluxer_common/js/fluxer-schema/formal/`: who a message goes out as (tyne-chat/tyne#1385) |
| Is upstream's own Rust right for lists of any length? | Verus: proof lines in comments between the lines of the code, checked by a solver | who may do what in a channel: `fluxer_gateway/formal/verus/` |
| Does a parser survive any bytes? | cargo-fuzz (upstream's targets; nothing here runs them regularly) | `fluxer_media_proxy/fuzz/`, `fluxer_common/js/fluxer-markdown-parser/rust/fuzz/` |

### Planned

Nobody has tried these on Tyne beyond what the last column says.

| Tool | For | What we know |
|---|---|---|
| fast-check, with its scheduler | the API's "read, then write" places; the web app's stores | The best next step outside the gateway. Not a dependency yet. It only orders promises that go through it. "The API", below. |
| Kani | small, pure Rust | Tried once: no panic in the parser of issue links (`fork_issue_links.rs`) for every input up to 9 bytes, in about a minute. Strings are slow, so keep inputs to a few bytes. No threads, hardly any async. Good for rules made of bits and for short lists; for any length see "Proving Rust itself", below. |
| [Aeneas](https://github.com/AeneasVerif/aeneas) with Charon | a small, pure rule in Rust, written for it with plain loops | Translates the Rust itself into Lean, so there is no model that can drift. No `unsafe`, threads or async. Tried on 2026-12-27 with the persona matcher's rule, written again in Rust (190 lines, in no app): proved to give what `Model.lean` gives for every input, and never to crash, overflow or run forever, in 850 lines of proof. The proof refused all eight mistakes made on purpose, two of which the table of cases lets through, but also three of four harmless rewrites: expect to repair it with every change. It needs Mathlib and a pre-release of Lean, 14 GB in all. Upstream's Rust suits it less: it stops with an internal error at some of its loops, and a change by upstream can break the proofs. "Proving Rust itself", below. |
| [Bolero](https://github.com/camshaft/bolero) | a comparison with a slow reference | One harness runs as an ordinary random test, under a fuzzer, and as a Kani proof for short inputs. Tried the same day. Under the fuzzer it needs a crate of its own: other test files of the same crate no longer link. |
| CBMC | the C checks of GIF and APNG files | They walk plain bytes and call almost nothing, so they should suit it. |
| Loom, Shuttle | Rust with its own locking or atomics | Loom tries all orders, Shuttle random ones for what is too big for Loom. |

### TLA+, Veil or plain Lean?

[Veil](https://github.com/verse-lab/veil) 2.0 has models like TLA+'s, inside Lean 4. The first real one is "no holes
in the history" (`fluxer_app/formal/history/`): 20 actions, six theorems and 25 invariants. The second, the same for
the phone app (`phone-history/`), is about twice that. Before them came a toy with the same question, for a
comparison: Veil v4.36.0 on Lean 4.36.0, and TLC on the same model with 8 cores; both found the same number of states.

| | TLC | Veil | plain Lean |
|---|---|---|---|
| finds the order that breaks a rule | yes, up to a size (7 messages: 26 s) | yes, up to a size (7 messages: 20 s, 16 with other settings, after about 10 s of compiling) | no |
| proves a rule for any size | no | yes: the toy in 7 s, the history in two minutes, or six if Lean checks the solver's proofs too, and the phone's in five, or half an hour | yes, by hand |
| finds the invariants that the proof needs | no | `#updr` found all seven of the toy in 3½ minutes, from the two rules alone. Those of the history were written by hand, from what failed. | no |
| "in the end, ..." | up to a size | up to a size (`#temporal_check`): 25 million states in twenty minutes, and not the history's, which did not finish. For any size a proof whose single steps the solver does (`docs/veil.md`, "For any size") | by hand |
| checks recorded runs | yes, ours are built on it | nothing ready-made, but the model is also a program: `Runs.lean` does it for the history, 2,000 runs in 20 s | a table of cases |

- **Veil** when "for any number of" matters and the rule can be said with "for all" over relations and an order. Not
  tried, but of the same kind: synced settings on any number of devices, `RetryingLock.ts` with any number of holders,
  and how the gateway's nodes agree on who is up.
- **TLA+** when few parties take part and the difficulty is in mailboxes, timers and crashes, as in the gateway's models.
  Nothing we have needs to move.
- **Plain Lean** for a pure function, and for counts, such as reactions: by its guide, Veil's search for invariants only finds
  "for all" clauses, and a count is not one. Not tried.

**Did the proof earn its place?** The bugs that the history's model showed (tyne-chat/tyne#1424 to #1426) need three
messages and ten steps at most, so TLC would have found them too. The phone's led to nine more (tyne-chat/tyne#1428 to
#1436), some while it was written and some because a theorem failed, again all of them small. What the proof adds is
the end of the search: no larger case is left to wonder about, and the invariants say why each step is right.

**Before you use Veil, read [`veil.md`](veil.md):** how to start a model, how to write steps and proofs, and what its
messages mean, which is often something else than they say. If you remember only two things: a step with an error is
left out and the rest gets its ticks, and the solver is believed unless the top of the file says otherwise.

### Proving Rust itself

Tried on 2026-12-31 on a copy of the gateway's rule for who may do what in a channel (`evaluate` and `grant_of` in
`perm_core/src/eval.rs`). `grant_of` walks two sorted lists side by side, with two `peekable()` iterators. No bug was found.
Verus was the best fit, and its proof has since grown to the whole way from a guild's roles and a channel's stored rules to
the answer. It is the only one in the repository (`fluxer_gateway/formal/verus/`). What each tool proved of the loop:

| Tool | Upstream's loop as it is? | For | Work | Each run | Trusted besides the tool |
|---|---|---|---|---|---|
| Verus | yes; `iter().peekable()` is spelled `peekable(iter())` | any length, all of `evaluate` | the loop's invariant, 5 short lemmas | 1 s | two sentences about `peekable` and `peek`; permissions and roles as plain numbers |
| Creusot | yes, to the letter | any length, the loop | much the same | 2 s, a refusal 10 s | the same two and `next`, written into a copy of its library |
| Aeneas and Lean | no, only written again with indexes | any length, all of `evaluate` | 250 lines of Lean | 12 s, and the translation | nothing |
| Kani, induction by hand | the body moved into a function by a script | any length, the loop | the most | 40 s | that its parts make an induction |
| Kani, also through Bolero | yes | two rules and two roles in 21 s, four and four in 160 s | a few lines | as said | nothing |

Each of them refused all the mistakes planted in the code it had proved. All of them take for granted that both lists are sorted
and name nothing twice; that was only read in the code.

- **Verus needs no change in upstream's code.** Its lines are comments in upstream's files, and a script joins them with the
  rule and the lemmas to one file for Verus. The other way, with the proof lines kept in the script, was tried first: no
  conflict in the nightly rebase is possible then, but nobody who reads the code sees what it relies on. What either costs
  is a repair when upstream rewrites a function.
- **Verus proves less than Lean does, in one sense:** the solver is believed, and so are its descriptions of the standard
  library. Lean's kernel checked the Aeneas proof, with no assumption of ours left.
- **Ask for `assert(false)`** inside the loop and behind it whenever you describe a library function yourself. If that is
  proved, your description contradicts itself, and then everything is proved.
- **End such a proof with an example** of real values, and with one claim that uses every function. All 167 pieces were
  proved when the example failed: two functions had never said how small a new table is. No planted mistake shows that.
- **Ask who keeps the conditions.** The loop is right if the lists are sorted, and that was only read at first. What the
  callers do was more work than the loop, and there a mistake is easier to make: a stored answer that is not worked
  out anew when a role changes.
- **Verus' own library** (release of 2026-12-27) describes `filter`, `filter_map`, `map`, `any`, `enumerate`, `collect`, `fold`,
  `zip`, `sort_unstable`, `BTreeSet`, `BTreeMap` and `iter_mut()`. Not `Peekable`, the binary searches of slices, `dedup`,
  `Option::map_or` and `is_some_and`, `div_ceil`, `Vec::extend`, `flat_map` or hashbrown.
- **What Verus' messages mean.** "At this loop exit" for a `for` over somebody's iterator: the invariant has to say that the
  iterator keeps to the rules (`lawful(it.iter)`). A promise that is there and not found: several `#[trigger]` in one
  `forall` are one pattern, and all of them have to turn up, so say it twice, each with its own. A field set through `&mut`
  in a type with an invariant: `use_type_invariant(&*x)` first. No "verification results" line at all: the file was not
  understood, and nothing was refused.
- **Aeneas (nightly of 2026-12-27) stops with "Internal error"** at a loop whose head matches a *pair*
  (`while let (Some(_), Some(_)) = …`), even an empty one, and at `peekable()`. `while let Some(x) = list.get(i)` with a
  `let … else { break }` inside is fine. The loop written that way passes upstream's tests, and was no slower.
- **Creusot has the best view of what is missing** (`--why3find-arg=-X` prints the goal and all that is known there), but
  a method of a foreign iterator that it does not know can only be described inside its library. It takes 2 GB and its own
  image; Verus is one download of under 200 MB, and the release of Rust that it asks for.
- **Kani's loop contracts (0.69.0, experimental) did not manage this loop.** They take no `while let`. Calls in an invariant can
  lose their arguments, which only the log says. Each write through a pointer is looked up in 65,536 entries (`--cbmc-args
  --object-bits 8` helps). With `loop_modifies` the iterators' nameless temporaries are "not assignable", and without it
  they are guessed wrong. Induction by hand works: let Kani start the loop's body in any state that the invariant allows.
  Read each place of such a list only once, or it does not finish.
- **A random test can be green and test nothing.** The first Bolero harness drew role numbers from all 32 bits, so a rule was
  hardly ever about a role that the member had, and it passed with a loop that forgets every rule. The same harness under
  libFuzzer found that within its minute, and Kani in 27 s. A mistake for only one role number and one set of permissions
  got past 111 million runs of the fuzzer; Kani found it in 18 s. Plant a mistake before you believe a green test.
- **The ordinary tests were as good here.** Upstream compares this crate with a slow reference on random changes. Of eleven
  mistakes made on purpose (six in this rule, five in `Slicer::evaluate`, which works it out for 64 sets of roles at once)
  they caught all eleven, in about ten seconds each.

So, for a rule in Rust, in this order, and stop where a mistake made on purpose no longer gets through:

1. A property test against a slow reference, whose random inputs often meet (few role numbers, not all of them).
2. The same comparison in Kani on short inputs, where one odd bit pattern matters that random inputs may never hit.
3. Verus, if a wrong answer is costly and the answer has to hold for any size. Start with one loop. The way from there to
   the raw data took eight times as many lines, and showed what the loop's callers have to keep.
4. Aeneas and Lean for a rule of ours, written with plain loops, if a Lean model of it is there already, or if the solver
   should not have to be believed.

A model in Lean is worth it for another reason: somebody who knows the app can read it and say whether the rule is the
right one, and it can write the cases for copies in TypeScript and Dart, which none of these tools read.

### Where the tools come from

Each folder's `run.sh` fetches its tools on the first run, at a pinned version, and keeps them outside the checkout. Do
the same for a new one: a checksum for a download, a digest for an image, a commit for a repository.

| Tool | Pinned in | Fetched to |
|---|---|---|
| TLC | `fluxer_gateway/formal/run.sh`, also for `fluxer_app/formal/` | `~/.cache/tyne-gateway-formal` |
| eta, Concuerror | the same, with our patches next to it. They live in personal repositories, so the script falls back to a fork in `tyne-chat`. | the same |
| Verus | the same script: a release with its checksum, and the image with the one release of Rust that it works with | the same |
| Lean for the persona matcher | `lean-toolchain` and `run.sh` in `fluxer_common/js/fluxer-schema/formal/` | `~/.cache/tyne-lean` |
| Lean and Veil | `tools/formal/veil/Dockerfile`; `lean-toolchain` and `lake-manifest.json` of each model | a Docker image, and `~/.cache/tyne-lean/veil` |

The two versions of Lean differ because each release of Veil asks for one of its own.

### Considered and left out (December 2026)

Judged from their documentation and activity. None of them was run on our code.

| Tool | Why |
|---|---|
| Quint, P, FizzBee | TLA+ does the same, the maintainers know it, and our checks of recorded moves are built on TLC. Quint could be worth it for a model that drives TypeScript or Rust code directly. |
| Alloy | good for questions about data and permissions, poor for messages that race |
| GLA+, lockstep, PropEr, snabbkaffe | for Erlang. The first is a prototype, the second looks stalled, PropEr is GPL-3.0, and snabbkaffe does not control the order. eta and Concuerror cover the need. |
| Dafny | a language of its own, which would have to be translated into ours |
| Elle, Porcupine, Jepsen | check recorded histories of a database. Two connections with their steps ordered by hand say the same for our small transactions. |
| Tools for Dart | None that proves anything. `kiri_check` has property tests with state (not tried), and `fake_async` orders timers. |

## Keeping two things in step

A model, a second implementation and an older version all say what the code should do, but only while something
compares them with it (differential testing). Ask what can drift from what:

| These two | Compare them by | Here |
|---|---|---|
| a model and code where the order of events matters | recording what the real code does, and asking the model whether it allows that (trace validation: "A model and its recorded runs", below) | the gateway's moves, `fluxer_gateway/formal/trace/`; a message on the screen, `fluxer_app/formal/`; the history around it, `fluxer_app/formal/history/` and `phone-history/` |
| a model and a pure function | a table of cases that the model writes and the ordinary tests must match, and random cases before a larger change | the persona matcher, `fluxer_common/js/fluxer-schema/formal/` |
| one rule written twice: web and phone, or the API and a Rust service | the same inputs to both, **without the model in between** and with each side's real data | the persona matcher ("Comparing without the model" in its `formal/README.md`): 306,370 cases over the web's whole emoji table. It found differences that the model's table could not, as that knows only a few emoji. |
| the code before and after a rewrite | both on every small input: each difference must be one that you meant | `formal/before.mjs` for the same matcher: 71 million cases against any older commit |
| a state machine and a simple reference that gives the same answers | a property test on random steps | `test/property/` in the gateway |
| records of two builds that run at once | writing and reading each version of the format that both know, and a real handover between the two builds | what a deploy moves: `fluxer_gateway/test/fluxer_gateway/fork/peer_form_test.gleam`, and the rehearsal before each deploy (tyne-chat/tyne#1152) |

Keep the comparison next to the model, so that the next change can run it again. For two languages, let one side's test
write its answers to a file, one JSON object per line, and the other side's test read them. Give both the input as it
really arrives: the two apps' message boxes write the same emoji differently.

### A model and its recorded runs

A model of what happens in which order, in TLA+ or Veil, is checked in together with what compares it with the code.
Without that it says only what somebody once read in the code, and it is out of date at the next change.
`fluxer_app/formal/` is the one to copy from in TLA+, and `fluxer_app/formal/history/` in Veil. The parts:

| Part | What it is | TLA+ | Veil |
|---|---|---|---|
| the model | the rules as switches (`CONSTANTS`), so that a fix can be taken out again | `tla/Shown.tla` | `History.lean`, with its proof |
| its questions | one `.cfg` each, with the expected result in the first line: the code as it is; each bug that was fixed, which must fail; one that must fail to show that the checks get to the end | `tla/*.cfg` | `questions.txt` |
| the recorder | an ordinary fork test that drives the real code in random orders from a fixed seed, plays the other side by the model's rules, and asserts the property itself. With a variable set (`SHOWN_OUT`) it also writes every step to a file. | `ForkShownRuns.test.ts`, for lists `ForkListRuns.test.ts`, and their twins in tyne-mobile | `ForkHistoryRuns.test.ts`; for the phone `chat_view_model_history_runs_fork_test.dart` and `fork_history_recorder.dart` in tyne-mobile |
| the trace check | one line of the recording is one step of the model, and afterwards both must show the same. In TLA+ a module that extends the model, in Veil a program that calls the model's steps | `tla/ShownTrace.tla`, `tla/trace-*.cfg` | `Runs.lean`, with `Recorded.lean` |
| examples | a few short recorded runs that must be allowed, and a few from before the fixes that must be refused | `tla/recorded/` | `recorded/` |
| one command | runs the questions and the examples, compares recordings, and tells a refused run in words | `run.sh`, `trace/tell.py` | `run.sh`, with `model.sh` and `tell.py` in `tools/formal/veil/` |
| its place in the routine | the recorder is in the ordinary suite; the check before a push also records and compares when the recorded code, the model or the recorder changes | `CHECKS.md` | the same |

How to get there, and what went wrong for us on the way:

- **Write the recording in the model's words** (`ask`, `serve`, `hear`, with the copy that is shown), not in the code's. Then
  the trace check is a list of "this line is that action", and a refused run can be read by somebody who knows the model.
- **Record a step where nothing else can come between,** and what is visible after it. Then there is one way at most
  through the model for each run, and a thousand runs take seconds. When you can only watch from outside, as with a real
  server or real nodes, leave out what you did not see and let TLC look for it (`ServerTrace.tla`,
  `MembershipTrace.tla`). That takes more time and refuses less.
- **What the app does on its own can be tried out instead.** The phone's recorder writes down only what can be seen
  from outside (who asked, what the server sent, what is shown), so the app has no code for it. `Runs.lean` tries
  every way in which the model can get from one line to the next: 250 runs of 36 lines take two minutes.
- **A recording can be smaller than the run.** The phone's pages have fifty messages. Neighbours that share all that
  happens become one in the recording, which leaves about twenty, and nothing in the model can tell them apart.
- **Let the recorder's steps be as free as the model's.** What the recorder never does is not compared. Count how often each
  kind of step was recorded.
- **Let a recording say what the code believes, too, and not only what it shows.** A wrong belief can take one more step to
  reach the screen, which no run happened to take. The phone app forgot for a moment which message was the channel's last
  one, and thousands of recorded runs passed (tyne-chat/tyne#1463). Now each piece of news notes what the app took for the
  last message, and 7 of the first 272 such runs were refused: five showed two small gaps in the app, and for two the
  model lacked steps.
- **A refused run is a question, not a bug report.** Either the code or the model is wrong, and the first time it is
  usually the model or the recorder. Ask it also when nothing was wrong on the screen: one such run of the phone app,
  of a thousand, went by something that the model does not allow, and a test with that lost a message
  (tyne-chat/tyne#1432). All that the model has shown so far is about some other program until you have corrected it,
  so run its questions again.
- **When the code is wrong, close every way to that step, not only the one in the run.** The proof is about an app
  that never takes a step that the model forbids, and the run shows only one place where ours did. So:
  1. Say the step in the model's words: "the last message goes back over a stretch that the phone does not know".
  2. List all code that writes what the step changes, and all that reads it. Search for the field, not for the
     function that you have just repaired.
  3. Look at each with the values that a run seldom has: nothing stored, nothing shown, the first visit, an answer
     that failed.
  4. Let one function decide, and have all of them ask it. If the wrong way in can be recognised in the code, add a
     lint rule.
  5. Write a test for each way, see it fail without the repair, and record again.

  We did not do this for that run at first, and closed only the way that it had taken. Going through the list, once a
  maintainer had asked whether there was another, found one within minutes: a phone that has nothing stored of the
  channel. No random run had come by there. This is reading and testing, and not a proof about the code, so say what
  you went through.
- **See it refuse.** Switch each rule in the trace check's `.cfg` to its old value, and record the code from before the fix.
  Both must be refused, or the check says nothing. Write down how many runs it takes: the rarest of ours shows in
  3 of 1,000, so ten runs would have proved nothing.
- **Before the model learns a step from the code, ask what the step does to everybody else.** On 2026-12-25 the gateway's
  model learnt that a request asks the new owner when it has waited 8 s for a load in vain. Real nodes did so in one
  recording, which passed. But the API waits for 5 s only, and by then the owner had taken five newer changes, which
  the late one can undo (tyne-chat/tyne#1457). No comparison finds a bug that the model has learnt, and the model says
  nothing about the order of changes. The simulated gateway showed it four days later, as its runs are also asked what
  is left in the end.
- **Correct the model, not the check.** An exception in the trace check hides whatever else looks like it. If you need one,
  give it an issue and a `KNOWN GAP`.
- **Record again after the repair.** That is when it earned most: the first recording of the repaired phone app had 476 of
  1,000 runs refused, and five of the reasons were mistakes in the repair.
- **Clear what is not read any more** (`Closed` in `Shown.tla`). TLC takes two states for different ones if a finished
  request still remembers its news. Clearing that made the phone's model five times smaller.

**Known to have nothing that compares them:** `Bouncer.tla` and the gateway; editing a message, on the web
(`matchEditMessage` in `PersonaStore.ts`) and on phones; and the counts of reactions, with code in TypeScript and in Rust
("Where to look next").

## What we learnt, with any tool

- **A counterexample is a bug only once a test on the real code fails too.** The first small model of the gateway
  showed refusals that the real code retries. The test goes in the ordinary suite, where it runs every night.
- **A pass proves nothing until the check has found a bug that you know.** Take a fix out, or break the code on
  purpose, and see that it fails. Our own programs and recorders were often wrong at first.
- **Take each rule out, one place at a time, and see whether an ordinary test fails.** A rule of the model is often several
  lines in the app, each in a place of its own. For the phone's chat a script made a copy of the app without each of 37
  such places. Every rule was proved by then, thousands of runs had passed, and still no ordinary test noticed 18 of them.
  For each of those, write the test that fails without it. If there is none, another place does the same work: take out both,
  and say so where the code is. The search itself found tyne-chat/tyne#1463 and tyne-chat/tyne#1464.
- **Do not let the test setup be kinder than the real thing.** Ours drew a frame after every piece of news. A phone in the
  background draws none, so there the news waits, and could be taken for news of the next session (tyne-chat/tyne#1464).
- **Let something happen at every step, not at a random one.** For the phone's loads a scratch test let one event happen
  right before the first callback of a load, then before the second, and so on: some loads have fifty steps, others more
  than six hundred, and there were about twenty kinds of events. That says "nowhere" instead of "not in these runs", and
  found tyne-chat/tyne#1464. In Dart, run the load in a zone whose `ZoneSpecification` counts `run`, `runUnary` and
  `runBinary`. Let the test fail if it stops before the load does: ours gave up at 600 steps without a word, and we took
  that for the end.
- **Go through the model's variables, and ask of each which property looks at it, and which recording shows it.** The
  model of a message on the screen has a variable for the phone's database. No property looked at that, no recorded run
  said what was in it, and the recorder had an imitation of the handler that writes it. The model was wrong about it in
  five places, its README mentioned in passing that a pin can bring a deleted message back there, and millions of states
  and thousands of runs passed. With one property that looks, TLC showed the bug in seconds (tyne-chat/tyne#1475).
- **And it can go blind later.** For four days the recordings of the simulated gateway lacked the events, and every
  comparison with the model passed (tyne-chat/tyne#1458). A check of recordings has to fail when they lack what each of
  them must have.
- **Say what was searched.** "Passes for one community, two nodes and three events, without crashes" is a result.
  "Verified" is not.
- **Ask for the same few properties:** nothing is lost, nothing comes twice, nobody is refused, one owner is left,
  and everything settles **without a timeout firing**. The last one finds what a timeout hides
  (tyne-chat/tyne#1337).
- **Run it again on your own fix.** Four of our fixes had bugs of their own that every test passed: the first for
  tyne-chat/tyne#1337 lost an event in one of 600 runs, the one for tyne-chat/tyne#1340 refused a request
  (tyne-chat/tyne#1363), and the one for that ran a change which the API had given up on, over newer ones
  (tyne-chat/tyne#1457). The one for tyne-chat/tyne#1460 took a stored list for one that was checked. The phone's
  model showed that before anybody had it.
- **Let the state decide, and not the event.** Upstream's phone app asks for a check when something happens: the
  connection is back, a channel opens, a load ends. If that is a bad moment, a flag remembers it, and every other load can
  clear the flag, or set it once too often. This gave two bugs in opposite directions: a check that never came
  (tyne-chat/tyne#1460), and two that started each other for ever (tyne-chat/tyne#1459). Repairing one way after another
  (tyne-chat/tyne#1437) did not end it. What did is one question that is asked after every change: "nothing goes on, and
  what is shown is older than the last lost connection?" Look for a flag like `pending` that several places set and
  clear.
- **A model drifts from the code unless something compares them.** Recorded moves found steps that the model
  lacked, and one bug that nothing else showed. For a message on the screen they corrected the model in more than a dozen
  places and showed six bugs of the apps. Change the model first, then the code.
- **Switch off one fix at a time, and read the counterexample.** Three of our "must fail" questions failed, but with a
  neighbour's bug. The steps have to tell the story of the issue in the file's name.
- **Write down what everybody takes for granted, and ask what it needs to be true.** "Who speaks never depends on the
  order of the personas" and "a match takes only the tag" sounded obvious. Neither held in the code: three bugs
  (tyne-chat/tyne#1386, tyne-chat/tyne#1387, tyne-chat/tyne#1388).
- **A proof is about the rule you wrote, so ask whether it is the right one.** Ours first said that between the tags 🐉
  and `:dragon:` the one typed as saved speaks. It was proved, and wrong: a phone's emoji picker writes `:dragon:` and its
  keyboard 🐉, so messages that look the same would have gone out as different personas. A question about web and phone
  found that, not Lean. Before you trust a model, read what really writes its input.
- **Check what each caller asks with, not only what the function answers.** We proved that the persona shown while typing
  is the one that is sent, for one and the same text. The apps ask with two: the text as typed to show it, and without the
  spaces around it to send it. So ` \ hi` showed a persona and went out as the account (tyne-chat/tyne#1395). Now the proof
  says that those spaces never matter.
- **Prove that something happens, too.** A matcher that never matches loses nothing and has no order to depend on.
- **Lean suits a rule that is small, pure and ours,** where a wrong answer is costly. A property test finds most of the
  same bugs for less; a proof covers every input, and shows which condition is missing. Not for anything with an
  order of events.
- **Read the callers before you file.** Two functions of the app failed the test for lost writes, but their only
  caller already held a transaction.
- **Count seeds.** Ten random runs say little: some of our bugs show once in 600.
- **A check that draws new seeds each time only reports,** as one seed in thousands may fail for an old reason: the
  nightly puts the gateway's on an issue and goes on. Before a push the same check has fixed seeds, and must pass.

**Three outcomes**, as for lint findings:

| Outcome | What to do |
|---|---|
| refuted, and the real code fails | fix it, or open an issue. Never suppress it. |
| holds, within limits | write the limits next to the check |
| unknown, or a failure we accept | write it next to the check with the reason and what it would take, as `KNOWN GAP` in `formal/tla/*.cfg` does |

A vulnerability found this way goes where `.github/SECURITY.md` says, never on a public issue, in this file or
in a commit message.

## Where to look next

Found by reading the code on 2026-12-24, and mostly not tried. Look at the current code first, take a line out when
it is done, and add what you find. `#N` in the tables is tyne-chat/tyne#N: open issues first, then closed ones that
show the kind of bug.

### Gateway

The list is on tyne-chat/tyne#1339: private calls, push notifications, how the nodes agree on who is up, what a
presence tells others.

### The API (`fluxer_api/src/api/`)

| Where | Should hold | Issues | How |
|---|---|---|---|
| `channel/repositories/message/MessageDeletionRepository.ts`, `MessageDataRepository.ts` | once quiet, the index names the bucket of every stored message | #1347; #881 | scheduler |
| `user/services/UserChannelService.ts` | one DM for two people | #1345 | scheduler |
| `user/services/UserAccountSettingsService.ts` | a save that is confirmed is not lost | #1346 | scheduler |
| `persona/PersonaService.ts`, `signal_bar/SignalBarService.ts` | two changes at once both survive | #378, #307 | scheduler |
| `channel/repositories/CountedSetStore.ts` and `fluxer_messages/src/reaction_counts.rs` | the count equals the rows, once quiet | none known | TLA+: two languages, a lock and time limits of 5 and 60 s. The best fit for a model outside the gateway. |
| `channel/utils/RetryingLock.ts` | no write lands after a later holder's | #1010 | TLA+, once for all users: the lock lasts 5 s, and nothing stops a holder that is slower |
| `database/PostgresKvQueryExecutor.ts` | every way of running a query gives what `matchesWhere` and `rowComparator` give, with pages too | none known | fast-check with a real PostgreSQL |

**`executeVersionedUpdate` is not a compare-and-set:** it writes a new version and never checks the old one. A
write with a condition goes through `executeConditional`.

**A scheduler for the API** would sit in `test/InMemoryCassandraQueryExecutor.ts`, which already stands in for the
database: wait for the scheduler before each query, and two requests meet at every one. The regression test of
tyne-chat/tyne#881 (`MessageDataRepositoryEmptyBucketRace.test.ts`) does that at one point chosen by hand. To watch:

- its `executeBatch` ignores `_atomic` and runs one query after the other, so a batch that is atomic in PostgreSQL
  must be one step, or the check reports bugs that cannot happen. The same goes for `advanceRows`, one statement in
  PostgreSQL, which the executor lacks and the caller replaces by a read and a write;
- `withRetryingLock` and `ReactionWriteLock` use real timers, which the scheduler does not see. Start with code that
  takes no lock;
- through HTTP, sign-in and background queries multiply the orders. Call the service, or stop only at the tables
  that matter;
- `test/Setup.ts` installs the executor for everybody: put it back afterwards.

### The clients

| Where | Should hold | Issues | How |
|---|---|---|---|
| web, `messaging/state/PersonaReactionStateMachine.ts` | after a fresh page, the counts and "mine" equal the server's | #371, #327 | property test against a set. Pure and ours: the easiest start. |
| web, `persona/state/PersonaStore.ts`; app, `persona_providers.dart` | the last pick wins over every older answer | #369, #370; #938 | every order of the answers |
| web, `ForkLateAnswers.ts`, `ChannelMessages.ts`; app, `message_page_sync.dart`, `outbox.dart` | once quiet, the list is an unbroken piece of the history, with nothing twice. Done: what they show of one message, also in the pins and mentions (`fluxer_app/formal/`), and that nothing is missing in between (`history/` and `phone-history/` there). Also done: that the phone's chat comes to rest (`phone-rest/`). Not done: the same for the web app. | #199, #212, #701, #1409, #1424 to #1426, #1428 to #1438, #1459 to #1462 | the web's loads as in `phone-rest/` |
| web, `resolveChannelPermissions` in `PermissionUtils.ts`; app, `lib/core/permissions/channel_permission_resolver.dart` | both work out the same permissions as the gateway | | a table of cases written by `perm_core/src/reference.rs`. The rule in words is `may_here` in `fluxer_gateway/formal/verus/frame.rs`. |
| both apps, the lists with requests of their own: pins, search results, mentions, saved messages | a late answer never undoes newer news | #1412 | the model of one message, with one more kind of page |
| web, `SyncedPreferencesEngine.ts`; app, `synced_preferences_store.dart` | all devices agree in the end, and then stop saving | #281; #236, #1251 | TLA+ with two devices and one setting, then a property test of the real merge |
| app, `dart_sdk/lib/gateway_client/gateway_connection.dart` | wanted and not suspended means connected, connecting or about to try again | #1017, #1336 | random commands on `fake_gateway_socket.dart` |

### Rust and C

| Where | Should hold | How |
|---|---|---|
| `fluxer_media_proxy/src/native_shim/gif_validation.c`, `gif_timing.c`, `apng_validation.c` | no read or write out of bounds; what passes the check can be read afterwards | CBMC |
| `fluxer_common/js/fluxer-markdown-parser/rust/src/binary.rs` | decoding gives back what was encoded. The app reads this format in Dart; the fuzz target leaves it out. | property test, or a longer fuzz target |
| `fluxer_media_proxy/src/media_process/fork_mp3_repair.rs` | never panics, keeps the length, a second run changes nothing | Kani on one frame, or proptest |
| `fluxer_desktop/native/gateway-socket/`, `fluxer_media_proxy/src/coalescer/` | nobody waits for ever, and the budget is never exceeded | Loom or Shuttle |
| `fluxer_gateway/rust/crates/perm_core/src/sharded.rs` | a reader never sees half of a change | Shuttle. Its behaviour without threads is well covered by proptest. |

Not worth more work as things are: more step-by-step property tests of `perm_core`, `ml_core` and `push_core`, and
the desktop app's bindings to the operating system.
