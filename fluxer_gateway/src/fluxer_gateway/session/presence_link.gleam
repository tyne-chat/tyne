// SPDX-License-Identifier: AGPL-3.0-or-later

import fluxer_gateway/config/durations
import fluxer_gateway/core/error.{type Unavailable, Overloaded, Unavailable}
import fluxer_gateway/core/id.{type GuildId}
import fluxer_gateway/core/packed_ids
import fluxer_gateway/core/raw_json.{type RawJson}
import fluxer_gateway/presence/client.{type PresenceLink, SessionConnect}
import fluxer_gateway/presence/protocol
import fluxer_gateway/session/links
import fluxer_gateway/session/ready
import fluxer_gateway/session/relations
import fluxer_gateway/session/state.{
  type PresenceSent, type State, PresenceConnect, PresenceConnecting,
  PresenceDown, PresenceSent, PresenceTimeout, PresenceUp, State,
} as st
import fluxer_gateway/session/visits
import gleam/erlang/process.{type Monitor}
import gleam/int
import gleam/list
import gleam/option.{type Option, None, Some}
import gleam/result
import gleam/set.{type Set}

// Fork imports.
import fluxer_gateway/presence/route
import gleam/erlang/atom.{type Atom}

const max_attempts = 25

fn connect_timeout_ms() -> Int {
  durations.session().presence_link_connect_timeout_ms
}

fn member_guilds(state: State) -> List(GuildId) {
  state.links
  |> links.guild_ids
  |> list.filter(fn(guild) {
    !visits.is_visiting(state.visits, id.guild_id_to_int(guild))
  })
}

pub fn targets(state: State) -> Set(Int) {
  relations.presence_targets(
    state.relations,
    st.user_int(state),
    st.eligible_partners(state),
  )
}

pub fn connect(state: State, attempt: Int) -> State {
  case state.presence {
    PresenceUp(_, _) -> state
    // Fork: one attempt at a time, see `resumed`.
    PresenceConnecting(_) -> state
    _ -> {
      let me = st.user_int(state)
      let eligible = st.eligible_partners(state)
      let friends = set.from_list(relations.friends(state.relations))
      let group_dm_recipients =
        relations.group_dm_recipients(state.relations, me, eligible)
      let request =
        SessionConnect(
          session: state.me,
          status: state.status,
          afk: state.afk,
          mobile: state.mobile,
          custom_status: state.custom_status,
          settings_invisible: state.settings_invisible,
          user: state.user,
          friends: packed(friends),
          group_dm_recipients: packed(group_dm_recipients),
          guilds: member_guilds(state),
        )
      client.session_connect(request, state.presence_replies)
      st.schedule(state, connect_timeout_ms(), PresenceTimeout(attempt))
      let sent =
        PresenceSent(
          status: state.status,
          afk: state.afk,
          mobile: state.mobile,
          custom_status: state.custom_status,
          targets: friends
            |> set.union(group_dm_recipients)
            |> set.delete(me),
        )
      State(
        ..state,
        presence: PresenceConnecting(attempt),
        presence_sent: Some(sent),
      )
    }
  }
}

fn packed(ids: Set(Int)) -> packed_ids.PackedIds {
  ids |> set.to_list |> list.sort(int.compare) |> packed_ids.from_list
}

pub type Linked {
  NowLinked(State)
  StillDown(State)
}

pub fn on_reply(
  state: State,
  result: Result(PresenceLink, Unavailable),
) -> Linked {
  case state.presence, result {
    PresenceUp(current, _), Ok(extra) -> {
      case client.same_entry(current, extra) {
        True -> Nil
        False -> client.session_disconnect(extra)
      }
      StillDown(state)
    }
    PresenceUp(_, _), Error(_) -> StillDown(state)
    PresenceConnecting(attempt), _ if attempt < 0 ->
      StillDown(connect_anew(state))
    PresenceConnecting(_), Ok(link) | PresenceDown, Ok(link) ->
      NowLinked(catch_up(
        State(
          ..state,
          presence: PresenceUp(link, watch(link)),
          presence_sent: None,
        ),
        state.presence_sent,
      ))
    PresenceConnecting(attempt), Error(reason) ->
      StillDown(retry(state, attempt, retry_after(reason)))
    PresenceDown, Error(_) -> StillDown(state)
  }
}

