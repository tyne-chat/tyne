// SPDX-License-Identifier: AGPL-3.0-or-later

// Fork: when a draining node leaves the API's NATS queue group
// (fork/rpc_drain.gleam, tyne-chat/tyne#1138).

import fluxer_gateway/core/node
import fluxer_gateway/fork/rpc_drain
import gleam/erlang/atom

fn peer() -> node.Node {
  node.from_atom(atom.create("fluxer_gateway@peer"))
}

pub fn a_node_with_a_peer_running_communities_leaves_test() {
  assert rpc_drain.should_leave(False, node.self(), [node.self(), peer()])
  assert rpc_drain.should_leave(False, node.self(), [peer()])
}

pub fn a_node_left_alone_keeps_listening_test() {
  assert !rpc_drain.should_leave(False, node.self(), [node.self()])
  assert !rpc_drain.should_leave(False, node.self(), [])
}

pub fn bouncer_mode_is_left_to_upstream_test() {
  assert !rpc_drain.should_leave(True, node.self(), [node.self(), peer()])
}
