// SPDX-License-Identifier: AGPL-3.0-or-later

// Fork: a client that comes back with RESUME while its session waits for its
// presence's answer (`resumed` in session/presence_link.gleam), which is when
// that presence has just moved to another node. Found with
// formal/tla/Account.tla and a recorded move (formal/trace/).

import fluxer_gateway/presence/pids
import fluxer_gateway/presence/protocol.{type Input}
import fluxer_gateway/session/manager/registry
import fluxer_gateway/session/presence_link
import fluxer_gateway/session/state.{PresenceConnecting}
import gleam/erlang/process.{type Monitor, type Subject}
import gleam/result
import support/session_harness as h
import support/session_move as move
import support/wait

fn attempts(
  presence: Subject(Input(Monitor)),
  wait_ms: Int,
) -> Result(Subject(protocol.ConnectReply), Nil) {
  case process.receive(presence, wait_ms) {
    Ok(protocol.ConnectSession(reply:, ..)) -> Ok(reply)
    Ok(_) -> attempts(presence, wait_ms)
    Error(Nil) -> Error(Nil)
  }
}

pub fn a_session_that_still_connects_when_its_client_resumes_asks_once_test() {
  let user = h.unique_user()
  let presence = process.new_subject()
  pids.put(user, presence)
  use <- h.with_api(move.responder(user, []))
  let key = move.start(move.socket(), "tok-resumed-connecting")
  let assert Ok(first) = attempts(presence, 5000)
  let assert Ok(ref) = registry.lookup(key)
  let assert Ok(_) = h.resume(ref, "tok-resumed-connecting", 0, h.fake_socket())
  // Upstream has dropped the first attempt by now, or is at the second.
  assert wait.until(5000, fn() {
    case h.state_of(ref).presence {
      PresenceConnecting(_) -> True
      _ -> False
    }
  })
  process.send(first, protocol.ConnectReply(<<"[]":utf8>>))
  assert wait.until(5000, fn() { presence_link.is_linked(h.state_of(ref)) })
  let pid = h.session_pid(ref)
  h.terminate(ref)
  assert h.await_exit(pid, 5000)
  assert attempts(presence, 0) |> result.is_error
    as "the session asked its presence twice"
  pids.delete(user)
}
