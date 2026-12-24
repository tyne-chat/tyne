//// Programs for Concuerror over real gateway modules (tyne-chat/tyne#1339).
//// Each public function without arguments is one program. The tool runs it in
//// every order that can make a difference, stopping between any two steps on a
//// shared table, and reports the first order in which an `assert` fails.
//// `programs.txt` says what each must give. `../run.sh concuerror` compiles
//// this file as `test/support/gateway_orders.gleam` of a copy.
////
//// To write one: only one node, as few processes as show the problem, and wait
//// for all of them before the final `assert`. A process that only waits at the
//// end is fine.

// SPDX-License-Identifier: AGPL-3.0-or-later

import fluxer_gateway/config/settings
import fluxer_gateway/core/guild
import fluxer_gateway/core/id.{type GuildId}
import fluxer_gateway/core/voice_key.{type VoiceKey}
import fluxer_gateway/gateway/ip_connections
import fluxer_gateway/gateway/start_gate
import fluxer_gateway/guild/handoff/freeze
import fluxer_gateway/guild/inbox
import fluxer_gateway/guild/names
import fluxer_gateway/guild/remains
import gleam/erlang/atom.{type Atom}
import gleam/erlang/process.{type Pid, type Subject}
import gleam/list
import gleam/option.{type Option, Some}

type TableOption {
  NamedTable
  Public
}

type Created

@external(erlang, "ets", "new")
fn ets_new(name: Atom, options: List(TableOption)) -> Created

@external(erlang, "ets", "tab2list")
fn rows(name: Atom) -> List(row)

@external(erlang, "ets", "update_counter")
fn add(name: Atom, key: Atom, by: Int) -> Int

