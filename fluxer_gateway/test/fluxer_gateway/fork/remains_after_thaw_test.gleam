// SPDX-License-Identifier: AGPL-3.0-or-later

// Fork: a community that dies between the freeze of a move that was given up
// and the thaw still has the people in its call disconnected
// (tyne-chat/tyne#1343, found by Concuerror: `formal/concuerror/`). Upstream
// looked at the row it leaves behind once, before the busy community had
// marked it as frozen, and then never again.

import fluxer_gateway/guild/handoff/freeze
import fluxer_gateway/guild/inbox
import gleam/erlang/process.{type Subject}
import gleam/list
import gleam/option.{None}
import support/guild_api
import support/guild_fixture as fixture
import support/guild_session as fake
import support/guild_voice as voice
import support/voice_ids
import support/wait

const voice_channel = 40

// Keeps the community busy until told to go on through what `started` gets.
fn keep_busy(handle: inbox.Handle, started: Subject(Subject(Nil))) -> Nil {
  process.send(
    handle.control,
    inbox.HealthProbe(0, fn(_, _) {
      let go_on = process.new_subject()
      process.send(started, go_on)
      process.receive_forever(go_on)
    }),
  )
}

pub fn a_crash_before_the_thaw_disconnects_the_call_test() {
  use api <- guild_api.with_api
  let found =
    fixture.new(1)
    |> fixture.with_text(10)
    |> fixture.with_channel(voice_channel, 2, None, [])
    |> fixture.with_member(2, [])
  let handle = fixture.started(api, found)
  let member = fake.start(2)
  assert fake.is_joined(fake.join(member, handle))
  voice.connect(api, handle, member, voice_channel, "conn-thaw-2")
  assert wait.until(2000, fn() {
    list.contains(voice_ids.counted(), "conn-thaw-2")
  })
  let first = process.new_subject()
  let second = process.new_subject()
  keep_busy(handle, first)
  let assert Ok(go_on) = process.receive(first, 2000)
  // The mover gives up while the community is busy: its inbox now holds the
  // freeze, more work, and then the thaw.
  let outcome =
    freeze.supervise(
      handle,
      fn(_) {
        process.send(
          handle.control,
          inbox.Freeze([process.self()], process.new_subject()),
        )
        keep_busy(handle, second)
        process.kill(process.self())
        Ok(Nil)
      },
      fn() { Nil },
    )
  assert outcome == Error(freeze.MoverCrashed)
  process.send(go_on, Nil)
  // It has taken the freeze and dies in the work behind it.
  let assert Ok(_) = process.receive(second, 2000)
  process.kill(handle.pid)
  assert wait.until(5000, fn() { voice.forced_connection(api, "conn-thaw-2") })
  fixture.stop(found)
}
