// SPDX-License-Identifier: AGPL-3.0-or-later

import {expect, test, vi} from 'vitest';

vi.mock('@lingui/core/macro', () => ({msg: (value: unknown) => value}));
vi.mock('@app/features/platform/state/PersistentStorage', () => ({
	adoptSharedAppStorageChange: vi.fn(),
	flushAppStorageWrites: vi.fn(),
}));
vi.mock('@app/features/ui/utils/NativeUtils', () => ({
	getElectronAPI: () => ({
		capabilities: {tabs: true},
		tabs: {
			getMode: () => ({enabled: false, refusal: null}),
			getEnabledSetting: () => false,
			getFeatures: () => ({locationTabs: false, navigationBar: false, globalTabs: false, tabGuildIcons: false}),
			setFeature: async () => undefined,
		},
	}),
}));

const {canToggleForkDesktopTabsFeature, canToggleForkMultipleAccounts} = await import(
	'@app/features/desktop_tabs/state/ForkDesktopTabsOffer'
);
const {advancedSettingsIndex} = await import(
	'@app/features/user/components/settings_utils/search_index/AdvancedSettingsIndex'
);

test('a stable build offers place tabs and the back and forward buttons, and nothing for several accounts', () => {
	expect(canToggleForkDesktopTabsFeature('locationTabs')).toBe(true);
	expect(canToggleForkDesktopTabsFeature('navigationBar')).toBe(true);
	expect(canToggleForkDesktopTabsFeature('globalTabs')).toBe(false);
	expect(canToggleForkMultipleAccounts()).toBe(false);
});

test('the advanced settings show that offer, not every switch upstream shows', () => {
	const isShown = (id: string) => {
		const item = advancedSettingsIndex.find((entry) => entry.id === id);
		expect(item, id).toBeDefined();
		return item?.isVisible?.() ?? true;
	};
	expect(isShown('advanced-location-tabs')).toBe(true);
	expect(isShown('advanced-desktop-tabs')).toBe(false);
	expect(isShown('advanced-global-tabs')).toBe(false);
	expect(isShown('advanced-navigation-bar')).toBe(true);
});
