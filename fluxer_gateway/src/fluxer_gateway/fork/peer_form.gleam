// SPDX-License-Identifier: AGPL-3.0-or-later

// Fork: what a node hands over in membership mode, in the form of the node that
// takes it over (tyne-chat/tyne#1152).
//
// Bouncer mode sends a community, a call and a presence in upstream's versioned
// formats, and the reader translates. Membership mode, which production runs,
// sends the records of the node's own build as they are, so a deploy that
// changed one of them lost every community (their live events stopped until the
// old node was gone) and broke the calls. So before a node hands something over,
// it asks the other node which versions of upstream's format it reads, writes
// the newest that both know, and lets the other node read it. The answer is a
// record of the other node's own build, which this node does not look at: it
// goes out in the same message as before. Asking changes nothing on the other
// node, so the order of a handover and who owns what stay as they were, and an
// answer that comes too late does no harm.
//
// The record goes out as it is, as before, when that does not work: the other
// node's build is older than this module, or has no version in common with this
// one. `fork/transfer_from_peer.gleam` reads a community that arrives so.
//
// The voice requests that a community set aside during its move follow it in the
// same way (`held`): one in the form of another build stops the community that
// gets it (tyne-chat/tyne#1416). What waited for a call or a presence goes out as
// it is: upstream writes a call's messages for the other node's epoch
// (`fork/peer_epoch.gleam`), and a presence's are the ones that nodes send each
// other at any time.
//
// Other builds call `versions`, `read` and `read_held` by name: keep their
// names, their arguments and the shape of their answers.

import bouncer_proto/codec_range.{type CodecRange}
import bouncer_proto/key
import fluxer_gateway/core/node.{type Node}
import fluxer_gateway/fork/isolated
import fluxer_gateway/guild/handoff/codec as guild_codec
import fluxer_gateway/guild/handoff/transfer.{type Transfer, Transfer}
import fluxer_gateway/guild/remote
import fluxer_gateway/handoff/codec.{type Codec}
import fluxer_gateway/presence/handoff/codec as presence_codec
import fluxer_gateway/presence/protocol.{type StartRequest}
import fluxer_gateway/voice/call/handoff/codec as call_codec
import fluxer_gateway/voice/call/state.{type Call}
import fluxer_gateway/voice/guild_handler.{type VoiceRequest}
import gleam/bool
import gleam/dict
import gleam/dynamic.{type Dynamic}
import gleam/dynamic/decode.{type Decoder}
import gleam/erlang/atom.{type Atom}
import gleam/erlang/process.{type Pid, type Subject}
import gleam/int
import gleam/list
import gleam/option.{None}
import gleam/result
import gleam/string
import logging

const module = "fluxer_gateway@fork@peer_form"

const versions_timeout_ms = 2000

const read_timeout_ms = 5000

@external(erlang, "erlang", "node")
fn node_of(pid: Pid) -> Atom

@external(erlang, "gleam_stdlib", "identity")
fn opaque_record(value: a) -> Dynamic

// A record of the other node's build, to pass on and never to look into.
@external(erlang, "gleam_stdlib", "identity")
fn record_of_peer(value: Dynamic) -> a

pub fn community(moved: Transfer, target: Node) -> Transfer {
  in_form_of(target, guild_codec.tail(), community_tail(moved))
  |> or_as_it_is(moved, target, "a community")
}

pub fn call(call: Call, target: Node) -> Call {
  in_form_of(target, call_codec.tail(), call_tail(call))
  |> or_as_it_is(call, target, "a call")
}

pub fn presence(request: StartRequest, target: Atom) -> StartRequest {
  let target = node.from_atom(target)
  in_form_of(target, presence_codec.tail(), request)
  |> or_as_it_is(request, target, "a presence")
}

// The requests in the order they came. One for which the other build has no form
// is refused instead, as in bouncer mode.
pub fn held(
  requests: List(VoiceRequest),
  target: Subject(VoiceRequest),
) -> List(VoiceRequest) {
  case process.subject_owner(target) {
    Error(Nil) -> requests
    Ok(pid) -> {
      let target = node.from_atom(node_of(pid))
      isolated.run(
        fn() { held_in_form_of(target, requests) },
        Error("the translation crashed"),
      )
      |> or_as_it_is(requests, target, "a community's held voice requests")
    }
  }
}

fn held_in_form_of(
  target: Node,
  requests: List(VoiceRequest),
) -> Result(#(Int, Dynamic), String) {
  let format = guild_codec.inbox()
  use version <- result.try(version_for(target, format))
  let #(forms, without) = held_forms(requests, version)
  use found <- result.map(ask(
    target,
    "read_held",
    [remote.arg(format.ns), remote.arg(forms)],
    read_timeout_ms,
  ))
  list.each(without, guild_handler.refuse_for_peer)
  #(version, found)
}

// Also the requests for which `version` has no form.
pub fn held_forms(
  requests: List(VoiceRequest),
  version: Int,
) -> #(List(BitArray), List(VoiceRequest)) {
  let #(forms, without) =
    list.map(requests, fn(request) {
      written(guild_codec.inbox(), guild_codec.VoiceOp(request), version)
      |> result.replace_error(request)
    })
    |> result.partition
  #(list.reverse(forms), list.reverse(without))
}

pub fn community_tail(moved: Transfer) -> guild_codec.Tail {
  guild_codec.Tail(
    loaded: moved.loaded,
    sessions: moved.sessions,
    threads: moved.threads,
    voice: moved.voice,
    table: None,
    staged: None,
    stage: guild_codec.StageWhole(moved.stage),
  )
}

