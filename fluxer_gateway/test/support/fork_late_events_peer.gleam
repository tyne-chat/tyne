// SPDX-License-Identifier: AGPL-3.0-or-later

// Fork: what `fluxer_gateway/fork/late_events_scenario_test.gleam` runs on
// the node that things move away from: each takes hold of a process as an API
// request does, moves it, and only then sends it the event.

import fluxer_gateway/core/id
import fluxer_gateway/core/node
import fluxer_gateway/core/presence.{Online}
import fluxer_gateway/core/raw_json
import fluxer_gateway/core/session
import fluxer_gateway/guild/handoff/freeze
import fluxer_gateway/guild/inbox
import fluxer_gateway/guild/manager/registry
import fluxer_gateway/presence/dispatch_id
import fluxer_gateway/presence/pids
import fluxer_gateway/presence/protocol
import fluxer_gateway/presence/route
import fluxer_gateway/util/decode
import gleam/bit_array
import gleam/bool
import gleam/erlang/atom
import gleam/erlang/process.{type Name, type Subject}
import gleam/list
import gleam/option.{None}
import support/presence_scenario as scn
import support/wait

/// Moves the community and sends its old process the events, in this order.
pub fn community_moves_first(
  guild: Int,
  target: String,
  events: List(#(String, String)),
) -> Bool {
  let assert Ok(guild_id) = id.guild_id(guild)
  let assert Ok(handle) = registry.lookup(guild_id)
  let assert Ok(Nil) =
    freeze.move(guild_id, node.from_atom(atom.create(target)))
  list.each(events, fn(event) {
    let assert Ok(payload) = decode.decode_json(<<{ event.1 }:utf8>>)
    process.send(handle.control, inbox.Dispatch(event.0, payload))
  })
  // Gone from here while it still passes them on: a drain waits for the row.
  wait.until(500, fn() { registry.lookup(guild_id) == Error(Nil) })
}

type Command {
  Move(
    target: String,
    events: List(#(String, String)),
    reply: Subject(List(String)),
  )
}

fn holder() -> Name(Command) {
  route.local_name("fork_late_events_presence")
}

/// Connects a session of the user's on this node, which starts the presence,
/// and keeps both until the node stops.
pub fn connect(user: Int) -> Bool {
  let ready = process.new_subject()
  process.spawn_unlinked(fn() {
    let assert Ok(Nil) = process.register(process.self(), holder())
    let fake = scn.rebinding_session(user, 1)
    let _ = scn.connect(fake, Online, [])
    scn.sync(user)
    process.send(ready, Nil)
    let Move(target, events, reply) =
      process.receive_forever(process.named_subject(holder()))
    process.send(reply, moved_first(fake, user, target, events))
    process.sleep_forever()
  })
  process.receive(ready, 10_000) == Ok(Nil)
}

/// Moves that presence and sends its old process the events, in this order:
/// the ones that the session has received, in the order it did.
pub fn presence_moves_first(
  target: String,
  events: List(#(String, String)),
) -> List(String) {
  process.call(process.named_subject(holder()), 14_000, Move(target, events, _))
}

fn moved_first(
  fake: scn.FakeSession,
  user: Int,
  target: String,
  events: List(#(String, String)),
) -> List(String) {
  let assert Ok(old) = pids.lookup(user)
  // As a drain asks (fork/presence_drain.gleam): the route table may be a
  // moment behind the join.
  let assert True =
    wait.until_every(10_000, 200, fn() {
      process.send(old, protocol.MoveTo(atom.create(target)))
      process.send(old, protocol.MoveRetry(None))
      pids.lookup(user) == Error(Nil)
    })
  list.each(events, fn(event) {
    process.send(
      old,
      protocol.UserDispatch(
        id: dispatch_id.mint(),
        event: event.0,
        data: raw_json.wrap(<<{ event.1 }:utf8>>),
        parsed: protocol.OtherEvent,
      ),
    )
  })
  received(fake, list.map(events, fn(event) { event.1 }), [])
}

fn received(
  fake: scn.FakeSession,
  waiting: List(String),
  found: List(String),
) -> List(String) {
  use <- bool.guard(waiting == [], list.reverse(found))
  case scn.next_seen(fake, 5000) {
    Error(Nil) -> list.reverse(found)
    Ok(scn.Frame(session.Dispatch(_, payload))) -> {
      let assert Ok(text) = bit_array.to_string(raw_json.to_bits(payload))
      case list.contains(waiting, text) {
        True ->
          received(fake, list.filter(waiting, fn(left) { left != text }), [
            text,
            ..found
          ])
        False -> received(fake, waiting, found)
      }
    }
    Ok(_) -> received(fake, waiting, found)
  }
}
