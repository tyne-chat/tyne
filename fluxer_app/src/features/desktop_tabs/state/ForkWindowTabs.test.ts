// SPDX-License-Identifier: AGPL-3.0-or-later

// Fork: the tabs of several app windows over one shared storage, as on desktop (tyne-chat/tyne#1311).
// Each window here is a fresh copy of the app's modules; `main` stands for the desktop main process.

import type {
	ForkAppWindowAPI,
	ForkTabMoveOutcome,
	ForkTabMoveRequest,
	ForkWindowTabSet,
} from '@fluxer/desktop_ipc/src/ForkAppWindowContract';
import {beforeEach, describe, expect, test, vi} from 'vitest';

interface StorageListener {
	readonly window: number;
	readonly key: string | undefined;
	readonly notify: () => void;
}

const world = vi.hoisted(() => ({
	window: 0,
	disk: new Map<string, string>(),
	listeners: [] as Array<StorageListener>,
	scopeListeners: [] as Array<() => void>,
	scope: 'instance:1',
	path: '',
	visited: [] as Array<string>,
	api: null as {appWindows: ForkAppWindowAPI; windowClose: () => void} | null,
	accountTabs: false,
	toasts: 0,
}));

vi.stubGlobal('window', {addEventListener: () => undefined, location: {pathname: '', search: '', hash: ''}});

vi.mock('@app/features/desktop_tabs/state/DesktopTabsMode', () => ({
	isDesktopTabsView: () => world.accountTabs,
	isGlobalStripView: () => false,
	isLocationTabsActive: () => true,
	isTitlebarStripActive: () => true,
}));
vi.mock('@app/features/ui/utils/NativeUtils', () => ({getElectronAPI: () => world.api}));
vi.mock('@app/features/channel/state/Channels', () => ({default: {getChannel: () => undefined}}));
vi.mock('@app/features/navigation/state/Navigation', () => ({default: {currentLocation: null}}));
vi.mock('@app/app/Routes', () => ({Routes: {ME: '/channels/@me'}}));
vi.mock('@app/features/navigation/utils/RouterUtils', () => ({
	getCurrentPath: () => world.path,
	replaceWith: (route: string) => {
		world.visited.push(route);
		world.path = route;
	},
}));

const STORAGE_KEY = 'DesktopLocationTabs';
const A = '/channels/1/10';
const B = '/channels/1/11';
const OTHER = '/channels/2/20';

// The shared storage as one window sees it: it hears about what the other windows write.
function storageOf(window: number) {
	return {
		default: {
			getItem: (key: string) => world.disk.get(key) ?? null,
			setItem: (key: string, value: string) => {
				world.disk.set(key, value);
				for (const listener of world.listeners) {
					if (listener.window !== window && listener.key === key) listener.notify();
				}
			},
			removeItem: (key: string) => world.disk.delete(key),
			subscribe: (notify: () => void, options?: {key?: string}) => {
				world.listeners.push({window, key: options?.key, notify});
				return () => undefined;
			},
		},
		flushAppStorageWrites: async () => undefined,
		getAppStorageScope: () => world.scope,
		onBeforeAppStorageScopeChange: () => () => undefined,
		subscribeAppStorageScope: (listener: () => void) => {
			world.scopeListeners.push(listener);
			return () => undefined;
		},
	};
}

interface WindowOptions {
	readonly isExtraWindow?: boolean;
	readonly start?: ForkWindowTabSet | null;
	readonly outcome?: ForkTabMoveOutcome;
}

