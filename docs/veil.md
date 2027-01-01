# Working with Veil

[Veil](https://github.com/verse-lab/veil) is a language like TLA+'s inside Lean 4. You write what can happen, one step
at a time, and what must always be true. Veil then looks for an order of steps that breaks it, as TLC does, or proves
for any number of messages, devices or requests that there is none.

It is good at that and full of small surprises, most of which say something other than what is wrong. This page holds
what we ran into with our models, so that nobody has to find it twice. All of it happened to us, unless it says "not
tried" or "says Veil's guide". Whether Veil is the right tool is in
[`formal-verification.md`](formal-verification.md), "TLA+, Veil or plain Lean?".

- **Our models:** the history of a channel, without holes, in the web app (`fluxer_app/formal/history/`: 20 steps, 672
  conditions) and in the phone app (`fluxer_app/formal/phone-history/`: 29 steps, 1,440 conditions); and that the
  phone's chat comes to rest, for any number of loads (`fluxer_app/formal/phone-rest/`: 31 steps, 736 conditions, and a
  proof of "in the end"). A small one is about secrecy, with two servers in one model (`fluxer_api/formal/secrecy/`: 11
  steps, 60 conditions).
- **Version:** v4.36.0 of December 2026, on Lean 4.36.0. Veil changes every week, so a trap may be gone in the next
  one, and names that we use of its inner parts may be too. Each model pins its versions.
- **Veil's own guides** are good, and come with it: `docs/DSL-Reference.md` for the language, and one each for the
  model checker, the search for invariants and temporal properties. You can try things on <https://try.veil.dev>.

**Keep it up to date:** when something costs you more than ten minutes, write down here what it said and what it was.

## The five that cost the most

1. **A step with an error is left out, and the rest gets its ticks.** "0 failed" can mean that a step is not in the
   model at all. Only a build without an error counts. `veil.sh` and `run.sh` look at that, and you must when you read
   a log yourself.
2. **By default the solver is believed.** `set_option veil.smt.trust false` makes Lean check its proofs. It works at
   the top of the file only. Further down it does nothing and says nothing.
3. **"cannot translate Type" on every condition is not about types.** Lean gave up looking for an instance at
   `#gen_spec` and only warned. See "When Lean gives up".
4. **The lines of a step come one after the other,** and each sees what those before it changed. In TLA+ all of them
   see the old state.
5. **A rule that is never read, and a promise that nobody wrote, both look like success.** Take each rule out once and
   see the check fail.

## Starting a model

```bash
tools/formal/veil/veil.sh new fluxer_app/formal/drafts Drafts          # the files, with a small model that holds
tools/formal/veil/veil.sh proof fluxer_app/formal/drafts/Drafts.lean   # the first run builds Veil: five minutes, 7 GB
tools/formal/veil/veil.sh ask fluxer_app/formal/drafts/Try.lean        # what does this file say?
tools/formal/veil/veil.sh kernel fluxer_app/formal/drafts/Drafts.lean  # the proof, without believing the solver
```

It needs Docker and Python. The folder can be anywhere, also outside the repository for a first try. It is an ordinary
Lake project with its versions pinned, so an editor with Lean opens it too (and builds a Veil of its own there). All
models with the same versions share one Veil, and a small one is proved in seconds.

`ask` is for `#model_check`, which shows the steps to a failure, and for experiments. A question needs the model in the
same file: copy it, without `#check_invariants`.

**A module in several files.** At `end`, Veil forgets what it knows of a module, and another file that writes `veil module
Rest` gets a new, empty one of that name ("specification … has not been finalized"). `Rest.lean` has five lines before its
`end` that keep it. With `public import Rest` and `veil module Rest`, `Steps.lean` then goes on where it stopped. That is
for proofs, as nothing can be added to the model any more. It pays: Lake builds only what has changed, so the last
proof can be tried again in seconds, and not after the eight minutes that everything before it takes.

For questions with an expected answer, and for recorded runs, add a `run.sh` of three lines like those of `history/`
and `phone-history/`: `tools/formal/veil/model.sh` does the work, and its head says which files it looks for.
`tools/formal/veil/Recorded.lean` has the part of `Runs.lean` that does not depend on the model. A model that stays
gets a line in `CHECKS.md`, and a step in whatever runs the checks before a push.

