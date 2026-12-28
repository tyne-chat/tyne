// SPDX-License-Identifier: AGPL-3.0-or-later

// Fork: `fork/peer_form.gleam` (tyne-chat/tyne#1152). The other node is this one
// here, so what it reads is this build's own record. What the versioned formats
// leave out on purpose (when a stage last sent its lists, a call's monitors)
// tells a value that was translated from one that went out as it was.
// `handover_scenario_test.gleam` hands over between two nodes.

import bouncer_proto/codec_range.{CodecRange}
import bouncer_proto/key
import fluxer_gateway/core/id
import fluxer_gateway/core/node
import fluxer_gateway/core/raw_json
import fluxer_gateway/fork/peer_form
import fluxer_gateway/guild/handoff/codec as guild_codec
import fluxer_gateway/guild/handoff/transfer.{type Transfer, Transfer}
import fluxer_gateway/presence/handoff/codec as presence_codec
import fluxer_gateway/presence/id_set
import fluxer_gateway/presence/profile
import fluxer_gateway/presence/protocol.{type StartRequest, StartRequest}
import fluxer_gateway/presence/push_buffer
import fluxer_gateway/threads/store as threads
import fluxer_gateway/voice/call/handoff/codec as call_codec
import fluxer_gateway/voice/call/state.{type Call, Call, Member}
import fluxer_gateway/voice/guild_handler
import fluxer_gateway/voice/stage/model as stage_model
import gleam/dict
import gleam/dynamic.{type Dynamic}
import gleam/erlang/atom
import gleam/erlang/process
import gleam/int
import gleam/option.{None, Some}
import gleam/set
import support/call_handoff_fixtures as calls
import support/guild_handoff_fixtures as guilds
import support/voice_ids

@external(erlang, "gleam_stdlib", "identity")
fn to_dynamic(value: a) -> Dynamic

fn community() -> Transfer {
  let loaded = guilds.loaded([5, 6])
  let assert Ok(channel) = id.channel_id(1300)
  let connection = voice_ids.conn("c1")
  Transfer(
    loaded:,
    sessions: [],
    threads: threads.export_handoff(threads.new()),
    voice: guild_handler.new(loaded.data.facts),
    stage: stage_model.StageState(
      ..stage_model.new(),
      instances: dict.from_list([
        #(
          channel,
          stage_model.Instance(
            id: 1,
            channel:,
            topic: "t",
            raw: raw_json.wrap(<<"{\"topic\":\"t\"}">>),
          ),
        ),
      ]),
      upserts: dict.from_list([#(connection, channel)]),
      armed: set.from_list([stage_model.ListFlush]),
      loaded: True,
    ),
  )
}

fn presence() -> StartRequest {
  StartRequest(
    user: 5,
    profile: profile.new(
      fields: [#(profile.Id, <<"\"5\"":utf8>>)],
      restricted: False,
      bot: False,
    ),
    custom_status: None,
    settings_invisible: True,
    guilds: id_set.from_list([1200]),
    targets: id_set.from_list([6]),
    push_limits: push_buffer.default_limits(),
    carried: None,
  )
}

fn watched(call: Call) -> Call {
  let monitor = process.monitor(process.self())
  Call(
    ..call,
    sessions: dict.map_values(call.sessions, fn(_, member) {
      Member(..member, monitor: Some(monitor))
    }),
  )
}

pub fn a_community_goes_out_as_the_other_node_reads_it_test() {
  let moved = community()
  let sent_lists =
    Transfer(
      ..moved,
      stage: stage_model.StageState(
        ..moved.stage,
        flushed: dict.from_list([#(stage_model.ListFlush, 7)]),
      ),
    )
  assert sent_lists != moved
  assert peer_form.community(sent_lists, node.self()) == moved
}

pub fn a_call_goes_out_as_the_other_node_reads_it_test() {
  let call = calls.expected_tail().call
  assert watched(call) != call
  assert peer_form.call(watched(call), node.self()) == call
}

pub fn a_presence_goes_out_as_the_other_node_reads_it_test() {
  let request = presence()
  let assert Ok(bytes) = peer_form.written(presence_codec.tail(), request, 1)
  assert peer_form.read(key.presence, bytes) == Ok(to_dynamic(request))
  assert peer_form.presence(request, node.to_atom(node.self())) == request
}

pub fn every_version_in_common_carries_a_community_test() {
  let moved = community()
  let range = guild_codec.range()
  int.range(range.oldest_read, range.max_write + 1, Nil, fn(_, version) {
    let assert Ok(bytes) =
      peer_form.written(
        guild_codec.tail(),
        peer_form.community_tail(moved),
        version,
      )
    assert peer_form.read(key.guild, bytes) == Ok(to_dynamic(moved))
  })
}

pub fn every_version_in_common_carries_a_call_test() {
  let call = calls.expected_tail().call
  let range = call_codec.range()
  int.range(range.oldest_read, range.max_write + 1, Nil, fn(_, version) {
    let assert Ok(bytes) =
      peer_form.written(call_codec.tail(), peer_form.call_tail(call), version)
    assert peer_form.read(key.call, bytes) == Ok(to_dynamic(call))
  })
}

pub fn the_newest_version_that_both_know_is_written_test() {
  let mine =
    CodecRange(ns: key.guild, oldest_read: 4, max_read: 12, max_write: 12)
  assert peer_form.shared(mine, #(4, 12)) == Ok(12)
  assert peer_form.shared(mine, #(4, 11)) == Ok(11)
  assert peer_form.shared(mine, #(6, 14)) == Ok(12)
  assert peer_form.shared(mine, #(13, 14)) == Error(Nil)
  assert peer_form.shared(mine, #(1, 3)) == Error(Nil)
}

pub fn a_node_that_does_not_answer_gets_the_record_as_it_is_test() {
  let gone = atom.create("nobody@nowhere.invalid")
  let call = watched(calls.expected_tail().call)
  assert peer_form.call(call, node.from_atom(gone)) == call
}

pub fn what_cannot_be_read_is_an_answer_and_not_a_crash_test() {
  assert peer_form.versions(99) == Error(Nil)
  let assert Error(_) = peer_form.read(99, <<>>)
  let assert Error(_) = peer_form.read(key.guild, <<"nothing">>)
  let assert Ok(call) =
    peer_form.written(call_codec.tail(), calls.expected_tail(), 1)
  let assert Error(_) = peer_form.read(key.guild, call)
}
