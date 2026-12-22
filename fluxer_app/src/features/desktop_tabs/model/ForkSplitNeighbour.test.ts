// SPDX-License-Identifier: AGPL-3.0-or-later

import {TabStripModel} from '@app/features/desktop_tabs/model/TabStripModel';
import {beforeEach, describe, expect, test} from 'vitest';

const [A, B, C] = ['/channels/1/10', '/channels/1/11', '/channels/1/12'];
const PLACE_WITHOUT_CHAT = '/discover';

function strip(routes: ReadonlyArray<string>, front: string): TabStripModel {
	const model = new TabStripModel({
		maxTabs: 9,
		navigate: () => undefined,
		isConversation: (tab) => tab.route !== PLACE_WITHOUT_CHAT,
		locationTabsActive: () => true,
	});
	for (const route of routes) model.openNewTab(route, {background: true, atEnd: true});
	model.adopt(idOf(model, front));
	return model;
}

function idOf(model: TabStripModel, route: string): string {
	return model.tabs.find((tab) => tab.route === route)?.id ?? '';
}

// The two halves, left and right, and which one has the keyboard.
function halves(model: TabStripModel) {
	const routeOf = (id: string | undefined) => model.tabs.find((tab) => tab.id === id)?.route;
	return [routeOf(model.shownSplit?.leftId), routeOf(model.shownSplit?.rightId), model.splitFocus];
}

describe('dropping the tab in front on a side of the page', () => {
	let model: TabStripModel;

	beforeEach(() => {
		model = strip([A, B, C], B);
	});

	test.each([
		['left', [B, C, 'left']],
		['right', [C, B, 'right']],
	] as const)('on the %s it opens beside the next tab and keeps the keyboard', (side, expected) => {
		expect(model.canDropToSplit(idOf(model, B), side)).toBe(true);
		model.dropToSplit(idOf(model, B), side);
		expect(halves(model)).toEqual(expected);
	});

	test('the last tab opens beside the one before it', () => {
		model = strip([A, B, C], C);
		model.dropToSplit(idOf(model, C), 'left');
		expect(halves(model)).toEqual([C, B, 'left']);
	});

	test('a neighbour that cannot be shown in split view is passed over', () => {
		model = strip([A, B, PLACE_WITHOUT_CHAT], B);
		model.dropToSplit(idOf(model, B), 'left');
		expect(halves(model)).toEqual([B, A, 'left']);
	});

	test('the only tab cannot be split', () => {
		model = strip([A], A);
		expect(model.canDropToSplit(idOf(model, A), 'left')).toBe(false);
		model.dropToSplit(idOf(model, A), 'left');
		expect(model.shownSplit).toBeNull();
	});

	test('in split view, the tab in front can only change sides', () => {
		model.openSplit(idOf(model, B), idOf(model, C));
		expect(model.canDropToSplit(idOf(model, B), 'left')).toBe(false);
		model.dropToSplit(idOf(model, B), 'right');
		expect(halves(model)).toEqual([C, B, 'right']);
	});

	test('another tab still opens beside the one in front, as before', () => {
		model.dropToSplit(idOf(model, A), 'right');
		expect(halves(model).slice(0, 2)).toEqual([B, A]);
	});
});
