// SPDX-License-Identifier: AGPL-3.0-or-later

// Fork: a community that this node was still loading when another node became
// its owner does not start here (tyne-chat/tyne#1340). Upstream asked only
// before the load, so a slow load during a deploy left a second copy, which
// replaced the owner's when this node stopped.

import fluxer_gateway/cluster/liveness
import fluxer_gateway/cluster/rendezvous
import fluxer_gateway/cluster/router
import fluxer_gateway/cluster/topology.{type Topology}
import fluxer_gateway/core/node.{type Node}
import fluxer_gateway/guild/manager
import fluxer_gateway/guild/manager/registry
import fluxer_gateway/guild/manager/shard
import gleam/erlang/atom.{type Atom}
import gleam/erlang/process.{type Pid}
import support/guild_api
import support/guild_fixture as fixture
import support/wait

type Key {
  FluxerGatewayClusterTopology
}

type Item {
  MessageQueueLen
}

@external(erlang, "persistent_term", "erase")
fn erase_topology(key: Key) -> Bool

@external(erlang, "erlang", "suspend_process")
fn suspend(pid: Pid) -> Bool

@external(erlang, "erlang", "resume_process")
fn resume(pid: Pid) -> Bool

@external(erlang, "erlang", "process_info")
fn process_info(pid: Pid, item: Item) -> #(Atom, Int)

fn alone() -> Topology {
  topology.new(node.self(), node.AllRoles, []) |> topology.mark_joined
}

fn joined_by(peer: Node) -> Topology {
  alone()
  |> topology.set_role(peer, node.AllRoles, [])
  |> topology.place(peer)
  |> topology.bump
}

fn owned_by(owner: Node) -> fixture.Guild {
  let found = fixture.new(1) |> fixture.with_text(10)
  case rendezvous.select(found.id, [node.self(), owner]) {
    Ok(selected) if selected == owner -> found
    _ -> owned_by(owner)
  }
}

// Starts the community, with `during` run while the API has yet to answer.
fn loaded(
  api: guild_api.FakeApi,
  found: fixture.Guild,
  during: fn() -> Nil,
) -> Result(Nil, shard.LookupError) {
  fixture.publish(api, found)
  let answered = guild_api.calls(api)
  assert answered == []
  let assert Ok(store) = process.subject_owner(api.store)
  suspend(store)
  let outcome = process.new_subject()
  process.spawn(fn() {
    process.send(
      outcome,
      case
        manager.start_or_lookup(node.self(), fixture.guild_id(found), 10_000)
      {
        Ok(_) -> Ok(Nil)
        Error(reason) -> Error(reason)
      },
    )
  })
  assert wait.until(5000, fn() { process_info(store, MessageQueueLen).1 > 0 })
  during()
  resume(store)
  let assert Ok(started) = process.receive(outcome, 10_000)
  started
}

pub fn a_community_that_moved_during_its_load_does_not_start_here_test() {
  use api <- guild_api.with_api
  let peer = node.from_atom(atom.create("late_load_peer@127.0.0.1"))
  let found = owned_by(peer)
  router.publish(alone())
  liveness.init([])
  let started =
    loaded(api, found, fn() {
      liveness.set(peer, True)
      router.publish(joined_by(peer))
    })
  let running = registry.lookup(fixture.guild_id(found))
  liveness.set(peer, False)
  erase_topology(FluxerGatewayClusterTopology)
  let assert Error(shard.LookupUnavailable(_)) = started
  assert running == Error(Nil)
}

pub fn a_community_that_stayed_starts_after_its_load_test() {
  use api <- guild_api.with_api
  let found = fixture.new(1) |> fixture.with_text(10)
  router.publish(alone())
  let started = loaded(api, found, fn() { Nil })
  erase_topology(FluxerGatewayClusterTopology)
  assert started == Ok(Nil)
  let assert Ok(_) = registry.lookup(fixture.guild_id(found))
  fixture.stop(found)
}
