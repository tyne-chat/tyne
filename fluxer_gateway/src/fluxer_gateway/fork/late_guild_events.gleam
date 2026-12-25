// SPDX-License-Identifier: AGPL-3.0-or-later

// Fork: events that reach a community's old process just after it moved to
// another node (tyne-chat/tyne#1341). `guild/rpc/infra.gleam` looks a community
// up, sends it the event and tells the API that it was delivered. Upstream's
// process stops as soon as it has handed over the events it held (`Moved`), so
// one that crossed with the move was confirmed and then lost: a message was
// stored, but nobody's open client showed it. In bouncer mode upstream's old
// process passes late messages on for 10 s.
//
// `guild/server.gleam` calls `pass_on` once the process has cleaned up after
// itself. It leaves the registry first, so that whoever looks now finds the
// new node, waits `linger_ms` for what was already on its way, sends events on
// to the community's new owner, and stops. There they queue behind the events
// held during the move (`DispatchMany`, not `Replay`), so the order stays
// right. Everything else is dropped as before: sessions are told to rejoin
// (`GuildDown`), and whatever they still send here belongs to the old
// membership. A session that is moving itself gets its answer at once, as
// it would otherwise wait for this process to stop. With no other node to send
// events to, it stops at once, as upstream's does.

import fluxer_gateway/cluster/router
import fluxer_gateway/core/clock
import fluxer_gateway/core/guild as core_guild
import fluxer_gateway/core/id.{type GuildId}
import fluxer_gateway/core/node.{type Node}
import fluxer_gateway/core/session
import fluxer_gateway/guild/inbox.{type Handle}
import fluxer_gateway/guild/manager/registry
import fluxer_gateway/guild/read_model
import fluxer_gateway/guild/remote
import gleam/dynamic.{type Dynamic}
import gleam/dynamic/decode
import gleam/erlang/process.{type Selector}
import gleam/int
import gleam/list
import gleam/result
import logging

// Far longer than a message takes between two nodes, and no deploy waits for
// it: a drain counts registry rows.
pub const linger_ms = 1000

const send_timeout_ms = 2000

// How long a session waits at least before it rejoins (tyne-chat/tyne#1364).
const rejoin_after_ms = 100

type Late {
  Control(inbox.Control)
  Request(core_guild.GuildRequest)
}

// When a session that is told to rejoin does so. The events held during the
// move have reached everybody who was connected here, and the new node sends
// them to whoever is connected there when they are replayed, a few
// milliseconds after `Moved`. Upstream's delay starts at 0, so that a session
// could be back before the replay and get them twice.
pub fn rejoin(jitter_ms: Int) -> Int {
  rejoin_after_ms + int.random(jitter_ms)
}

pub fn pass_on(handle: Handle) -> Nil {
  let guild = handle.ref.guild
  case new_owner(guild) {
    Error(Nil) -> Nil
    Ok(_) -> {
      registry.remove(guild, handle)
      read_model.delete(guild, handle.pid)
      process.new_selector()
      |> process.select_map(handle.control, Control)
      |> process.select_map(handle.ref.inbox, Request)
      |> wait(guild, clock.monotonic_ms() + linger_ms)
    }
  }
}

fn new_owner(guild: GuildId) -> Result(Node, Nil) {
  use owner <- result.try(router.owner_node(router.GuildKey(guild), node.Guilds))
  case owner == node.self() {
    True -> Error(Nil)
    False -> Ok(owner)
  }
}

fn wait(selector: Selector(Late), guild: GuildId, until: Int) -> Nil {
  let left = int.max(0, until - clock.monotonic_ms())
  case process.selector_receive(selector, left) {
    Error(Nil) -> Nil
    // The community comes back to this node, which waits for this process.
    Ok(Control(inbox.Shutdown(reply))) -> process.send(reply, Nil)
    Ok(late) -> {
      take(guild, late)
      wait(selector, guild, until)
    }
  }
}

fn take(guild: GuildId, late: Late) -> Nil {
  case late {
    Control(inbox.Dispatch(event, payload)) -> send(guild, [#(event, payload)])
    Control(inbox.DispatchMany(events)) -> send(guild, events)
    Control(inbox.HealthProbe(token, pong)) -> pong(token, clock.monotonic_ms())
    Request(core_guild.SessionMoved(from:, ..)) ->
      session.send(from, session.GuildRebound(guild, False))
    Control(_) | Request(_) -> Nil
  }
}

fn send(guild: GuildId, events: List(#(String, Dynamic))) -> Nil {
  let sent = {
    use owner <- result.try(new_owner(guild))
    remote.call(
      owner,
      "fluxer_gateway@fork@late_guild_events",
      "take_here",
      [remote.arg(guild), remote.arg(events)],
      send_timeout_ms,
      expecting: decode.bool,
    )
  }
  let #(level, outcome) = case sent {
    Ok(True) -> #(logging.Info, "passed on")
    Ok(False) | Error(_) -> #(logging.Warning, "lost")
  }
  logging.log(
    level,
    "Guild "
      <> id.guild_id_to_string(guild)
      <> " has moved: "
      <> outcome
      <> " "
      <> int.to_string(list.length(events))
      <> " late event(s)",
  )
}

// Runs on the community's new node.
pub fn take_here(guild: GuildId, events: List(#(String, Dynamic))) -> Bool {
  case registry.lookup(guild) {
    Ok(handle) -> {
      process.send(handle.control, inbox.DispatchMany(events))
      True
    }
    Error(Nil) -> False
  }
}
