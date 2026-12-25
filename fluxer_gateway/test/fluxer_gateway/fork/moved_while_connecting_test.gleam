// SPDX-License-Identifier: AGPL-3.0-or-later

// Fork: a session that connects to its presence just before that presence
// moves to another node (`presence_moved` in session/presence_link.gleam). The
// presence's answer reaches the session through a process of its own, so the
// news of the move may overtake it (tyne-chat/tyne#1370). Found with
// formal/tla/Account.tla.

import fluxer_gateway/presence/pids
import fluxer_gateway/presence/protocol.{type Input}
import fluxer_gateway/session/control
import fluxer_gateway/session/manager/registry
import fluxer_gateway/session/presence_link
import gleam/erlang/process.{type Monitor, type Subject}
import gleam/list
import support/session_harness as h
import support/session_move as move
import support/wait

type Presence =
  Subject(Input(Monitor))

fn connects(to: Presence) -> Subject(protocol.ConnectReply) {
  case process.receive(to, 5000) {
    Ok(protocol.ConnectSession(reply:, ..)) -> reply
    Ok(_) -> connects(to)
    Error(Nil) -> panic as "the session does not ask the new presence"
  }
}

// Which of the two the session, now gone, has signed off from.
fn sign_offs(
  old: Presence,
  new: Presence,
  found: List(String),
) -> List(String) {
  let next =
    process.new_selector()
    |> process.select_map(old, fn(input) { #("old", input) })
    |> process.select_map(new, fn(input) { #("new", input) })
    |> process.selector_receive(0)
  case next {
    Ok(#(which, protocol.Disconnect(..))) ->
      sign_offs(old, new, [which, ..found])
    Ok(_) -> sign_offs(old, new, found)
    Error(Nil) -> list.reverse(found)
  }
}

pub fn a_session_whose_presence_moves_before_it_answers_links_to_the_new_one_test() {
  let user = h.unique_user()
  let old = process.new_subject()
  let new = process.new_subject()
  pids.put(user, old)
  use <- h.with_api(move.responder(user, []))
  let key = move.start(move.socket(), "tok-moved-connecting")
  let first = connects(old)
  let assert Ok(ref) = registry.lookup(key)
  pids.put(user, new)
  control.send(ref, control.PresenceMoved)
  // The session has heard of the move once it answers this.
  let _ = h.state_of(ref)
  let assert Ok(asking) = process.subject_owner(first)
  process.send(first, protocol.ConnectReply(<<"[]":utf8>>))
  // It has passed the old presence's answer on to the session, before the new
  // one gives its own.
  assert h.await_exit(asking, 5000)
  process.send(connects(new), protocol.ConnectReply(<<"[]":utf8>>))
  assert wait.until(5000, fn() { presence_link.is_linked(h.state_of(ref)) })
  let pid = h.session_pid(ref)
  h.terminate(ref)
  assert h.await_exit(pid, 5000)
  assert sign_offs(old, new, []) == ["new"]
    as "the session took the presence that had moved for its own"
  pids.delete(user)
}

// It is opened in the same moment, and moves to the new presence's node before
// it is connected. Its old process gets connected after all, to the old
// presence, and passes on what that one tells it (tyne-chat/tyne#1373).
pub fn a_session_that_hears_of_the_move_late_stays_with_the_new_presence_test() {
  let user = h.unique_user()
  let new = process.new_subject()
  pids.put(user, new)
  use <- h.with_api(move.responder(user, []))
  let key = move.start(move.socket(), "tok-moved-late")
  process.send(connects(new), protocol.ConnectReply(<<"[]":utf8>>))
  let assert Ok(ref) = registry.lookup(key)
  assert wait.until(5000, fn() { presence_link.is_linked(h.state_of(ref)) })
  control.send(ref, control.RelayedControl(control.PresenceMoved))
  assert presence_link.is_linked(h.state_of(ref))
  assert sign_offs(new, new, []) == []
    as "the session signed off from the presence that it is to stay with"
  let pid = h.session_pid(ref)
  h.terminate(ref)
  assert h.await_exit(pid, 5000)
  pids.delete(user)
}
