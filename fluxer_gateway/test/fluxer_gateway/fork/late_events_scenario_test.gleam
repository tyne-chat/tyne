// SPDX-License-Identifier: AGPL-3.0-or-later

// Fork: an event sent to a community's or a presence's old process just after
// it moved to another node still arrives (fork/late_guild_events.gleam,
// tyne-chat/tyne#1341, and fork/late_presence_inputs.gleam,
// tyne-chat/tyne#1342). Two real gateway nodes; the old one's part is in
// support/fork_late_events_peer.gleam.

import fluxer_gateway/cluster/rendezvous
import fluxer_gateway/core/node
import fluxer_gateway/presence/route
import gleam/dynamic.{type Dynamic}
import gleam/dynamic/decode
import gleam/erlang/atom
import gleam/int
import gleam/json
import gleam/list
import gleam/option.{Some}
import gleam/string
import support/fork_cluster_peers.{type Peer} as peers
import support/guild_api
import support/guild_fixture as fixture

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
  let answer = peers.call(peer, module, function, arguments)
  let assert Ok(value) = decode.run(answer, decoder) as string.inspect(answer)
  value
}

fn arg(value: a) -> Dynamic {
  peers.to_dynamic(value)
}

fn owned_by(wanted: String, among: List(String)) -> fixture.Guild {
  let found = fixture.new(1) |> fixture.with_text(10)
  let nodes = list.map(among, fn(name) { node.from_atom(atom.create(name)) })
  case rendezvous.select(found.id, nodes) {
    Ok(owner) ->
      case node.to_string(owner) == wanted {
        True -> found
        False -> owned_by(wanted, among)
      }
    Error(Nil) -> owned_by(wanted, among)
  }
}

fn community_name(peer: Peer, guild: Int) -> String {
  ask(
    peer,
    "support@fork_handover_peer",
    "execute",
    [
      arg("guild.get_data"),
      arg(
        json.to_string(
          json.object([
            #("guild_id", json.string(int.to_string(guild))),
            #("user_id", json.null()),
          ]),
        ),
      ),
    ],
    decode.string,
  )
}

fn rename(community: fixture.Guild, name: String) -> #(String, String) {
  let renamed =
    fixture.Guild(..community, properties: [#("name", json.string(name))])
  #("GUILD_UPDATE", json.to_string(fixture.guild_json(renamed)))
}

fn user_of(wanted: String, among: List(String), user: Int) -> Int {
  let owner = route.owner_among(user, list.map(among, atom.create))
  case owner == Some(atom.create(wanted)) {
    True -> user
    False -> user_of(wanted, among, user + 1)
  }
}

pub fn events_sent_just_behind_a_move_arrive_test() {
  use api <- guild_api.with_api_for(120_000)
  let old = peers.unique_name("fork_lold")
  let new = peers.unique_name("fork_lnew")
  let both = list.sort([old, new], string.compare)

  // A community and a presence on the old node that belong to the new one,
  // whose moves by themselves the test holds back.
  let peer_old = boot(old, [old], api.url)
  let _ =
    peers.call(
      peer_old,
      "support@fork_handover_peer",
      "hold_presence_moves",
      [],
    )
  let _ =
    peers.call(peer_old, "support@fork_handover_peer", "slow_handoff_debounce", [
      arg(600_000),
    ])
  let community = owned_by(new, both)
  fixture.publish(api, community)
  assert string.contains(community_name(peer_old, community.id), "Scenario")
  let user = user_of(new, both, 7_906_000_000_000_001)
  assert ask(
    peer_old,
    "support@fork_late_events_peer",
    "connect",
    [arg(user)],
    decode.bool,
  )
  let peer_new = boot(new, [old, new], api.url)
  assert peers.wait_until(30_000, fn() {
    list.all([peer_old, peer_new], fn(peer) {
      ask(
        peer,
        "support@fork_handover_peer",
        "serving",
        [],
        decode.list(decode.string),
      )
      == both
    })
  })

  // The API found the community on the old node; it moved; the events arrive
  // there, and in order at the new one.
  assert ask(
    peer_old,
    "support@fork_late_events_peer",
    "community_moves_first",
    [
      arg(community.id),
      arg(new),
      arg([rename(community, "Late"), rename(community, "Later")]),
    ],
    decode.bool,
  )
  assert peers.wait_until(5000, fn() {
    string.contains(community_name(peer_new, community.id), "\"Later\"")
  })

  // The same for the presence.
  let first = "{\"id\":\"1\"}"
  let second = "{\"id\":\"2\"}"
  assert ask(
      peer_old,
      "support@fork_late_events_peer",
      "presence_moves_first",
      [
        arg(new),
        arg([#("USER_NOTE_UPDATE", first), #("USER_NOTE_UPDATE", second)]),
      ],
      decode.list(decode.string),
    )
    == [first, second]
  peers.stop(peer_old)
  peers.stop(peer_new)
}
