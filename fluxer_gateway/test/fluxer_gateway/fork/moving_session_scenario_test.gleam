// SPDX-License-Identifier: AGPL-3.0-or-later

// Fork: what a client sees of a deploy: nothing (fork/rejoined_first.gleam).
// Two real gateway nodes; the old one's part is in
// support/fork_session_peer.gleam. Found with formal/tla/Session.tla.

import gleam/dynamic.{type Dynamic}
import gleam/dynamic/decode
import gleam/erlang/atom
import gleam/list
import gleam/option.{None}
import gleam/string
import support/fork_cluster_peers.{type Peer} as peers
import support/guild_api
import support/guild_fixture as fixture
import support/session_harness as h
import support/session_move as move

fn env(names: List(String), api_url: String) -> List(#(String, String)) {
  [
    #("FLUXER_GATEWAY_PORT", "0"),
    #("FLUXER_GATEWAY_CLUSTER_ENABLED", "true"),
    #("FLUXER_GATEWAY_CLUSTER_STATIC_PEERS", string.join(names, ",")),
    #("FLUXER_GATEWAY_CLUSTER_DISCOVERY_POLL_INTERVAL_MS", "200"),
    #("FLUXER_NATS_URL", "nats://127.0.0.1:1"),
    #("FLUXER_INTERNAL_API_ENDPOINT", "http://127.0.0.1:1"),
    #("FLUXER_GATEWAY_API_RPC_ENDPOINT", api_url),
    #("FLUXER_GATEWAY_LOGGER_LEVEL", "critical"),
  ]
}

fn boot(name: String, names: List(String), api_url: String) -> Peer {
  let peer = peers.start(name, env(names, api_url))
  let started =
    peers.call(peer, "application", "ensure_all_started", [
      atom.to_dynamic(atom.create("fluxer_gateway")),
    ])
  let assert Ok("ok") =
    decode.run(
      started,
      decode.at([0], atom.decoder()) |> decode.map(atom.to_string),
    )
    as { "gateway failed to start on peer: " <> string.inspect(started) }
  peer
}

fn ask(
  peer: Peer,
  module: String,
  function: String,
  arguments: List(Dynamic),
  decoder: decode.Decoder(a),
) -> a {
  let answer = peers.call(peer, "support@" <> module, function, arguments)
  let assert Ok(value) = decode.run(answer, decoder) as string.inspect(answer)
  value
}

fn arg(value: a) -> Dynamic {
  peers.to_dynamic(value)
}

fn sends(peer: Peer, community: fixture.Guild, message: Int) -> Bool {
  ask(
    peer,
    "session_move",
    "send_messages",
    [arg(community.id), arg(message), arg(1), arg(0)],
    decode.bool,
  )
}

pub fn a_deploy_does_not_make_communities_unavailable_test() {
  use api <- guild_api.with_api_for(120_000)
  let old = peers.unique_name("fork_sold")
  let new = peers.unique_name("fork_snew")
  let both = list.sort([old, new], string.compare)
  let user = h.unique_user()
  let communities = [move.guild(user), move.guild(user), move.guild(user)]
  list.each(communities, fixture.publish(api, _))
  guild_api.override(
    api,
    "session",
    None,
    guild_api.Data(h.session_data(
      user,
      False,
      list.map(communities, fn(community) { community.id }),
    )),
  )

  let peer_old = boot(old, [old], api.url)
  let _ =
    peers.call(peer_old, "support@fork_handover_peer", "slow_handoff_debounce", [
      arg(600_000),
    ])
  let sock =
    peers.call(peer_old, "support@fork_session_peer", "connect", [
      arg("t-moving"),
    ])
  let peer_new = boot(new, [old, new], api.url)
  assert peers.wait_until(30_000, fn() {
    list.all([peer_old, peer_new], fn(peer) {
      ask(peer, "fork_handover_peer", "serving", [], decode.list(decode.string))
      == both
    })
  })
  assert list.all(communities, sends(peer_old, _, 1))

  let _ = peers.call(peer_old, "support@fork_handover_peer", "drain_start", [])
  // One is sent something new while the session is on its way.
  let assert [first, ..] = communities
  assert peers.wait_until(15_000, fn() { sends(peer_new, first, 2) })
  let there = fn() {
    ask(peer_new, "fork_session_peer", "sessions", [], decode.int) == 1
  }
  assert peers.wait_until(15_000, there)
  assert peers.wait_until(5000, fn() {
    list.all(communities, sends(peer_new, _, 3))
  })
  let received = fn() {
    ask(
      peer_old,
      "fork_session_peer",
      "ids",
      [sock, arg("MESSAGE_CREATE")],
      decode.list(decode.string),
    )
    |> list.sort(string.compare)
  }
  let all = ["1", "1", "1", "2", "3", "3", "3"]
  assert peers.wait_until(10_000, fn() { list.length(received()) >= 7 })
    as string.join(received(), " ")
  assert received() == all
  let seen =
    ask(
      peer_old,
      "fork_session_peer",
      "seen",
      [sock],
      decode.list(decode.string),
    )
  assert !list.contains(seen, "GUILD_DELETE") as string.join(seen, " ")
  assert !list.contains(seen, "reconnect")
  peers.stop(peer_old)
  peers.stop(peer_new)
}
