// SPDX-License-Identifier: AGPL-3.0-or-later

// Fork: a process that is watched from its start (tyne-chat/tyne#1474). Watched
// a moment later, one that has ended by then is reported as `noproc`, whatever
// it ended with.

import gleam/erlang/process.{type Pid}

type SpawnOption {
  Monitor
}

@external(erlang, "proc_lib", "spawn_opt")
fn spawn_opt(
  body: fn() -> anything,
  options: List(SpawnOption),
) -> #(Pid, process.Monitor)

pub fn spawn(body: fn() -> anything) -> #(Pid, process.Monitor) {
  spawn_opt(body, [Monitor])
}
