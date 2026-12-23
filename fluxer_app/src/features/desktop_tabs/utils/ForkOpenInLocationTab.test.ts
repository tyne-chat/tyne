// SPDX-License-Identifier: AGPL-3.0-or-later

import type React from 'react';
import {afterEach, beforeEach, describe, expect, test, vi} from 'vitest';

const state = vi.hoisted(() => ({placeTabs: true, open: vi.fn(async () => true), openTab: vi.fn()}));

vi.mock('@app/features/desktop_tabs/state/DesktopTabsMode', () => ({
	isDesktopTabsView: () => false,
	isLocationTabsActive: () => state.placeTabs,
}));
vi.mock('@app/features/desktop_tabs/state/DesktopTabsCommands', () => ({openRouteInLocationTab: state.openTab}));
vi.mock('@app/features/ui/utils/NativeUtils', () => ({
	getElectronAPI: () => ({appWindows: {open: state.open}}),
}));

const {keepMiddleClickForTab, locationTabLinkProps, openInLocationTabFromEvent} = await import(
	'@app/features/desktop_tabs/utils/OpenInLocationTab'
);

const ROUTE = '/channels/1/2';
const LEFT = 0;
const MIDDLE = 1;

function click(button: number, keys: Partial<Record<'shiftKey' | 'ctrlKey' | 'metaKey', boolean>> = {}) {
	return {
		button,
		shiftKey: false,
		ctrlKey: false,
		metaKey: false,
		altKey: false,
		...keys,
		preventDefault: vi.fn(),
		stopPropagation: vi.fn(),
	} as unknown as React.MouseEvent;
}

beforeEach(() => {
	vi.stubGlobal('Element', class {});
	state.placeTabs = true;
	state.open.mockClear();
	state.openTab.mockClear();
});

afterEach(() => {
	vi.unstubAllGlobals();
});

describe('clicks on a place, as in Chrome and Firefox', () => {
	test.each([
		['middle click', click(MIDDLE), true],
		['Ctrl+click', click(LEFT, {ctrlKey: true}), true],
		['Cmd+click', click(LEFT, {metaKey: true}), true],
		['Shift+middle click', click(MIDDLE, {shiftKey: true}), false],
		['Ctrl+Shift+click', click(LEFT, {ctrlKey: true, shiftKey: true}), false],
		['Cmd+Shift+click', click(LEFT, {metaKey: true, shiftKey: true}), false],
	])('%s opens a tab', (_name, event, background) => {
		expect(openInLocationTabFromEvent(event, ROUTE)).toBe(true);
		expect(state.openTab).toHaveBeenCalledWith(ROUTE, {background});
		expect(state.open).not.toHaveBeenCalled();
	});

	test('Shift+click opens a window', () => {
		expect(openInLocationTabFromEvent(click(LEFT, {shiftKey: true}), ROUTE)).toBe(true);
		expect(state.open).toHaveBeenCalledWith(ROUTE);
		expect(state.openTab).not.toHaveBeenCalled();
	});

	test('a plain click goes on to select the place', () => {
		const event = click(LEFT);
		expect(openInLocationTabFromEvent(event, ROUTE)).toBe(false);
		expect(event.preventDefault).not.toHaveBeenCalled();
	});

	test.each([true, false])('an item takes Shift+click before its own click handler (tabs on: %s)', (placeTabs) => {
		state.placeTabs = placeTabs;
		const props = locationTabLinkProps(ROUTE);
		const event = click(LEFT, {shiftKey: true});
		props.onMouseDownCapture?.(event);
		expect(event.preventDefault).toHaveBeenCalledTimes(1);
		props.onClickCapture?.(event);
		expect(event.stopPropagation).toHaveBeenCalled();
		expect(state.open).toHaveBeenCalledWith(ROUTE);
	});

	test.each([true, false])(
		'a middle press is kept from scrolling only when it opens a tab (tabs on: %s)',
		(placeTabs) => {
			state.placeTabs = placeTabs;
			const byProps = click(MIDDLE);
			locationTabLinkProps(ROUTE).onMouseDownCapture?.(byProps);
			const byHand = click(MIDDLE);
			keepMiddleClickForTab(byHand);
			for (const event of [byProps, byHand]) {
				expect(event.preventDefault).toHaveBeenCalledTimes(placeTabs ? 1 : 0);
			}
		},
	);

	test('with tabs off, nothing but Shift+click is taken', () => {
		state.placeTabs = false;
		const props = locationTabLinkProps(ROUTE);
		for (const event of [click(LEFT), click(LEFT, {ctrlKey: true}), click(MIDDLE)]) {
			props.onMouseDownCapture?.(event);
			props.onClickCapture?.(event);
			expect(event.preventDefault).not.toHaveBeenCalled();
		}
		expect(props.onAuxClickCapture).toBeUndefined();
		expect(state.openTab).not.toHaveBeenCalled();
	});
});
