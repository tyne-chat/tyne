// SPDX-License-Identifier: AGPL-3.0-or-later

// Fork: the start value of a session's `settings_invisible`. Upstream seeds every
// session with `False`, and the flag follows the account's status only from the
// next USER_SETTINGS_UPDATE. Until then each session's own status shows, even
// when the stored status is `invisible`. A session now starts with the flag its
// stored status gives, which a presence started or rejoined by that session takes.

import fluxer_gateway/presence/status
import gleam/option.{type Option}

/// `invisible` and `offline` hide every session of the user; any other stored
/// status, or none, leaves each session's own status in charge.
pub fn stored(status_text: Option(String)) -> Bool {
  status.settings_invisible(status_text) |> option.unwrap(False)
}
