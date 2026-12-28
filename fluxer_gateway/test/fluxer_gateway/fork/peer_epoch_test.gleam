// SPDX-License-Identifier: AGPL-3.0-or-later

// Fork: a gateway in membership mode learns which wire epoch the other nodes
// speak (`fork/peer_epoch.gleam`, tyne-chat/tyne#1415). One node runs the
// gateway; the others are plain Erlang nodes that answer as another build
// would, with modules made up here under the gateway's names.

import fluxer_gateway/config/build_info
import fluxer_gateway/core/node
import gleam/dynamic.{type Dynamic}
import gleam/dynamic/decode
import gleam/erlang/atom.{type Atom}
import gleam/list
import gleam/string
import support/fork_cluster_peers.{type Peer} as peers

// Erlang's own forms of a module whose functions each answer with a number.
type Form {
  Attribute(line: Int, name: Atom, value: Dynamic)
  Function(line: Int, name: Atom, arity: Int, clauses: List(Clause))
}

type Clause {
  Clause(line: Int, args: List(Nil), guards: List(Nil), body: List(Answer))
}

type Answer {
  Integer(line: Int, value: Int)
}

@external(erlang, "compile", "forms")
fn compile(forms: List(Form)) -> #(Atom, Atom, BitArray)

fn answers(peer: Peer, module: String, found: List(#(String, Int))) -> Nil {
  let name = atom.create(module)
  let exports = list.map(found, fn(function) { #(atom.create(function.0), 0) })
  let functions =
    list.map(found, fn(function) {
      Function(1, atom.create(function.0), 0, [
        Clause(1, [], [], [Integer(1, function.1)]),
      ])
    })
  let #(_, _, code) =
    compile([
      Attribute(1, atom.create("module"), peers.to_dynamic(name)),
      Attribute(1, atom.create("export"), peers.to_dynamic(exports)),
      ..functions
    ])
  let loaded =
    peers.call(peer, "code", "load_binary", [
      atom.to_dynamic(name),
      peers.to_dynamic([]),
      peers.to_dynamic(code),
    ])
  let assert Ok("module") = decode.run(loaded, first_atom())
    as string.inspect(loaded)
  Nil
}

fn first_atom() -> decode.Decoder(String) {
  decode.at([0], atom.decoder()) |> decode.map(atom.to_string)
}

fn plain(
  name: String,
  epoch: List(#(String, Int)),
  floor: List(#(String, Int)),
) -> Peer {
  let peer = peers.start(name, [])
  answers(peer, "fluxer_gateway@fork@peer_epoch", epoch)
  answers(peer, "fluxer_gateway@cluster@wire", floor)
  peer
}

fn gateway(name: String, names: List(String)) -> Peer {
  let peer =
    peers.start(name, [
      #("FLUXER_GATEWAY_PORT", "0"),
      #("FLUXER_GATEWAY_CLUSTER_ENABLED", "true"),
      #("FLUXER_GATEWAY_CLUSTER_STATIC_PEERS", string.join(names, ",")),
      #("FLUXER_GATEWAY_CLUSTER_DISCOVERY_POLL_INTERVAL_MS", "200"),
      #("FLUXER_NATS_URL", "nats://127.0.0.1:1"),
      #("FLUXER_INTERNAL_API_ENDPOINT", "http://127.0.0.1:1"),
      #("FLUXER_GATEWAY_API_RPC_ENDPOINT", "http://127.0.0.1:1"),
      #("FLUXER_GATEWAY_LOGGER_LEVEL", "critical"),
    ])
  let started =
    peers.call(peer, "application", "ensure_all_started", [
      atom.to_dynamic(atom.create("fluxer_gateway")),
    ])
  let assert Ok("ok") = decode.run(started, first_atom())
    as { "gateway failed to start on peer: " <> string.inspect(started) }
  peer
}

fn taken_as(gateway: Peer, name: String, epoch: Int) -> Bool {
  use <- peers.wait_until(20_000)
  let found =
    peers.call(gateway, "fluxer_gateway@cluster@wire", "epoch_of", [
      peers.to_dynamic(node.from_atom(atom.create(name))),
    ])
  decode.run(found, decode.int) == Ok(epoch)
}

pub fn a_node_learns_the_epoch_of_every_node_it_connects_to_test() {
  let mine = build_info.wire_epoch
  let named = peers.unique_name("fork_epoch_named")
  let older = peers.unique_name("fork_epoch_older")
  let silent = peers.unique_name("fork_epoch_silent")
  let same = peers.unique_name("fork_epoch_same")
  let own = peers.unique_name("fork_epoch_gateway")

  let peer_named = plain(named, [#("own", mine - 2)], [#("floor", 1)])
  let peer_older = plain(older, [], [#("floor", mine - 4)])
  let peer_silent = plain(silent, [], [])
  let peer_same = peers.start(same, [])
  let peer_own = gateway(own, [own, named, older, silent, same])

  assert taken_as(peer_own, named, mine - 2)
  assert taken_as(peer_own, older, mine - 3)
  assert taken_as(peer_own, silent, mine - 1)
  assert taken_as(peer_own, same, mine)
  assert taken_as(peer_own, own, mine)

  // The next build comes back under the same name.
  peers.stop(peer_named)
  assert taken_as(peer_own, named, mine)
  let peer_named = plain(named, [#("own", mine + 1)], [#("floor", 1)])
  assert taken_as(peer_own, named, mine + 1)

  list.each(
    [peer_own, peer_named, peer_older, peer_silent, peer_same],
    peers.stop,
  )
}