fn catch_up(state: State, sent: Option(PresenceSent)) -> State {
  case sent {
    Some(sent) -> {
      case
        sent.status == state.status
        && sent.afk == state.afk
        && sent.mobile == state.mobile
        && sent.custom_status == state.custom_status
      {
        True -> Nil
        False ->
          push_update(state, case sent.custom_status == state.custom_status {
            True -> None
            False -> Some(custom_value(state.custom_status))
          })
      }
      sync_targets(State(..state, presence_targets: sent.targets))
    }
    None -> {
      push_update(state, Some(custom_value(state.custom_status)))
      sync_targets(State(..state, presence_targets: set.new()))
    }
  }
}

fn custom_value(custom_status: Option(RawJson)) -> RawJson {
  option.unwrap(custom_status, raw_json.null())
}

fn retry_after(reason: Unavailable) -> Int {
  case reason {
    Unavailable(retry_after_ms) | Overloaded(retry_after_ms) -> retry_after_ms
  }
}

pub fn on_timeout(state: State, attempt: Int) -> State {
  case state.presence {
    PresenceConnecting(current) if current == attempt -> retry(state, attempt, 0)
    PresenceConnecting(current) if current == -1 - attempt -> connect_anew(state)
    _ -> state
  }
}

fn retry(state: State, attempt: Int, hint_ms: Int) -> State {
  case attempt < max_attempts {
    True -> {
      let delay = int.max(hint_ms, links.backoff_ms(attempt))
      st.schedule(state, delay, PresenceConnect(attempt + 1))
    }
    False -> Nil
  }
  State(..state, presence: PresenceDown)
}

fn watch(link: PresenceLink) -> Option(Monitor) {
  client.link_pid(link)
  |> result.map(process.monitor)
  |> option.from_result
}

fn unwatch(monitor: Option(Monitor)) -> Nil {
  case monitor {
    Some(monitor) -> process.demonitor_process(monitor)
    None -> Nil
  }
}

pub fn rebind(
  state: State,
  to: process.Subject(protocol.Input(Monitor)),
  stub: process.Pid,
) -> State {
  case state.presence {
    PresenceUp(link, monitor) ->
      case client.link_pid(link) == Ok(stub) {
        True -> {
          unwatch(monitor)
          let link = client.rebind(link, to)
          State(..state, presence: PresenceUp(link, watch(link)))
        }
        False -> state
      }
    _ -> state
  }
}

pub fn adopt_moved(
  state: State,
  link: PresenceLink,
  targets: Set(Int),
) -> State {
  let link = client.reown(link, state.me.inbox)
  State(
    ..state,
    presence: PresenceUp(link, watch(link)),
    presence_targets: targets,
  )
}

pub fn after_move(state: State, kept: Bool) -> State {
  case kept, state.presence {
    False, PresenceUp(_, _) -> force_reconnect(state)
    _, _ -> state
  }
}

pub fn relink(state: State) -> State {
  case state.presence {
    PresenceUp(link, _) ->
      case client.is_link_alive(link) {
        True -> state
        False -> force_reconnect(state)
      }
    _ -> state
  }
}

pub fn force_reconnect(state: State) -> State {
  case state.presence {
    PresenceUp(link, monitor) -> {
      unwatch(monitor)
      client.session_disconnect(link)
    }
    _ -> Nil
  }
  st.schedule(state, 0, PresenceConnect(0))
  State(..state, presence: PresenceDown)
}

pub fn on_down(state: State, monitor: Monitor) -> Option(State) {
  case state.presence {
    PresenceUp(_, Some(watched)) if watched == monitor -> {
      st.schedule(state, 0, PresenceConnect(0))
      Some(State(..state, presence: PresenceDown))
    }
    _ -> None
  }
}

