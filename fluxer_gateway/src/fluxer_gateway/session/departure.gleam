// SPDX-License-Identifier: AGPL-3.0-or-later

import fluxer_gateway/cluster/wire
import fluxer_gateway/config/durations
import fluxer_gateway/core/clock
import fluxer_gateway/core/guild as core_guild
import fluxer_gateway/core/id.{type GuildId}
import fluxer_gateway/core/session.{
  type SessionInbox, type SessionRef, type SocketRef, GuildRebound,
  PresenceRebound, SocketDown,
}
import fluxer_gateway/presence/client
import fluxer_gateway/session/control.{type Control}
import fluxer_gateway/session/links
import fluxer_gateway/session/state.{type State, Attached, Detached, PresenceUp}
import fluxer_gateway/voice/stream/lanes.{type Lanes}
import fluxer_gateway/voice/stream/request.{type Request}
import fluxer_gateway/voice/stream/worker as stream_worker
import fluxer_gateway/voice/stream_key
import gleam/erlang/process.{type Monitor}
import gleam/int
import gleam/list
import gleam/option.{None, Some}
import gleam/result
import gleam/set.{type Set}

// Fork imports.
import fluxer_gateway/core/error.{type Unavailable}

fn socket_wait_ms() -> Int {
  durations.session().server_rebind_ack_wait_ms
}

fn relay_ms() -> Int {
  durations.session().server_move_relay_ms
}

type PresenceWait {
  NoPresence
  AwaitingPresence
  PresenceDone(kept: Bool)
}

type SocketWait {
  NoSocket
  AwaitingSocket(socket: SocketRef, monitor: Monitor, deadline: Int)
}

type Departure {
  Departure(
    target: SessionRef,
    watch: Monitor,
    seq: Int,
    pending: Set(Int),
    rebound: List(GuildId),
    presence: PresenceWait,
    socket: SocketWait,
    streams: Lanes(Request),
    deadline: Int,
  )
}

type Incoming {
  Inbox(SessionInbox)
  Ctl(Control)
  Down(Monitor)
  // Fork: see `late_answer`.
  Late(LateAnswer)
}

pub fn run(state: State, target: SessionRef) -> Nil {
  let now = clock.monotonic_ms()
  let rebinding = option.is_none(state.ready)
  let guilds = case rebinding {
    True ->
      links.linked(state.links)
      |> list.filter(fn(guild_ref) {
        result.is_ok(process.subject_owner(guild_ref.inbox))
      })
    False -> []
  }
  list.each(guilds, fn(guild_ref) {
    core_guild.send(guild_ref, core_guild.SessionMoved(target, state.me))
  })
  let presence = case rebinding, state.presence {
    True, PresenceUp(link, _) ->
      case result.is_ok(client.link_pid(link)) {
        True -> {
          client.repoint(link, target, state.me)
          AwaitingPresence
        }
        False -> PresenceDone(kept: False)
      }
    _, _ -> NoPresence
  }
  let socket = case state.socket {
    Attached(socket, monitor) -> {
      process.send(
        socket.outbox,
        session.Moved(state.id, state.me, target, state.seq),
      )
      AwaitingSocket(socket, monitor, now + socket_wait_ms())
    }
    Detached(_) -> NoSocket
  }
  let watch = case process.subject_owner(target.inbox) {
    Ok(pid) -> process.monitor(pid)
    Error(Nil) -> process.monitor(process.self())
  }
  let departure =
    Departure(
      target:,
      watch:,
      seq: state.seq,
      pending: guilds
        |> list.map(fn(guild_ref) { id.guild_id_to_int(guild_ref.guild) })
        |> set.from_list,
      rebound: [],
      presence:,
      socket:,
      streams: state.stream_lanes,
      deadline: now + relay_ms(),
    )
  wait(state, departure)
  process.demonitor_process(watch)
}

fn selector(state: State) -> process.Selector(Incoming) {
  process.new_selector()
  |> process.select_map(state.me.inbox, Inbox)
  |> process.select_map(control.subject(process.self()), Ctl)
  |> process.select_map(state.presence_replies, fn(found) { Late(Found(found)) })
  |> process.select_map(state.join_replies, fn(reply) { Late(Replied(reply)) })
  |> process.select_monitors(fn(down) {
    case down {
      process.ProcessDown(monitor:, ..) -> Down(monitor)
      process.PortDown(monitor:, ..) -> Down(monitor)
    }
  })
}

