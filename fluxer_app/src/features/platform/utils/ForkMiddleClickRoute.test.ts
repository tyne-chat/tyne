// SPDX-License-Identifier: AGPL-3.0-or-later

import type React from 'react';
import {beforeEach, describe, expect, test, vi} from 'vitest';

const mocks = vi.hoisted(() => ({
	tabsActive: false,
	openRouteInLocationTab: vi.fn(),
	openRouteInNewWindow: vi.fn(),
}));

vi.mock('@app/features/desktop_tabs/state/DesktopTabsMode', () => ({isDesktopTabsActive: () => mocks.tabsActive}));
vi.mock('@app/features/desktop_tabs/state/DesktopTabsCommands', () => ({
	openRouteInLocationTab: mocks.openRouteInLocationTab,
}));
vi.mock('@app/features/platform/utils/ForkAppWindows', () => ({openRouteInNewWindow: mocks.openRouteInNewWindow}));

const {openRouteOnMiddleClick} = await import('@app/features/platform/utils/ForkMiddleClickRoute');

function mouseEvent(button: number): React.MouseEvent {
	return {button, preventDefault: vi.fn(), stopPropagation: vi.fn()} as unknown as React.MouseEvent;
}

describe('a middle click on a community, channel or conversation', () => {
	beforeEach(() => {
		mocks.tabsActive = false;
		vi.clearAllMocks();
	});

	test('opens another window, and does not also select the item', () => {
		const middle = mouseEvent(1);
		openRouteOnMiddleClick(middle, '/channels/1/2');
		expect(mocks.openRouteInNewWindow).toHaveBeenCalledWith('/channels/1/2');
		expect(mocks.openRouteInLocationTab).not.toHaveBeenCalled();
		expect(middle.preventDefault).toHaveBeenCalled();
		expect(middle.stopPropagation).toHaveBeenCalled();
	});

	test('opens a background tab with desktop tabs on', () => {
		mocks.tabsActive = true;
		openRouteOnMiddleClick(mouseEvent(1), '/channels/1/2');
		expect(mocks.openRouteInLocationTab).toHaveBeenCalledWith('/channels/1/2', {background: true});
		expect(mocks.openRouteInNewWindow).not.toHaveBeenCalled();
	});

	test.each([false, true])('any other button is left alone (tabs on: %s)', (tabsActive) => {
		mocks.tabsActive = tabsActive;
		const left = mouseEvent(0);
		openRouteOnMiddleClick(left, '/channels/1/2');
		expect(mocks.openRouteInNewWindow).not.toHaveBeenCalled();
		expect(mocks.openRouteInLocationTab).not.toHaveBeenCalled();
		expect(left.preventDefault).not.toHaveBeenCalled();
	});
});