**The order that works**, cheapest first:

1. Write the steps and the promises (`safety`), as the code is today, with each rule or planned fix as a switch.
2. `#model_check` with two or three messages. Read what it finds, and try each on the real code with a test. If something
   has to happen in the end, ask `#temporal_check` as well, before any proof.
3. Compare recorded runs of the code, if you can. This corrects the model, so do it before the proof is finished, and
   think of it when you choose the steps: each must be something that a recorder can see. `phone-rest/` has none yet.
4. Prove it. Most of the time goes into the invariants.
5. `kernel`, once, before a push.

**From TLA+ to Veil.** If there is a model in TLA+ already, and a proof for any size is worth the time: write the same steps
in Veil, and let both search at the same small size. They must find the same number of states, as ours did for the toy that we
have in both. Watch the lines that read what a line above has just changed (4, above). Then play the recorded runs again, as
this is a new model with mistakes of its own, prove, and delete the one that you leave: two models of one thing drift apart.
We have not moved one that is in use. If you are only guessing that a proof will be worth it, stay in TLA+, and look for the
invariant there first: TLC can start in every state that it allows, at a very small size (not tried).

## What a file looks like

The order matters, and a wrong one gives errors about something else:

| Part | Note |
|---|---|
| `module`, `public import Veil`, `set_option veil.smt.trust true` | options for the whole file go here |
| `veil module Name` … `end Name` | |
| `type msg`, `enum Kind = { latest, older }`, `instantiate tot : TotalOrder msg`, `open TotalOrder` | |
| `immutable individual placed : Bool` | a rule, as a switch. `#model_check` gets its value |
| `relation`, `individual`, `function` | the state. Everything here goes before `#gen_state`, or you get "The state of module … has already been defined" |
| `#gen_state` | |
| `assumption [rules] placed ∧ …` | the proof is for the code with all rules. After `#gen_state`, not before |
| `ghost relation` | a name for a condition |
| `after_init { … }`, `action`, `procedure` | give every variable its first value, or `#updr` warns |
| `safety`, `invariant` | |
| `#gen_spec` | without it, "specification … has not been finalized" |
| `#check_invariants`, `#model_check`, `#gen_executable`, `#gen_theorems`, `prove_temporal_by` | `kernel` puts `#gen_theorems` in the place of `#gen_executable`, so keep that line |

## Writing steps

- **Work a condition out before you change what it reads.** In `shown M := …` and then `moreBelow := … shown …`, the
  second line sees the new `shown`. That is often what the code does too, but say so. An existence over a relation
  that the same step has just changed can also make the translation fail.
- **Mixing `Bool` and conditions needs `decide`:** `shown M := decide (shown M ∨ le M c)`. Without it: "Type
  mismatch". And the step is left out (see above).
- **No `let x := decide …` that is used after an assignment:** "type still has mvars after simplification". Make it a
  `ghost relation`, which may have parameters.
- **To change a function for some of its arguments,** put the condition on the right: `stage R := if cond R then free
  else stage R`. An `if` around the assignment does not know `R` ("Unknown identifier").
- **A capital letter stands for all** (`queued M := false`), in steps and in promises.
- `any`, `without` and `require` are words of the language, also in a plain Lean file that imports a model.
- No `/-- … -/` before a `ghost relation` ("unexpected token 'ghost'"). Use `--`.
- `require` in a `procedure` is a demand on its caller, says Veil's guide, and not a condition.
- **Leave free what the code decides for reasons of its own.** Our `giveUp` can happen at any time, and `applyCheck`
  has an argument `unsure` instead of the app's reasons to be so. The model stays small, and the proof covers more
  than the code does. Making a model freer is cheap: ours was proved again in five minutes, mostly without a new
  invariant.
- **One step for what cannot be interrupted.** Where the code awaits, there are two.
- **Clear what is not read any more.** Two states that differ in it are two states for the search.

## Searching: `#model_check`

- `#model_check compiled { msg := Fin 3, req := Fin 1 } { placed := true, … } (maxDepth := 9)`. `compiled` is several
  times faster than the interpreter, once there is much to search.
