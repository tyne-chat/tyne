// SPDX-License-Identifier: AGPL-3.0-or-later

// Fork: which build the other nodes run, in membership mode
// (tyne-chat/tyne#1415).
//
// Upstream numbers its messages between nodes (the wire epoch), and before a
// node sends a session, a sign-in, a voice or call request or a push job, it
// looks up the other node's epoch (`cluster/wire.gleam`) and writes the older
// form for an older node. The epochs come from the bouncer. In membership mode,
// which production runs, there was no answer, and a node took every other for
// its own build: with two builds side by side, in a deploy, nothing was ever
// written in the older form.
//
// So a node asks each node it connects to and keeps the answer until that node
// goes. Node names are used again by the next build, so an answer belongs to
// one connection. Until the answer is there, and when none comes, the other
// node counts as one epoch behind, as upstream takes a node that the bouncer
// did not name yet: a node of this epoch reads that form too.
//
// Other builds call `own` by name: keep its name and its answer.

import bouncer_proto/wire_epoch
import fluxer_gateway/cluster/membership/state
import fluxer_gateway/config/build_info
import fluxer_gateway/core/node.{type Node}
import fluxer_gateway/guild/remote
import fluxer_gateway/util/table
import gleam/bool
import gleam/dynamic/decode
import gleam/erlang/atom.{type Atom}
import gleam/erlang/process
import gleam/int
import gleam/result
import logging

const timeout_ms = 5000

const attempts = 5

const pause_ms = 1000

const epochs_name = "fluxer_gateway_fork_peer_epochs"

// The other node, which connection to it this is about, and its epoch.
type Row =
  #(Node, Int, Int)

type Replacement {
  Const(Row)
}

@external(erlang, "erlang", "unique_integer")
fn unique_integer() -> Int

@external(erlang, "ets", "select_replace")
fn select_replace(
  table: Atom,
  spec: List(#(Row, List(Nil), List(Replacement))),
) -> Int

fn epochs() -> table.Table {
  table.named(epochs_name)
}

// Called by the other node.
pub fn own() -> Int {
  build_info.wire_epoch
}

// Read for every message that has an older form, so it only looks it up.
pub fn of(peer: Node) -> Int {
  case table.lookup(epochs(), peer) {
    [#(_, _, epoch), ..] -> epoch
    [] -> build_info.wire_epoch
  }
}

// Every event of the membership passes here before the membership acts on it.
pub fn observe(event: state.Event) -> Nil {
  case event {
    state.NodeUp(peer) -> learn(peer)
    state.NodeDown(peer, _) -> table.delete(epochs(), peer)
    _ -> Nil
  }
}

fn learn(peer: Node) -> Nil {
  use <- bool.guard(peer == node.self() || !table.ensure_public(epochs()), Nil)
  let unknown = #(peer, unique_integer(), below())
  table.insert(epochs(), unknown)
  process.spawn_unlinked(fn() { ask(unknown, attempts) })
  Nil
}

fn below() -> Int {
  wire_epoch.floor(build_info.wire_epoch)
}

fn ask(unknown: Row, left: Int) -> Nil {
  let #(peer, connection, _) = unknown
  let waiting = table.lookup(epochs(), peer) == [unknown]
  case waiting, left {
    False, _ -> Nil
    True, 0 ->
      logging.log(
        logging.Warning,
        "Gateway cluster peer "
          <> node.to_string(peer)
          <> " did not say which wire epoch it speaks: taken as "
          <> int.to_string(below()),
      )
    True, _ ->
      case epoch_of(peer) {
        Ok(epoch) -> {
          // Only if this is still the same connection.
          let _ =
            select_replace(atom.create(epochs_name), [
              #(unknown, [], [Const(#(peer, connection, epoch))]),
            ])
          report(peer, epoch)
        }
        Error(Nil) -> {
          process.sleep(pause_ms)
          ask(unknown, left - 1)
        }
      }
  }
}

// A build older than this module says what is one below its own epoch.
fn epoch_of(peer: Node) -> Result(Int, Nil) {
  use _ <- result.try_recover(asked(
    peer,
    "fluxer_gateway@fork@peer_epoch",
    "own",
  ))
  asked(peer, "fluxer_gateway@cluster@wire", "floor")
  |> result.map(int.add(_, 1))
}

fn asked(peer: Node, module: String, function: String) -> Result(Int, Nil) {
  remote.call(peer, module, function, [], timeout_ms, expecting: decode.int)
}

fn report(peer: Node, epoch: Int) -> Nil {
  let mine = build_info.wire_epoch
  let line =
    "Gateway cluster peer "
    <> node.to_string(peer)
    <> " speaks wire epoch "
    <> int.to_string(epoch)
    <> ", this node "
    <> int.to_string(mine)
  case epoch == mine, wire_epoch.compatible(epoch, mine) {
    True, _ -> Nil
    False, True -> logging.log(logging.Info, line)
    False, False ->
      logging.log(
        logging.Warning,
        line <> ": upstream translates one epoch, not more",
      )
  }
}