fn settled(departure: Departure) -> Bool {
  set.is_empty(departure.pending)
  && departure.presence != AwaitingPresence
  && departure.socket == NoSocket
  && lanes.idle(departure.streams)
}

fn wait(state: State, departure: Departure) -> Nil {
  let now = clock.monotonic_ms()
  case settled(departure), now >= departure.deadline {
    True, _ -> finish(state, departure)
    False, True -> finish(state, release_socket(departure))
    False, False -> {
      let until = case departure.socket {
        AwaitingSocket(deadline:, ..) -> int.min(deadline, departure.deadline)
        NoSocket -> departure.deadline
      }
      case process.selector_receive(selector(state), int.max(0, until - now)) {
        Error(Nil) -> wait(state, expire_socket(departure))
        Ok(Down(monitor)) if monitor == departure.watch -> Nil
        Ok(incoming) -> wait(state, take(state, departure, incoming))
      }
    }
  }
}

fn expire_socket(departure: Departure) -> Departure {
  let now = clock.monotonic_ms()
  case departure.socket {
    AwaitingSocket(deadline:, ..) if deadline <= now -> release_socket(departure)
    _ -> departure
  }
}

fn release_socket(departure: Departure) -> Departure {
  case departure.socket {
    AwaitingSocket(socket:, monitor:, ..) -> {
      process.demonitor_process(monitor)
      control.send(departure.target, control.Reattach(socket, departure.seq))
      Departure(..departure, socket: NoSocket)
    }
    NoSocket -> departure
  }
}

fn take(state: State, departure: Departure, incoming: Incoming) -> Departure {
  case incoming, departure.socket {
    Down(monitor), AwaitingSocket(monitor: socket_monitor, ..)
      if monitor == socket_monitor
    -> Departure(..departure, socket: NoSocket)
    Inbox(SocketDown(pid)), AwaitingSocket(socket:, ..) if pid == socket.pid ->
      release_socket(departure)
    other, _ -> pass(state, departure, other)
  }
}

fn pass(state: State, departure: Departure, incoming: Incoming) -> Departure {
  case incoming {
    Down(monitor) ->
      case links.by_monitor(state.links, monitor) {
        Some(guild) ->
          Departure(
            ..departure,
            pending: set.delete(departure.pending, id.guild_id_to_int(guild)),
          )
        None ->
          case lanes.handed(departure.streams, monitor) {
            Some(#(streams, queued)) -> {
              list.each(queued, hand_stream(departure, _))
              Departure(..departure, streams:)
            }
            None -> presence_down(state, departure, monitor)
          }
      }
    Late(answer) -> {
      late_answer(state, departure, answer)
      departure
    }
    Inbox(SocketDown(_)) -> departure
    Inbox(GuildRebound(guild, kept)) -> {
      let key = id.guild_id_to_int(guild)
      case set.contains(departure.pending, key) {
        True ->
          Departure(
            ..departure,
            pending: set.delete(departure.pending, key),
            rebound: case kept {
              True -> [guild, ..departure.rebound]
              False -> departure.rebound
            },
          )
        False -> departure
      }
    }
    Inbox(PresenceRebound(kept)) ->
      case departure.presence {
        AwaitingPresence -> Departure(..departure, presence: PresenceDone(kept))
        _ -> departure
      }
    Inbox(session.GuildLost(guild, retry_after_ms)) -> {
      case process.subject_owner(departure.target.inbox) {
        Ok(_) -> relay(departure, session.GuildLost(guild, retry_after_ms))
        Error(Nil) ->
          relay_control(departure, control.GuildUnavailable(guild, False))
      }
      departure
    }
    Inbox(message) -> {
      case peer_takes(departure, message) {
        True -> relay(departure, message)
        False -> Nil
      }
      departure
    }
    Ctl(control.HandOff(_, reply)) -> {
      process.send(reply, False)
      departure
    }
    Ctl(control.PresenceMoved) -> {
      relay_control(departure, control.PresenceMoved)
      presence_answered(departure, kept: True)
    }
    Ctl(message) -> {
      relay_control(departure, message)
      departure
    }
  }
}

fn peer_takes(departure: Departure, message: SessionInbox) -> Bool {
  case message, process.subject_owner(departure.target.inbox) {
    session.SocketOp(op), Ok(pid) ->
      wire.pid_speaks(pid, wire.client_op_epoch(op))
    _, _ -> True
  }
}

fn relay(departure: Departure, message: SessionInbox) -> Nil {
  control.send(departure.target, control.Relayed(message))
}

