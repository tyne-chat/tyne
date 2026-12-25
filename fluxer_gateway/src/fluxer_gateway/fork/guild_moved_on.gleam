// SPDX-License-Identifier: AGPL-3.0-or-later

// Fork: a community's request that was refused by a node which stopped owning
// the community meanwhile (tyne-chat/tyne#1363). A node drops a community that
// it finishes loading after another node became its owner (tyne-chat/tyne#1340,
// `load_and_start` in the shard), and a request waits for a load no longer than
// `infra_start_lookup_timeout_ms`. Sessions that wait are told to try again and
// join the owner's copy; a request heard `guild_not_found`, which the API passes
// on: a reaction failed with 404, and a message sent no push.
//
// `or_ask_again` (`rpc/server.gleam` `execute_decoded`) then asks once more, and
// reaches the new owner. `guild_not_found` means that nothing was run, so nothing
// is done twice. A community that does not exist keeps its answer: its owner is
// the same as before.

import fluxer_gateway/cluster/router
import fluxer_gateway/core/id.{type GuildId}
import fluxer_gateway/core/node.{type Node}
import fluxer_gateway/rpc/reply

pub fn or_ask_again(guild: GuildId, ask: fn() -> String) -> String {
  let asked = owner(guild)
  let answer = ask()
  case answer == reply.failure("guild_not_found") && owner(guild) != asked {
    True -> ask()
    False -> answer
  }
}

fn owner(guild: GuildId) -> Result(Node, Nil) {
  router.owner_node(router.GuildKey(guild), node.Guilds)
}
