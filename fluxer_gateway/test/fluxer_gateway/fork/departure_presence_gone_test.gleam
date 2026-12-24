// SPDX-License-Identifier: AGPL-3.0-or-later

// Fork: a session that moves to another node does not wait for a presence that
// has already moved or is gone (tyne-chat/tyne#1337). Upstream waited for its
// answer for the whole `server_move_relay_ms`, and the new session then
// reconnected its presence, so that the user flashed offline.

import fluxer_gateway/config/settings
import fluxer_gateway/core/raw_json
import fluxer_gateway/core/session.{type SessionInbox}
import fluxer_gateway/presence/client
import fluxer_gateway/session/control.{type Control}
import fluxer_gateway/session/departure
import fluxer_gateway/session/state.{Detached, PresenceUp}
import gleam/erlang/process.{type Pid, type Subject}
import gleam/json
import gleam/list
import gleam/option.{Some}
import support/isolation
import support/session_harness as h
import support/wait

// What the new session is told when the old one departs from a presence that
// does `answer` once it has read the repoint, then stops. `done` runs when the
// new session has been told that the old one is done, with the old one's inbox.
fn told(
  token: String,
  answer: fn(Pid) -> Nil,
  done: fn(Subject(SessionInbox)) -> Nil,
) -> List(Control) {
  isolation.set_durations(fn(d) {
    settings.Durations(
      ..d,
      session: settings.SessionDurations(
        ..d.session,
        server_move_relay_ms: 60_000,
      ),
    )
  })
  use <- h.with_api(h.session_api(h.session_data(h.unique_user(), False, [])))
  let #(ref, _, _) = h.ready_session(token)
  assert wait.until(3000, fn() {
    case h.state_of(ref).presence {
      PresenceUp(_, _) -> True
      _ -> False
    }
  })
  let live = h.state_of(ref)
  let assert PresenceUp(link, _) = live.presence
  let target_inbox: Subject(SessionInbox) = process.new_subject()
  let departed = process.new_subject()
  let old = process.new_subject()
  process.spawn(fn() {
    let me = session.SessionRef(..live.me, inbox: process.new_subject())
    process.send(old, me.inbox)
    let target = session.SessionRef(..live.me, inbox: target_inbox)
    let departing = process.self()
    let ready = process.new_subject()
    let presence =
      process.spawn_unlinked(fn() {
        let inbox = process.new_subject()
        process.send(ready, inbox)
        let _ = process.receive_forever(inbox)
        answer(departing)
      })
    let link = client.rebind(link, process.receive_forever(ready))
    departure.run(
      state.State(
        ..live,
        me:,
        socket: Detached(0),
        presence: PresenceUp(link, Some(process.monitor(presence))),
      ),
      target,
    )
    process.send(departed, Nil)
  })
  let old = process.receive_forever(old)
  let before = until_done(control.subject(process.self()), [])
  done(old)
  let assert Ok(Nil) = process.receive(departed, 5000)
    as "the old session did not stop"
  h.terminate(ref)
  list.append(before, drain(control.subject(process.self()), []))
}

fn until_done(inbox: Subject(Control), found: List(Control)) -> List(Control) {
  let assert Ok(message) = process.receive(inbox, 5000)
    as "the departure waited for the presence"
  case message {
    control.MoveDone(..) -> list.reverse([message, ..found])
    _ -> until_done(inbox, [message, ..found])
  }
}

fn drain(inbox: Subject(a), found: List(a)) -> List(a) {
  case process.receive(inbox, 0) {
    Ok(message) -> drain(inbox, [message, ..found])
    Error(Nil) -> list.reverse(found)
  }
}

fn moves(departing: Pid) -> Nil {
  process.send(control.subject(departing), control.PresenceMoved)
  // Alive for as long as the departing session is.
  let watch = process.monitor(departing)
  process.new_selector()
  |> process.select_specific_monitor(watch, fn(_) { Nil })
  |> process.selector_receive_forever
}

pub fn a_presence_that_has_moved_is_an_answer_test() {
  let controls = told("tok-presence-moved", moves, fn(_) { Nil })
  // The new session finds the presence again itself.
  assert list.contains(controls, control.RelayedControl(control.PresenceMoved))
  assert list.contains(controls, control.MoveDone(guilds: [], presence: True))
}

pub fn a_presence_that_is_gone_is_an_answer_test() {
  let controls = told("tok-presence-gone", fn(_) { Nil }, fn(_) { Nil })
  assert list.contains(controls, control.MoveDone(guilds: [], presence: False))
}

// The moved presence sends to the old session until the new one has linked up.
pub fn an_event_behind_the_move_is_passed_on_test() {
  let note =
    session.Dispatch("USER_NOTE_UPDATE", raw_json.from_json(json.null()))
  let controls =
    told("tok-presence-late", moves, fn(old) { process.send(old, note) })
  assert list.last(controls) == Ok(control.Relayed(note))
}
