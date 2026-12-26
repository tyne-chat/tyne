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
import fluxer_gateway/core/clock
import fluxer_gateway/core/raw_json
import fluxer_gateway/fork/guild_here
import fluxer_gateway/gateway/socket
import fluxer_gateway/gateway/start_gate
import fluxer_gateway/gateway/ws/link.{type Link}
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
import gleam/erlang/atom.{type Atom}
import gleam/erlang/process.{type Selector, type Subject}
import gleam/http/request
import gleam/int
import gleam/json
import gleam/list
import gleam/option.{type Option, None, Some}
import gleam/otp/static_supervisor
import gleam/result
import gleam/string
import glisten
import support/gateway_harness
import support/guild_fixture as fixture
import support/session_move

/// What a test person or the API saw, in the order it happened.
pub type Note {
  Frame(who: Int, seq: Int, event: String, id: String)
  Reconnect(who: Int)
  Closed(who: Int, code: String)
  Dropped(who: Int)
  Invalid(who: Int)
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
fn get_guild(key: String, default: Option(a)) -> fixture.Guild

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

/// One app of a person, with what it needs to come back with RESUME.
pub type App {
  App(user: Int, name: Int, closes_at: Option(Int), session: String, seq: Int)
}

/// What the socket sent, in place of a TCP connection (gw_stub:wire_text/2).
pub type Received {
  Text(String)
  Shut(code: Int)
}

pub type Command {
  /// The connection breaks; the app comes back at that node after so many ms.
  Drop(node: Atom, pause_ms: Int)
  CloseApp
}

type Event {
  Socket(socket.Message)
  Command(Command)
}

type Heard {
  Heard(op: Int, seq: Option(Int), event: String, id: String, session: String)
}

@external(erlang, "gw_stub", "wire")
fn wire() -> Link

@external(erlang, "gw_stub", "received")
fn received() -> List(Received)

@external(erlang, "gw_stub", "pause")
fn pause(ms: Int) -> Nil

@external(erlang, "erlang", "spawn")
fn spawn_at(node: Atom, run: fn() -> Nil) -> process.Pid

@external(erlang, "erlang", "exit")
fn exit(reason: #(Atom, Atom)) -> Nil

@external(erlang, "gw_obs", "put")
fn remember(app: #(Atom, Int), commands: Subject(Command)) -> Nil

/// One person, whose app stays open.
pub fn join(user: Int) -> Nil {
  connect(App(user, user, None, "", 0))
}

/// Another app of that person, closed after so many ms. What it gets is written down as `name`'s.
pub fn open(user: Int, name: Int, stay_ms: Int) -> Nil {
  connect(App(user, name, Some(clock.monotonic_ms() + stay_ms), "", 0))
}

/// The gateway's own socket on this node, and the client behind it in the same process. The client
/// does what the web app does: it answers heartbeats, and comes back with RESUME.
fn connect(app: App) -> Nil {
  let commands = process.new_subject()
  remember(#(atom.create("app"), app.name), commands)
  case app.closes_at {
    Some(at) -> {
      let left = int.max(0, at - clock.monotonic_ms())
      process.send_after(commands, left, CloseApp)
      Nil
    }
    None -> Nil
  }
  let #(mailbox, messages) = socket.mailbox()
  let selector =
    process.new_selector()
    |> process.select_map(commands, Command)
    |> process.merge_selector(process.map_selector(messages, Socket))
  let request =
    request.new()
    |> request.set_body(glisten.IpV4(127, 0, 0, 1))
    |> request.set_query([#("v", "1")])
  let token = int.to_string(app.user)
  let first = case app.session {
    "" -> gateway_harness.identify_payload(token)
    session -> gateway_harness.resume_payload(token, session, app.seq)
  }
  socket.upgrade(request, settings.get())
  |> socket.open(mailbox, wire())
  |> say(first)
  |> talk(app, selector, _)
}

fn say(state: socket.State, payload: json.Json) -> socket.State {
  socket.receive(state, to_bits(json.to_string(payload)))
}

fn talk(app: App, selector: Selector(Event), state: socket.State) -> Nil {
  case hear(app, state, received()), socket.closing(state) {
    #(app, state, Some(node)), _ -> {
      socket.terminate(state, False)
      back(app, node, 0)
    }
    #(app, state, None), True -> {
      socket.terminate(state, False)
      back(app, atom.create("b@sim"), 100)
    }
    #(app, state, None), False ->
      case process.selector_receive_forever(selector) {
        Socket(message) -> talk(app, selector, socket.handle(state, message))
        Command(Drop(node, pause_ms)) -> {
          note(Dropped(app.name))
          socket.terminate(state, False)
          back(app, node, pause_ms)
        }
        Command(CloseApp) -> {
          note(Closed(app.name, "by its user"))
          socket.terminate(state, True)
          exit(#(atom.create("shutdown"), atom.create("client_closed")))
        }
      }
  }
}

fn back(app: App, node: Atom, pause_ms: Int) -> Nil {
  spawn_at(node, fn() {
    pause(pause_ms)
    connect(app)
  })
  Nil
}

/// Takes what came; ends with the node to go to when the gateway sends the app away.
fn hear(
  app: App,
  state: socket.State,
  found: List(Received),
) -> #(App, socket.State, Option(Atom)) {
  case found {
    [] -> #(app, state, None)
    [Shut(code), ..rest] -> {
      note(Closed(app.name, int.to_string(code)))
      hear(app, state, rest)
    }
    [Text(text), ..rest] -> {
      let assert Ok(heard) = json.parse(text, heard())
      case heard.op, heard.event {
        0, event -> {
          let seq = option.unwrap(heard.seq, 0)
          note(Frame(app.name, seq, event, heard.id))
          let session = case event {
            "READY" -> {
              note(Joined(app.name, "ok"))
              heard.session
            }
            _ -> app.session
          }
          hear(App(..app, seq:, session:), state, rest)
        }
        1, _ -> {
          let state =
            say(state, gateway_harness.heartbeat_payload(json.int(app.seq)))
          hear(app, state, list.append(rest, received()))
        }
        7, _ -> {
          note(Reconnect(app.name))
          #(app, state, Some(atom.create("b@sim")))
        }
        9, _ -> {
          note(Invalid(app.name))
          hear(App(..app, session: "", seq: 0), state, rest)
        }
        _, _ -> hear(app, state, rest)
      }
    }
  }
}

fn heard() -> decode.Decoder(Heard) {
  use op <- decode.field("op", decode.int)
  use seq <- decode.optional_field("s", None, decode.optional(decode.int))
  use event <- decode.optional_field(
    "t",
    "",
    decode.one_of(decode.string, [decode.success("")]),
  )
  let text = fn(name) { decode.optionally_at(["d", name], "", decode.string) }
  use id <- decode.then(decode.one_of(text("id"), [decode.success("")]))
  use session <- decode.then(
    decode.one_of(text("session_id"), [decode.success("")]),
  )
  decode.success(Heard(op:, seq:, event:, id:, session:))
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
