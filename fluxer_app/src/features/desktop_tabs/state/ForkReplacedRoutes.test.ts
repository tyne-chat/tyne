// SPDX-License-Identifier: AGPL-3.0-or-later

import {TabStripModel} from '@app/features/desktop_tabs/model/TabStripModel';
import {beforeEach, describe, expect, test, vi} from 'vitest';

const browser = vi.hoisted(() => ({entry: null as {id: string; key?: string} | null}));

vi.mock('@app/features/platform/components/router/BrowserNavigation', () => ({
	getBrowserNavigation: () => ({currentEntry: browser.entry, addEventListener: () => undefined}),
}));

const {withoutReplacedRoutes} = await import('@app/features/desktop_tabs/state/ForkReplacedRoutes');

const FRIENDS = '/channels/@me';
const COMMUNITY = '/channels/1';
const CHANNEL = '/channels/1/10';
const OTHER_CHANNEL = '/channels/1/11';

let model: TabStripModel;
let expected: string | null;
let entries: number;
let hear: (path: string) => void;

function push(path: string): void {
	entries += 1;
	browser.entry = {id: `${entries}-${path}`, key: `key-${entries}`};
	hear(path);
}

function replace(path: string): void {
	browser.entry = {id: `${entries}-${path}`, key: `key-${entries}`};
	hear(path);
	// What the app does at a community's own address.
	if (path === COMMUNITY) replace(CHANNEL);
}

function visitCommunity(): void {
	push(COMMUNITY);
	replace(CHANNEL);
}

const history = () => ({
	back: model.activeTab?.back.slice(),
	route: model.activeTab?.route,
	forward: model.activeTab?.forward.slice(),
});

beforeEach(() => {
	entries = 1;
	expected = null;
	browser.entry = {id: '1', key: 'key-1'};
	model = new TabStripModel({
		maxTabs: 9,
		navigate: (route) => {
			expected = route;
			replace(route);
		},
		isConversation: () => true,
		locationTabsActive: () => true,
	});
	model.restore(FRIENDS);
	// As upstream's onRouteChanged in LocationTabs.ts.
	hear = withoutReplacedRoutes(model, (path) => {
		const cause = expected === path ? 'expected' : 'push';
		expected = null;
		model.applyRoute(path, cause);
	});
});

describe('the history of a tab', () => {
	test('going back from a community leaves it, and forward returns', () => {
		visitCommunity();
		expect(history()).toEqual({back: [FRIENDS], route: CHANNEL, forward: []});
		model.goBack();
		expect(history()).toEqual({back: [], route: FRIENDS, forward: [CHANNEL]});
		model.goForward();
		expect(history()).toEqual({back: [FRIENDS], route: CHANNEL, forward: []});
	});

	test('a step to another channel stays a step', () => {
		visitCommunity();
		push(OTHER_CHANNEL);
		expect(history()).toEqual({back: [FRIENDS, CHANNEL], route: OTHER_CHANNEL, forward: []});
	});

	test('a community that leads to the channel one was in is no step', () => {
		push(CHANNEL);
		visitCommunity();
		expect(history()).toEqual({back: [FRIENDS], route: CHANNEL, forward: []});
	});

	test('a history saved with the address of a community in it can be left, too', () => {
		push(COMMUNITY);
		push(CHANNEL);
		expect(history().back).toEqual([FRIENDS, COMMUNITY]);
		model.goBack();
		expect(history()).toEqual({back: [FRIENDS], route: CHANNEL, forward: []});
		model.goBack();
		expect(history()).toEqual({back: [], route: FRIENDS, forward: [CHANNEL]});
	});

	test('a pinned tab stays where it is, and the new tab gets the channel', () => {
		const pinned = model.activeTab;
		if (pinned === null) throw new Error('no tab');
		model.togglePin(pinned.id);
		visitCommunity();
		expect(pinned.route).toBe(FRIENDS);
		expect(model.activeTab?.id).not.toBe(pinned.id);
		// Upstream gives the new tab the pinned one's history.
		expect(history()).toEqual({back: [FRIENDS], route: CHANNEL, forward: []});
	});

	test('without the keys of history entries everything stays as upstream has it', () => {
		push(OTHER_CHANNEL);
		browser.entry = {id: 'x'};
		hear(COMMUNITY);
		hear(CHANNEL);
		expect(history().back).toEqual([FRIENDS, OTHER_CHANNEL, COMMUNITY]);
	});
});