async function bootWindow(
	route: string,
	{isExtraWindow = false, start = null, outcome = 'new_window'}: WindowOptions = {},
) {
	vi.resetModules();
	world.window += 1;
	const storage = storageOf(world.window);
	vi.doMock('@app/features/platform/state/PersistentStorage', () => storage);
	world.path = route;
	world.visited = [];
	const reports: Array<{count: number; tabs: ForkWindowTabSet | null}> = [];
	const moves: Array<ForkTabMoveRequest> = [];
	let receive: (tabs: ForkWindowTabSet) => void = () => undefined;
	const windowClose = vi.fn();
	const api = {
		windowClose,
		appWindows: {
			isExtraWindow,
			open: async () => true,
			claimNotification: async () => true,
			reportViewedChannel: () => undefined,
			reportAccount: () => undefined,
			startTabs: async () => start,
			reportTabs: (count: number, tabs: ForkWindowTabSet | null) => reports.push({count, tabs}),
			moveTabs: async (request: ForkTabMoveRequest) => {
				moves.push(request);
				return outcome;
			},
			onReceiveTabs: (listener: (tabs: ForkWindowTabSet) => void) => {
				receive = listener;
				return () => undefined;
			},
		} satisfies ForkAppWindowAPI as ForkAppWindowAPI,
	};
	world.api = api;
	const {default: tabs, startLocationTabs} = await import('@app/features/desktop_tabs/state/LocationTabs');
	const windowTabs = await import('@app/features/desktop_tabs/state/ForkWindowTabs');
	const {flushPendingPersistWrites} = await import('@app/features/platform/utils/MobXPersistence');
	await startLocationTabs();
	return {
		tabs,
		windowTabs,
		reports,
		moves,
		windowClose,
		receive: (set: ForkWindowTabSet) => receive(set),
		flush: flushPendingPersistWrites,
		landed: world.path,
		routes: () => tabs.tabs.map((tab) => tab.route),
		lastReport: () => reports[reports.length - 1],
	};
}

function stored(): {tabs: Array<{route: string}>; newTabTarget: string} {
	return JSON.parse(world.disk.get(STORAGE_KEY) ?? '{}');
}

function storedRoutes(): Array<string> {
	return stored().tabs.map((tab) => tab.route);
}

beforeEach(() => {
	world.disk.clear();
	world.listeners = [];
	world.scopeListeners = [];
	world.scope = 'instance:1';
	world.accountTabs = false;
});

async function mainWindowWithTwoTabs() {
	const main = await bootWindow(A);
	main.tabs.openTab(B, {background: true});
	main.flush();
	expect(storedRoutes()).toEqual([A, B]);
	return main;
}

describe('the tabs of each app window', () => {
	test('an extra window opens on its own place and leaves the main window’s saved tabs alone', async () => {
		await mainWindowWithTwoTabs();
		const extra = await bootWindow(OTHER, {isExtraWindow: true});
		expect(extra.landed).toBe(OTHER);
		expect(extra.routes()).toEqual([OTHER]);
		extra.tabs.openTab('/channels/2/21', {background: true});
		extra.flush();
		expect(storedRoutes()).toEqual([A, B]);
		expect(extra.lastReport().count).toBe(2);
	});

	test('what an extra window reported is what it comes back with', async () => {
		const extra = await bootWindow(OTHER, {isExtraWindow: true});
		extra.tabs.openTab(A, {background: true});
		extra.tabs.openTab(B, {background: false});
		const {tabs} = extra.lastReport();
		const again = await bootWindow(OTHER, {isExtraWindow: true, start: tabs});
		expect(again.routes()).toEqual(extra.routes());
		expect(again.landed).toBe(B);
	});

	test('a main window reports how many tabs it has and restores them from storage', async () => {
		const main = await mainWindowWithTwoTabs();
		expect(main.lastReport()).toEqual({count: 2, tabs: null});
		const again = await bootWindow(A);
		expect(again.routes()).toEqual([A, B]);
	});

	test('tabs handed to a main window replace the stored ones', async () => {
		await mainWindowWithTwoTabs();
		const extra = await bootWindow(OTHER, {isExtraWindow: true});
		const next = await bootWindow(OTHER, {start: extra.lastReport().tabs});
		next.flush();
		expect(next.routes()).toEqual([OTHER]);
		expect(storedRoutes()).toEqual([OTHER]);
	});

	test('another account’s tabs are not used, and a switch of account starts an extra window over', async () => {
		const extra = await bootWindow(OTHER, {isExtraWindow: true});
		extra.tabs.openTab(B, {background: true});
		const {tabs} = extra.lastReport();
		world.scope = 'instance:2';
		const again = await bootWindow(A, {isExtraWindow: true, start: tabs});
		expect(again.routes()).toEqual([A]);
		again.tabs.openTab(B, {background: true});
		for (const listener of world.scopeListeners) listener();
		expect(again.routes()).toEqual([A]);
	});

	test('what a new tab opens is one setting for every window, and changing it moves no tabs', async () => {
		const main = await mainWindowWithTwoTabs();
		const extra = await bootWindow(OTHER, {isExtraWindow: true});
		main.tabs.setNewTabTarget('home');
		main.flush();
		expect(extra.tabs.newTabTarget).toBe('home');
		extra.tabs.setNewTabTarget('duplicate');
		expect(main.tabs.newTabTarget).toBe('duplicate');
		main.flush();
		expect(stored().newTabTarget).toBe('duplicate');
		expect(storedRoutes()).toEqual([A, B]);
		const later = await bootWindow(OTHER, {isExtraWindow: true});
		expect(later.tabs.newTabTarget).toBe('duplicate');
	});
});

