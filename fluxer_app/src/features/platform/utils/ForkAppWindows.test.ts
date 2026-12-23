// SPDX-License-Identifier: AGPL-3.0-or-later

import type {ForkAppWindowAPI} from '@fluxer/desktop_ipc/src/ForkAppWindowContract';
import type React from 'react';
import {afterEach, beforeEach, describe, expect, test, vi} from 'vitest';

const state = vi.hoisted(() => ({
	appWindows: null as ForkAppWindowAPI | null,
	accountTabs: false,
	placeTabs: false,
}));

vi.mock('@app/features/ui/utils/NativeUtils', () => ({
	getElectronAPI: () => (state.appWindows == null ? null : {appWindows: state.appWindows}),
}));

vi.mock('@app/features/desktop_tabs/state/DesktopTabsMode', () => ({
	isDesktopTabsView: () => state.accountTabs,
	isLocationTabsActive: () => state.placeTabs,
}));

const {
	canOpenRouteInNewWindow,
	claimNotificationAcrossWindows,
	newWindowLinkProps,
	openRouteInNewWindow,
	openRouteInNewWindowOnMiddleClick,
	openRouteInNewWindowOnShiftClick,
	preventMiddleScroll,
} = await import('@app/features/platform/utils/ForkAppWindows');

function desktopAPI(overrides: Partial<ForkAppWindowAPI> = {}): ForkAppWindowAPI {
	return {
		open: vi.fn(async () => true),
		claimNotification: vi.fn(async () => true),
		reportViewedChannel: vi.fn(),
		reportAccount: vi.fn(),
		isExtraWindow: false,
		startTabs: vi.fn(async () => null),
		reportTabs: vi.fn(),
		moveTabs: vi.fn(async () => 'refused' as const),
		onReceiveTabs: vi.fn(() => () => undefined),
		...overrides,
	};
}

function mouseEvent(button: number): React.MouseEvent {
	return {button, preventDefault: vi.fn(), stopPropagation: vi.fn()} as unknown as React.MouseEvent;
}

function shiftClick(overrides: Partial<React.MouseEvent> = {}): React.MouseEvent {
	return {...mouseEvent(0), shiftKey: true, ctrlKey: false, metaKey: false, altKey: false, ...overrides};
}

describe('opening a route in another window', () => {
	const windowOpen = vi.fn();

	beforeEach(() => {
		windowOpen.mockClear();
		vi.stubGlobal('window', {open: windowOpen});
	});

	afterEach(() => {
		state.appWindows = null;
		vi.unstubAllGlobals();
	});

	test('the desktop app opens another app window', () => {
		state.appWindows = desktopAPI();
		openRouteInNewWindow('/channels/1/2');
		expect(state.appWindows.open).toHaveBeenCalledWith('/channels/1/2');
		expect(windowOpen).not.toHaveBeenCalled();
	});

	test('the web app opens a new tab', () => {
		openRouteInNewWindow('/channels/1/2');
		expect(windowOpen).toHaveBeenCalledWith('/channels/1/2', '_blank');
	});

	test('a desktop window that cannot be opened does not throw', async () => {
		state.appWindows = desktopAPI({open: vi.fn(async () => Promise.reject(new Error('main process is gone')))});
		expect(() => openRouteInNewWindow('/channels/1/2')).not.toThrow();
		await Promise.resolve();
	});

	test('only a middle click opens the route, and it does not also select the item', () => {
		state.appWindows = desktopAPI();
		const left = mouseEvent(0);
		openRouteInNewWindowOnMiddleClick(left, '/channels/1/2');
		expect(state.appWindows.open).not.toHaveBeenCalled();
		expect(left.preventDefault).not.toHaveBeenCalled();
		const middle = mouseEvent(1);
		openRouteInNewWindowOnMiddleClick(middle, '/channels/1/2');
		expect(state.appWindows.open).toHaveBeenCalledWith('/channels/1/2');
		expect(middle.preventDefault).toHaveBeenCalled();
		expect(middle.stopPropagation).toHaveBeenCalled();
	});
});

test('a press of the middle button does not start to scroll; the other buttons press as always', () => {
	const events = [0, 1, 2].map((button) => mouseEvent(button));
	for (const event of events) preventMiddleScroll(event);
	expect(events.map((event) => vi.mocked(event.preventDefault).mock.calls.length)).toEqual([0, 1, 0]);
	expect(events[1].stopPropagation).not.toHaveBeenCalled();
});

describe('offering another window', () => {
	afterEach(() => {
		state.appWindows = null;
		state.accountTabs = false;
		state.placeTabs = false;
	});

	test('it is offered without tabs', () => {
		expect(canOpenRouteInNewWindow()).toBe(true);
	});

	test.each([
		['accountTabs', false],
		['placeTabs', true],
	] as const)('with %s on it is offered: %s, and a middle click is left to the tabs', (kind, offered) => {
		state.appWindows = desktopAPI();
		state[kind] = true;
		expect(canOpenRouteInNewWindow()).toBe(offered);
		const middle = mouseEvent(1);
		openRouteInNewWindowOnMiddleClick(middle, '/channels/1/2');
		expect(state.appWindows.open).not.toHaveBeenCalled();
		expect(middle.preventDefault).not.toHaveBeenCalled();
		expect(middle.stopPropagation).not.toHaveBeenCalled();
	});
});

