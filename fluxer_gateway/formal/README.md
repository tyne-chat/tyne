# Formal checks of the gateway

A test fixes one order of events. The bugs in the gateway's handover needed an order nobody had
thought of, so these three tools search the orders instead, and the last part checks that the gateway does what
the models say (tyne-chat/tyne#1339 has what is left to do, the comparison of the two cluster modes and the
reasons). `docs/formal-verification.md` is the wider view: when such a check is worth it anywhere in Tyne, the
other tools, and where to look next.

```bash
fluxer_gateway/formal/run.sh routine                   # what a change to the gateway needs, 7 minutes
fluxer_gateway/formal/run.sh long                      # the two long Concuerror programs, 10 minutes
fluxer_gateway/formal/run.sh tla                       # models and recorded moves, 3 minutes
fluxer_gateway/formal/run.sh tla long                  # the models with the most states, 21 minutes
fluxer_gateway/formal/run.sh concuerror                # all programs, about ten minutes
fluxer_gateway/formal/run.sh concuerror ip_sweep       # one of them
fluxer_gateway/formal/run.sh eta                       # every scenario, 100 seeds each
fluxer_gateway/formal/run.sh eta slow_load 300         # one scenario, 300 seeds
fluxer_gateway/formal/run.sh eta slow_load 301-600     # the next 300
fluxer_gateway/formal/run.sh eta slow_load =7          # one seed, told step by step
fluxer_gateway/formal/run.sh moves folder              # what real nodes did (Recorded moves, below)
fluxer_gateway/formal/run.sh verus                     # who may do what in a channel, 10 seconds (Verus, below)
```

It needs Docker and git, fetches the tools at fixed versions into `~/.cache/tyne-gateway-formal`
(`FORMAL_WORK`), and runs everything in containers with a memory and a time limit, on a copy of the
working tree. One run at a time in one `FORMAL_WORK`: a second waits. TLA+ and Concuerror compare each
result with the one written down for it; some must fail (below). `UNEXPECTED` marks a result that
differs, and a scenario of eta with a failed seed. The exit status is 1 then, and 3 when a check could
not run at all.

`routine` is the proof in Verus, every Concuerror program not marked `long` in `programs.txt`, and eta's `slow_load` with 30
seeds, `account_event` with 100, `drain` with 250, `crossing` with 60, `community_join` with 30, `apps` with
60 and `resume` with 100: enough to find most of the bugs below again, going by how often they showed. By
that, tyne-chat/tyne#1363 takes about 30 runs of `routine`, tyne-chat/tyne#1370 five, tyne-chat/tyne#1379 and
tyne-chat/tyne#1380 three or four; tyne-chat/tyne#1369 and tyne-chat/tyne#1373 never showed. The models then have
to allow every move that eta made. The nightly rebase runs it after its gate, with other seeds each night, so a
failure there can be older than that night. It is on an issue, with the end of the log, and never stops the
rebase. `../AGENTS.md` ("Formal checks") says which change needs which.

## Which one

| | TLA+ | Concuerror | eta |
|---|---|---|---|
| Runs | a model written by hand | the real modules | the real gateway, two nodes |
| Orders | all | all, of a few processes | random, from a seed |
| Smallest step | what the model says | one operation on a table, one message | a whole message handler |
| Several nodes, network, clock | as modelled | no | yes, simulated |
| Good for | the design of a move, before writing it | "only if unchanged" steps on a shared table | what nobody thought of |
| Cannot show | that the code does what the model says, but for what was recorded | anything between nodes | that there is no failure |

Start with TLA+ for a change to who owns what and when. Use Concuerror when several processes write one
ETS table, atomics or a counter. Use eta after a change to the handover, or to look for new problems.

**A counterexample is a bug only once a test on the real code fails too.** The first small model showed
refusals that the real router retries. Write that test in `test/fluxer_gateway/fork/`, where it runs
every night; these tools only find what to test.

## TLA+ (`tla/`)

