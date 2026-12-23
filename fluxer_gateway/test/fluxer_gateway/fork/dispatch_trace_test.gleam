// SPDX-License-Identifier: AGPL-3.0-or-later

// Fork: where a community's requests went while the node is connected to
// another (fork/dispatch_trace.gleam, tyne-chat/tyne#1163).

import fluxer_gateway/core/id
import fluxer_gateway/core/node
import fluxer_gateway/fork/dispatch_trace.{Admitted, LastAdmitted, Refused}
import gleam/erlang/process
import gleam/list

pub fn dispatch_methods_are_traced_test() {
  assert dispatch_trace.is_dispatch("guild.dispatch")
  assert dispatch_trace.is_dispatch("guild.dispatch_many")
  assert !dispatch_trace.is_dispatch("guild.get_data")
}

pub fn lines_name_the_guild_and_what_happened_test() {
  let assert Ok(guild) = id.guild_id(1_579_574_484_648_591_397)
  assert dispatch_trace.forward_line(
      "guild.dispatch",
      guild,
      "fluxer_gateway@172.21.0.22",
      "answered",
    )
    == "Fork dispatch trace: guild.dispatch guild=1579574484648591397 forwarded to its owner fluxer_gateway@172.21.0.22: answered"
  assert dispatch_trace.ran_here_line("guild.dispatch", guild, "answered")
    == "Fork dispatch trace: guild.dispatch guild=1579574484648591397 refused by its owner, still running here: answered"
  assert dispatch_trace.lookup_line(guild, "a process here")
    == "Fork dispatch trace: guild=1579574484648591397 not registered here; start_or_lookup gave a process here"
  assert dispatch_trace.incumbent_line(
      guild,
      "no peer runs it",
      asked: "",
      reachable: "",
      expected: "fluxer_gateway@172.21.0.13",
      connected: "fluxer_gateway@172.21.0.13",
    )
    == "Fork dispatch trace: guild=1579574484648591397 before starting it here: no peer runs it (asked [] reachable [] expected [fluxer_gateway@172.21.0.13] connected [fluxer_gateway@172.21.0.13])"
}

// A test node is connected to no other, so the hooks hand their value back
// without logging, whatever it is.
pub fn hooks_pass_their_value_through_test() {
  let assert Ok(guild) = id.guild_id(1_579_574_484_648_591_397)
  let pid = fn(found: process.Pid) { found }
  let failed: Result(Int, String) = Error("timeout")
  assert node.connected() == []
  assert dispatch_trace.forwarded(Ok(1), "guild.dispatch", guild, node.self())
    == Ok(1)
  assert dispatch_trace.forwarded(failed, "guild.get_data", guild, node.self())
    == failed
  assert dispatch_trace.ran_here(failed, "guild.dispatch", guild) == failed
  assert dispatch_trace.looked_up(Ok(process.self()), guild, pid)
    == Ok(process.self())
  assert dispatch_trace.incumbent(Error(Nil), guild, pid) == Error(Nil)
}

// At most `per_window` lines in a window, the last of them saying the rest are
// left out; a new window starts again.
pub fn lines_are_capped_per_second_test() {
  let window = 9_000_000_000 * dispatch_trace.window_ms
  let admitted =
    list.repeat(Nil, dispatch_trace.per_window + 2)
    |> list.map(fn(_) { dispatch_trace.admit(window) })
  assert list.take(admitted, dispatch_trace.per_window - 1)
    |> list.all(fn(one) { one == Admitted })
  assert list.drop(admitted, dispatch_trace.per_window - 1)
    == [LastAdmitted, Refused, Refused]
  assert dispatch_trace.admit(window + dispatch_trace.window_ms) == Admitted
}