describe('Shift+click', () => {
	beforeEach(() => {
		vi.stubGlobal('Element', FakeElement);
		state.appWindows = desktopAPI();
	});

	afterEach(() => {
		vi.unstubAllGlobals();
		state.appWindows = null;
		state.accountTabs = false;
		state.placeTabs = false;
	});

	// As much of an element as deciding about a click takes.
	class FakeElement {
		constructor(
			readonly isControl: boolean,
			readonly parent: FakeElement | null = null,
		) {}
		closest(): FakeElement | null {
			return this.isControl ? this : (this.parent?.closest() ?? null);
		}
		contains(other: FakeElement | null): boolean {
			for (let node = other; node !== null; node = node.parent) if (node === this) return true;
			return false;
		}
	}

	function clickOn(target: FakeElement, currentTarget: FakeElement): React.MouseEvent {
		return shiftClick({target, currentTarget} as unknown as Partial<React.MouseEvent>);
	}

	test.each([false, true])(
		'opens another window and does not also select the item (place tabs on: %s)',
		(placeTabs) => {
			state.placeTabs = placeTabs;
			const event = shiftClick();
			expect(openRouteInNewWindowOnShiftClick(event, '/channels/1/2')).toBe(true);
			expect(state.appWindows?.open).toHaveBeenCalledWith('/channels/1/2');
			expect(event.preventDefault).toHaveBeenCalled();
			expect(event.stopPropagation).toHaveBeenCalled();
		},
	);

	test.each([
		['a plain click', {shiftKey: false}],
		['with Ctrl, which opens a tab in front', {ctrlKey: true}],
		['with Cmd, which opens a tab in front', {metaKey: true}],
		['the middle button, which opens a tab in front', {button: 1}],
	])('is not %s', (_name, change) => {
		const event = shiftClick(change);
		expect(openRouteInNewWindowOnShiftClick(event, '/channels/1/2')).toBe(false);
		expect(state.appWindows?.open).not.toHaveBeenCalled();
		expect(event.preventDefault).not.toHaveBeenCalled();
	});

	test('keeps opening threads and forum posts in full view', () => {
		expect(openRouteInNewWindowOnShiftClick(shiftClick(), '/channels/1/2/threads/3')).toBe(false);
	});

	test('does nothing of its own in a browser, with account tabs on, or without a place to open', () => {
		expect(openRouteInNewWindowOnShiftClick(shiftClick(), null)).toBe(false);
		state.accountTabs = true;
		expect(openRouteInNewWindowOnShiftClick(shiftClick(), '/channels/1/2')).toBe(false);
		expect(newWindowLinkProps('/channels/1/2')).toEqual({});
		state.accountTabs = false;
		state.appWindows = null;
		expect(openRouteInNewWindowOnShiftClick(shiftClick(), '/channels/1/2')).toBe(false);
		expect(newWindowLinkProps('/channels/1/2')).toEqual({});
	});

	test('leaves a control inside the item alone, where Shift skips a confirmation', () => {
		const item = new FakeElement(true);
		const label = new FakeElement(false, item);
		const closeButton = new FakeElement(true, item);
		const closeIcon = new FakeElement(false, closeButton);
		expect(openRouteInNewWindowOnShiftClick(clickOn(closeIcon, item), '/channels/@me/2')).toBe(false);
		expect(openRouteInNewWindowOnShiftClick(clickOn(label, item), '/channels/@me/2')).toBe(true);
	});

	test('an item inside a larger control still opens its place', () => {
		const card = new FakeElement(true);
		const link = new FakeElement(false, card);
		expect(openRouteInNewWindowOnShiftClick(clickOn(link, link), '/channels/1/2')).toBe(true);
	});
});

describe('claiming a notification across windows', () => {
	afterEach(() => {
		state.appWindows = null;
	});

	test('with a single window, as on the web, the window always announces', async () => {
		expect(await claimNotificationAcrossWindows('message-1', 'channel-1')).toBe(true);
	});

	test('on desktop the main process decides', async () => {
		state.appWindows = desktopAPI({claimNotification: vi.fn(async () => false)});
		expect(await claimNotificationAcrossWindows('message-1', 'channel-1')).toBe(false);
		expect(state.appWindows.claimNotification).toHaveBeenCalledWith('message-1', 'channel-1');
	});

	test('an event without a channel is sent with none', async () => {
		state.appWindows = desktopAPI();
		await claimNotificationAcrossWindows('relationship_1_42');
		expect(state.appWindows.claimNotification).toHaveBeenCalledWith('relationship_1_42', null);
	});

	test('if the main process cannot answer, the notification is not lost', async () => {
		state.appWindows = desktopAPI({claimNotification: vi.fn(async () => Promise.reject(new Error('no answer')))});
		expect(await claimNotificationAcrossWindows('message-1', 'channel-1')).toBe(true);
	});
});
