// SPDX-License-Identifier: AGPL-3.0-or-later
// @vitest-environment happy-dom

import {TabStripModel} from '@app/features/desktop_tabs/model/TabStripModel';
import type React from 'react';
import {afterEach, beforeEach, describe, expect, test, vi} from 'vitest';

const keyboard = vi.hoisted(() => ({keyboardModeEnabled: false}));
const modal = vi.hoisted(() => ({open: false}));

vi.mock('@app/features/ui/state/KeyboardMode', () => ({default: keyboard}));
vi.mock('@app/features/ui/state/Modal', () => ({default: {hasModalOpen: () => modal.open}}));

const {ComponentBus} = await import('@app/features/platform/utils/ComponentBus');
const {followTabsWithFocus, keepFocusInPage} = await import('@app/features/desktop_tabs/state/ForkTabFocus');

const [A, B] = ['/channels/1/10', '/channels/1/11'];
const PLACE_WITHOUT_CHAT = '/channels/@me';

let model: TabStripModel;
let stop: () => void;
let stopListening: () => void;
const asked: Array<string | undefined> = [];

function idOf(route: string): string {
	return model.tabs.find((tab) => tab.route === route)?.id ?? '';
}

function focused(html: string): HTMLElement {
	document.body.innerHTML = html;
	const element = document.querySelector<HTMLElement>('[data-focus]');
	if (element === null) throw new Error('nothing to focus');
	element.focus();
	expect(document.activeElement).toBe(element);
	return element;
}

// Which channels' message boxes were asked to take the keyboard once the page has settled.
function goTo(route: string): Array<string | undefined> {
	asked.length = 0;
	model.activate(idOf(route));
	vi.runAllTimers();
	return [...new Set(asked)];
}

beforeEach(() => {
	vi.useFakeTimers();
	keyboard.keyboardModeEnabled = false;
	modal.open = false;
	model = new TabStripModel({
		maxTabs: 9,
		navigate: () => undefined,
		isConversation: () => true,
		locationTabsActive: () => true,
	});
	for (const route of [A, B, PLACE_WITHOUT_CHAT]) model.openNewTab(route, {background: true, atEnd: true});
	model.adopt(idOf(A));
	stop = followTabsWithFocus(model);
	stopListening = ComponentBus.subscribe('FOCUS_TEXTAREA', (payload?: unknown) => {
		asked.push((payload as {channelId?: string} | undefined)?.channelId);
	});
});

afterEach(() => {
	stop();
	stopListening();
	document.body.innerHTML = '';
	vi.useRealTimers();
});

describe('the keyboard when another tab comes to the front', () => {
	test('goes to its message box when the old one is gone', () => {
		document.body.innerHTML = '';
		expect(goTo(B)).toEqual(['11']);
	});

	test('leaves the channel list someone clicked in', () => {
		const list = focused('<div tabindex="-1" data-focus></div>');
		expect(goTo(B)).toEqual(['11']);
		expect(document.activeElement).not.toBe(list);
	});

	test('stays where someone put it with the keyboard', () => {
		const list = focused('<div tabindex="-1" data-focus></div>');
		keyboard.keyboardModeEnabled = true;
		expect(goTo(B)).toEqual([]);
		expect(document.activeElement).toBe(list);
	});

	test('stays in a dialog', () => {
		const field = focused('<input data-focus>');
		modal.open = true;
		expect(goTo(B)).toEqual([]);
		expect(document.activeElement).toBe(field);
	});

	test('stays on the bar with the tab that comes to the front, and leaves any other tab', () => {
		const tab = focused(`<div role="tab" tabindex="0" data-focus data-strip-item="${idOf(B)}"></div>`);
		expect(goTo(B)).toEqual([]);
		expect(document.activeElement).toBe(tab);
		expect(goTo(A)).toEqual(['10']);
		expect(document.activeElement).not.toBe(tab);
	});

	test('a place without a message box takes nothing', () => {
		expect(goTo(PLACE_WITHOUT_CHAT)).toEqual([]);
	});
});

test.each([
	['left', 0, true],
	['middle', 1, true],
	['right', 2, false],
])('a press on the bar with the %s button keeps the focus in the page: %s', (_name, button, kept) => {
	const event = {button, preventDefault: vi.fn()};
	keepFocusInPage(event as unknown as React.MouseEvent);
	expect(event.preventDefault).toHaveBeenCalledTimes(kept ? 1 : 0);
});
