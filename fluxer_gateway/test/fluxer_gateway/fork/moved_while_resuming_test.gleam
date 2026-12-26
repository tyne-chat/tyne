// SPDX-License-Identifier: AGPL-3.0-or-later

// Fork: a client that comes back with RESUME just before its session moves to
// another node (`moved_too_soon` in gateway/socket.gleam). The session answers
// through a process of its own (session/manager/shard.gleam, `spawn_ask`), so
// the socket may hear that the session has moved before it knows that it has
// the session at all. Found with formal/tla/Session.tla.

import fluxer_gateway/core/node
import fluxer_gateway/core/raw_json
import fluxer_gateway/core/session.{type ResumeError, type SessionRef}
import fluxer_gateway/session/control
import fluxer_gateway/session/manager/names
import fluxer_gateway/session/manager/registry
import fluxer_gateway/session/manager/transfer
import fluxer_gateway/session/server
import gleam/erlang/process.{type Name, type Subject}
import gleam/json
import gleam/option.{None, Some}
import support/gateway_harness as h
import support/gateway_ws_client as ws
import support/session_harness as sh

type Answer =
  Result(SessionRef, ResumeError)

// The other node's half of one move, on this node.
fn adopt_next(ready: Subject(Nil), adopted: Subject(SessionRef)) -> Nil {
  let name: Name(transfer.Message) = names.transfer()
  let assert Ok(original) = process.named(name)
  let assert Ok(Nil) = process.unregister(name)
  let assert Ok(Nil) = process.register(process.self(), name)
  process.send(ready, Nil)
  let inbox = process.named_subject(name)
  let assert Ok(transfer.Receive(seed, _, received)) =
    process.receive(inbox, 5000)
  process.send(received, True)
  let assert Ok(transfer.Commit(_, _, committed)) = process.receive(inbox, 5000)
  let assert Ok(started) =
    server.start(server.Start(seed:, socket: None, reply: None))
  process.unlink(started.pid)
  process.send(committed, Ok(started.data))
  process.send(adopted, started.data)
  let assert Ok(Nil) = process.unregister(name)
  let assert Ok(Nil) = process.register(original, name)
  Nil
}

// Stands in for `of` in the registry and passes a RESUME on to it, but keeps
// the answer until it is told to go on: a helper that does not get to run.
fn slow_to_answer(
  of: SessionRef,
  ready: Subject(Subject(Nil)),
  answered: Subject(Nil),
) -> Nil {
  let go_on = process.new_subject()
  registry.insert(session.SessionRef(..of, inbox: process.new_subject()))
  process.send(ready, go_on)
  let assert Ok(control.Resume(token, seq, socket, reply)) =
    process.receive(control.subject(process.self()), 5000)
  let answer: Subject(Answer) = process.new_subject()
  control.send(of, control.Resume(token, seq, socket, answer))
  let assert Ok(found) = process.receive(answer, 5000)
  process.send(answered, Nil)
  let assert Ok(Nil) = process.receive(go_on, 5000)
  process.send(reply, found)
}

pub fn a_session_that_moves_as_its_client_resumes_keeps_the_client_test_() {
  use <- h.within(30.0)
  use scenario <- h.run(h.sessions_for("1000000000000853"))
  let client = h.hello(scenario.gateway.port)
  ws.send_json(client, h.identify_payload("t-r853"))
  let #(client, ready) =
    ws.wait_for(client, 8000, fn(p) { p.t == Some("READY") })
  let assert Some(seen) = ready.s
  let key = h.session_id(ready)
  let assert Ok(source) = registry.lookup(key)
  let source_pid = sh.session_pid(source)
  ws.close_socket(client)
  assert h.await_detached(key)

  let stands_in = process.new_subject()
  let answered = process.new_subject()
  process.spawn_unlinked(fn() { slow_to_answer(source, stands_in, answered) })
  let assert Ok(go_on) = process.receive(stands_in, 1000)
  let again = h.hello(scenario.gateway.port)
  ws.send_json(again, h.resume_payload("t-r853", key, seen))
  let #(again, resumed) = ws.expect_payload(again, 5000)
  assert resumed.t == Some("RESUMED")
  let assert Ok(Nil) = process.receive(answered, 1000)

  let ready_to_adopt = process.new_subject()
  let adopted = process.new_subject()
  process.spawn_unlinked(fn() { adopt_next(ready_to_adopt, adopted) })
  let assert Ok(Nil) = process.receive(ready_to_adopt, 1000)
  let moved = process.new_subject()
  control.send(source, control.HandOff(node.self(), moved))
  let assert Ok(True) = process.receive(moved, 5000)
  let assert Ok(target) = process.receive(adopted, 5000)
  // It answers this once it has told the socket.
  control.send(source, control.HandOff(node.self(), moved))
  assert process.receive(moved, 5000) == Ok(False)
  process.send(go_on, Nil)

  assert sh.await_exit(source_pid, 5000)
  session.send(
    target,
    session.Dispatch(
      "MESSAGE_CREATE",
      raw_json.from_json(json.object([#("content", json.string("after"))])),
    ),
  )
  let #(again, next) = ws.expect_payload(again, 5000)
  assert next.op == 0 as "the client was told that its session is gone"
  assert next.t == Some("MESSAGE_CREATE")
  let #(_, quiet) = ws.silent(again, 300)
  assert quiet
  sh.terminate(target)
}
