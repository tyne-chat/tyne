# Who may do what in a channel: a proof about the gateway's own code

`rust/crates/perm_core/src` decides for every member and channel who may see it, write in it, and so on. A mistake there
shows a private channel to somebody, or takes a channel away. Upstream tests it well, against a slow reference and on
random changes, but on small guilds. This proof says the same for guilds of any size, about the code as it is and not
about a model of it. It has found no bug.

```bash
fluxer_gateway/formal/run.sh verus           # is the proof still right? ten seconds
fluxer_gateway/formal/run.sh verus attack    # does it refuse what it has to refuse? about 15 minutes
```

| File | What it is |
|---|---|
| `rust/crates/perm_core/src/*.rs` | the gateway's code, upstream's, with our lines `//@` in nine of its files. To Rust they are comments: nothing compiles them. |
| `frame.rs` | the rule in words that a person can read, the steps of the proof, and what is taken for granted. A line `//= eval.rs: fn grant_of(` stands for that function of the gateway. |
| `proof.py` | joins the two to one file for [Verus](https://github.com/verus-lang/verus), which checks it |
| `attack.py` | plants mistakes, to see that the proof refuses them |

## What it says

Read `fn claim` in `frame.rs`, and from there upwards whatever it names: `may_here`, `may`, `said`, `for_my_role`. These
are definitions, and **only a person can say whether they are the right ones.** In words:

A guild's roles are sent anew, a member's list of roles arrives, a channel's stored rules are read. Then the answer for
each of the 64 permissions is this one, for lists of any length and in any order. (Before that, the guild may be in any
state in which its tables are in order and nothing in them is out of date without being marked. A new guild starts like
that, and the functions below keep it so.)

1. The owner and administrators may do everything.
2. Otherwise, a rule of the channel for this member decides, if one speaks of the permission; the last one, if there are
   several, and allowing over denying within one rule.
3. Otherwise, the rules for the member's roles, all taken together: one that allows is enough.
4. Otherwise, the rules for everyone.
5. Otherwise, what everyone and the member's roles may do in the whole guild.

The gateway works out "may see it", "may see who is in it" and "may read what was written before" in a second way, for 64
sets of roles at once (`Slicer`). The proof says that both ways agree for every member without a rule of their own in the
channel. The others do not take the second way.

What the functions promise each other on the way there, and keep:

- **Roles** (`roles.rs`): every role has one number for good. It may do what the last entry about it says, and a deleted
  one nothing.
- **Rules** (`channels.rs`): from any list of stored rules, `Rules::compile` makes two lists that rise and name nobody
  twice. The loop in `grant_of` and the binary searches need that.
- **Sets of roles** (`rolesets.rs`, `plan_member` in `apply.rs`): a member's set holds exactly their roles. Somebody whose
  list cannot be read is kept out.
- **Nothing is out of date without being marked** (`marked` in `frame.rs`): what a set may do in the whole guild is
  stored with it. When a role changes, each set is still right, or one of its roles is marked, or everyone's is. `finish`
  then repairs them, and afterwards every set is right.

## What it does not say

**Taken for granted.** If one of these is wrong, the proof says nothing:

- Verus and its solver, Z3. No small kernel checks them, as Lean's does.
- What Rust's library does: Verus' own descriptions, and those in part 1 of `frame.rs` (`peekable`, the binary searches,
  `dedup`, the hash table and its hash).
- `WORDS` in `proof.py`: what the gateway writes, and what Verus reads instead. Each line claims that the two mean the
  same.
- Fewer than 2³² roles and sets.

**Only read in the code, on 2026-12-31:**

- `build` (`apply.rs`) gives `Slicer` the finished plan, and members with a rule of their own go to `Exceptions`
  and not through the second way.
- `RoleSets::compacted`, and how a session gets its answers from all this (`session_row`, `session_bits`).
- Nobody has the role "everyone" in their own list. All that writes these lists in `fluxer_api` refuses it.

**Not looked at:** the web app and the phone app work out the same permissions with code of their own.

## When to run it

- **After any change in `perm_core/src/`,** also one to the `//@` lines alone. They are comments to Rust, and not to the
  proof.
- **The nightly rebase** runs it on what upstream has changed, before the other formal checks. It puts a failure on an
  issue and goes on, so an open issue about `verus` is something to read before a deploy.
- **Not needed** for the callers outside this crate: the proof doesn't look at them.

## When it fails

`run.sh verus` ends with one of these.

| Result | It means | Do |
|---|---|---|
| `pass` | the proof holds for the code as it is | |
| `changed` | `proof.py` stopped, because upstream changed a line that `frame.rs` or `KNOWN` names. The log says which. | Read the change. For a new place that makes or changes a table, ask whether the promises above still hold there. |
| `refused` | a step no longer follows | Read the change first: is the code still right? A refusal says "look here", not always "this is wrong". `b \| a` instead of `a \| b` is refused as well. |
| `broken` | Verus could not take the file as it is | Either a loop has lost its `//@` lines, or the code now uses something that Verus does not know. That needs another line in `WORDS`, or a description in `frame.rs`. |

**In a conflict, upstream's code wins, always.** Take upstream's version of the function and leave out the `//@` lines
that no longer fit; they are comments, so the gateway builds without them. Repair the proof afterwards, on an issue.
If the repair is not worth its time, take the function out of `frame.rs`, say so above, and write what is no longer
proved.

After a change to `frame.rs`, `proof.py` or the `//@` lines, run the attack as well: a proof is quickly repaired by promising less. It must refuse every mistake, `assert(false)` in every function and
loop, and `false` as a promise of each function.

## Writing `//@` lines

```rust
pub(crate) fn grant_of(grants: &[(RoleIdx, Grant)], set: &[RoleIdx]) -> Grant {
    //@ requires rules_rising(grants@), rising(set@),
    //@ ensures r == mine(grants@, set@, 0),
    // ...
    while let (Some((role, g)), Some(member_role)) = (grants.peek(), roles.peek()) {
        //@ invariant
        //@     rules_rising(rules), rising(held), // ...
        //@ decreases rules.len() - i + held.len() - j,
```

- `requires` is what every caller has to see to, and `ensures` what the function promises for it; `r` is its answer.
  `invariant` is true at the start of every round of a loop, and `decreases` gets smaller with each, so that it ends.

- In Verus a promise stands before the opening brace; `proof.py` moves it there. Its further lines are indented by four
  spaces after `//@ `, and nothing else is.
- `//@ proof { … }` and `//@ let ghost …` stand where they apply. To name what is inside a chain of iterators:
  `//@ let all =` before the chain and `//@ ; let ghost a = all; let some = all` between two of its links.
- Loops know only what their `invariant` says. `it.index@`, `it.seq()` and `it.snapshot@` are the round, what a `for` goes
  through, and how the iterator was before.
- A proof line with `assume`, `admit` or the like stops `proof.py`. What has to be taken for granted goes in part 1 of
  `frame.rs`, where it can be seen. After describing a library function there, put `assert(false)` behind a call of it.
- `cargo fmt` leaves these lines alone. `docs/formal-verification.md` ("Proving Rust itself") has what we learned about
  Verus besides, and when it is worth it.
