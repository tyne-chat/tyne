// SPDX-License-Identifier: AGPL-3.0-or-later

// Fork: what reaches a presence's old process just after it moved to another
// node (tyne-chat/tyne#1342). `presence/rpc.gleam` looks an account's presence
// up, sends it the event and tells the API that it was delivered. Upstream's
// process passes on what it set aside during its move and stops at once, so an
// event that crossed with the end of the move (a direct message, for example)
// was confirmed and then lost.
//
// `presence/server.gleam` calls `pass_on` when the process would have stopped.
// It takes its row out of the table first (upstream's manager does when the
// process is gone), so that whoever looks now finds the new node. For
// `linger_ms` it passes on what others send to the account, which the new
// process takes once however often it arrives (`dispatch_id`), and names the
// new process to whoever waits for an answer.
//
// What the account's own sessions send is dropped, as before. Each was told
// that its presence moved, signs off here and connects to the new process
// with all it has to say: its sign-off passed on would arrive after that and
// take the session off again, and an older status would replace the newer one.

import fluxer_gateway/core/clock
import fluxer_gateway/presence/pids
import fluxer_gateway/presence/protocol.{type Input}
import gleam/erlang/process.{type Monitor, type Subject}
import gleam/int

// Far longer than a message takes between two nodes, and no deploy waits for
// it: a drain counts the presence table's rows.
pub const linger_ms = 1000

// `last` is the input that made the process stop; only the end of a move names
// a new process.
pub fn pass_on(
  user: Int,
  inbox: Subject(Input(Monitor)),
  last: Input(Monitor),
  moved moved: Bool,
) -> Nil {
  case moved, last {
    True, protocol.MoveFinished(moved: Ok(target), ..) -> {
      case pids.lookup(user) == Ok(inbox) {
        True -> pids.delete(user)
        False -> Nil
      }
      wait(inbox, target, clock.monotonic_ms() + linger_ms)
    }
    _, _ -> Nil
  }
}

fn wait(
  inbox: Subject(Input(Monitor)),
  target: Subject(Input(Monitor)),
  until: Int,
) -> Nil {
  let left = int.max(0, until - clock.monotonic_ms())
  case process.receive(inbox, left) {
    Error(Nil) -> Nil
    Ok(input) -> {
      take(input, target)
      wait(inbox, target, until)
    }
  }
}

fn take(input: Input(Monitor), target: Subject(Input(Monitor))) -> Nil {
  case input {
    protocol.UserDispatch(..)
    | protocol.Guild(_)
    | protocol.VisitStart(..)
    | protocol.VisitEnd(_)
    | protocol.TerminateAll
    | protocol.Rejoin -> process.send(target, input)
    protocol.TerminateSessions(reply:, ..) ->
      process.send(reply, protocol.TerminateMoved(target))
    protocol.ConnectSession(reply:, ..) | protocol.Connect(reply:, ..) ->
      process.send(reply, protocol.ConnectMoved(target))
    protocol.AdoptHandoff(reply:, ..) | protocol.Adopt(reply:, ..) ->
      process.send(reply, protocol.AdoptMoved(target))
    _ -> Nil
  }
}
