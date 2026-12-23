// SPDX-License-Identifier: AGPL-3.0-or-later

// Fork: says where a community's requests went while this node is connected to
// another gateway node, as in a deploy's handoff (tyne-chat/tyne#1163). The
// scheduled rehearsal lost a message the API had taken about 2 s before any
// community moved, 70 ms after the new node joined: no session received it,
// and no log said where its dispatch went. Four hooks pass their value through
// unchanged and log on the way:
//
// - `forwarded` (`rpc/server.gleam` `execute_guild`): a request this node
//   passed to the community's owner on a peer. Dispatches are logged with what
//   came back; other requests only when the peer did not answer them.
// - `ran_here` (fork/guild_still_here.gleam): a request the owner refused, run
//   on this node, where the community still runs.
// - `looked_up` (`guild/rpc/infra.gleam` `handle`): a community not registered
//   on this node, and what `start_or_lookup` gave: a process here, one on a
//   peer, or an error.
// - `incumbent` (`guild/manager/shard.gleam` `incumbent`): before this node
//   starts a community, whether a peer said it runs it, with the peers the
//   lookup could ask and the nodes this one is connected to.
//
// A node connected to no other (production between deploys) logs nothing. At
// most `per_window` lines a second, then one saying the rest are left out.

import fluxer_gateway/cluster/router
import fluxer_gateway/core/clock
import fluxer_gateway/core/id.{type GuildId}
import fluxer_gateway/core/node.{type Node}
import fluxer_gateway/util/table
import gleam/erlang/atom.{type Atom}
import gleam/erlang/process.{type Pid}
import gleam/list
import gleam/string
import logging

pub const window_ms = 1000

pub const per_window = 25

@external(erlang, "erlang", "node")
fn pid_node(pid: Pid) -> Atom

fn budget() -> table.Table {
  table.named("fluxer_gateway_fork_dispatch_trace")
}

pub fn forwarded(
  answer: Result(a, e),
  method: String,
  guild: GuildId,
  owner: Node,
) -> Result(a, e) {
  case is_dispatch(method), answer {
    False, Ok(_) -> answer
    _, _ -> {
      use <- when_connected(answer)
      log(forward_line(method, guild, node.to_string(owner), outcome(answer)))
      answer
    }
  }
}

pub fn ran_here(
  answer: Result(a, e),
  method: String,
  guild: GuildId,
) -> Result(a, e) {
  use <- when_connected(answer)
  log(ran_here_line(method, guild, outcome(answer)))
  answer
}

pub fn looked_up(
  found: Result(h, e),
  guild: GuildId,
  pid: fn(h) -> Pid,
) -> Result(h, e) {
  use <- when_connected(found)
  let where = case found {
    Ok(handle) -> place(pid(handle))
    Error(error) -> "error " <> string.inspect(error)
  }
  log(lookup_line(guild, where))
  found
}

pub fn incumbent(
  found: Result(h, Nil),
  guild: GuildId,
  pid: fn(h) -> Pid,
) -> Result(h, Nil) {
  use <- when_connected(found)
  let answer = case found {
    Ok(handle) -> place(pid(handle))
    Error(Nil) -> "no peer runs it"
  }
  let self = node.self()
  log(incumbent_line(
    guild,
    answer,
    asked: router.reachable_with(node.Guilds)
      |> list.append(router.expected_with(node.Guilds))
      |> list.unique
      |> list.filter(fn(peer) { peer != self })
      |> names,
    reachable: names(router.reachable_with(node.Guilds)),
    expected: names(router.expected_with(node.Guilds)),
    connected: names(node.connected()),
  ))
  found
}

pub fn is_dispatch(method: String) -> Bool {
  method == "guild.dispatch" || method == "guild.dispatch_many"
}

pub fn forward_line(
  method: String,
  guild: GuildId,
  owner: String,
  outcome: String,
) -> String {
  "Fork dispatch trace: "
  <> method
  <> " guild="
  <> id.guild_id_to_string(guild)
  <> " forwarded to its owner "
  <> owner
  <> ": "
  <> outcome
}

pub fn ran_here_line(
  method: String,
  guild: GuildId,
  outcome: String,
) -> String {
  "Fork dispatch trace: "
  <> method
  <> " guild="
  <> id.guild_id_to_string(guild)
  <> " refused by its owner, still running here: "
  <> outcome
}

pub fn lookup_line(guild: GuildId, where: String) -> String {
  "Fork dispatch trace: guild="
  <> id.guild_id_to_string(guild)
  <> " not registered here; start_or_lookup gave "
  <> where
}

pub fn incumbent_line(
  guild: GuildId,
  answer: String,
  asked asked: String,
  reachable reachable: String,
  expected expected: String,
  connected connected: String,
) -> String {
  "Fork dispatch trace: guild="
  <> id.guild_id_to_string(guild)
  <> " before starting it here: "
  <> answer
  <> " (asked ["
  <> asked
  <> "] reachable ["
  <> reachable
  <> "] expected ["
  <> expected
  <> "] connected ["
  <> connected
  <> "])"
}

fn outcome(answer: Result(a, e)) -> String {
  case answer {
    Ok(_) -> "answered"
    Error(error) -> "failed " <> string.inspect(error)
  }
}

fn place(pid: Pid) -> String {
  let at = node.from_atom(pid_node(pid))
  case at == node.self() {
    True -> "a process here"
    False -> "a process on " <> node.to_string(at)
  }
}

fn names(nodes: List(Node)) -> String {
  nodes |> list.map(node.to_string) |> string.join(" ")
}

fn when_connected(value: a, then: fn() -> a) -> a {
  case node.connected() {
    [] -> value
    _ -> then()
  }
}

fn log(line: String) -> Nil {
  case admit(clock.monotonic_ms()) {
    Admitted -> logging.log(logging.Info, line)
    LastAdmitted ->
      logging.log(
        logging.Info,
        line
          <> " (Fork dispatch trace: the rest of this second's lines are left out)",
      )
    Refused -> Nil
  }
}

pub type Admission {
  Admitted
  LastAdmitted
  Refused
}

pub fn admit(now_ms: Int) -> Admission {
  let window = now_ms / window_ms
  case table.ensure_public(budget()) {
    False -> Refused
    True ->
      case table.update_counter(budget(), window, 1, #(window, 0)) {
        Ok(1) -> {
          forget_before(window)
          admitted(1)
        }
        Ok(count) -> admitted(count)
        Error(Nil) -> Refused
      }
  }
}

fn admitted(count: Int) -> Admission {
  case count < per_window, count == per_window {
    True, _ -> Admitted
    False, True -> LastAdmitted
    False, False -> Refused
  }
}

fn forget_before(window: Int) -> Nil {
  let rows: List(#(Int, Int)) = table.to_list(budget())
  list.each(rows, fn(row) {
    case row.0 < window {
      True -> table.delete(budget(), row.0)
      False -> Nil
    }
  })
}
