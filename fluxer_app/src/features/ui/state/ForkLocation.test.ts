// SPDX-License-Identifier: AGPL-3.0-or-later

import {beforeEach, expect, test, vi} from 'vitest';

const world = vi.hoisted(() => ({isExtraWindow: false, storage: new Map<string, string>()}));

vi.mock('@app/features/ui/utils/NativeUtils', () => ({
	getElectronAPI: () => ({appWindows: {isExtraWindow: world.isExtraWindow}}),
}));
vi.mock('@app/features/platform/utils/MobXPersistence', () => ({
	makePersistent: async (store: {lastLocation: string | null}, key: string) => {
		store.lastLocation = world.storage.get(key) ?? null;
		const save = () => world.storage.set(key, store.lastLocation ?? '');
		const {reaction} = await import('mobx');
		reaction(() => store.lastLocation, save);
	},
}));

async function openWindow(isExtraWindow: boolean) {
	world.isExtraWindow = isExtraWindow;
	vi.resetModules();
	const {default: Location} = await import('@app/features/ui/state/Location');
	await vi.waitFor(() => expect(Location.isHydrated).toBe(true));
	return Location;
}

beforeEach(() => {
	world.storage.clear();
	world.storage.set('Location', '/channels/@me/1');
});

test('the main window starts where it was last', async () => {
	const main = await openWindow(false);
	expect(main.getLastLocation()).toBe('/channels/@me/1');
	main.saveLocation('/channels/@me/2');
	expect(world.storage.get('Location')).toBe('/channels/@me/2');
});

test("an extra window stays where it was opened, and leaves the main window's place alone", async () => {
	const extra = await openWindow(true);
	expect(extra.getLastLocation()).toBeNull();
	extra.saveLocation('/channels/@me/3');
	expect(extra.getLastLocation()).toBe('/channels/@me/3');
	expect(world.storage.get('Location')).toBe('/channels/@me/1');
});
