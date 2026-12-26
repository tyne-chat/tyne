// SPDX-License-Identifier: AGPL-3.0-or-later

// Fork: what `fluxer_gateway/fork/moving_session_scenario_test.gleam` runs on
// its peer nodes: a client's session, and messages for its communities.

import fluxer_gateway/session/manager/registry
import gleam/list
import gleam/option.{Some}
import support/session_move as move
import support/wait

/// Connects a client here and waits until it has READY.
pub fn connect(token: String) -> move.Sock {
  let sock = move.socket()
  let _ = move.start(sock, token)
  let assert True =
    wait.until(10_000, fn() {
      case move.ready_seq(move.seen(sock)) {
        Some(_) -> True
        _ -> False
      }
    })
  sock
}

pub fn seen(sock: move.Sock) -> List(String) {
  list.map(move.seen(sock), fn(item) {
    case item {
      move.Seen(event:, ..) -> event
      move.Moved(_) -> "moved"
      move.Reattached -> "reattached"
      move.Reconnect -> "reconnect"
      move.Closed -> "closed"
    }
  })
}

pub fn ids(sock: move.Sock, event: String) -> List(String) {
  move.named(move.seen(sock), event)
}

pub fn sessions() -> Int {
  registry.count()
}
