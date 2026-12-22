// SPDX-License-Identifier: AGPL-3.0-or-later

import {TabStripModel} from '@app/features/desktop_tabs/model/TabStripModel';
import {beforeEach, describe, expect, test} from 'vitest';

const HOME = '/channels/1/10';
const LAST = '/channels/1/19';
const [ONE, TWO, THREE, FOUR] = ['/channels/1/11', '/channels/1/12', '/channels/1/13', '/channels/1/14'];

let model: TabStripModel;

const open = (route: string, background = true) => model.openNewTab(route, {background});
const routes = () => model.tabs.map((tab) => tab.route);

function idOf(route: string): string {
	const tab = model.tabs.find((candidate) => candidate.route === route);
	if (tab === undefined) throw new Error(`no tab for ${route}`);
	return tab.id;
}

beforeEach(() => {
	model = new TabStripModel({
		maxTabs: 9,
		navigate: () => undefined,
		isConversation: () => true,
		locationTabsActive: () => true,
	});
	for (const route of [HOME, LAST]) model.openNewTab(route, {background: true, atEnd: true});
	model.adopt(idOf(HOME));
});

describe('where a new tab goes, as in Chrome', () => {
	test('background tabs opened in a row stand in that order, right after the current one', () => {
		for (const route of [ONE, TWO, THREE]) open(route);
		expect(routes()).toEqual([HOME, ONE, TWO, THREE, LAST]);
	});

	test('a tab opened in front goes right after the current one, before those in the background', () => {
		open(ONE);
		open(TWO, false);
		expect(routes()).toEqual([HOME, TWO, ONE, LAST]);
		expect(model.activeTab?.route).toBe(TWO);
	});

	test('tabs opened from one of them count as its own', () => {
		open(ONE);
		open(TWO);
		model.activate(idOf(ONE));
		open(THREE);
		expect(routes()).toEqual([HOME, ONE, THREE, TWO, LAST]);
		model.activate(idOf(HOME));
		open(FOUR);
		expect(routes()).toEqual([HOME, ONE, THREE, TWO, FOUR, LAST]);
	});

	test('one that was moved away no longer holds the place', () => {
		open(ONE);
		open(TWO);
		model.tabs.push(...model.tabs.splice(1, 1));
		expect(routes()).toEqual([HOME, TWO, LAST, ONE]);
		open(THREE);
		expect(routes()).toEqual([HOME, TWO, THREE, LAST, ONE]);
	});

	test('in split view, new tabs go after both halves in the order they were opened', () => {
		model.openSplit(idOf(HOME), idOf(LAST));
		for (const route of [ONE, TWO, THREE]) open(route);
		expect(routes()).toEqual([HOME, LAST, ONE, TWO, THREE]);
		expect(model.shownSplit).toMatchObject({leftId: idOf(HOME), rightId: idOf(LAST)});
	});
});
