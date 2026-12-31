# Proving Rust itself

How to show that a piece of Rust in Tyne is right for every input, and not only for those that a test tries: which tool,
what each of them could do with our code, and what their messages mean. When a proof is worth it at all is in
[`formal-verification.md`](formal-verification.md).

Nearly all of this comes from one trial, on 2026-12-31: the gateway's rule for who may do what in a channel (`evaluate` and
`grant_of` in `perm_core/src/eval.rs`). `grant_of` walks two sorted lists side by side, with two `peekable()` iterators. No
bug was found. The proof in Verus has since grown to the whole way from a guild's roles and a channel's stored rules to the
answer, and is the only one in the repository (`fluxer_gateway/formal/verus/`).

**Keep it up to date:** when a tool surprises you, or a new version can do more, change this page.

## Which tool

Four questions decide, in this order:

1. **Does the order of events matter?** Then none of the tools below fits. Loom and Shuttle run Rust with threads, and
   TLA+ checks the design ([below](#when-threads-matter)).
2. **Whose code is it?** Upstream's must stay as it is. That rules out Aeneas for most of it, and code written for the prover.
3. **Does size matter?** A slip in walking two lists shows with two or three entries, and Kani tries all of those. A stored
   answer that is not worked out anew, or a limit in the code, shows later.
4. **How much do you have to trust the answer?** Verus, Creusot and Kani ask you to believe their solver. Lean's small kernel
   checks every step again.

Then take them in this order, and stop where a mistake made on purpose no longer gets through:

1. **A property test against a slow, simple version.** Always first, and often enough. If you cannot say the property, you
   cannot prove it either, and a wrong one usually fails within seconds.
2. **Kani, on short inputs,** where one odd bit pattern matters that random inputs may never hit; also for "never panics,
   never overflows" on a few bytes, and for `unsafe`. Hardly any proof work.
3. **Verus, for any size,** if a wrong answer is costly and hard to notice. Start with one loop. The way from there to the raw
   data took eight times as many lines, and showed what the loop's callers have to keep.
4. **Aeneas and Lean,** for a rule of ours, small and pure and written with plain loops: when a Lean model of it is there
   already and the question is "is this code the same?", or when no solver should have to be believed.

What each of them proved of the loop:

| Tool | Upstream's loop as it is? | For | Work | Each run | Trusted besides the tool |
|---|---|---|---|---|---|
| Verus | yes; `iter().peekable()` is spelled `peekable(iter())` | any length, all of `evaluate` | the loop's invariant, 5 short lemmas | 1 s | two sentences about `peekable` and `peek`; permissions and roles as plain numbers |
| Creusot | yes, to the letter | any length, the loop | much the same | 2 s, a refusal 10 s | the same two and `next`, written into a copy of its library |
| Aeneas and Lean | no, only written again with indexes | any length, all of `evaluate` | 250 lines of Lean | 12 s, and the translation | nothing |
| Kani, induction by hand | the body moved into a function by a script | any length, the loop | the most | 40 s | that its parts make an induction |
| Kani, also through Bolero | yes | two rules and two roles in 21 s, four and four in 160 s | a few lines | as said | nothing |

Each of them refused all the mistakes planted in the code it had proved. All of them take for granted that both lists are
sorted and name nothing twice, which was only read in the code then. The proof in the repository shows that too.

**The ordinary tests were as good here.** Upstream compares this crate with a slow reference on random changes. Of eleven
mistakes made on purpose (six in this rule, five in `Slicer::evaluate`, which works it out for 64 sets of roles at once)
they caught all eleven, in about ten seconds each. What the proof adds is "for any size", and that it says why.

## Property tests

The hard part is a rule that you can check without writing the code again. Three kinds usually work:

- **Fast equals slow:** compare with a version that is plainly right, however slow it is (`perm_core/src/reference.rs`).
- **There and back:** decoding gives what was encoded.
- **Always true:** the list stays sorted, nothing comes twice.

**A random test can be green and test nothing.** Our first Bolero harness drew role numbers from all 32 bits, so a rule was
hardly ever about a role that the member had, and it passed with a loop that forgets every rule. Draw from few values, so
that they meet, and plant a mistake before you believe a green test. The same harness under libFuzzer found that mistake
within its minute, and Kani in 27 s.

**Go past the limits in the code, not only past the tool's.** The gateway keeps up to four roles in place and moves to the
heap with the fifth. A check of up to four roles never sees that.

**What random inputs miss:** a mistake for only one role number and one set of permissions got past 111 million runs of the
fuzzer. Kani found it in 18 s.

[Bolero](https://github.com/camshaft/bolero) runs one harness as an ordinary random test, under a fuzzer, and as a Kani proof
for short inputs. Under the fuzzer it needs a crate of its own: other test files of the same crate no longer link.

## Kani

Kani is CBMC for Rust: it unrolls loops up to a limit and asks a solver for an input that fails. Without loops its answer
holds for every input.

- **It grows fast.** The gateway's pass over all channels took 45 seconds with one channel, 4 minutes with two and 14½ with
  three. So measure one, two and three before you ask for more. The first version of that question did not fit into 14 GB.
- **It knows no clock.** A hash table that takes its seed from the time needs a fixed one for the check.
- **Loop contracts (0.69.0, experimental) did not manage our loop.** They take no `while let`. Calls in an invariant can
  lose their arguments, which only the log says. Each write through a pointer is looked up in 65,536 entries (`--cbmc-args
  --object-bits 8` helps). With `loop_modifies` the iterators' nameless temporaries are "not assignable", and without it
  they are guessed wrong.
- **Induction by hand works,** without them: let Kani start the loop's body in any state that the invariant allows. Read each
  place of such a list only once, or it does not finish.

## Verus

- **It needs no change in upstream's code.** Its lines are comments in upstream's files, and a script joins them with the
  rule and the lemmas to one file for Verus. The other way, with the proof lines kept in the script, was tried first: no
  conflict in the nightly rebase is possible then, but nobody who reads the code sees what it relies on. What either costs
  is a repair when upstream rewrites a function.
- **It proves less than Lean does, in one sense:** the solver is believed, and so are its descriptions of the standard
  library. Lean's kernel checked the Aeneas proof, with no assumption of ours left.
- **Ask for `assert(false)`** inside the loop and behind it whenever you describe a library function yourself. If that is
  proved, your description contradicts itself, and then everything is proved.
- **End with an example** of real values, and with one claim that uses every function. All 167 pieces were proved when the
  example failed: two functions had never said how small a new table is. No planted mistake shows that.
- **Take out the proof lines one at a time, too.** It shows what each is for, and found one that nothing needed.
- **Ask who keeps the conditions.** `requires` is a demand on the callers. The loop is right if the lists are sorted, and that
  was only read at first. What the callers do was more work than the loop, and there a mistake is easier to make: a stored
  answer that is not worked out anew when a role changes.
- **Its own library** (release of 2026-12-27) describes `filter`, `filter_map`, `map`, `any`, `enumerate`, `collect`, `fold`,
  `zip`, `sort_unstable`, `BTreeSet`, `BTreeMap` and `iter_mut()`. Not `Peekable`, the binary searches of slices, `dedup`,
  `Option::map_or` and `is_some_and`, `div_ceil`, `Vec::extend`, `flat_map` or hashbrown.
- **A refusal costs more than a yes:** 22 seconds against 8 for the whole proof. One file uses one core, so mistakes to be
  refused go side by side.

**What its messages mean**

| It says | It was |
|---|---|
| no "verification results" line at all | the file was not understood, and **nothing was refused**. Never count this as a refusal: a whole row of ours was only complaints about the name of the file |
| "at this loop exit", for a `for` over somebody's iterator | the invariant has to say that the iterator keeps to the rules (`lawful(it.iter)`) |
| a promise that is there is not found | several `#[trigger]` in one `forall` are one pattern, and all of them have to turn up. Say it twice, each with its own |
| a field set through `&mut`, in a type with an invariant | `use_type_invariant(&*x)` first |

A `#[trigger]` says when the solver should think of a fact, not what the fact means. One that seldom turns up makes a true
proof fail; none can make a false one pass.

## Creusot

It does what Verus does, and has the best view of what is missing (`--why3find-arg=-X` prints the goal and all that is known
there). But a method of a foreign iterator that it does not know can only be described inside its library. It takes 2 GB and
its own image; Verus is one download of under 200 MB, and the release of Rust that it asks for.

## Aeneas and Lean

[Aeneas](https://github.com/AeneasVerif/aeneas), with Charon, translates safe Rust into Lean, where you prove things by hand.

- **It suits a small, pure rule that is written for it.** Tried on 2026-12-27 with the persona matcher's rule, written again in
  Rust (190 lines, in no app): proved to give what `Model.lean` gives for every input, and never to crash, overflow or run
  forever, in 850 lines of proof. It refused all eight mistakes made on purpose, two of which the table of cases lets through,
  but also three of four harmless rewrites. Expect to repair it with every change.
- **It stops with "Internal error"** (nightly of 2026-12-27) at a loop whose head matches a *pair* (`while let (Some(_),
  Some(_)) = …`), even an empty one, and at `peekable()`. `while let Some(x) = list.get(i)` with a `let … else { break }`
  inside is fine. The loop written that way passes upstream's tests, and was no slower. To find what it stops at, change one
  ingredient of the loop at a time: our first explanation was a guess, and wrong.
- No `unsafe`, threads or async. It needs Mathlib and a pre-release of Lean, 14 GB in all.

**When it can read only a part of the code,** write the whole model by hand, and prove each part that it can translate equal to
the model's. The model stays readable, and when the Rust changes only that bridge breaks. Tried on the same rule:

- **Fill what it cannot read with a definition, not with an axiom.** A wrong axiom can make everything provable. A wrong
  definition describes another program, and comparing it with the real code shows that.
- **Let simple Rust stand between Kani and Lean.** Kani shows that the real loop equals a slow version with plain loops, for
  short lists. Aeneas translates that same version, and Lean proves it equal to the model for any length. Both tools read one
  file, so nobody has to compare two descriptions by eye.
- **Conditions have to go all the way through.** "Assume that the lists are sorted" in Kani has to stand in Lean's theorem
  too, and somebody has to show that the callers keep it.

Verus made this chain unnecessary here. It is for what Verus cannot do, or for a solver that should not be believed.

## When threads matter

Not tried on our code. This is from their documentation.

| | Runs | Orders |
|---|---|---|
| Loom | the real code, with its locks and atomics exchanged for Loom's; much of Rust's weak memory too | all, for two or three threads and a few steps. With a limit on interruptions, all up to that limit |
| Shuttle | the same, exchanged for Shuttle's; everything happens in one agreed order | random ones, thousands of them, for parts that are too big for Loom |

They are to Rust what Concuerror and eta are to the gateway. Shuttle's scheduler PCT gives threads random priorities and
changes them a few times. A bug that needs `d` things in one order shows with a chance of at least 1 in `n × k^(d-1)` for
each run, with `n` threads and `k` steps, so you can work out how many runs are enough.

Both see a failed assertion, a panic and a deadlock. Neither can say "in the end, …": an endless loop only shows as a run
that took too many steps. For that, and for several machines, take TLA+. And both only choose the order: bring something that
judges the result, such as a slow reference.