| Model | Of |
|---|---|
| `Membership.tla` | the move of one community between two nodes, in the mode production runs |
| `Account.tla` | the move of one account in that mode: its sessions and its presence, each of which moves by itself and has to find the other again |
| `Session.tla` | the move of one client's session while one of its communities moves too, and while the client's connection breaks and it comes back with RESUME |
| `Bouncer.tla` | the move of one community in upstream's other mode |

All ask the same: nobody is refused, nothing is lost or delivered twice, one copy is left, everything
settles; `Account.tla` also that nobody is shown as offline who has the app open, and `Session.tla` that the
client is not told that its session is gone or its community unavailable, as either makes it load everything
again. Each `.cfg` is one
question. Its first line is the expected result: `pass`, or the property that must fail (`Stuck`: nothing can
happen any more). `long` in the second line keeps it out of a plain `run.sh tla`; run those after a change to
their model. TLC writes the steps that lead to a failure to `$FORMAL_WORK/tla/<name>.out`.

- `*-before-<issue>` switch the fix of tyne-chat/tyne#`<issue>` off and must fail. If one passes, the model no
  longer sees that bug.
- `*-reached` must fail: they show that the other checks do reach the end of a move.
- `membership-drain*` are communities that the old node owns until it drains, about half of them.
- `account-join*` are accounts that belong to the new node from the join, `account-drain*` those that the old
  one keeps until it drains.
- `session-behind*` are sessions that move after the community, as in one drain, `session-ahead*` those that move
  at the join while the community stays until the drain.
- `KNOWN GAP` marks what is still open in membership mode. All need the two nodes to disagree about who
  is up, or an answer many seconds late; none has been seen in a deploy. For accounts it is an app opened in
  the second in which only one node has counted the other in: each node starts a presence, and until one has
  moved over to the other, an event reaches only one of them. For sessions (`session-ahead-unavailable`) it is a
  community that moves while the session's old process is still leaving, which takes milliseconds: the client is
  told for a moment that it is unavailable.
- `bouncer-crash` and `bouncer-graceful` fail because a community waits for ever when the only bouncer
  restarts during a move. This is why one bouncer on one host is no improvement.

