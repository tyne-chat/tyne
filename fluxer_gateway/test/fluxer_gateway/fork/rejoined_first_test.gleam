// SPDX-License-Identifier: AGPL-3.0-or-later

// Fork: which sessions a handoff moves, and when (fork/rejoined_first.gleam,
// tyne-chat/tyne#1470).

import fluxer_gateway/core/id
import fluxer_gateway/core/session.{type SessionRef, SessionRef}
import fluxer_gateway/fork/rejoined_first
import fluxer_gateway/session/state.{type Internal, Rejoining}
import gleam/erlang/process.{type Subject}
import gleam/int

type Fake {
  Fake(ref: SessionRef, left: Subject(Subject(Int)))
}

type Input {
  Asked(Internal)
  Left(Subject(Int))
}

/// A session that is back in its communities once it has been asked `times`
/// times.
fn rejoining(times: Int) -> Fake {
  let started = process.new_subject()
  let assert Ok(user) = id.user_id(1)
  process.spawn(fn() {
    let inbox = process.new_subject()
    let left = process.new_subject()
    let ref = SessionRef(id: session.new_session_id(), user:, inbox:)
    process.send(started, Fake(ref:, left:))
    process.new_selector()
    |> process.select_map(rejoined_first.subject(process.self()), Asked)
    |> process.select_map(left, Left)
    |> answer(times)
  })
  process.receive_forever(started)
}

fn answer(inputs: process.Selector(Input), times: Int) -> Nil {
  case process.selector_receive_forever(inputs) {
    Asked(Rejoining(reply)) -> {
      process.send(reply, times > 0)
      answer(inputs, int.max(0, times - 1))
    }
    Asked(_) -> answer(inputs, times)
    Left(reply) -> {
      process.send(reply, times)
      answer(inputs, times)
    }
  }
}

fn is_back(fake: Fake) -> Bool {
  process.call_forever(fake.left, fn(reply) { reply }) == 0
}

pub fn sessions_that_become_movable_during_the_wait_are_waited_for_test() {
  let first = rejoining(3)
  let late = rejoining(3)
  // The drain starts while the handoff waits for the first one, and gives the
  // other node the second one too.
  let moving = fn() {
    case is_back(first) {
      False -> [first.ref]
      True -> [first.ref, late.ref]
    }
  }

  assert rejoined_first.settled(moving) == [first.ref, late.ref]
  assert is_back(late)
}

pub fn a_session_that_stays_away_moves_when_the_time_is_up_test() {
  let away = rejoining(1_000_000)

  assert rejoined_first.settled(fn() { [away.ref] }) == [away.ref]
  assert !is_back(away)
}

pub fn nothing_to_move_is_nothing_to_wait_for_test() {
  assert rejoined_first.settled(fn() { [] }) == []
}
