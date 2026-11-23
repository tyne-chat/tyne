// SPDX-License-Identifier: AGPL-3.0-or-later

import fluxer_gateway/config/durations
import fluxer_gateway/core/dispatch_facts.{type ReactionFacts}
import fluxer_gateway/core/raw_json.{type RawJson}
import gleam/json
import gleam/list
import gleam/option.{type Option, None, Some}
import gleam/result
import gleam/set

// Fork imports.
import fluxer_gateway/session/fork_reaction_persona

pub fn interval_ms() -> Int {
  durations.session().reactions_interval_ms
}

const max_buffered = 512

type ReactionKey {
  ReactionKey(guild: Option(Int), channel: Option(Int), message: Option(Int))
}

pub opaque type Reaction {
  Reaction(key: ReactionKey, facts: ReactionFacts, payload: RawJson)
}

pub opaque type Reactions {
  Reactions(held: List(Reaction), count: Int)
}

pub type Buffered {
  Buffered(reactions: Reactions, arm_timer: Bool)
}

pub fn new() -> Reactions {
  Reactions(held: [], count: 0)
}

pub fn is_empty(reactions: Reactions) -> Bool {
  reactions.count == 0
}

pub fn hold(
  reactions: Reactions,
  facts: ReactionFacts,
  raw: RawJson,
) -> Buffered {
  let kept = case reactions.count >= max_buffered {
    True -> drop_oldest(reactions)
    False -> reactions
  }
  Buffered(
    reactions: Reactions(
      held: [reaction(facts, raw), ..kept.held],
      count: kept.count + 1,
    ),
    arm_timer: reactions.count == 0,
  )
}

fn reaction(facts: ReactionFacts, raw: RawJson) -> Reaction {
  Reaction(
    key: ReactionKey(
      guild: facts.guild,
      channel: facts.channel,
      message: facts.message,
    ),
    facts:,
    payload: raw,
  )
}

fn drop_oldest(reactions: Reactions) -> Reactions {
  let held =
    reactions.held
    |> list.reverse
    |> list.drop(reactions.count - max_buffered + 1)
    |> list.reverse
  Reactions(held:, count: list.length(held))
}

pub fn cancel(
  reactions: Reactions,
  removal: ReactionFacts,
) -> Result(Reactions, Nil) {
  case reactions.count {
    0 -> Error(Nil)
    _ -> remove_first(list.reverse(reactions.held), removal, [])
  }
}

fn remove_first(
  oldest_first: List(Reaction),
  removal: ReactionFacts,
  seen: List(Reaction),
) -> Result(Reactions, Nil) {
  case oldest_first {
    [] -> Error(Nil)
    [entry, ..rest] ->
      case matches(entry, removal) {
        True -> {
          let remaining = list.append(list.reverse(seen), rest)
          Ok(Reactions(
            held: list.reverse(remaining),
            count: list.length(remaining),
          ))
        }
        False -> remove_first(rest, removal, [entry, ..seen])
      }
  }
}

fn matches(entry: Reaction, removal: ReactionFacts) -> Bool {
  entry.facts.message == removal.message
  && entry.facts.user == removal.user
  && entry.facts.emoji_id == removal.emoji_id
  && entry.facts.emoji_name == removal.emoji_name
}

pub fn flush(reactions: Reactions) -> #(Reactions, List(#(String, RawJson))) {
  let frames =
    reactions.held
    |> list.reverse
    |> group
    |> list.map(group_frame)
  #(new(), frames)
}

fn group(oldest_first: List(Reaction)) -> List(List(Reaction)) {
  let #(keys, groups) =
    list.fold(oldest_first, #([], []), fn(acc, entry) {
      let #(keys, groups) = acc
      case list.key_find(groups, entry.key) {
        Ok(members) -> #(
          keys,
          list.key_set(groups, entry.key, [entry, ..members]),
        )
        Error(Nil) -> #([entry.key, ..keys], [#(entry.key, [entry]), ..groups])
      }
    })
  keys
  |> list.reverse
  |> list.filter_map(fn(key) {
    list.key_find(groups, key) |> result.map(list.reverse)
  })
}

fn group_frame(entries: List(Reaction)) -> #(String, RawJson) {
  case entries {
    [single] -> #("MESSAGE_REACTION_ADD", single.payload)
    // Fork: each reaction keeps its persona (`fork_batch` below).
    _ -> #("MESSAGE_REACTION_ADD_MANY", fork_batch(entries))
  }
}

pub fn batch(entries: List(ReactionFacts), member_once: Bool) -> RawJson {
  case entries {
    [] -> raw_json.null()
    [first, ..] -> envelope(first, "reactions", items(entries, member_once))
  }
}

