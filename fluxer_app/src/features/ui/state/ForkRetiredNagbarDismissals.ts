// SPDX-License-Identifier: AGPL-3.0-or-later

// Fork: nagbars the server always stores as dismissed, so the web's synced copy of the dismissals
// matches what the server sends back (tyne-chat/tyne#1251).
//
// Upstream's API sets `guildMembershipCta` (the retired Fluxer HQ nagbar) to true in every stored
// value (`withRetiredNagbarsDismissed`, fluxerapp/fluxer#4658), but the web's Nagbar store does not
// carry it. Every echo of a save then differed from the store's own snapshot, and the store saved
// again: dozens of settings writes after each load, without end with two windows open. Drop this
// when upstream's client carries the field itself.

import type {NagbarDismissals} from '@fluxer/schema/src/gen/fluxer/user/preferences/v1/preferences_pb';

export const FORK_RETIRED_NAGBAR_DISMISSALS: Pick<NagbarDismissals, 'guildMembershipCta'> = {
	guildMembershipCta: true,
};
