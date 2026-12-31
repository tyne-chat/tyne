// SPDX-License-Identifier: AGPL-3.0-or-later

// Fork: the switches Tyne shows in the advanced settings (tyne-chat/tyne#1311): place tabs, the choice
// of icons that only appears once they are on, and the back and forward buttons. All are off by default
// and marked experimental.
// "Multiple accounts" stays hidden, as with it on the app has only one window. Upstream shows every
// switch since fluxerapp/fluxer#5036; the block at the end of AdvancedSettingsIndex.ts asks here instead.
// A switch that is already on is shown too, so that it can be turned off.

import {
	canToggleDesktopTabsFeatures,
	desktopTabsFeatures,
	getDesktopTabsBridge,
} from '@app/features/desktop_tabs/state/DesktopTabsMode';
import type {DesktopTabsFeature} from '@fluxer/desktop_ipc/src/DesktopTabsContract';

const FORK_OFFERED_FEATURES: ReadonlySet<DesktopTabsFeature> = new Set([
	'locationTabs',
	'tabGuildIcons',
	'navigationBar',
]);

export function canToggleForkDesktopTabsFeature(feature: DesktopTabsFeature): boolean {
	return (
		canToggleDesktopTabsFeatures() && (FORK_OFFERED_FEATURES.has(feature) || desktopTabsFeatures[feature] === true)
	);
}

export function canToggleForkMultipleAccounts(): boolean {
	return getDesktopTabsBridge()?.getEnabledSetting() === true;
}
