// SPDX-License-Identifier: AGPL-3.0-or-later

// Fork: a session that leaves for another node while it is still connecting to
// its presence or joining a community (`late_answer` in
// session/departure.gleam). Its attempt may get there after the new session's
// own; the old process was then taken for the newer one, and what was meant
// for the session ended there (tyne-chat/tyne#1369). Found with
// formal/tla/Account.tla.

import fluxer_gateway/core/id
import fluxer_gateway/core/session.{type SessionInbox, type SessionRef}
import fluxer_gateway/session/departure
import fluxer_gateway/session/guilds
import fluxer_gateway/session/links
import fluxer_gateway/session/manager/registry
import fluxer_gateway/session/presence_link
import fluxer_gateway/session/state.{
  type State, Detached, PresenceDown, PresenceUp,
}
import gleam/erlang/process.{type Subject}
import gleam/list
import gleam/option.{None}
import support/guild_fixture as fixture
import support/session_harness as h
import support/session_move as move
import support/wait

// The old session's process, which starts on `attempt` and leaves at once for
// the new one, which is connected already.
fn leaves(new: SessionRef, attempt: fn(State) -> State) -> Nil {
  let live = h.state_of(new)
  let old =
    process.spawn_unlinked(fn() {
      let inbox: Subject(SessionInbox) = process.new_subject()
      state.State(
        ..live,
        me: session.SessionRef(..live.me, inbox:),
        internal: process.new_subject(),
        join_replies: process.new_subject(),
        presence_replies: process.new_subject(),
        socket: Detached(0),
        presence: PresenceDown,
        links: links.new([]),
      )
      |> attempt
      |> departure.run(new)
      h.exit_handoff(process.self())
    })
  assert h.await_exit(old, 5000)
}

fn connected(run: fn(SessionRef, move.Sock, fixture.Guild, Int) -> Nil) -> Nil {
  let user = h.unique_user()
  let community = move.guild(user)
  use <- h.with_api(move.responder(user, [community]))
  let sock = move.socket()
  let key = move.start(sock, "tok-late-answer")
  assert wait.until(8000, fn() { move.ready_seq(move.seen(sock)) != None })
  let assert Ok(ref) = registry.lookup(key)
  assert wait.until(3000, fn() {
    let live = h.state_of(ref)
    case live.presence {
      PresenceUp(_, _) -> list.length(links.linked(live.links)) == 1
      _ -> False
    }
  })
  run(ref, sock, community, user)
  h.terminate(ref)
  fixture.stop(community)
}

pub fn a_late_attempt_does_not_take_the_presence_from_the_new_session_test() {
  use ref, sock, _, user <- connected
  leaves(ref, presence_link.connect(_, 0))
  assert move.send_notes(user, 1, 1, 0)
  assert wait.until(2000, fn() {
    move.count(move.seen(sock), "USER_NOTE_UPDATE") == 1
  })
    as "the account's events no longer reach the new session"
}

pub fn a_late_join_does_not_take_the_community_from_the_new_session_test() {
  use ref, sock, community, _ <- connected
  let assert Ok(guild) = id.guild_id(community.id)
  leaves(ref, fn(state) {
    guilds.connect(state.State(..state, links: links.new([guild])), guild, 0)
  })
  assert move.send_messages(community.id, 1, 1, 0)
  assert wait.until(2000, fn() {
    move.count(move.seen(sock), "MESSAGE_CREATE") == 1
  })
    as "the community's events no longer reach the new session"
}
