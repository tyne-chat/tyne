# Formal checks of how the media proxy's jobs wait

A job has its file looked at, perhaps waits for the one long look, waits for memory, runs, and may have to start
again with more. Its request can go away at any moment. Does everybody get a turn, and does everything that was given
to somebody come back? (tyne-chat/tyne#1502; `docs/formal-verification.md` is the wider view.)

Three checks share that question:

| Check | What it tries | On |
|---|---|---|
| `no_order_of_events_breaks_a_limit_or_leaves_everyone_waiting` in `fork_line.rs` | who is next for memory, in every order with up to five jobs | the real code |
| `fork_admission/orders.rs` | every order in which requests come, work ends and requests go away, three at a time | the real executor, with its tasks, threads and deadlines |
| `tla/Waiting.tla` | the same with the moments in between, such as a request that goes away just after memory was given to it | a model |

The first two are ordinary tests and run with the others. The model runs by itself:

```bash
fluxer_media_proxy/formal/run.sh                # all configurations, about two minutes
fluxer_media_proxy/formal/run.sh keeps-place    # one
```

It needs Docker and uses the gateway's version of TLC. Results are in `~/.cache/tyne-gateway-formal/media-proxy`.
Each is compared with the one in the first line of its `tla/*.cfg`, and some must fail: they switch a mistake on
(`Slips`) and show that the model would see it.

| Property | In words |
|---|---|
| `Within` | Never more places, turns or memory than there are. |
| `NothingLost` | What is not free is with a job that works or is about to. Nothing is lost or given back twice. |
| `WaitsForWork` | Whoever waits does so for somebody who works, never for somebody who waits too. |
| `EndsWell` | In the end every request has its answer, without any of them having to give up. |
| `EndsFree` | Then everything is free again. |

| Mistake | What it was |
|---|---|
| `keeps place` | What the code did at first: a picture that waited for its long look kept a place that others needed. |
| `place again` | A long look that needs a place as well, and waits for it with the turn in its hand. |
| `keeps memory` | A job that waits for more memory and keeps what it has. |
| `forgets` | A request that goes away just after memory was given to it, and does not give it back. |

**When `fork_admission.rs` changes,** change the rules in `orders.rs` first. If a job can then wait for something
new, or hold something while it waits, put that into `Waiting.tla` too.

**What neither sees:** how long anything takes, and so whether an answer comes before its deadline; work in a thread
that never ends; and the other shares of the proxy's memory. Nobody waits for those with something in hand, which was
read and not checked. Who finds no room for a file or a result goes to disk or is turned away (`fork_memory_plan.rs`).
A request with a file in it waits before it is read, and one that wants a file in the answer waits at the end: the API
never asks for both at once (`fork_inputs.rs`, `MediaService.ts`).
