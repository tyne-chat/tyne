// SPDX-License-Identifier: AGPL-3.0-or-later

// Fork: a draining node leaves the API's NATS queue group as its drain starts,
// in membership mode too (tyne-chat/tyne#1138). Upstream leaves it only in
// bouncer mode (`handoff/service.gleam` `drain`), so a membership-mode node, as
// production runs, stayed in the group until it stopped. A request that reached
// it in its last second was never answered, and the API gave up after its 5 s
// NATS timeout: a 504 in the 2026-12-06 handoff rehearsal. The Erlang gateway
// left at the drain's start (`fork_gateway_drain`); the Gleam port lost that.
//
// `app/drain.gleam` calls `leave` when the node announces its drain (the drain
// endpoint, or a stop without one) and `rejoin` after an undrain. The node
// leaves only when another reachable node runs communities, so the API keeps a
// node to answer it; a node left alone keeps listening until it stops, as
// upstream. Requests already taken are still answered. Requests for a
// community still moving reach the new owner, which sends them to the node it
// still runs on (`fork/guild_elsewhere.gleam`). Bouncer mode is left to
// upstream.

import fluxer_gateway/cluster/router
import fluxer_gateway/core/node.{type Node}
import fluxer_gateway/rpc/server as rpc_server
import gleam/list
import logging

pub fn leave() -> Nil {
  case should_leave(router.bouncer_mode(), node.self(), community_nodes()) {
    True -> {
      rpc_server.stop_listening()
      logging.log(
        logging.Info,
        "Gateway drain: left the API's request queue; another node answers it now",
      )
    }
    False -> Nil
  }
}

pub fn rejoin() -> Nil {
  case router.bouncer_mode() {
    True -> Nil
    False -> rpc_server.fork_listen_again()
  }
}

/// Whether a draining node should leave the API's queue group now: in
/// membership mode, and only while another reachable node runs communities.
pub fn should_leave(
  bouncer_mode: Bool,
  self: Node,
  running: List(Node),
) -> Bool {
  !bouncer_mode && list.any(running, fn(found) { found != self })
}

fn community_nodes() -> List(Node) {
  router.reachable_with(node.Guilds)
}
