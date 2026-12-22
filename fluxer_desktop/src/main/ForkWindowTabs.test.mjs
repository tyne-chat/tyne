// SPDX-License-Identifier: AGPL-3.0-or-later

import assert from 'node:assert/strict';
import {describe, test} from 'node:test';
import {installElectronStub} from './ForkLocalAppTestSupport.test.mjs';

installElectronStub();

const {ForkWindowTabs, forkTabDropTarget, readForkTabMove, readForkWindowTabSet} = await import('./ForkWindowTabs.ts');

const TABS = {account: 'instance:1', count: 2, state: '{}'};

describe('tabs handed over by a window', () => {
	test('are taken as they are, and nothing else is', () => {
		assert.deepEqual(readForkWindowTabSet({...TABS, extra: true}), TABS);
		for (const change of [
			{account: 1},
			{account: 'x'.repeat(513)},
			{count: 0},
			{count: 10},
			{count: 1.5},
			{count: '2'},
			{state: {}},
			{state: 'x'.repeat(256 * 1024 + 1)},
		]) {
			assert.equal(readForkWindowTabSet({...TABS, ...change}), null, JSON.stringify(change).slice(0, 40));
		}
		for (const value of [null, undefined, 'tabs', []]) assert.equal(readForkWindowTabSet(value), null);
	});

	test('nine tabs with the longest history of the longest routes fit', () => {
		const route = `/${'r'.repeat(511)}`;
		const tab = {
			id: crypto.randomUUID(),
			accountRef: null,
			route,
			back: Array(20).fill(route),
			forward: Array(20).fill(route),
			pinned: false,
			groupId: crypto.randomUUID(),
		};
		const state = JSON.stringify({tabs: Array(9).fill(tab), groups: [], split: null, activeId: tab.id});
		assert.notEqual(readForkWindowTabSet({account: 'instance:1', count: 9, state}), null);
	});

	test('a move needs tabs and a route, and its flags are off unless set', () => {
		assert.deepEqual(readForkTabMove({tabs: TABS, route: '/channels/1/2'}), {
			tabs: TABS,
			route: '/channels/1/2',
			isWholeWindow: false,
			byPointer: false,
		});
		assert.equal(readForkTabMove({tabs: TABS}), null);
		assert.equal(readForkTabMove({route: '/channels/1/2'}), null);
		assert.equal(readForkTabMove(null), null);
	});
});

describe('the window a tab is dropped on', () => {
	const front = {window: 'front', bounds: {x: 100, y: 100, width: 400, height: 300}};
	const back = {window: 'back', bounds: {x: 300, y: 80, width: 600, height: 500}};

	test('is the one whose title bar is under the pointer', () => {
		assert.equal(forkTabDropTarget([front, back], {x: 120, y: 110}), 'front');
		assert.equal(forkTabDropTarget([front, back], {x: 700, y: 81}), 'back');
	});

	test('is none over the rest of a window, over a covered title bar, or beside every window', () => {
		assert.equal(forkTabDropTarget([front, back], {x: 120, y: 300}), null);
		assert.equal(forkTabDropTarget([{...front, bounds: {...front.bounds, y: 0}}, back], {x: 350, y: 90}), null);
		assert.equal(forkTabDropTarget([front, back], {x: 50, y: 110}), null);
		assert.equal(forkTabDropTarget([], {x: 0, y: 0}), null);
	});
});

describe("the main process's note of each window's tabs", () => {
	test('a closed window is forgotten, and a reloading one takes no tab until it reports again', () => {
		const tabs = new ForkWindowTabs();
		tabs.report(7, true, 2, TABS);
		tabs.noteTabClosable(7, true);
		tabs.forgetDocument(7);
		assert.equal(tabs.countOf(7), 0);
		assert.equal(tabs.isTabClosable(7), false);
		assert.deepEqual(tabs.tabsOf(7), TABS);
		tabs.releaseWindow(7);
		assert.equal(tabs.tabsOf(7), null);
	});

	test('with tabs off the window keeps the ones it had, for when they are turned on again', () => {
		const tabs = new ForkWindowTabs();
		tabs.report(7, true, 2, TABS);
		tabs.report(7, true, 0, null);
		assert.equal(tabs.countOf(7), 0);
		assert.deepEqual(tabs.start(7, true), TABS);
	});

	test('the main window reports how many tabs it has, not which', () => {
		const tabs = new ForkWindowTabs();
		tabs.report(1, false, 4, TABS);
		assert.equal(tabs.countOf(1), 4);
		assert.equal(tabs.tabsOf(1), null);
		assert.equal(tabs.hasRoomFor(1, 5), true);
		assert.equal(tabs.hasRoomFor(1, 6), false);
	});
});
