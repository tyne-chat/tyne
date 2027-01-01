# What our proofs and models take for granted

Every model, proof and test relies on something that it does not check. This page lists what we know of that: who relies on
it, who has to keep it, and what checks that they do. Why it matters, and what to do with every new check, is in
[`formal-verification.md`](formal-verification.md), "What a check takes for granted". In short: a promise that nobody keeps
makes no check fail, so look for bugs where the last column says "nothing".

Add a line in the same commit as the check that relies on it, and name it in the check's README, too. So far only those of
the two histories, of Verus and of the media proxy do that.

`history/`, `phone-history/` and `phone-rest/` are in `fluxer_app/formal/`, the gateway's models and `verus/` in
`fluxer_gateway/formal/`, `Waiting.tla` in `fluxer_media_proxy/formal/`, `secrecy/` in `fluxer_api/formal/`, and the API's
files in `fluxer_api/src/api/`.

## Promises that our own code has to keep

"Our own" includes upstream's code in this repository. A gap here is an issue of its own, or a test. Once one is closed, the
row stays, and its last column says what checks it now.

| Who relies on it | On what | Who has to keep it | What checks that |
|---|---|---|---|
| `history/`, `phone-history/` | a page has every message in its stretch | the index of buckets, in `MessageDeletionRepository.ts` and `MessageDataRepository.ts` | the index: `MessageDataRepositoryEmptyBucketRace.test.ts` (tyne-chat/tyne#881, tyne-chat/tyne#1347). The reading of a page as a whole: nothing |
| the same | a page is read after it was asked for | `fluxer_messages` | **not so:** equal requests share one answer (tyne-chat/tyne#1504, from reading) |
| the same | what the gateway sends again after a lost connection is complete | the gateway | in a deploy `Session.tla` and its recorded moves; above 250 members it may not be so (tyne-chat/tyne#1427, a theory) |
| `phone-rest/` | each request ends, well or badly | the time limits in tyne-mobile's `fluxer_client_provider.dart` | only read |
| all models of the gateway | the nodes come to agree on who is up | `cluster/membership/` | nothing (tyne-chat/tyne#1339, item 3; tyne-chat/tyne#1383) |
| `Session.tla` | the community and the presence do no more than its simple ones | `Membership.tla` and `Account.tla` have the real ones | its recorded moves, for what they show. Nothing compares the models (tyne-chat/tyne#1339) |
| a request that the gateway holds back during a move | the API gives up after 5 s | `NatsGatewayRpcTransport.ts` | `ForkGatewayRequestTimeout.test.ts`, which reads the number on both sides |
| whoever uses `RetryingLock.ts` | the holder is done within 5 s | nobody | nothing (tyne-chat/tyne#1505). `ReactionWriteLock.ts` does it right: it extends the lock, notices when it has lost it, and has the count made again |
| `Waiting.tla`, and the test `orders.rs` beside it | native work that was started ends | libvips, FFmpeg and libheif, which are told to stop at the deadline | nothing. Work that goes on for ever keeps its place and its memory (`fluxer_media_proxy/formal/README.md`) |
| the same | nobody waits for another share of the media proxy's memory with a place or memory in hand | `fork_memory_plan.rs`, `fork_inputs.rs`, and the API, which never sends a file and asks for one in the answer at once (`MediaService.ts`) | only read |
| `secrecy/` | its ten rules | the API and the gateway | no recorded runs are compared with it (`fluxer_api/formal/secrecy/README.md`) |
| nearly every test of the API | the in-memory database answers as PostgreSQL does | `InMemoryCassandraQueryExecutor.ts` | nothing (tyne-chat/tyne#1506) |
| the proof in Verus | nobody has the role "everyone" in their own list | `fluxer_api`, which refuses it | only read. On 2027-01-01 nobody in the maintainers' masked copy of production had it |

## Promises of other people's code

None is known to be broken. Each could in principle be proved, down to the compiler, by opening that code up. Nobody here has
verified them, and there is no issue for it: pick one when you feel like it, try to break it, and write here what you found,
and with which version. An upgrade can undo it.

| We take for granted | Who relies on it | To find out without a proof |
|---|---|---|
| PostgreSQL: a batch in a transaction happens at once for everybody else, and the next query sees what was written | every test of a race in the API | two real connections with their steps ordered by hand |
| Valkey: a lock has one holder until it runs out | `RetryingLock.ts`, `ReactionWriteLock.ts` | the same |
| NATS: messages from one sender on one subject arrive in order, or not at all | the models of a message on the screen and of the gateway | count them while the connection is cut |
| Erlang: messages from one process to another arrive in order, and the news of its end after them | all models of the gateway; our patch to eta | recorded moves of real nodes |
| Dart and JavaScript: nothing comes between two steps of the same turn | the recorders of both apps, and `answers` in `phone-rest/` | |
| SQLite, through Drift: the next query sees what was written | the models of the phone app | |
| Rust's library does what Verus' descriptions and part 1 of `frame.rs` say | the proof in Verus | a property test of our own descriptions against the real functions |
| the compilers of Rust, Gleam, TypeScript and Dart keep the meaning of the code | everything | |
| the solvers are right: Z3 for Verus, cvc5 for Veil | `verus/`; the fifteen facts of `phone-rest/`, as Lean can check the rest (`run.sh kernel`) | planted mistakes, which they must refuse |
| TLC looks at every state. It knows them by a fingerprint, and two could share one | all of TLA+ | it prints how likely that is; a second run with another fingerprint (`-fp`) |
| Lean's kernel is right | all proofs in Lean | a second checker, such as [Lean4Lean](https://arxiv.org/abs/2403.14064) |
| eta and Concuerror, with our patches, show only orders that can happen | the gateway | a test on the real code for each find |

## The world

No proof reaches it. It can only be tested, watched, or made harmless:

- the connection comes back in the end, and whoever is asked answers at some time. "It comes to rest" is only true then;
- clocks run forward, at about the same speed. Time limits rest on that;
- disks keep what they have confirmed, and memory does not change by itself;
- no node crashes at the wrong moment, which the models leave out (tyne-chat/tyne#1339, item 3);
- the rule that was proved is the one people want. Only somebody who uses Tyne can say that.

## When two rely on each other

Two parts may each rely on the other. That is sound for "nothing has gone wrong so far", where one of them would have to
break its promise first. It is not for "it gets there in the end": both can wait for the other for ever.