pub fn vote_batch(entries: List(#(ReactionFacts, Option(Int)))) -> RawJson {
  case entries {
    [] -> raw_json.null()
    [#(first, _), ..] ->
      envelope(
        first,
        "votes",
        list.map(entries, fn(entry) {
          let #(facts, answer) = entry
          json.object(
            list.flatten([
              case facts.user_raw {
                Some(user) -> [#("user_id", raw_json.to_json(user))]
                None -> []
              },
              case answer {
                Some(answer) -> [#("answer_id", json.int(answer))]
                None -> []
              },
            ]),
          )
        }),
      )
  }
}

fn envelope(
  first: ReactionFacts,
  field: String,
  entries: List(json.Json),
) -> RawJson {
  let base = [
    #("channel_id", raw_or_null(first.channel_raw)),
    #("message_id", raw_or_null(first.message_raw)),
    #(field, json.preprocessed_array(entries)),
  ]
  let fields = case first.guild_raw {
    Some(guild) -> list.append(base, [#("guild_id", raw_json.to_json(guild))])
    None -> base
  }
  raw_json.from_json(json.object(fields))
}

fn items(entries: List(ReactionFacts), member_once: Bool) -> List(json.Json) {
  let #(_, found) =
    list.fold(entries, #(set.new(), []), fn(acc, facts) {
      let #(seen, found) = acc
      let fresh = !member_once || !set.contains(seen, facts.user)
      #(set.insert(seen, facts.user), [reaction_json(facts, fresh), ..found])
    })
  list.reverse(found)
}

fn reaction_json(facts: ReactionFacts, with_member: Bool) -> json.Json {
  let base = [
    #("user_id", raw_or_null(facts.user_raw)),
    #("emoji", case facts.emoji_raw {
      Some(emoji) -> raw_json.to_json(emoji)
      None -> json.object([])
    }),
  ]
  case facts.member_raw, with_member {
    Some(member), True ->
      json.object(list.append(base, [#("member", raw_json.to_json(member))]))
    _, _ -> json.object(base)
  }
}

fn raw_or_null(value: Option(RawJson)) -> json.Json {
  case value {
    Some(raw) -> raw_json.to_json(raw)
    None -> json.null()
  }
}

// Fork: personas in the reaction buffer (session/fork_reaction_persona.gleam,
// tyne-chat/tyne#120). Upstream's `cancel`, matching the persona as well: a
// remove cancels only the buffered add of the same persona, and an account and
// its personas never cancel each other's adds. `session/dispatch.gleam` calls
// this instead of `cancel`.
pub fn fork_cancel(
  reactions: Reactions,
  removal: ReactionFacts,
  removal_payload: RawJson,
) -> Result(Reactions, Nil) {
  case reactions.count {
    0 -> Error(Nil)
    _ -> {
      let persona = fork_reaction_persona.persona(removal_payload)
      fork_remove_first(list.reverse(reactions.held), removal, persona, [])
    }
  }
}

fn fork_remove_first(
  oldest_first: List(Reaction),
  removal: ReactionFacts,
  persona: Option(String),
  seen: List(Reaction),
) -> Result(Reactions, Nil) {
  case oldest_first {
    [] -> Error(Nil)
    [entry, ..rest] ->
      case
        matches(entry, removal)
        && fork_reaction_persona.persona(entry.payload) == persona
      {
        True -> {
          let remaining = list.append(list.reverse(seen), rest)
          Ok(Reactions(
            held: list.reverse(remaining),
            count: list.length(remaining),
          ))
        }
        False -> fork_remove_first(rest, removal, persona, [entry, ..seen])
      }
  }
}

// Fork: upstream's `batch` for the session's own buffer, with each reaction's
// persona first (session/fork_reaction_persona.gleam, tyne-chat/tyne#120).
// Upstream's `batch` sees only the facts, which have no persona; the buffered
// payload has it.
fn fork_batch(entries: List(Reaction)) -> RawJson {
  case entries {
    [] -> raw_json.null()
    [first, ..] -> {
      let base = [
        #("channel_id", raw_or_null(first.facts.channel_raw)),
        #("message_id", raw_or_null(first.facts.message_raw)),
        #(
          "reactions",
          json.preprocessed_array(list.map(entries, fork_reaction_json)),
        ),
      ]
      let fields = case first.facts.guild_raw {
        Some(guild) ->
          list.append(base, [#("guild_id", raw_json.to_json(guild))])
        None -> base
      }
      raw_json.from_json(json.object(fields))
    }
  }
}

fn fork_reaction_json(entry: Reaction) -> json.Json {
  let facts = entry.facts
  let base = [
    #("user_id", raw_or_null(facts.user_raw)),
    #("emoji", case facts.emoji_raw {
      Some(emoji) -> raw_json.to_json(emoji)
      None -> json.object([])
    }),
  ]
  let base = list.append(fork_reaction_persona.fields(entry.payload), base)
  case facts.member_raw {
    Some(member) ->
      json.object(list.append(base, [#("member", raw_json.to_json(member))]))
    None -> json.object(base)
  }
}