@external(erlang, "ets", "insert")
fn insert(name: Atom, row: #(Atom, Int)) -> Bool

fn table(name: String) -> Nil {
  let _ = ets_new(atom.create(name), [NamedTable, Public])
  Nil
}

fn wait_for(pids: List(Pid)) -> Nil {
  list.each(list.map(pids, process.monitor), fn(monitor) {
    process.new_selector()
    |> process.select_specific_monitor(monitor, fn(_) { Nil })
    |> process.selector_receive_forever
  })
}

fn store_settings() -> Nil {
  let _ = settings.store(settings.defaults())
  Nil
}

// --- gateway/ip_connections.gleam: how many sockets an address has open

const ip = "192.0.2.1"

fn ip_tables() -> Nil {
  store_settings()
  table("gateway_ip_connections")
  table("gateway_ip_connection_owners")
}

fn nothing_counted() -> Nil {
  ip_connections.reclaim_dead_owners()
  let counts: List(#(String, Int)) = rows(atom.create("gateway_ip_connections"))
  let owners: List(#(#(Pid, String))) =
    rows(atom.create("gateway_ip_connection_owners"))
  assert owners == []
  // A row left at zero counts nobody.
  assert list.filter(counts, fn(row) { row.1 != 0 }) == []
}

fn socket() -> Pid {
  process.spawn_unlinked(fn() {
    let assert Ok(Nil) = ip_connections.acquire(ip)
    ip_connections.release(ip)
  })
}

/// Three sockets from one address come and go.
pub fn ip_plain() -> Nil {
  ip_tables()
  wait_for([socket(), socket(), socket()])
  nothing_counted()
}

/// One dies without releasing, swept while another comes and goes.
pub fn ip_sweep() -> Nil {
  ip_tables()
  let dies =
    process.spawn_unlinked(fn() {
      let assert Ok(Nil) = ip_connections.acquire(ip)
      Nil
    })
  let sweeper =
    process.spawn_unlinked(fn() { ip_connections.reclaim_dead_owners() })
  wait_for([dies, sweeper, socket()])
  nothing_counted()
}

/// One is killed from outside at any moment.
pub fn ip_killed() -> Nil {
  ip_tables()
  let victim = socket()
  process.kill(victim)
  wait_for([victim])
  nothing_counted()
}

// --- gateway/start_gate.gleam: how many sessions start at once

type CeilingKey {
  FluxerGatewaySessionStartCeiling
}

@external(erlang, "persistent_term", "put")
fn put_ceiling(key: CeilingKey, value: Option(Int)) -> Atom

@external(erlang, "gateway_orders_gate", "settled")
fn gate_settled() -> #(Int, Int)

@external(erlang, "gateway_orders_gate", "stop")
fn stop_gate() -> Nil

fn gate_with_room_for(limit: Int) -> Nil {
  store_settings()
  list.each(
    [
      "gateway_identify_rate", "session_user_counts", "gateway_shared_ip_rate",
      "gateway_shared_user_rate", "gateway_token_owners",
      "gateway_bot_session_starts", "gateway_resume_failure_log",
      "gateway_ip_connections", "gateway_ip_connection_owners",
      "fluxer_gateway_metric_collectors", "orders_inside",
    ],
    table,
  )
  insert(atom.create("orders_inside"), #(atom.create("inside"), 0))
  let _ = put_ceiling(FluxerGatewaySessionStartCeiling, Some(limit))
  let assert Ok(_) = start_gate.supervised(settings.get()).start()
  Nil
}

// A copy of `acquire_permit` in session/manager/shard.gleam, which is private.
fn acquire_permit(wait_ms: Int) -> Result(start_gate.StartPermit, Nil) {
  case start_gate.try_session_start() {
    Ok(permit) -> Ok(permit)
    Error(_) -> {
      let waiter = process.new_subject()
      start_gate.wait_session_start(waiter)
      case process.receive(waiter, wait_ms) {
        Ok(permit) -> Ok(permit)
        Error(Nil) -> {
          start_gate.cancel_session_start(waiter)
          case process.receive(waiter, 0) {
            Ok(permit) -> start_gate.release_session_start(permit)
            Error(Nil) -> Nil
          }
          Error(Nil)
        }
      }
    }
  }
}

// Longer than run.sh's --after_timeout: never gives up.
const patient_ms = 20_000

const impatient_ms = 100

fn starter(limit: Int, wait_ms: Int) -> Pid {
  process.spawn_unlinked(fn() {
    case acquire_permit(wait_ms) {
      Error(Nil) -> Nil
      Ok(permit) -> {
        let table = atom.create("orders_inside")
        let key = atom.create("inside")
        assert add(table, key, 1) <= limit
        let _ = add(table, key, -1)
        start_gate.release_session_start(permit)
      }
    }
  })
}

/// Two starts, room for one, neither gives up.
pub fn gate_two() -> Nil {
  gate_with_room_for(1)
  wait_for([starter(1, patient_ms), starter(1, patient_ms)])
  assert gate_settled() == #(0, 0)
}

/// The same; either may give up waiting at any moment.
pub fn gate_gives_up() -> Nil {
  gate_with_room_for(1)
  wait_for([starter(1, impatient_ms), starter(1, impatient_ms)])
  assert gate_settled() == #(0, 0)
}

/// A start is killed at any moment, then another one must still get in: a
/// permit that never comes back shows as a deadlock.
pub fn gate_killed() -> Nil {
  gate_with_room_for(1)
  let victim =
    process.spawn_unlinked(fn() {
      case acquire_permit(patient_ms) {
        Ok(permit) -> start_gate.release_session_start(permit)
        Error(Nil) -> Nil
      }
    })
  process.kill(victim)
  wait_for([victim])
  wait_for([starter(1, patient_ms)])
  stop_gate()
}

/// Shows that the check above counts: the gate has room for two.
pub fn gate_too_wide() -> Nil {
  gate_with_room_for(2)
  wait_for([starter(1, patient_ms), starter(1, patient_ms)])
}

// --- guild/remains.gleam and guild/handoff/freeze.gleam: whose call must be
// --- cut off when a community dies during a move

fn person(connection: String) -> VoiceKey {
  let assert Ok(channel) = id.channel_id(10)
  let assert Ok(user) = id.user_id(20)
  let assert Ok(connection) = voice_key.connection_id(connection)
  voice_key.new(channel:, user:, connection:)
}

// A community process as far as a move sees it: guild/server.gleam's
// `remember_voice` before it answers `Freeze` and after `Unfreeze`, and, when
// `changes`, one person leaving the call and another one joining it while it is
// frozen.
fn community(id: GuildId, changes: Bool, ready: Subject(inbox.Handle)) -> Pid {
  process.spawn_unlinked(fn() {
    let control = process.new_subject()
    let ref = guild.GuildRef(guild: id, inbox: process.new_subject())
    let people = [person("a")]
    let kept =
      remains.with_connections(id, remains.new(), people, frozen: False)
    process.send(ready, inbox.Handle(ref:, control:, pid: process.self()))
    serve(id, control, kept, people, changes)
  })
}

fn serve(
  id: GuildId,
  control: Subject(inbox.Control),
  kept: remains.Remains,
  people: List(VoiceKey),
  changes: Bool,
) -> Nil {
  case process.receive_forever(control) {
    inbox.Freeze(reply:, ..) -> {
      let kept = remains.with_connections(id, kept, people, frozen: True)
      process.send(reply, Error(Nil))
      case changes {
        True -> {
          let people = [person("b")]
          let kept = remains.with_connections(id, kept, people, frozen: True)
          serve(id, control, kept, people, False)
        }
        False -> serve(id, control, kept, people, False)
      }
    }
    inbox.Unfreeze -> {
      let kept = remains.with_connections(id, kept, people, frozen: False)
      serve(id, control, kept, people, False)
    }
    inbox.HealthProbe(token, pong) -> {
      pong(token, 0)
      serve(id, control, kept, people, changes)
    }
    // Answers the mover and stops.
    inbox.Moved(reply) -> process.send(reply, [])
    _ -> serve(id, control, kept, people, changes)
  }
}

// `move` runs while the community is killed at any moment. Afterwards nothing
// may be left in the table: nobody would look at it again, and the people in
// the call would stay in the room.
fn dies_during(changes: Bool, move: fn(inbox.Handle) -> Nil) -> Nil {
  store_settings()
  table(names.remains_table)
  // Filled by the stand-in for voice/guild_state.gleam.
  table("orders_disconnected")
  let assert Ok(id) = id.guild_id(1)
  let ready = process.new_subject()
  let owner = community(id, changes, ready)
  let handle = process.receive_forever(ready)
  let shard =
    process.spawn_unlinked(fn() {
      process.kill(owner)
      // guild/manager/shard.gleam `forget_running`, once the community is down.
      wait_for([owner])
      remains.settle(id, owner)
    })
  move(handle)
  // First the ones known here: looking for the others while these come and go
  // multiplies the orders by a hundred.
  wait_for([owner, shard])
  wait_for_others()
  let left: List(#(Int, Nil)) = rows(atom.create(names.remains_table))
  assert left == []
}

@external(erlang, "gateway_orders_gate", "others")
fn others() -> List(Pid)

// The processes that the code under test started by itself.
fn wait_for_others() -> Nil {
  case others() {
    [] -> Nil
    found -> {
      wait_for(found)
      wait_for_others()
    }
  }
}

// As `run_move` in freeze.gleam does. With `impatient_ms` the wait may end at
// any moment: the community may be too busy to answer.
fn freeze(handle: inbox.Handle, wait_ms: Int) -> Nil {
  let frozen = process.new_subject()
  process.send(handle.control, inbox.Freeze([process.self()], frozen))
  let gone = process.monitor(handle.pid)
  let _ =
    process.new_selector()
    |> process.select_map(frozen, fn(_) { Nil })
    |> process.select_specific_monitor(gone, fn(_) { Nil })
    |> process.selector_receive(wait_ms)
  Nil
}

fn call_off(handle: inbox.Handle, wait_ms: Int) -> Nil {
  // The real `supervise`, whose `abandon` runs when the mover dies.
  let outcome =
    freeze.supervise(
      handle,
      fn(_) {
        freeze(handle, wait_ms)
        process.kill(process.self())
        Ok(Nil)
      },
      fn() { Nil },
    )
  assert outcome == Error(freeze.MoverCrashed)
}

/// The move is called off, whether or not the community has answered.
pub fn move_called_off() -> Nil {
  dies_during(False, call_off(_, impatient_ms))
}

/// The same while the call changes, once the community has answered: both at
/// once are more than a million orders.
pub fn move_called_off_call_changes() -> Nil {
  dies_during(True, call_off(_, patient_ms))
}

/// The move succeeds: `hand_off` in freeze.gleam, which is private, without the
/// other node.
pub fn move_done() -> Nil {
  use handle <- dies_during(True)
  freeze(handle, impatient_ms)
  let _ =
    freeze.await_buffered(
      handle.pid,
      fn(reply) { process.send(handle.control, inbox.Moved(reply)) },
      patient_ms,
    )
  remains.forget(handle.ref.guild, handle.pid)
}
