//// The Gleam half of the eta rig (tyne-chat/tyne#1339): boots the real gateway processes on one
//// simulated node, without its listeners and outside connections, plays the people connected to it
//// and answers for the API. `../run.sh eta` compiles this file as `test/support/eta_rig.gleam` of
//// a copy.

// SPDX-License-Identifier: AGPL-3.0-or-later

import fluxer_gateway/app/drain
import fluxer_gateway/cluster/discovery
import fluxer_gateway/cluster/handoff
import fluxer_gateway/cluster/membership
import fluxer_gateway/cluster/relay
import fluxer_gateway/cluster/router
import fluxer_gateway/config/rollout
import fluxer_gateway/config/settings
import fluxer_gateway/core/raw_json
import fluxer_gateway/core/session.{
  Close, DispatchFrame, ReconnectFrame, Send, SocketRef,
}
import fluxer_gateway/fork/guild_here
import fluxer_gateway/gateway/start_gate
import fluxer_gateway/guild/counts_cache
import fluxer_gateway/guild/ets_owner
import fluxer_gateway/guild/health
import fluxer_gateway/guild/manager as guild_manager
import fluxer_gateway/guild/rpc/params as rpc_params
import fluxer_gateway/nif
import fluxer_gateway/presence/cache as presence_cache
import fluxer_gateway/presence/fanout
import fluxer_gateway/presence/manager as presence_manager
import fluxer_gateway/push/permit
import fluxer_gateway/rpc/server as rpc_server
import fluxer_gateway/session/manager
import fluxer_gateway/session/manager/transfer
import fluxer_gateway/voice/call/manager as call_manager
import fluxer_gateway/voice/counts as voice_counts
import gleam/dynamic/decode
import gleam/erlang/process
import gleam/int
import gleam/json
import gleam/list
import gleam/option.{None, Some}
import gleam/otp/static_supervisor
import gleam/result
import gleam/string
import support/guild_fixture as fixture
import support/session_harness as h
import support/session_move

/// What a test person or the API saw, in the order it happened.
pub type Note {
  Frame(who: Int, seq: Int, event: String, id: String)
  Moved(who: Int, seq: Int)
  Reattached(who: Int)
  Reconnect(who: Int)
  Closed(who: Int, code: String)
  Joined(who: Int, how: String)
  Booted(node: String, how: String)
  NodeDied(node: String, how: String)
  DrainStarted
  DrainDone
}

@external(erlang, "gw_obs", "note")
fn note(what: Note) -> Nil

pub fn load_nif() -> String {
  string.inspect(nif.load())
}

pub fn store_settings(peers: List(String)) -> Nil {
  let _ =
    settings.store(
      settings.Settings(
        ..settings.defaults(),
        cluster_enabled: True,
        cluster_static_peers: peers,
        api_rpc_endpoint: Some("http://api.sim/rpc"),
        push_enabled: False,
        logger_level: settings.Critical,
      ),
    )
  Nil
}

/// The children of app/supervisor.gleam for a clustered all-roles node, in its order, without:
/// the HTTP client, the NATS pool, the two config pollers, voice permission sync, periodic GC,
/// watchdog, stall monitor, the push server and outbox, and the listeners.
pub fn boot(name: String, peers: List(String)) -> Nil {
  store_settings(peers)
  let s = settings.get()
  let started =
    [
      ets_owner.supervised(s),
      permit.supervised(s),
      rpc_server.supervised(s),
      rollout.supervised_changes(s),
      start_gate.supervised(s),
      discovery.supervised(s),
      membership.supervised(s),
      relay.supervised(s),
      fanout.supervised(s),
      transfer.supervised(s),
      manager.supervised(s),
      presence_cache.supervised(s),
      presence_manager.supervised(s),
      health.supervised(s),
      counts_cache.supervised(s),
      guild_manager.supervised(s),
      voice_counts.supervised(s),
      call_manager.supervised(s),
      handoff.supervised(s),
    ]
    |> list.fold(
      static_supervisor.new(static_supervisor.OneForOne)
        |> static_supervisor.restart_tolerance(intensity: 5, period: 10),
      static_supervisor.add,
    )
    |> static_supervisor.start
  let how = case started {
    Ok(_) -> "ok"
    Error(reason) -> string.inspect(reason)
  }
  note(Booted(name, how))
  let died =
    process.new_selector()
    |> process.select_trapped_exits(fn(exit) { string.inspect(exit) })
    |> process.selector_receive_forever
  note(NodeDied(name, died))
}

// --- The API's answers ---

pub type Reply {
  Reply(status: Int, body: String)
}

pub fn guild(id: Int, users: List(Int)) -> fixture.Guild {
  let assert [owner, ..rest] = users
  let base = fixture.new(owner)
  list.fold(
    rest,
    fixture.Guild(..base, id:) |> fixture.with_text(session_move.channel),
    fn(found, user) { fixture.with_member(found, user, []) },
  )
}

@external(erlang, "gw_obs", "get")
fn get_guild(key: String, default: option.Option(a)) -> fixture.Guild

pub fn answer(body: BitArray) -> Reply {
  let found = get_guild("guild", None)
  let assert Ok(value) = json.parse_bits(body, decode.dynamic)
  let kind =
    decode.run(value, decode.at(["type"], decode.string)) |> result.unwrap("")
  let user =
    decode.run(value, decode.at(["token"], decode.string))
    |> result.replace_error(Nil)
    |> result.try(int.parse)
    |> result.unwrap(0)
  let reply = session_move.responder(user, [found])(kind, value)
  Reply(reply.status, reply.body)
}

// --- People ---

@external(erlang, "gw_stub", "pause")
fn pause(ms: Int) -> Nil

