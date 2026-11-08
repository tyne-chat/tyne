// SPDX-License-Identifier: AGPL-3.0-or-later

/**
 * Whether upstream's nagbar for Fluxer's mobile apps on the App Store and Google Play (upstream's #3917,
 * one shared nagbar since #4327 and #4328) may show. Never on Tyne: it opens Fluxer's listings, and Tyne
 * has its own Android app, which it already tells people how to get (tyne-chat/tyne#546).
 */
export function forkAllowsFluxerMobileAppNagbar(): boolean {
	return false;
}