describe('moving a tab to another window', () => {
	test('the tab is closed once the other window has it', async () => {
		const main = await mainWindowWithTwoTabs();
		await main.windowTabs.moveToAnotherWindow(main.tabs, main.tabs.tabs[1].id, {byPointer: true});
		expect(main.moves).toHaveLength(1);
		expect(main.moves[0]).toMatchObject({route: B, isWholeWindow: false, byPointer: true});
		expect(main.routes()).toEqual([A]);
		const torn = await bootWindow(B, {isExtraWindow: true, start: main.moves[0].tabs});
		expect(torn.routes()).toEqual([B]);
	});

	test.each(['refused', 'cap_reached'] as const)('it stays when the answer is %s', async (outcome) => {
		const main = await bootWindow(A, {outcome});
		main.tabs.openTab(B, {background: true});
		await main.windowTabs.moveToAnotherWindow(main.tabs, main.tabs.tabs[1].id, {byPointer: true});
		expect(main.routes()).toEqual([A, B]);
		expect(main.tabs.capRefusals).toBe(outcome === 'cap_reached' ? 1 : 0);
	});

	test('a window that receives a tab shows it after its own', async () => {
		const main = await mainWindowWithTwoTabs();
		const extra = await bootWindow(OTHER, {isExtraWindow: true});
		main.receive(extra.lastReport().tabs as ForkWindowTabSet);
		expect(main.routes()).toEqual([A, B, OTHER]);
		expect(main.tabs.activeTab?.route).toBe(OTHER);
	});

	test('the main window keeps its last tab; an extra window can give its last to another and closes', async () => {
		const main = await bootWindow(A);
		expect(main.windowTabs.canLeaveWindow(main.tabs, main.tabs.tabs[0].id, true)).toBe(false);
		await main.windowTabs.moveToAnotherWindow(main.tabs, main.tabs.tabs[0].id, {byPointer: true});
		expect(main.moves).toEqual([]);
		const extra = await bootWindow(OTHER, {isExtraWindow: true, outcome: 'other_window'});
		const [tab] = extra.tabs.tabs;
		expect(extra.windowTabs.canLeaveWindow(extra.tabs, tab.id, false)).toBe(false);
		await extra.windowTabs.moveToAnotherWindow(extra.tabs, tab.id, {byPointer: true});
		expect(extra.moves[0].isWholeWindow).toBe(true);
		expect(extra.windowClose).toHaveBeenCalledTimes(1);
	});

	test('nothing leaves with account tabs on, as the app then has one window', async () => {
		const main = await mainWindowWithTwoTabs();
		world.accountTabs = true;
		expect(main.windowTabs.canLeaveWindow(main.tabs, main.tabs.tabs[1].id, true)).toBe(false);
	});

	test('closing the last tab closes an extra window and not the main one', async () => {
		const main = await bootWindow(A);
		expect(main.windowTabs.closeExtraWindowWithLastTab(main.tabs)).toBe(false);
		const extra = await bootWindow(OTHER, {isExtraWindow: true});
		extra.tabs.openTab(B, {background: true});
		expect(extra.windowTabs.closeExtraWindowWithLastTab(extra.tabs)).toBe(false);
		extra.tabs.close(extra.tabs.tabs[1].id, {evenIfPinned: false});
		expect(extra.windowTabs.closeExtraWindowWithLastTab(extra.tabs)).toBe(true);
		expect(extra.windowClose).toHaveBeenCalledTimes(1);
	});
});