pub fn push_update(state: State, custom: Option(RawJson)) -> Nil {
  case state.presence {
    PresenceUp(link, _) ->
      client.session_update(link, state.status, state.afk, state.mobile, custom)
    _ -> Nil
  }
}

pub fn sync_targets(state: State) -> State {
  case state.presence {
    PresenceUp(link, _) -> {
      let next = targets(state)
      let added = set.difference(next, state.presence_targets)
      let removed = set.difference(state.presence_targets, next)
      case set.is_empty(added) {
        True -> Nil
        False -> client.subscribe_users(link, packed(added))
      }
      case set.is_empty(removed) {
        True -> Nil
        False -> client.unsubscribe_users(link, packed(removed))
      }
      State(..state, presence_targets: next)
    }
    _ -> state
  }
}

pub fn disconnect(state: State) -> Nil {
  case state.presence {
    PresenceUp(link, monitor) -> {
      unwatch(monitor)
      client.session_disconnect(link)
    }
    _ -> Nil
  }
}

pub fn sessions(state: State) -> RawJson {
  case state.presence {
    PresenceUp(link, _) -> client.sessions_replace(link)
    _ -> ready.no_sessions()
  }
}

pub fn is_linked(state: State) -> Bool {
  case state.presence {
    PresenceUp(_, _) -> True
    _ -> False
  }
}

// Fork: a presence's answer to a session that connects comes through a process
// of its own (presence/client.gleam), so `PresenceMoved`, which the presence
// sends directly, can overtake it. Upstream then connected anew at once: the
// old answer linked the session to the process that had moved, the new
// presence's answer was taken for one too many and signed off from, and until
// the old process was gone, the account's events did not reach the session and
// the user could look offline. So the outstanding answer is awaited first and
// left unused. Nobody signs off: the old process takes no more sign-offs, and
// the new one knows this session already, from the old one
// (tyne-chat/tyne#1370). An attempt whose answer is only awaited has the
// number `-1 - attempt`.
pub fn presence_moved(state: State) -> State {
  case state.presence {
    PresenceConnecting(attempt) if attempt < 0 -> state
    PresenceConnecting(attempt) ->
      State(..state, presence: PresenceConnecting(-1 - attempt))
    PresenceUp(link, _) ->
      case at_home(state, link) {
        True -> state
        False -> force_reconnect(state)
      }
    PresenceDown -> force_reconnect(state)
  }
}

// The news can also come late. A session opened in that moment may move to the
// new presence's node while it still connects; the old presence then lets its
// old process in, which passes on what it is told, to a session that is linked
// to the new presence by then. That one signed off there and connected anew:
// what the account was sent in between did not reach it, and with no other app
// open the user looked offline for that moment. A presence leaves only a node
// that no longer owns the account, so one on this node, if it does, has not
// moved (tyne-chat/tyne#1373).
fn at_home(state: State, link: PresenceLink) -> Bool {
  let here = route.self_atom()
  route.owner(st.user_int(state)) == Ok(here)
  && result.map(client.link_pid(link), node_of) == Ok(here)
}

@external(erlang, "erlang", "node")
fn node_of(process: process.Pid) -> Atom

// A client that came back with RESUME made its session connect to its presence
// anew if it was not connected, and so a second time if it was just connecting:
// as it does when that presence has moved. When the session then moved as well,
// the second attempt could reach the presence after the news of who had taken
// over. The old process was then taken for the session, and some seconds after
// it had ended, the user for offline (tyne-chat/tyne#1380). The answer that is
// on its way will do: `catch_up` sends what has changed meanwhile.
pub fn resumed(state: State) -> State {
  case state.presence {
    PresenceConnecting(_) -> state
    _ -> force_reconnect(state)
  }
}

fn connect_anew(state: State) -> State {
  st.schedule(state, 0, PresenceConnect(0))
  State(..state, presence: PresenceDown)
}
