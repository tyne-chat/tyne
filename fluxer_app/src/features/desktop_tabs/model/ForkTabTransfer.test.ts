// SPDX-License-Identifier: AGPL-3.0-or-later

import {closeMovedTabs, receiveTabs, tabsToMove} from '@app/features/desktop_tabs/model/ForkTabTransfer';
import {
	groupStripItemId,
	readStoredTabSet,
	type StoredTabSet,
	TabStripModel,
} from '@app/features/desktop_tabs/model/TabStripModel';
import {beforeEach, describe, expect, test} from 'vitest';

interface Strip {
	readonly model: TabStripModel;
	readonly visited: Array<string>;
}

function strip(routes: ReadonlyArray<string>, active = routes[0]): Strip {
	const visited: Array<string> = [];
	const model = new TabStripModel({
		maxTabs: 9,
		navigate: (route) => visited.push(route),
		isConversation: () => true,
		locationTabsActive: () => true,
	});
	for (const route of routes) model.openNewTab(route, {background: true, atEnd: true});
	model.adopt(idOf(model, active));
	return {model, visited};
}

function idOf(model: TabStripModel, route: string): string {
	return model.tabs.find((tab) => tab.route === route)?.id ?? '';
}

function routes(model: TabStripModel): Array<string> {
	return model.tabs.map((tab) => tab.route);
}

// As it arrives in the other window: through JSON and upstream's reader of stored tabs.
function sent(set: StoredTabSet): StoredTabSet {
	return readStoredTabSet(JSON.parse(JSON.stringify(set)), 9, () => null);
}

function move(from: Strip, stripItemId: string, to: Strip): void {
	const moved = tabsToMove(from.model, stripItemId);
	if (moved === null) throw new Error('nothing to move');
	receiveTabs(to.model, sent(moved.set));
	closeMovedTabs(from.model, moved.set);
}

const A = '/channels/1/10';
const B = '/channels/1/11';
const C = '/channels/1/12';
const D = '/channels/1/13';
const OTHER = '/channels/2/20';

describe('moving tabs between windows', () => {
	let from: Strip;
	let to: Strip;

	beforeEach(() => {
		from = strip([A, B, C, D], B);
		to = strip([OTHER]);
	});

	test('the tab in front goes to the end of the other strip and to the front there, and its neighbour takes over here', () => {
		move(from, idOf(from.model, B), to);
		expect(routes(from.model)).toEqual([A, C, D]);
		expect(from.model.activeTab?.route).toBe(C);
		expect(from.visited).toEqual([C]);
		expect(routes(to.model)).toEqual([OTHER, B]);
		expect(to.model.activeTab?.route).toBe(B);
		expect(to.visited).toEqual([B]);
	});

	test('a tab in the background leaves the place in front alone', () => {
		move(from, idOf(from.model, D), to);
		expect(from.model.activeTab?.route).toBe(B);
		expect(from.visited).toEqual([]);
	});

	test('the tab keeps its history and its pin, and leaves its group and split view', () => {
		const tab = from.model.tabs[1];
		from.model.createGroup(tab.id);
		from.model.addToGroup(idOf(from.model, C), tab.groupId ?? '');
		from.model.togglePin(tab.id);
		tab.back = [A];
		tab.forward = [D];
		from.model.openSplit(tab.id, idOf(from.model, C));
		move(from, tab.id, to);
		expect(to.model.activeTab).toMatchObject({route: B, back: [A], forward: [D], pinned: true, groupId: null});
		expect(to.model.groups).toEqual([]);
		expect(from.model.split).toBeNull();
		expect(from.model.groups).toHaveLength(1);
	});

	test('a group moves whole, opening one place on each side', () => {
		const groupId = from.model.createGroup(idOf(from.model, B)) ?? '';
		from.model.editGroup(groupId, {name: 'Work', color: 'teal'});
		from.model.addToGroup(idOf(from.model, C), groupId);
		move(from, groupStripItemId(groupId), to);
		expect(routes(from.model)).toEqual([A, D]);
		expect(from.visited).toEqual([D]);
		expect(from.model.groups).toEqual([]);
		expect(routes(to.model)).toEqual([OTHER, B, C]);
		expect(to.visited).toEqual([B]);
		expect(to.model.groups).toEqual([{id: groupId, name: 'Work', color: 'teal', collapsed: false}]);
		expect(to.model.groupTabs(groupId)).toHaveLength(2);
	});

	test('with nothing after it, the tab before takes over', () => {
		from.model.adopt(idOf(from.model, D));
		move(from, idOf(from.model, D), to);
		expect(from.model.activeTab?.route).toBe(C);
	});

	test('a tab both windows have, after a crash half-way, does not clash', () => {
		const moved = tabsToMove(from.model, idOf(from.model, B));
		receiveTabs(to.model, sent(moved?.set as StoredTabSet));
		receiveTabs(to.model, sent(moved?.set as StoredTabSet));
		expect(new Set(to.model.tabs.map((tab) => tab.id)).size).toBe(3);
	});

	test('says when it is all a window has, and nothing for an unknown item', () => {
		expect(tabsToMove(to.model, idOf(to.model, OTHER))).toMatchObject({isWholeWindow: true, route: OTHER});
		expect(tabsToMove(from.model, idOf(from.model, A))?.isWholeWindow).toBe(false);
		expect(tabsToMove(from.model, 'gone')).toBeNull();
		expect(tabsToMove(from.model, groupStripItemId('gone'))).toBeNull();
	});
});