- **Compiling takes longer than searching,** so a time for the whole file says little about the search. On our toy, with
  eight threads each, Veil's search is faster than TLC's:

  | Distinct states | TLC 1.7.4, with its start | Veil, search only | Veil with `Veil.ArrayAsFinset` and `HAMTMapShard` |
  |---|---|---|---|
  | 1.2 million | 4.5 s | 2.3 s, 300 MB | 1.7 s, 355 MB |
  | 7.6 million | 26 s | 20.5 s, 1.0 GB | 16 s, 1.2 GB |

  Before that, and after every change, Veil needs about ten seconds for the toy, and a minute and a half for the
  phone's model.
  The settings are `veil_set_field_representation relation Veil.ArrayAsFinset` before `#gen_state`, and
  `(seenSet := HAMTMapShard)`. `BitVecAsFinset` took less memory and 49 seconds. Try them on your own model: ours, apart
  from the toy, all ran with the defaults. Quint's authors
  [saw the same](https://quint.sh/posts/quint-and-lean) on three of four large models.
- To time the search alone, `set_option veil.modelChecker.buildOnly true` leaves the program in `.lake/model_checkers/`.
  Start it with `8 20 1` (threads first) and with its input held open, or it ends at once and says nothing.
- **"No violation" with `maxDepth` says only that.** Four of our 14 rules needed 11 to 13 steps to fail, and the
  search of everything ended at 10, after 2.9 million states.
- For a longer way, leave out the steps that the story does not need. Whatever it still finds is real.
  (`questions.txt` has a column for that.)
- All questions about a model go in one file: the first takes a minute and a half, each further one ten seconds.
- It keeps every state in memory. The whole of the phone's model did not fit into 16 GB, so its questions have limits.
- A violation is an error for Lean, so "error: build failed" is what a found counterexample looks like. "Binary exited
  with code …" is a crash, mostly for want of memory.
- **Ask one question that must fail,** such as "the reader never sees both ends of the channel". Otherwise a `require`
  that can never be true makes everything pass. (`sat trace { }` asks whether the assumptions can be true at all, says
  Veil's guide. Not tried.)
- The invariants can be asked too. It is the quickest way to see that one is false, before the solver works on it for
  minutes.

## Proving: `#check_invariants`

Every step must keep every promise and invariant, whatever state it starts in, as long as all of them hold there. Veil
makes one condition of each pair, and a solver (cvc5) looks at them on its own.

| It says | It means |
|---|---|
| ✅ | holds |
| ❌ and "Counterexample (WP)" with a "Pre-state" | from that state, this step breaks it. Whether that state ever comes up is another question |
| ❓ | the solver did not manage in time (`veil.smt.timeout`, 60 seconds) |
| 💥, "could not be discharged automatically" | something broke before the solver was asked. Not a statement about the model. `veil.sh` does not count it, but the build has failed |

**When a condition fails,** read the state and ask whether it can come up.

- **It cannot:** say why, as a new `invariant`. That is the ordinary case. Then check that this one is kept too, and
  so on.
- **It can, and the code does the same:** you may have found a bug. A test on the real code decides. Some of the
  phone's bugs came this way.
- **It can, and the code does something else:** the model is wrong.
- Several failures often have one cause. Take the simplest state first.
- An invariant that is false makes others look fine, as they may use it. So a proof counts only as a whole.
- Work on one piece with `#check_action name` or `#check_invariant name` in place of `#check_invariants`. For the
  phone that is a minute or two, and not five.
- Say it with "for all" over relations and an order, and few "exists" inside. Then the solver answers in a second or
  not at all. Counting ("there are two more") is not its business.
- Give each promise the condition under which the app makes it. Ours say nothing about a list that has not been
  checked since the connection was lost (`sure`).

**The kernel's word.** With `veil.smt.trust false` the solver has to write its proofs down and Lean checks them.
`veil.sh kernel` does this in a copy, with `#gen_theorems`, and then lists what the theorems rest on. That must be
Lean's own three axioms (`propext`, `Classical.choice`, `Quot.sound`). `sorryAx` in the list means that something was
believed. The option alone, without that list, is not enough. It takes 6 minutes where the ordinary proof takes 2, and 30
where that takes 5.

When it fails, that is seldom about the solver. It ran out of memory or time, which says nothing; or Lean cannot rebuild one
of the solver's kinds of step, which is a gap in the tool; or Lean rebuilt the step and found it wrong. Only the last would
be a bug, and we have never seen it. If a condition does not get through, write down that this one rests on the solver.

It keeps all proofs in memory: about 1,300 conditions did not fit into 16 GB, and the process was killed ("137") after
20 minutes. `FORMAL_PARTS=5` in the model's `run.sh` does them in parts. The parts use functions from inside Veil.

`kernel` does this for the conditions of `#check_invariants`. For facts about "in the end" it is much dearer: see "For any
size", below.

## When Lean gives up, or never ends

| It says | It was | Do |
|---|---|---|
| "cannot translate Type" on nearly every condition; before it one warning, "unable to synthesize LocalRProp instance for Invariants … timeout at `typeclass`" | many invariants: the search for an instance had no time | `set_option synthInstance.maxHeartbeats 1000000` on the line before `#gen_spec`, and `20000` on the line after |
| "specification … has not been finalized" after that | `set_option … in #gen_spec` loses what `#gen_spec` made | two lines, without `in` |
| everything is ten times slower after that | the option was set for the whole file, and other searches go on in vain | the same |
| "Tactic `simp` failed … timeout at `isDefEq`", or Lean uses one processor for ten minutes and says nothing | one step is too large. A `ghost relation` is copied into every place that uses it, and simplified there | say once and in front what its parts have in common: `(∃ x, page x) ∧ (A ∨ …) ∧ (B ∨ …)`, not the `∃` in each part. That made ten minutes 18 seconds |
| the same, after new switches | each `immutable individual` makes every step dearer. Twenty more broke a model that had worked | only as many as the question needs |
| "Error in action", "unable to generate wp_local_eq", "Unknown constant … wp_local_eq.pred" | the step has an error, and is left out | look further up for the first message about it |
| "Could not find native implementation of external declaration 'cvc5…'" | `lake env lean` cannot call the solver | files with `#check_invariants` are built with `lake build`. `veil.sh` does |
| "Aborting evaluation since the expression depends on the 'sorry' axiom" | something above it failed | the first error in the file |
| "Type mismatch … Stage" at a `procedure` or step | it has the name of a value of an `enum` (`free`) | another name |
| "failed to synthesize Decidable", in a step with a long `require` | an `if` or `∃` in it, or an `if` on a ghost that uses other ghosts | two steps, one for each case; or a Bool as argument, with `require (b → …) ∧ (¬ b → …)` |
| time-outs in a plain Lean file that uses the model | it lacks the limits that Veil sets inside a module | `maxHeartbeats 500000`, `maxRecDepth 1024`, `synthInstance.maxSize 4096`, as in `Runs.lean` |

**To find the slow place:** end the file after the step in question (`end Name`), with `set_option profiler true` and
`set_option profiler.threshold 3000` at the top. Lake prints nothing until a file is done, so silence says nothing.
Look at the processors: one busy is Lean thinking, all busy is the solver at work.

## "In the end, …": `#temporal_check`, and invariants by themselves: `#updr`

`#temporal_check` (Lasso) looks for a run that never gets to what should happen in the end. It is for one size, and it
looks at every state of it. `fluxer_app/formal/phone-rest/` is the example: does the phone's chat come to rest?

**Split the question first.** "It comes to rest" can fail in two ways, and only the second needs Lasso:

1. **It stops, and not at rest.** That is an ordinary `safety`: "nothing can go on any more → all is well".
   `#model_check` answers it, sooner, with the shortest way there.
2. **It goes on for ever.** Only `#temporal_check` finds that. Its ways are not the shortest: one of ours had 92,988
   steps, 12.7 MB of text. So ask it when the first question passes, and with few kinds of steps if it finds something.

**Cut off the outside.** People and networks go on for ever, so nothing ever comes to rest while they may. We have a
step `calm` that sets `quiet`, and every step from outside requires `¬ quiet`. The theorem then begins with `quiet`.

**Say the fairness once, and not for each step.** What we need to assume is "something goes on for as long as something
can". One `𝒲ℱ` for each of 15 steps says more than that, and each makes the search larger. One condition does it (from
Veil's example `EWD687a`):

```lean
temporal (only := check) [comes_to_rest]
  (□ ◇ ((⟨tick⟩ ∨ ⟨apply⟩ ∨ …) ∨ ¬ (Enabled tick ∨ Enabled apply ∨ …)))
  → □ (⌜ quiet ⌝ → ◇ □ ⌜ rest ⌝)
```

List every step that goes on by itself, and none from outside. One that is missing there can be put off for ever, and
gives a false alarm.

- **Many counterexamples are mistakes of the model.** Read each against the code, and then try it with a test on the
  real code. A bug is one that fails there too.
- **How long:** with two loads at once and 25 million product states, a quarter of an hour, after two minutes of
  compiling, and nearly all of our 16 GB. On the web's history, with two messages and one request, it had not finished
  after 28 minutes.
- **Many questions in one file** share the compiling. `questions.txt` does it for you: write `in-the-end` in place of the
  longest run.
- With an argument left out, `𝒲ℱ step`, `⟨step⟩` and `Enabled step` mean "for some". One variable for each `∀`.
- "is only proved, since its model-checking definition fails to elaborate", or "No temporal property of this module is
  model checked": nothing was checked. Often a step above has an error, and was left out.

### For any size

`#temporal_check` is for one size. For any, you prove the same property in Lean. `fluxer_app/formal/phone-rest/` is the
example, for any number of loads at once.

**Find what gets less with every step.** That is the whole idea, and the rest is work. Ours are six things, of which the
first that changes decides (its README lists them). Ask the solver early: "every step makes it less" is one property,
`gets_less`, and where it fails, the counterexample says what you have forgotten. Two hints:

- A count of all loads is not something that the solver can do. But one step changes at most two, so ask only about
  those: "for all `a` and `b`, if the others stay as they are, …". The sum over all is then ordinary Lean
  (`Descent.lean`).
- What is not a number, such as "is a check on its way that will bring the answer?", can be in the list too. It gets less
  when it goes from true to false.

**Divide the work.** The solver is good at one step and knows nothing of runs. Lean is good at the rest. So:

1. One `temporal (only := verify) [name] …` for each fact about one step, and `prove_temporal_by [name] …` for its proof
   (`Steps.lean`). The proof starts with `hInit`, `hNext` and `hInv`: the start, the steps, and all invariants. That
   these are right is what `#check_invariants` shows.
2. One for the theorem itself, whose proof leaves Veil's language (`texit`), and works with the run as a function from
   numbers to states (`Settles.lean`). A fact is there as `gets_less._proof th hass e i run`.

**A fact speaks about two states,** and the solver has to see both at once. Give what is there before the step a name, for
all values: `∀ (w : load → Int), □ (⌜ ∀ l, weight l = w l ⌝ → ◯ ⌜ … weight l … w l … ⌝)`.

**Give a run a step in which nothing happens,** `action idle { pure () }`. For Veil every run goes on for ever. Without
`idle`, one that has come to rest is no run at all, and the theorem says nothing about it. Then show that no other step
does nothing, or it could be mistaken for one that did (`steps_look`).

**See it fail,** as with every other check. Without the rule `leavesIt` in `assumption [rules]`, all 736 conditions
still hold, and so do all facts but one: `gets_less` fails, with a check in the counterexample that has lost its turn and
asks for another one. That is the bug that the rule stands for (tyne-chat/tyne#1459).

| It says | It was | Do |
|---|---|---|
| "cannot translate Type", or "cannot translate fun s s'", at the solver | an action with its arguments left out, `⟨tick⟩` or `Enabled tick` | name them: `∀ (l : load), … ⟨tick l⟩ …`, `∃ (l : load), Enabled (tick l)` |
| "cannot translate fun n __veil_theory __veil_state => Classical.propDecidable …" | the goal is an "and". Veil takes it apart and prepares the first part only | several facts, or `¬ ¬ (…)` around it, or a "for all" in front |
| "unable to prove locality", "failed to synthesize Decidable", at a `ghost function` | an `if` on a ghost that has an "exists" in it | give the function the answer as an argument, `left (d : Bool)`, and say elsewhere that `unsure ↔ d = true` |
| `veil_solve_temporal` ends with "cannot translate" all the same | a second goal, or a `Decidable` in the way | the macro `one_step` in `Steps.lean`: the same, with a few steps more |
| "maximum number of heartbeats (500000)", though the file sets more | `veil module` has set its own | `set_option maxHeartbeats` after that line |
| "137", the process was killed | Lean proves the facts side by side, each with a copy of all steps | `set_option Elab.async false`: one after the other, our fifteen take six minutes and 5 GB, and not more than 16 |
| "failed to synthesize Decidable … timeout at `typeclass`", in ordinary Lean after `classical` | Lean tries all of Veil's ways first | `set_option synthInstance.maxHeartbeats 1000000` |
| an error at a ghost with a parameter `st` | Veil calls the state so | another name |

- **The kernel's word** is dear here. Each of these facts is one theorem with a case for every step, and Lean keeps what it
  built until the theorem is done. With `veil.smt.trust false` most took one to four minutes and up to 13 GB, each in a
  file of its own. `gets_less` did not fit into 16 GB: a single one of its 30 cases took minutes and gigabytes. So `kernel`
  leaves these facts to the solver, and the model's README says so.
- There is no Mathlib, so some tactics are missing, such as `beta_reduce`. `omega`, `simp` and `grind` are there.
- **What it cost:** under three hours for the first one, much of it with the messages above. It was that quick because
  `#temporal_check` had shown the bugs before. Do that first: nobody can prove that a chat comes to rest when it does not.
- **What it adds** to two loads at once: that a third changes nothing. It found no further bug.

### Invariants by themselves

- `#updr certify` looks for the invariants. For the first small model it found all seven in 3½ minutes. By its guide
  it finds only "for all" clauses. We wrote those of the real models by hand, from what failed.

## Recorded runs

`#gen_executable` makes a program of the model: the same steps that the theorems are about. A few lines on top say
whether a recording of the real app is a way through it. `Recorded.lean` has what every model needs for that, and
`phone-history/Runs.lean` shows the rest. How to record, and what to make of a refusal, is in
`formal-verification.md`, "A model and its recorded runs".

- The names that this uses (`NextAct.extracted`, `transitionsOfLabelsRev`, `instFieldRepresentation`) are Veil's own
  business. Expect to mend `Runs.lean` with a new version, and only that file.
- Write `History.enumerableTransitionSystem` in full: there is more than one of that name.
- `letI : LogSwitch := ⟨false⟩` around a step, or it collects a log that nobody reads.
- The size is fixed in the file (`Fin 24`), and nothing is slow about that, as each line of a recording is one state
  and not all of them.
- **It found what the proof could not.** The proof says that the rules are enough, and not that the app has them.
  After the proof was done, the model refused 4 of 1,041 random runs of the phone app. Twice it was too strict, and
  had to be loosened and proved again. Once the recorder had written down the wrong thing. And once nothing wrong
  showed in the list, but the app had gone by something that the model does not allow, and a test that went on from
  there led to a list that lacked a message (tyne-chat/tyne#1432).

## Around it

- One run at a time for each `LEAN_WORK`, as the folders are shared. The others wait. Another folder there needs a
  Veil of its own: copy `base/` with hard links (`cp -al`), and it costs nothing.
- `docker run` needs `--init`, or the time limit's signal never reaches Lake, and the container goes on without you.
- Do not write into a script while bash runs it. It reads on from where it was.
- Give a run a cap on memory and time. It uses all processors that it gets.
- `.lake/` must not get into the repository or into a build's context: 2 to 7 GB.
- Veil and the Lean packages with it are Apache 2.0. The solver (cvc5) is BSD, with GMP (LGPL) and CaDiCaL (MIT)
  inside. It is downloaded from a personal account, of which there is no copy here.

## Was it worth it?

The bugs that the models showed needed three messages and a dozen steps at most. A search, TLC's or Veil's own, would
have found most of them too, without any invariants. What the proof adds is the end of the search: no larger case is
left to wonder about, and the invariants say why each step is right. A few of the phone's showed because a condition
failed, in a state that nobody had thought of.

Finding the invariants is most of the work: with all around it, the web's model took two hours, and the phone's six.
Letting Lean check the solver as well costs only the computer's time, so do it once before a push. The larger risk is
that the model is not what the code does, and only recorded runs speak about that.