fn relay_control(departure: Departure, message: Control) -> Nil {
  control.send(departure.target, control.RelayedControl(message))
}

fn hand_stream(departure: Departure, found: Request) -> Nil {
  case process.subject_owner(departure.target.inbox) {
    Ok(pid) ->
      case wire.pid_speaks(pid, wire.stream_epoch) {
        True -> relay(departure, request.message(found))
        False ->
          stream_worker.outage(
            departure.target,
            stream_key.owned_text(request.key(found)),
          )
      }
    Error(Nil) -> Nil
  }
}

fn finish(state: State, departure: Departure) -> Nil {
  let departure = drain(state, selector(state), departure)
  list.each(lanes.abandon(departure.streams), hand_stream(departure, _))
  control.send(
    departure.target,
    control.MoveDone(
      guilds: departure.rebound,
      presence: case departure.presence {
        NoPresence -> True
        PresenceDone(kept) -> kept
        AwaitingPresence -> False
      },
    ),
  )
  // Fork: see `linger`.
  linger(state, departure, clock.monotonic_ms() + linger_ms)
}

fn drain(
  state: State,
  selector: process.Selector(Incoming),
  departure: Departure,
) -> Departure {
  case process.selector_receive(selector, 0) {
    Error(Nil) -> departure
    Ok(incoming) -> drain(state, selector, pass(state, departure, incoming))
  }
}

// Fork: a presence that finished its own move before it read our repoint
// answers with neither yes nor no, and upstream waited for it for the whole
// `relay_ms`, holding up everything the new session is sent; then the new
// session reconnected, and its user flashed offline (tyne-chat/tyne#1337).
// `PresenceMoved` is the presence's last word: the new session renews its link
// on the copy passed on to it, so there is nothing left to wait for or to redo.
// A presence that is simply gone is an answer too.
fn presence_answered(departure: Departure, kept kept: Bool) -> Departure {
  case departure.presence {
    AwaitingPresence -> Departure(..departure, presence: PresenceDone(kept:))
    NoPresence | PresenceDone(_) -> departure
  }
}

fn presence_down(
  state: State,
  departure: Departure,
  monitor: Monitor,
) -> Departure {
  case state.presence {
    PresenceUp(_, Some(watched)) if watched == monitor ->
      presence_answered(departure, kept: False)
    _ -> departure
  }
}

type LateAnswer {
  Found(Result(client.PresenceLink, Unavailable))
  Replied(core_guild.JoinReply)
}

// Fork: a session may leave while it is still connecting to its presence or
// joining a community. If that attempt gets there after the new session's own,
// this process is taken for the newer one: it is sent what is meant for the
// session, and when it ends, the session is dropped there, while the new one
// takes itself to be connected. So whoever let this process in is told who has
// taken over; to one that knows already, this changes nothing.
fn late_answer(state: State, departure: Departure, answer: LateAnswer) -> Nil {
  case answer {
    Found(Ok(link)) ->
      case state.presence {
        PresenceUp(_, _) -> Nil
        _ -> client.repoint(link, departure.target, state.me)
      }
    Replied(core_guild.Joined(guild:, ..)) ->
      core_guild.send(
        guild,
        core_guild.SessionMoved(departure.target, state.me),
      )
    Found(Error(_)) | Replied(_) -> Nil
  }
}

// Fork: far longer than the new session takes to link up again, and no deploy
// waits for it: the session's row went before its departure began.
pub const linger_ms = 1000

// Fork: the presence that took over from one that moved knows this session's
// old process until the new session has linked up, so what it sends in between
// (a direct message, for example) comes here and would be lost with this
// process (tyne-chat/tyne#1342). So the process goes on passing that on for a
// moment after it has told the new session that it is done. What communities
// send is left out: the new session joins those that did not follow it afresh,
// and may have it already.
fn linger(state: State, departure: Departure, until: Int) -> Nil {
  let left = int.max(0, until - clock.monotonic_ms())
  case process.selector_receive(selector(state), left) {
    Error(Nil) -> Nil
    Ok(Down(monitor)) if monitor == departure.watch -> Nil
    Ok(incoming) -> {
      let departure = case incoming {
        Inbox(session.Dispatch(..))
        | Inbox(session.Terminate(_))
        | Ctl(_)
        | Late(_) -> pass(state, departure, incoming)
        Inbox(_) | Down(_) -> departure
      }
      linger(state, departure, until)
    }
  }
}