pub fn call_tail(call: Call) -> call_codec.Tail {
  call_codec.Tail(call:, located: dict.new())
}

// Called by the other node: the oldest and the newest version this build reads.
pub fn versions(ns: Int) -> Result(#(Int, Int), Nil) {
  case ns {
    _ if ns == key.guild -> Ok(guild_codec.range())
    _ if ns == key.call -> Ok(call_codec.range())
    _ if ns == key.presence -> Ok(presence_codec.range())
    _ -> Error(Nil)
  }
  |> result.map(fn(range) { #(range.oldest_read, range.max_read) })
}

// Called by the other node: `bytes` as a record of this build.
pub fn read(ns: Int, bytes: BitArray) -> Result(Dynamic, String) {
  case ns {
    _ if ns == key.guild -> {
      use tail <- result.map(decoded(guild_codec.tail(), bytes))
      Transfer(
        loaded: tail.loaded,
        sessions: tail.sessions,
        threads: tail.threads,
        voice: tail.voice,
        stage: guild_codec.whole_stage(tail.stage),
      )
      |> opaque_record
    }
    _ if ns == key.call -> {
      use tail <- result.map(decoded(call_codec.tail(), bytes))
      opaque_record(tail.call)
    }
    _ if ns == key.presence ->
      decoded(presence_codec.tail(), bytes) |> result.map(opaque_record)
    _ -> Error("unknown namespace " <> int.to_string(ns))
  }
}

// Called by the other node: the messages that waited, as records of this build.
pub fn read_held(
  ns: Int,
  messages: List(BitArray),
) -> Result(List(Dynamic), String) {
  use <- bool.guard(
    ns != key.guild,
    Error("unknown namespace " <> int.to_string(ns)),
  )
  use bytes <- list.try_map(messages)
  use found <- result.try(decoded(guild_codec.inbox(), bytes))
  case found {
    guild_codec.VoiceOp(request) -> Ok(opaque_record(request))
    _ -> Error("not a voice request")
  }
}

fn decoded(format: Codec(value), bytes: BitArray) -> Result(value, String) {
  codec.decode(format, bytes)
  |> result.map(fn(found) { found.1 })
  |> result.map_error(string.inspect)
}

// The newest version that this node writes and the other reads.
pub fn shared(mine: CodecRange, theirs: #(Int, Int)) -> Result(Int, Nil) {
  let #(oldest, newest) = theirs
  let version = int.min(mine.max_write, newest)
  case version >= oldest && version >= mine.oldest_read {
    True -> Ok(version)
    False -> Error(Nil)
  }
}

pub fn written(
  format: Codec(value),
  value: value,
  version: Int,
) -> Result(BitArray, String) {
  codec.encode(format, value, version, 0) |> result.map_error(string.inspect)
}

// In a process of its own: a value that cannot be written then costs the
// translation, not the handover.
fn in_form_of(
  target: Node,
  format: Codec(value),
  value: value,
) -> Result(#(Int, Dynamic), String) {
  isolated.run(
    fn() {
      use version <- result.try(version_for(target, format))
      use bytes <- result.try(written(format, value, version))
      use found <- result.map(ask(
        target,
        "read",
        [remote.arg(format.ns), remote.arg(bytes)],
        read_timeout_ms,
      ))
      #(version, found)
    },
    Error("the translation crashed"),
  )
}

fn version_for(target: Node, format: Codec(value)) -> Result(Int, String) {
  use theirs <- result.try(their_versions(target, format.ns))
  shared(format.range, theirs) |> result.replace_error("no version in common")
}

fn their_versions(target: Node, ns: Int) -> Result(#(Int, Int), String) {
  let range = {
    use oldest <- decode.field(0, decode.int)
    use newest <- decode.field(1, decode.int)
    decode.success(#(oldest, newest))
  }
  use found <- result.try(ask(
    target,
    "versions",
    [remote.arg(ns)],
    versions_timeout_ms,
  ))
  decode.run(found, range) |> result.replace_error("versions of another shape")
}

// The answer of `versions` or `read`. What an older build or a crash answers
// instead holds the arguments of the call, so it is not looked into.
fn ask(
  target: Node,
  function: String,
  args: List(remote.Arg),
  timeout_ms: Int,
) -> Result(Dynamic, String) {
  remote.call(target, module, function, args, timeout_ms, expecting: answer())
  |> result.replace_error("no answer from " <> function)
  |> result.flatten
}

fn answer() -> Decoder(Result(Dynamic, String)) {
  use tag <- decode.field(0, atom.decoder())
  use found <- decode.field(1, decode.dynamic)
  case atom.to_string(tag) {
    "ok" -> decode.success(Ok(found))
    "error" -> decode.success(Error(string.inspect(found)))
    _ -> decode.failure(Error(""), "Result")
  }
}

fn or_as_it_is(
  found: Result(#(Int, Dynamic), String),
  value: value,
  target: Node,
  what: String,
) -> value {
  let line =
    "Gateway handoff: " <> what <> " goes to " <> node.to_string(target)
  case found {
    Ok(#(version, translated)) -> {
      logging.log(
        logging.Info,
        line <> " in version " <> int.to_string(version),
      )
      record_of_peer(translated)
    }
    Error(reason) -> {
      logging.log(
        logging.Warning,
        line <> " in this build's own form: " <> reason,
      )
      value
    }
  }
}
