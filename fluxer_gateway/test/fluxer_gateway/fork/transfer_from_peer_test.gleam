// SPDX-License-Identifier: AGPL-3.0-or-later

// Fork: `fork/transfer_from_peer.gleam` (tyne-chat/tyne#1152). `older` gives a
// community the records of production's build of 2026-12-26 (f918087d73), field
// by field; the new node must read them as if its own build had sent them.

import fluxer_gateway/core/guild as core_guild
import fluxer_gateway/core/id
import fluxer_gateway/fork/transfer_from_peer
import fluxer_gateway/guild/data.{type GuildData, type Loaded}
import fluxer_gateway/guild/data/decode as data_decode
import fluxer_gateway/guild/handoff/transfer.{type Transfer, Transfer}
import fluxer_gateway/threads/store
import fluxer_gateway/voice/guild_handler
import fluxer_gateway/voice/stage/model.{type StageState} as stage_model
import gleam/dict
import gleam/option.{Some}
import gleam/set
import support/voice_ids

@external(erlang, "erlang", "delete_element")
fn delete_element(index: Int, record: a) -> a

@external(erlang, "erlang", "setelement")
fn set_element(index: Int, record: a, field: b) -> a

@external(erlang, "erlang", "tuple_size")
fn size(record: a) -> Int

fn community() -> Loaded {
  let assert Ok(guild) = id.guild_id(5)
  let whole = fn(text: BitArray) { data_decode.Whole(text) }
  let assert Ok(found) =
    dict.from_list([
      #(
        "guild",
        whole(<<
          "{\"id\":\"5\",\"name\":\"n\",\"owner_id\":\"3\",\"nsfw_level\":0,",
          "\"nsfw\":true,\"features\":[\"A\"],\"afk_channel_id\":\"9\"}",
        >>),
      ),
      #("roles", whole(<<"[{\"id\":\"5\",\"permissions\":\"1\"}]">>)),
      #("channels", whole(<<"[{\"id\":\"9\",\"type\":2}]">>)),
      #("emojis", whole(<<"[{\"id\":\"7\"}]">>)),
      #("stickers", whole(<<"[{\"id\":\"8\"}]">>)),
      #("members", whole(<<"[{\"user\":{\"id\":\"3\"},\"roles\":[]}]">>)),
    ])
    |> data_decode.collections(guild, _)
  found
}

fn stage() -> StageState {
  let assert Ok(channel) = id.channel_id(9)
  let assert Ok(user) = id.user_id(3)
  let connection = voice_ids.conn("c1")
  stage_model.StageState(
    ..stage_model.new(),
    upserts: dict.from_list([#(connection, channel)]),
    armed: set.from_list([stage_model.ListFlush]),
    flushed: dict.from_list([#(stage_model.ListFlush, 7)]),
    loaded: True,
    wave: [stage_model.Leaving(channel:, user:, connection:)],
    closing: set.from_list([channel]),
  )
}

fn own() -> Transfer {
  let loaded = community()
  Transfer(
    loaded:,
    sessions: [],
    threads: store.export_handoff(store.new()),
    voice: guild_handler.new(loaded.data.facts),
    stage: stage(),
  )
}

fn older_facts(facts: core_guild.GuildFacts) -> core_guild.GuildFacts {
  // `afk_channel` is the last of nine, `nsfw` the fifth.
  delete_element(9, facts) |> delete_element(5, _)
}

fn older_data(found: GuildData) -> GuildData {
  let facts = older_facts(found.facts)
  // `soundboard_sounds` is the last of nine, `facts` the second.
  delete_element(9, found) |> set_element(2, _, facts)
}

fn older(moved: Transfer) -> Transfer {
  Transfer(
    ..moved,
    // `voice_states` is the last of four, `data` the second.
      loaded: delete_element(4, moved.loaded)
      |> set_element(2, _, older_data(moved.loaded.data)),
    voice: guild_handler.downgrade_voice(moved.voice),
    // `moved` is the last of twelve, `regrants` the eighth.
      stage: stage_model.state_for_peer(moved.stage, stage_model.BeforeEngine)
      |> delete_element(12, _)
      |> delete_element(8, _),
  )
}

pub fn a_community_of_production_s_build_arrives_as_this_build_s_own_test() {
  let moved = own()
  let sent = older(moved)
  assert size(sent.loaded) == 3
  assert size(sent.stage) == 10
  assert sent != moved
  assert transfer_from_peer.upgraded(sent) == moved
}

pub fn what_the_older_build_did_not_know_comes_from_the_properties_test() {
  let assert Ok(channel) = id.channel_id(9)
  let found = transfer_from_peer.upgraded(older(own())).loaded.data.facts
  assert core_guild.is_age_restricted(found)
  assert core_guild.afk_channel(found) == Some(channel)
}

pub fn an_unavailable_community_stays_unavailable_test() {
  let moved = own()
  let found = moved.loaded.data
  let gone =
    data.GuildData(
      ..found,
      facts: core_guild.set_unavailable(found.facts, True)
        |> core_guild.set_member_count(41),
    )
  let moved = Transfer(..moved, loaded: data.Loaded(..moved.loaded, data: gone))
  assert transfer_from_peer.upgraded(older(moved)) == moved
}

pub fn the_voice_formats_in_between_are_read_too_test() {
  let moved = own()
  assert transfer_from_peer.upgraded(
      Transfer(..moved, voice: guild_handler.downgrade_voice_v4(moved.voice)),
    )
    == moved
  assert transfer_from_peer.upgraded(
      Transfer(..moved, voice: guild_handler.downgrade_voice_v7(moved.voice)),
    )
    == moved
}

pub fn this_build_s_own_community_is_left_alone_test() {
  let moved = own()
  assert transfer_from_peer.upgraded(moved) == moved
}