/// One person: a socket on this node that behaves as gateway/socket.gleam does when its session
/// moves, and writes down every frame.
pub fn join(user: Int) -> Nil {
  connect(user, user, process.new_subject())
}

/// Another app of that person, closed after so many ms. What it gets is written down as `app`'s.
pub fn open(user: Int, app: Int, stay_ms: Int) -> Nil {
  let closing = process.new_subject()
  process.send_after(closing, stay_ms, Nil)
  connect(user, app, closing)
}

fn connect(user: Int, app: Int, closing: process.Subject(Nil)) -> Nil {
  let outbox = process.new_subject()
  let reply = process.new_subject()
  manager.start(
    h.identify(int.to_string(user)),
    session.Peer(ip: "127.0.0.1", api_version: 1),
    SocketRef(pid: process.self(), outbox:),
    reply,
  )
  case process.receive(reply, 15_000) {
    Ok(Ok(ref)) -> {
      note(Joined(app, "ok"))
      listen(app, ref, outbox, closing)
    }
    // The app tries again.
    Ok(Error(session.StartUnavailable(retry_after_ms:))) -> {
      pause(retry_after_ms)
      connect(user, app, closing)
    }
    Ok(Error(reason)) -> note(Joined(app, string.inspect(reason)))
    Error(Nil) -> note(Joined(app, "no answer"))
  }
}

fn listen(
  app: Int,
  ref: session.SessionRef,
  outbox: process.Subject(session.SocketMsg),
  closing: process.Subject(Nil),
) -> Nil {
  let found =
    process.new_selector()
    |> process.select_map(outbox, Some)
    |> process.select_map(closing, fn(_) { None })
    |> process.selector_receive_forever
  case found {
    None -> {
      note(Closed(app, "by its user"))
      session.send(ref, session.Terminate(session.TerminatedByManager))
    }
    Some(session.Moved(from:, to:, seq:, ..)) -> {
      session.send(from, session.SocketDown(process.self()))
      note(Moved(app, seq))
      listen(app, to, outbox, closing)
    }
    Some(Send(_, frames)) -> {
      list.each(frames, fn(frame) {
        case frame {
          DispatchFrame(seq, event, payload) ->
            note(Frame(app, seq, event, payload_id(payload)))
          ReconnectFrame -> note(Reconnect(app))
          _ -> Nil
        }
      })
      listen(app, ref, outbox, closing)
    }
    Some(Close(_, code, _)) -> {
      note(Closed(app, string.inspect(code)))
      listen(app, ref, outbox, closing)
    }
    Some(session.Reattached(..)) -> {
      note(Reattached(app))
      listen(app, ref, outbox, closing)
    }
  }
}

fn payload_id(payload: raw_json.RawJson) -> String {
  json.parse_bits(raw_json.to_bits(payload), decode.at(["id"], decode.string))
  |> result.unwrap("")
}

pub fn dispatch_body(guild: Int, number: Int) -> BitArray {
  json.object([
    #("guild_id", json.string(int.to_string(guild))),
    #("event", json.string("FORMAL_EVENT")),
    #("data", json.object([#("id", json.string(int.to_string(number)))])),
  ])
  |> json.to_string
  |> to_bits
}

pub fn user_body(user: Int, number: Int) -> BitArray {
  json.object([
    #("user_id", json.string(int.to_string(user))),
    #("event", json.string("USER_NOTE_UPDATE")),
    #("data", json.object([#("id", json.string(int.to_string(number)))])),
  ])
  |> json.to_string
  |> to_bits
}

@external(erlang, "gleam_stdlib", "identity")
fn to_bits(text: String) -> BitArray

// --- The deploy ---

pub fn drain() -> Nil {
  note(DrainStarted)
  drain.run()
  note(DrainDone)
}

// --- A community that loads slowly while a deploy starts ---

/// The community as the API stores it after change number `n`: odd changes rename it, even ones
/// add a role.
pub fn changed(found: fixture.Guild, n: Int) -> fixture.Guild {
  case n % 2 {
    1 -> fixture.Guild(..found, properties: [#("name", json.string(name(n)))])
    _ -> fixture.with_role(found, 7_000_000 + n, 1024, 1)
  }
}

fn name(n: Int) -> String {
  "E" <> int.to_string(n)
}

pub fn change_body(found: fixture.Guild, n: Int) -> BitArray {
  let #(event, data) = case n % 2 {
    1 -> #("GUILD_UPDATE", fixture.guild_json(found))
    _ -> #(
      "GUILD_ROLE_CREATE",
      json.object([
        #("guild_id", json.string(int.to_string(found.id))),
        #("role", fixture.role(7_000_000 + n, 1024, 1)),
      ]),
    )
  }
  json.object([
    #("guild_id", json.string(int.to_string(found.id))),
    #("event", json.string(event)),
    #("data", data),
  ])
  |> json.to_string
  |> to_bits
}

pub fn start_body(guild: Int) -> BitArray {
  json.object([#("guild_id", json.string(int.to_string(guild)))])
  |> json.to_string
  |> to_bits
}

/// What this node's own copy of the community holds, or "none".
pub fn copy_here(guild: Int) -> #(Bool, BitArray) {
  let body =
    json.object([
      #("guild_id", json.string(int.to_string(guild))),
      #("user_id", json.null()),
    ])
    |> json.to_string
    |> to_bits
  let assert Ok(params) = rpc_params.of_object(raw_json.wrap(body))
  guild_here.run("guild.get_data", params)
}

pub fn members() -> Int {
  list.length(router.serving())
}

pub fn drain_start() -> Nil {
  note(DrainStarted)
  drain.start()
}
