// SPDX-License-Identifier: AGPL-3.0-or-later

// Fork: until discovery has looked the gateway's peers up once, a subscriber
// hears nothing, rather than "no peers", which would let a new node join as a
// cluster of one (tyne-chat/tyne#1338). A node whose lookups never answer
// still joins, at membership's own deadline.

import fluxer_gateway/cluster/discovery.{PeersChanged}
import fluxer_gateway/config/settings
import fluxer_gateway/core/node
import gleam/dynamic.{type Dynamic}
import gleam/erlang/atom
import gleam/erlang/process.{type Pid}
import gleam/option.{type Option, None, Some}
import support/cluster_app

type Key {
  FluxerGatewayClusterPeers
}

@external(erlang, "persistent_term", "erase")
fn erase(key: Key) -> Bool

@external(erlang, "sys", "get_state")
fn get_state(pid: Pid) -> Dynamic

// What a new subscriber has heard once discovery has made its first lookup
// (which it sends itself at its start) and taken the subscription.
fn first_heard(
  dns_name: Option(String),
  peers: List(String),
) -> Result(discovery.PeersChanged, Nil) {
  let configured =
    settings.Settings(
      ..settings.get(),
      cluster_enabled: True,
      cluster_static_peers: peers,
      cluster_discovery_dns_name: dns_name,
      cluster_discovery_poll_interval_ms: 60_000,
    )
  let assert Ok(started) = discovery.supervised(configured).start()
  process.unlink(started.pid)
  let inbox = process.new_subject()
  let assert Ok(_) = discovery.subscribe(to: inbox)
  let _ = get_state(started.pid)
  let heard = process.receive(inbox, 0)
  cluster_app.stop_linked(started.pid)
  erase(FluxerGatewayClusterPeers)
  heard
}

pub fn a_failed_first_lookup_is_no_answer_test() {
  assert first_heard(Some("no-such-host.invalid"), []) == Error(Nil)
}

pub fn a_first_lookup_that_worked_is_an_answer_test() {
  let peer = "discovery_first@127.0.0.1"
  assert first_heard(None, [peer])
    == Ok(PeersChanged([node.from_atom(atom.create(peer))]))
}

pub fn a_node_with_nothing_to_look_up_hears_so_at_once_test() {
  assert first_heard(None, []) == Ok(PeersChanged([]))
}
