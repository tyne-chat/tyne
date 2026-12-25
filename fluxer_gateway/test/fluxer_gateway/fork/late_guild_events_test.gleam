// SPDX-License-Identifier: AGPL-3.0-or-later

// Fork: a session rejoins a community that moved only after the events held
// during the move were replayed on the new node (tyne-chat/tyne#1364).

import fluxer_gateway/fork/late_guild_events

pub fn a_session_never_rejoins_at_once_test() {
  assert late_guild_events.rejoin(1) == 100
  assert late_guild_events.rejoin(0) == 100
  let later = late_guild_events.rejoin(1000)
  assert later >= 100 && later < 1100
}
