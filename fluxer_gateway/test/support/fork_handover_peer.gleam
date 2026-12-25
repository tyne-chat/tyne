// SPDX-License-Identifier: AGPL-3.0-or-later

// Fork: what `fluxer_gateway/fork/handover_scenario_test.gleam` runs on its
// peer nodes (tyne-chat/tyne#905).

import fluxer_gateway/app/application
import fluxer_gateway/app/drain
import fluxer_gateway/cluster/liveness
import fluxer_gateway/cluster/router as cluster_router
import fluxer_gateway/cluster/topology.{type Topology}
import fluxer_gateway/config/settings
import fluxer_gateway/core/id
import fluxer_gateway/core/node
import fluxer_gateway/guild/manager/registry
import fluxer_gateway/presence/manager
import fluxer_gateway/rpc/server
import gleam/erlang/atom
import gleam/list
import gleam/string

// Presences stay where they are unless the test drains their node: the
// presence manager's own checks come only after a minute.
pub fn hold_presence_moves() -> Nil {
  let current = settings.get()
  let d = current.durations
  let _ =
    settings.store(
      settings.Settings(
        ..current,
        durations: settings.Durations(
          ..d,
          presence: settings.PresenceDurations(
            ..d.presence,
            manager_topology_settle_ms: 60_000,
            manager_check_interval_ms: 60_000,
          ),
        ),
      ),
    )
  Nil
}

pub fn execute(method: String, payload: String) -> String {
  server.execute(method, <<payload:utf8>>)
}

// The users an account event sent through this node reaches.
pub fn found(users: List(Int)) -> List(Int) {
  list.filter(users, fn(user) {
    case manager.lookup_all(user, 2000) {
      Ok([_, ..]) -> True
      _ -> False
    }
  })
}

// Whether this node runs the community.
pub fn runs(guild: Int) -> Bool {
  case id.guild_id(guild) {
    Ok(found) ->
      case registry.lookup(found) {
        Ok(_) -> True
        Error(Nil) -> False
      }
    Error(_) -> False
  }
}

// Whether this node counts the peer as up, as its membership does.
pub fn count_as_up(peer: String, up: Bool) -> Nil {
  liveness.set(node.from_atom(atom.create(peer)), up)
}

// This node owns every community, as before the peer joined.
pub fn owns_alone() -> Nil {
  cluster_router.publish(alone())
}

// The peer owns its share, as once it has joined.
pub fn shares_with(peer: String) -> Nil {
  let peer = node.from_atom(atom.create(peer))
  alone()
  |> topology.set_role(peer, node.AllRoles, [])
  |> topology.place(peer)
  |> topology.bump
  |> cluster_router.publish
}

fn alone() -> Topology {
  topology.new(node.self(), node.AllRoles, []) |> topology.mark_joined
}

// The next four are from upstream's `support/session_peer.gleam`, deleted with
// its multi-node tests (b87d4854ad, fluxerapp/fluxer#4875).

pub fn drain_start() -> Nil {
  drain.start()
}

pub fn prep_stop() -> Nil {
  application.prep_stop(Nil)
}

pub fn slow_handoff_debounce(debounce_ms: Int) -> Nil {
  let current = settings.get()
  let d = current.durations
  let _ =
    settings.store(
      settings.Settings(
        ..current,
        durations: settings.Durations(
          ..d,
          cluster: settings.ClusterDurations(
            ..d.cluster,
            handoff_debounce_ms: debounce_ms,
          ),
        ),
      ),
    )
  Nil
}

pub fn serving() -> List(String) {
  cluster_router.serving()
  |> list.map(node.to_string)
  |> list.sort(string.compare)
}
