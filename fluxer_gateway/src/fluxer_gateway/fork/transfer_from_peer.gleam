// SPDX-License-Identifier: AGPL-3.0-or-later

// Fork: a community that a node of an older build hands over in membership mode
// (tyne-chat/tyne#1152).
//
// Bouncer mode sends a community in a versioned format, and upstream translates
// older versions as it reads them (`guild/handoff/codec.gleam`). Membership mode,
// which production runs, sends the records of the node's own build as they are
// (`Transfer`). When a build changes one of them, the new node takes one field
// for another, cannot start the community, and its live events are lost until
// the old node stops. So the new node brings what it receives into its own
// shape first, with upstream's translations where there are any.
//
// Every step looks at the size of the record, so it leaves this build's own
// records alone. A step can go once production's gateway is newer than the
// change it is for, which is named there. A record that changes without one is
// found by the rehearsal of a deploy (tyne-chat/tyne#1147), which hands over
// from production's gateway.

import fluxer_gateway/core/guild as core_guild
import fluxer_gateway/core/raw_json
import fluxer_gateway/guild/data.{type GuildData, type Loaded, GuildData, Loaded}
import fluxer_gateway/guild/data/decode as data_decode
import fluxer_gateway/guild/handoff/transfer.{type Transfer, Transfer}
import fluxer_gateway/voice/guild_handler.{type GuildVoice}
import fluxer_gateway/voice/stage/model.{type StageState} as stage_model
import gleam/dict
import gleam/dynamic
import gleam/result

@external(erlang, "erlang", "tuple_size")
fn size(record: a) -> Int

@external(erlang, "erlang", "element")
fn element(index: Int, record: a) -> b

@external(erlang, "erlang", "insert_element")
fn insert_element(index: Int, record: a, field: b) -> a

@external(erlang, "erlang", "append_element")
fn append_element(record: a, field: b) -> a

pub fn upgraded(moved: Transfer) -> Transfer {
  Transfer(
    ..moved,
    loaded: loaded(moved.loaded),
    voice: voice(moved.voice),
    stage: stage(moved.stage),
  )
}

// fluxerapp/fluxer#4916 put fields into the middle of the voice state. Its last
// two formats have as many fields as this build's, but no build that production
// ran had them.
fn voice(found: GuildVoice) -> GuildVoice {
  guild_handler.upgrade_voice(found)
  |> result.try_recover(fn(_) { guild_handler.upgrade_voice_v4(found) })
  |> result.try_recover(fn(_) { guild_handler.upgrade_voice_v7(found) })
  |> result.unwrap(found)
}

const stage_before_regrants = 10

// The same change: `regrants` in the middle and `moved` at the end. Upstream's
// `state_from_peer` does the audiences and their listeners.
fn stage(found: StageState) -> StageState {
  case size(found) == stage_before_regrants {
    True ->
      found
      |> insert_element(8, _, dict.new())
      |> append_element(dict.new())
    False -> found
  }
  |> stage_model.state_from_peer
}

// The same change again: `voice_states` in `Loaded`, `soundboard_sounds` in
// `GuildData`, and `nsfw` and `afk_channel` in the facts. The facts are read
// anew from the community's properties, which came along.
fn loaded(found: Loaded) -> Loaded {
  case data.is_current(found) {
    True -> found
    False ->
      Loaded(
        data: guild_data(element(2, found)),
        members: element(3, found),
        voice_states: [],
      )
  }
}

const data_before_soundboard = 8

fn guild_data(found: GuildData) -> GuildData {
  let found = case size(found) == data_before_soundboard {
    True -> append_element(found, raw_json.wrap(<<"[]">>))
    False -> found
  }
  GuildData(..found, facts: facts(found.facts))
  |> data_decode.rewrite_facts(dynamic.properties([]))
}

const facts_before_nsfw = 7

fn facts(found: core_guild.GuildFacts) -> core_guild.GuildFacts {
  case size(found) == facts_before_nsfw {
    True ->
      core_guild.facts(
        id: element(2, found),
        owner: element(3, found),
        nsfw_level: element(4, found),
        features: element(5, found),
        member_count: element(6, found),
      )
      |> core_guild.set_unavailable(element(7, found))
    False -> found
  }
}
