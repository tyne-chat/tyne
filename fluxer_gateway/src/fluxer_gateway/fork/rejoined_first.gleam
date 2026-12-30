// SPDX-License-Identifier: AGPL-3.0-or-later

// Fork: a deploy that no client notices (tyne-chat/tyne#1378).
//
// `cluster/handoff.gleam` moves a node's communities and then its sessions. A
// session is told to rejoin each community that has moved
// (`fork/late_guild_events.gleam`), quietly, after 100 to 1100 ms. Upstream
// moves the sessions right behind the last community, so before that: the
// session's new process is not connected to those communities, takes them for
// unavailable and tells the client so, which throws away the messages it has
// loaded and fetches them again (the mobile app also what it has stored). And
// what a community sent out since it moved, which it keeps for the sessions
// that are to rejoin, goes to the old process if that one's join is still on
// its way.
//
// So the mover (`session/manager/transfer.gleam`) first waits until the
// sessions it is about to move are back in their communities. Not for long: a
// community may be slow to start, and the drain has other things to move.
// Checked by formal/tla/Session.tla.
//
// Which sessions those are can change during the wait: a drain that starts then
// gives every session to the other node, also those that were to stay when the
// node joined. The mover once moved them unwaited for (tyne-chat/tyne#1470), so
// it looks again after each wait, and moves only what it has waited for. What
// becomes movable later still has a move of its own coming: the change that
// made it so starts the next handoff (`cluster/handoff.gleam`).

import fluxer_gateway/core/clock
import fluxer_gateway/core/session.{type SessionRef}
import fluxer_gateway/session/links
import fluxer_gateway/session/state.{type Internal, type State, Rejoining}
import gleam/bool
import gleam/erlang/atom
import gleam/erlang/process.{type Pid, type Subject}
import gleam/int
import gleam/list
import gleam/option.{None, Some}
import gleam/result
import gleam/set.{type Set}

// For all sessions together, however often it looks, from the last community's
// move: they wait at the same time, 1100 ms at the most, and then for the
// community's answer.
pub const limit_ms = 2500

const ask_again_ms = 25

/// The sessions that `moving` names, once they are back in their communities or
/// the time is up.
pub fn settled(moving: fn() -> List(SessionRef)) -> List(SessionRef) {
  look(moving, set.new(), clock.monotonic_ms() + limit_ms)
}

fn look(
  moving: fn() -> List(SessionRef),
  waited_for: Set(Pid),
  until: Int,
) -> List(SessionRef) {
  let sessions = moving()
  let found =
    list.filter_map(sessions, fn(ref) { process.subject_owner(ref.inbox) })
  case list.filter(found, fn(pid) { !set.contains(waited_for, pid) }) {
    [] -> sessions
    new -> {
      wait(new, until)
      look(moving, set.union(waited_for, set.from_list(new)), until)
    }
  }
}

fn wait(sessions: List(Pid), until: Int) -> Nil {
  let left = list.filter(sessions, asks(_, until))
  use <- bool.guard(left == [], Nil)
  use <- bool.guard(clock.monotonic_ms() + ask_again_ms >= until, Nil)
  process.sleep(ask_again_ms)
  wait(left, until)
}

/// Where a session's process gets the question. Only its own node asks, so it is
/// none of the messages that nodes of different versions must agree on
/// (`session/control.gleam`).
pub fn subject(session: Pid) -> Subject(Internal) {
  process.unsafely_create_subject(
    session,
    atom.to_dynamic(atom.create("fluxer_gateway_fork_rejoining")),
  )
}

// Whether a session is still rejoining: no if it has ended.
fn asks(session: Pid, until: Int) -> Bool {
  let monitor = process.monitor(session)
  let reply = process.new_subject()
  process.send(subject(session), Rejoining(reply))
  let answer =
    process.new_selector()
    |> process.select(reply)
    |> process.select_specific_monitor(monitor, fn(_) { False })
    |> process.selector_receive(int.max(0, until - clock.monotonic_ms()))
  process.demonitor_process(monitor)
  result.unwrap(answer, True)
}

/// The session's answer. One that has not sent READY yet connects to all its
/// communities afresh wherever it is.
pub fn is_rejoining(state: State) -> Bool {
  use <- bool.guard(state.ready != None, False)
  links.guild_ids(state.links)
  |> list.any(fn(guild) {
    case links.get(state.links, guild) {
      Some(links.Detached(_)) -> True
      _ -> False
    }
  })
}
