// SPDX-License-Identifier: AGPL-3.0-or-later

// Fork: a community's request that its new owner refused, while the community
// still runs on this node (tyne-chat/tyne#1163). A node that joins owns
// communities as soon as this node counts it as up, but it starts none, and
// looks for none on its peers, until it has joined and counts a majority of
// the cluster as up itself (`router.start_allowed`, in the shard's
// `cold_start`). Usually it sees this node first. When it does so last, by a
// fraction of a second, `infra.handle` there answers each dispatch passed to
// it `guild_not_found`: the message was stored and reached no session, and a
// reaction failed with 404.
//
// `or_here` (`rpc/server.gleam` `execute_guild`) then runs the request on this
// node. `guild_not_found` means that the owner ran nothing, and the community's
// process here is the one that the owner's cold start would have found, so the
// event is neither doubled nor out of step with the move: a frozen community
// keeps what it is sent and hands it over. A community that does not run here
// keeps the owner's answer.

import fluxer_gateway/core/error.{type RpcError, RpcFailed}
import fluxer_gateway/core/id.{type GuildId}
import fluxer_gateway/core/raw_json
import fluxer_gateway/fork/dispatch_trace
import fluxer_gateway/guild/manager/registry
import fluxer_gateway/guild/rpc as guild_rpc
import fluxer_gateway/guild/rpc/params as rpc_params
import gleam/json.{type Json}

pub fn or_here(
  answer: Result(Json, RpcError),
  method: String,
  payload: BitArray,
  guild: GuildId,
) -> Result(Json, RpcError) {
  case answer {
    Error(RpcFailed("guild_not_found")) ->
      case
        registry.lookup(guild),
        rpc_params.of_object(raw_json.wrap(payload))
      {
        Ok(_), Ok(params) ->
          guild_rpc.handle_local(method, params)
          |> dispatch_trace.ran_here(method, guild)
        _, _ -> answer
      }
    _ -> answer
  }
}
