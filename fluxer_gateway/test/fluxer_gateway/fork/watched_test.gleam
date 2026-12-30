// SPDX-License-Identifier: AGPL-3.0-or-later

import gleam/erlang/process
import gleam/int
import support/fork_watched

// The turn a process gets on a scheduler, in reductions (`CONTEXT_REDS`).
const turn = 4000

@external(erlang, "erlang", "bump_reductions")
fn bump_reductions(reductions: Int) -> Bool

// Each round has less of its turn left when it starts the process, so in some
// the turn ends right after the start and the process is over before this one
// goes on. Watched only then, it would be `noproc` (tyne-chat/tyne#1474).
pub fn a_process_that_is_over_at_once_ended_normally_test() {
  use _, used <- int.range(from: 1, to: turn, with: Nil)
  bump_reductions(used)
  let #(_, monitor) = fork_watched.spawn(fn() { Nil })
  let downs =
    process.new_selector()
    |> process.select_specific_monitor(monitor, fn(down) { down.reason })
  assert process.selector_receive(downs, 1000) == Ok(process.Normal)
  Nil
}
