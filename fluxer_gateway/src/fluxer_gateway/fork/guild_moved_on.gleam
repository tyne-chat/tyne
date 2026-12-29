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
//
// It asks again only while the API waits for the answer: the wait for a load may
// be longer (tyne-chat/tyne#1457). By then the API has reported the change as
// failed, and may have sent newer ones, which the new owner took. This one would
// come after them and undo them: a community went back to its old name. The new
// owner needs it no more either, as it loads the community from the API, which
// saves a change before it sends it.

import fluxer_gateway/cluster/router
import fluxer_gateway/core/clock
import fluxer_gateway/core/id.{type GuildId}
import fluxer_gateway/core/node.{type Node}
import fluxer_gateway/rpc/reply

// `NATS_REQUEST_TIMEOUT_MS` in the API's `NatsGatewayRpcTransport.ts`.
const api_waits_ms = 5000

pub fn or_ask_again(guild: GuildId, ask: fn() -> String) -> String {
  let asked = owner(guild)
  let api_gives_up = clock.monotonic_ms() + api_waits_ms
  let answer = ask()
  case
    answer == reply.failure("guild_not_found")
    && owner(guild) != asked
    && clock.monotonic_ms() < api_gives_up
  {
    True -> ask()
    False -> answer
  }
}

fn owner(guild: GuildId) -> Result(Node, Nil) {
  router.owner_node(router.GuildKey(guild), node.Guilds)
}