**Limits:** no clock (whatever waits for a timer may happen at any moment; in `Account.tla` a process that only
stays around for a second to pass things on does so until nothing is on its way), one community, one account
with at most two apps, or one session with one community and three connections, a quorum of bouncers counted as
one, no crash of a node, no calls, voice or push. The models count events and copies, not contents, and
`Account.tla` leaves out what a presence tells about its person (status, friends) but for "offline".
`Session.tla` takes the two moves of the others as simple as it can; what a session has besides (its presence's
events, calls, the replay buffer's end) is not in it. Recorded moves keep the three membership models in step
with the code; nothing does that for `Bouncer.tla`. Change the model first, then the code.

## Recorded moves (`trace/`, `tla/*Trace.tla`, `tla/recorded/`)

A model is worth something only while the gateway does what it says. So the gateway writes down what it does
with a community, with accounts and with sessions that move, and TLC looks for a way through the model that does the same.

| Recorded | By | Checked |
|---|---|---|
| each run of eta | wrappers that `gw_build.erl` puts around some functions | after each scenario, as `<scenario>-moves` (the community), `<scenario>-accounts` and `<scenario>-sessions` |
| real nodes | Erlang's tracing, `gw_watch.erl` | `run.sh moves <folder>`, as `real-<n>-<join or drain>`, `real-<n>-accounts` and `real-<n>-sessions` |
| examples, in `tla/recorded/` | eta | `run.sh tla`, as `recorded-<name>` |

`gw_moves.erl` names the functions to look at and says what a call of each means ("the community's process took
these events"). `gw_trace.erl` turns that into lines in the words of `Membership.tla`, `gw_accounts.erl` into
those of `Account.tla`, `gw_sessions.erl` into those of `Session.tla`, and `MembershipTrace.tla`,
`AccountTrace.tla` and `SessionTrace.tla` say which step of the model each line is. Steps that nobody writes
down may happen between two lines. A line knows which others may as well have come before it, as two processes,
or two nodes, write at the same time.

A refused move is told up to the line that the model has no way past (`traces.txt` has them all). In words like
these, from a build without the fix of tyne-chat/tyne#1340:

    2    30000 ms  A sees B
    3    30500 ms  B sees A
    4    33449 ms  A loaded
         ^ the model has no way past this line

- **Either the gateway or the model is wrong.** A is the old node and B the new one; P is the community's process
  on A, Q the one that B gets from A, and C one that B loads itself. Read the line in the code. When the gateway is
  right, the model lacks a step, and all it has shown so far leaves that step out: add it and run `run.sh tla`.
  The first whole rehearsal on real nodes ended like that: the model did not know that a community stops when
  nobody has been connected to it for 30 s. TLC, exploring that (`membership-idle.cfg`), then showed that it did
  not know either that the new copy sends the events held during the move to whoever joined it meanwhile.
  The same for an account (tyne-chat/tyne#1494): an app that is closed within milliseconds can be gone before the
  presence watches its session. The presence then keeps that session for 15 s, or until another app connects, and
  takes it along when it moves; the model had it gone after the move (`recorded/account-ended-early.tla`).
- **"The model allows each line, but not that this was all"**: an event was answered "ok" and never arrived, came
  twice, or was refused where the model would not.
  Some of it is the trace's own doing: `apps` was refused when an app was closed in the moment in which it
  connected, as a session writes down that it closes a little before its process ends.
- **Not every step of `Account.tla` has been recorded yet:** a presence's move that meets a presence on the other
  node already, and an event that finds no presence or two. What the model says of those is only what was read in
  the code. That matters: the first recorded moves that the other node refused (in `resume`, 3 of 150 runs) showed that
  a presence tries again before the nodes agree, and is refused up to three times, where the model had it wait.
- `examples` have to be recorded again when the gateway or the model changes in what they show: `run.sh eta crossing
  9-9` writes `$FORMAL_WORK/traces/crossing/Traces.tla` (and `crossing/accounts/Traces.tla`); copy it and add the
  line `\* expect: pass`. The ones named `before-*` come from builds without that fix and must be refused; `run.sh
  eta` on a tree without it makes them.
- When a watched function changes its name, or a record its fields, `gw_moves.erl` crashes instead of guessing,
  and the check does not run.
- `trace-membership.cfg`, `trace-account.cfg` and `trace-session.cfg` are the gateway as it is. Their switches off
  (`LateForward = FALSE`) say whether a refused move is what the gateway did before that fix.

**Not seen:** calls, voice, what a presence tells others, and an event sent twice with the same content. On real
nodes one person stands for everybody who is connected to a community, so a frame that got lost behind the
community's process is not missed here; the rehearsal's clients notice that. For a session, an event that reached
neither it nor its client is not missed there either, as nobody writes down whom an event was for. For an account,
what each of its sessions' processes got is known, not what their sockets did with it; for a session, both.

**A recording that lacks something passes.** From 2026-12-25 to 2026-12-29 a mistake in `gw_stub.erl` kept what became
of the community's events out of eta's recordings, and all their moves passed: only the move itself was still checked
(tyne-chat/tyne#1458). Now `gw_run.erl` fails a scenario that sends events when none of its recordings has them
(`blind`). When you add a kind of line, add it there.

The recorder can be wrong too. The first sessions recorded on real nodes were nearly all refused, because a client
got the same news from several communities at once, and because a trace ended between the events that a RESUME
brings and its answer. When a check refuses almost every trace, look there first. A single refused trace can be the
recorder too: one ended right after that answer, 0.02 ms before the client was told of its community
(tyne-chat/tyne#1420). Look in the raw recording for what the trace lacks.

On real nodes `gw_watch.erl` starts before the gateway, whose code and image stay as they are:
`ERL_AFLAGS="-pa <folder> -run gw_watch start <folder>"`, with the folder's `.erl` files compiled in it, writable,
and shared by all nodes, which must run on one host. The maintainers' handover rehearsal does this.

## Concuerror (`concuerror/`)

`gateway_orders.gleam` holds the programs, `programs.txt` what each must give, `stubs/` stand-ins for two
modules that would reach further. The tool stops at the first order that fails and prints its steps
(`$FORMAL_WORK/concuerror/<name>.txt`), with file and line.

- It is a fork of parapluu/Concuerror that knows `atomics`; `concuerror.patch` adds the table operations
  and the process flag that the gateway uses, makes timers of 10 s and more never fire (housekeeping
  timers re-arm themselves, so a program would never end), and drops a coverage plugin.
- `sys` calls do not work: it lacks `monitor/3`.
- Every process, message and time limit multiplies the orders; past 300,000 (five minutes) a program is of
  no use. Two processes that always act one after the other should be one, and two questions are two
  programs. Wait for the processes you know before you look for others with `others()`.
- Check a new program by breaking the code on purpose: `move_called_off` and `move_called_off_call_changes`
  fail within seconds without the fix of tyne-chat/tyne#1343. A program that waits too little, or looks
  before everything has ended, passes or fails for the wrong reason; ours did so more often than the gateway.
- `ip_killed` and `gate_killed` fail for a process killed between two adjacent steps. Nothing in the gateway
  does that, so they have no issue; they are here so that a change that makes it matter is noticed.

## eta (`eta/`)

Two simulated nodes run the gateway's own processes in one Erlang VM. eta rewrites the compiled modules
(`gw_build.erl`) so that it decides who runs next, how long a message takes and what time it is.
`eta_rig.gleam` boots 19 of the gateway's supervised children on a node and plays the people connected to
it, each with the gateway's own `gateway/socket.gleam` and a client that comes back with RESUME;
`gw_stub.erl` is NATS and the API. A scenario is a script of what happens when (`gw_run.erl`), and
`gw_sut.erl` judges the end: every event answered "ok" reached whom it was for, once, and nobody was told that
their session is gone or the community unavailable; or the copy that is left has every change.

- eta never stops a process between two steps of its own code, though a busy machine does. `halts/0` in
  `gw_build.erl` lists the places where one call in four waits up to 10 or 30 ms. Without the first, eta never saw
  tyne-chat/tyne#1341 in 900 runs; with it, `crossing` does in about one of 13. The second is in the process that
  asks for a session's presence: with it, the recorded moves of `apps` showed tyne-chat/tyne#1370 once in 300 runs.
  The third is in the one that passes a session's answer to RESUME on, for tyne-chat/tyne#1379.
- A scenario can hide what it finds. `resume` broke connections at random moments, and reached tyne-chat/tyne#1379
  8 times in 1,200 runs without failing once: each time the next break came before the client could be told. Now one
  break is aimed at the handover (`drop_rejoined`) and none follows it. When a scenario does not show a bug that you
  know, look for it in `traces.txt` before you add seeds.
- Not more than 700 seeds in one go: later runs in one VM lack the lines that say which node knows which (not
  looked into), and TLC needs more memory for so many sessions than it gets.
- One seed gives one schedule, until something is compiled again: a seed only means something for one
  build. So the first failure of a run is told at once, step by step; look at that before anything else.
  If `=seed` then passes in the same build, suspect the rig: a schedule that does not repeat was changed
  by something in real time.
- How many seeds it takes to see a bug: without the fixes, `slow_load` failed for 22 of 60 seeds,
  `account_event` for 16 of 200, `drain` for 3 of 250, `crossing` for 15 of 200 and `community_join` for 12 of 60.
  `resume` failed for 44 of 60 without the fix of tyne-chat/tyne#1378 (`drain` for 28 of 40), for 2 of 600 without
  that of tyne-chat/tyne#1379, and showed tyne-chat/tyne#1380 only in its recorded moves, for 2 of 700. Without the
  fix of tyne-chat/tyne#1457 `slow_load` failed for one of 600, but its recorded moves were refused for 3 of 120. A
  pass of ten seeds says little: seed 406 of `account_event` showed that the first fix of tyne-chat/tyne#1337 lost an
  event itself.
- "not repeatable" should be 0 (3 in 2,000 on a busy machine, not looked into). It counts the runs in
  which something outside eta answered in real time: usually the code server, for a module that
  `gw_run.erl` did not load beforehand, or a call that another scheduler of the VM answers.
  `logger:set_primary_config(level, warning)` in `gw_run:setup/0` makes eta say which.
- Keep a scenario sparse. With hundreds of events about one seed in four ran differently the second time,
  for a reason not found.
- `eta.patch` keeps a process's `DOWN` behind the messages it sent before, as Erlang promises between two
  nodes (without it the rig reported losses that cannot happen), and stops eta from asking the real VM
  about a timer that has fired. It also closes a race that ran a remote call on the caller's node, in
  about one `drain` in 250: a refusal that no gateway gave (`guild_not_found`, logged by the wrong node).
- An id decides which node owns a community or an account: `gw_run:owners([2000000001, ...])` says which.
- The rig starts the children of `app/supervisor.gleam` by hand. When upstream changes them, or a type in
  `test/support/`, it stops compiling: compare the list in `eta_rig.gleam` with that file.

## Verus (`verus/`)

Not about orders: a proof that the gateway's Rust for who may do what in a channel is right, for guilds of any size.
It reads the gateway's own code, which carries the steps of the proof in comments that begin with `//@`.
`verus/README.md` says what is proved and what is not, and what to do when it fails. In a rebase, take upstream's version
of the code and leave out the `//@` lines that no longer fit.

## What they found

| Issue | What | Found by |
|---|---|---|
| tyne-chat/tyne#1336 | the app waited for a connection attempt it had given up | reading, while modelling |
| tyne-chat/tyne#1337 | a session waited for a presence that had moved in the same moment | reading; eta on a whole handover |
| tyne-chat/tyne#1338 | a node joined as a cluster of one before its first DNS answer | reading |
| tyne-chat/tyne#1340 | two copies of a community that loads slowly, and the older one won | TLA+; eta, on its seventh seed |
| tyne-chat/tyne#1341 | an event right behind a community's move was lost | TLA+; later eta's `crossing` |
| tyne-chat/tyne#1342 | the same for an account's events | eta |
| tyne-chat/tyne#1343 | people stayed in a call after a community died during a move that was called off | Concuerror |
| tyne-chat/tyne#1363 | our fix of #1340 refused a request that waited for the load | recorded moves |
| tyne-chat/tyne#1364 | a session that rejoined at once got an event twice | eta and its recorded move |
| tyne-chat/tyne#1369 | a session that moved while it connected or joined was dropped a second later | TLA+ (its presence); reading (its communities) |
| tyne-chat/tyne#1370 | the news that a presence has moved overtook its answer, and the session stayed with the old one | TLA+ |
| tyne-chat/tyne#1373 | the same news came late, and the session left its new presence for a moment | TLA+ |
| tyne-chat/tyne#1378 | a session that moved right after a community of it told the client that the community is unavailable | TLA+; later eta's `resume` and `drain`, and the recorded moves of real nodes: 91 times in 183 |
| tyne-chat/tyne#1379 | a client that came back while its session moved was told that the session is gone | TLA+; later eta's `resume` |
| tyne-chat/tyne#1380 | a session connected to its presence twice, and the old node's copy came back | recorded move of `resume` and TLA+ |
| tyne-chat/tyne#1457 | our fix of #1363 ran a change that the API had given up on, after newer ones, which it undid | eta's `slow_load`, in a nightly run; a recording of real nodes had it before |
| tyne-chat/tyne#1470 | our fix of #1378 moved sessions it had not waited for, when the drain started during its wait | recorded moves, in a nightly run |

`test/fluxer_gateway/fork/` has a test on the real code for each of the gateway's.
