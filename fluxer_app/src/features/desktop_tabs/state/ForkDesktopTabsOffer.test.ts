// SPDX-License-Identifier: AGPL-3.0-or-later

import {expect, test, vi} from 'vitest';

vi.mock('@app/features/platform/state/PersistentStorage', () => ({
	adoptSharedAppStorageChange: vi.fn(),
	flushAppStorageWrites: vi.fn(),
}));
vi.mock('@app/features/ui/utils/NativeUtils', () => ({
	isCanaryDesktop: () => false,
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

const {canToggleDesktopTabs, canToggleDesktopTabsFeature} = await import(
	'@app/features/desktop_tabs/state/DesktopTabsMode'
);

test('a stable build offers place tabs, and neither account tabs nor one bar for all accounts', () => {
	expect(canToggleDesktopTabsFeature('locationTabs')).toBe(true);
	expect(canToggleDesktopTabsFeature('globalTabs')).toBe(false);
	expect(canToggleDesktopTabs()).toBe(false);
});
