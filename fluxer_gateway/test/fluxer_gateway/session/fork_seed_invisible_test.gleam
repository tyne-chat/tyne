// SPDX-License-Identifier: AGPL-3.0-or-later

import fluxer_gateway/core/presence
import fluxer_gateway/core/session
import fluxer_gateway/nif
import fluxer_gateway/session/seed
import gleam/dynamic
import gleam/option.{type Option, None, Some}

fn identify(asked: Option(String)) -> session.Identify {
  session.Identify(
    token: "token",
    properties: session.ClientProperties(os: "", browser: "", device: ""),
    shard: None,
    presence: option.map(asked, fn(text) {
      dynamic.properties([#(dynamic.string("status"), dynamic.string(text))])
    }),
    flags: session.IdentifyFlags(
      debounce_message_reactions: False,
      channel_threads: False,
      guild_visits: False,
      stage_channels: False,
      favorites: False,
      stage_voice_states: False,
    ),
    ignored_events: [],
    initial_guild_id: None,
    e2ee_capable: False,
    mobile: False,
    latitude: None,
    longitude: None,
    fluxer_voice_capable: False,
  )
}

fn seeded(asked: Option(String), settings: String) -> seed.Seed {
  let assert Ok(Nil) = nif.load()
  let data = <<
    "{\"user\":{\"id\":\"123456789012345678\",\"username\":\"u\"}":utf8,
    settings:utf8,
    "}":utf8,
  >>
  let assert Ok(found) =
    seed.from_api(session.new_session_id(), identify(asked), 1, data)
  found
}

fn stored(status: String) -> String {
  ",\"user_settings\":{\"status\":\"" <> status <> "\"}"
}

pub fn stored_invisible_hides_every_session_from_the_start_test() {
  let found = seeded(Some("online"), stored("invisible"))
  assert found.status == presence.Invisible
  assert found.settings_invisible
}

pub fn stored_invisible_hides_a_session_that_asks_for_idle_test() {
  let found = seeded(Some("idle"), stored("invisible"))
  assert found.status == presence.Idle
  assert found.settings_invisible
}

pub fn stored_offline_hides_every_session_test() {
  assert seeded(None, stored("offline")).settings_invisible
}

pub fn visible_stored_statuses_leave_sessions_in_charge_test() {
  assert !seeded(None, stored("online")).settings_invisible
  assert !seeded(None, stored("idle")).settings_invisible
  assert !seeded(None, stored("dnd")).settings_invisible
}

pub fn no_stored_status_leaves_sessions_in_charge_test() {
  assert !seeded(None, "").settings_invisible
  assert !seeded(None, stored("nonsense")).settings_invisible
}
