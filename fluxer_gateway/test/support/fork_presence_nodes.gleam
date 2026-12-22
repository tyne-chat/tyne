// SPDX-License-Identifier: AGPL-3.0-or-later

// Fork: sessions with a presence on a peer node, and where the presences are,
// for `fluxer_gateway/fork/handover_scenario_test.gleam` (tyne-chat/tyne#905).
// Upstream's `support/presence_nodes.gleam`, which it deleted with its
// multi-node tests (b87d4854ad, fluxerapp/fluxer#4875), cut to what our test
// uses.

import fluxer_gateway/core/id
import fluxer_gateway/core/presence.{Online}
import fluxer_gateway/core/session.{type SessionInbox}
import fluxer_gateway/presence/client.{type PresenceLink}
import fluxer_gateway/presence/pids
import fluxer_gateway/presence/route
import fluxer_gateway/session/control.{type Control}
import gleam/erlang/atom
import gleam/erlang/process.{type Monitor, type Subject}
import gleam/int
import gleam/list
import gleam/option.{type Option, None, Some}
import gleam/result
import support/presence_scenario as scn

type Msg {
  Frame(SessionInbox)
  Ctl(Control)
  PresenceGone(process.Down)
  Retry
}

type Live {
  Live(
    fake: scn.FakeSession,
    self: Subject(Msg),
    link: Option(PresenceLink),
    watch: Option(Monitor),
    terminated: Bool,
  )
}

fn name(user: Int, tag: Int) {
  route.local_name(
    "scn_live_" <> int.to_string(user) <> "_" <> int.to_string(tag),
  )
}

pub fn start_sessions(users: List(Int), tag: Int) -> Int {
  list.map(users, fn(user) {
    let ready = process.new_subject()
    let _ =
      process.spawn_unlinked(fn() {
        let _ = process.register(process.self(), name(user, tag))
        let self = process.named_subject(name(user, tag))
        let fake = own_fake(user, tag)
        let live =
          connect(Live(fake:, self:, link: None, watch: None, terminated: False))
        process.send(ready, option.is_some(live.link))
        loop(live)
      })
    process.receive(ready, 20_000) |> result.unwrap(False)
  })
  |> list.count(fn(ok) { ok })
}

fn own_fake(user: Int, tag: Int) -> scn.FakeSession {
  let inbox = process.new_subject()
  let assert Ok(user_id) = id.user_id(user)
  scn.FakeSession(
    ref: session.SessionRef(id: scn.session_id(tag), user: user_id, inbox:),
    pid: process.self(),
    seen: process.new_subject(),
  )
}

fn selector(live: Live) -> process.Selector(Msg) {
  process.new_selector()
  |> process.select(live.self)
  |> process.select_map(live.fake.ref.inbox, Frame)
  |> process.select_map(control.subject(process.self()), Ctl)
  |> process.select_monitors(PresenceGone)
}

fn connect(live: Live) -> Live {
  case live.terminated {
    True -> live
    False ->
      case
        scn.connect_with(scn.connect_request(live.fake, Online, [], False, None))
      {
        Ok(link) ->
          Live(
            ..live,
            link: Some(link),
            watch: client.link_pid(link)
              |> result.map(process.monitor)
              |> option.from_result,
          )
        Error(_) -> {
          let _ = process.send_after(live.self, 100, Retry)
          Live(..live, link: None, watch: None)
        }
      }
  }
}

fn drop_link(live: Live) -> Live {
  case live.watch {
    Some(monitor) -> process.demonitor_process(monitor)
    None -> Nil
  }
  case live.link {
    Some(link) -> client.session_disconnect(link)
    None -> Nil
  }
  Live(..live, link: None, watch: None)
}

fn loop(live: Live) -> Nil {
  let live = case process.selector_receive_forever(selector(live)) {
    Frame(session.Terminate(_)) -> Live(..drop_link(live), terminated: True)
    Frame(_) -> live
    Ctl(control.PresenceMoved) -> connect(drop_link(live))
    Ctl(control.TerminateMatching(_, reply)) -> {
      process.send(reply, True)
      Live(..drop_link(live), terminated: True)
    }
    Ctl(_) -> live
    PresenceGone(process.ProcessDown(monitor:, ..)) ->
      case live.watch == Some(monitor) {
        True -> {
          let _ = process.send_after(live.self, 50, Retry)
          Live(..live, link: None, watch: None)
        }
        False -> live
      }
    PresenceGone(_) -> live
    Retry ->
      case live.link {
        None -> connect(live)
        Some(_) -> live
      }
  }
  loop(live)
}

// The users whose presence runs on this node.
pub fn hosted(users: List(Int)) -> List(Int) {
  list.filter(users, fn(user) {
    case pids.lookup(user) {
      Ok(inbox) ->
        case process.subject_owner(inbox) {
          Ok(pid) -> process.is_alive(pid)
          Error(Nil) -> False
        }
      Error(Nil) -> False
    }
  })
}

// The node that owns each user's presence, as this node sees it.
pub fn owners(users: List(Int)) -> List(String) {
  list.map(users, fn(user) {
    case route.owner(user) {
      Ok(node) -> atom.to_string(node)
      Error(_) -> ""
    }
  })
}
