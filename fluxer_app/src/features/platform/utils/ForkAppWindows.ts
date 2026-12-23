// SPDX-License-Identifier: AGPL-3.0-or-later

// Fork: the desktop app can have several app windows open at once (see the fork block at the end
// of fluxer_desktop/src/main/Window.ts). These are the calls the app makes because of that. In a
// browser, and in a desktop build without the feature, each one falls back to what a single
// window would do.

import {isDesktopTabsView, isLocationTabsActive} from '@app/features/desktop_tabs/state/DesktopTabsMode';
import {Logger} from '@app/features/platform/utils/AppLogger';
import {getElectronAPI} from '@app/features/ui/utils/NativeUtils';
import type React from 'react';

const logger = new Logger('ForkAppWindows');

// Shift+click on a thread or a forum post already means "open in full view" (openThreadFromEvent).
const THREAD_ROUTE = /\/threads\//u;
const INNER_CONTROL_SELECTOR = 'button, a, input, textarea, select, [role="button"], [role="link"], [role="menuitem"]';

// Whether to offer another window. With upstream's account tabs on, the app has one window.
export function canOpenRouteInNewWindow(): boolean {
	return !isDesktopTabsView();
}

// Opens an in-app route such as Routes.guildChannel(...) in another window (a new tab on the web).
export function openRouteInNewWindow(route: string): void {
	const appWindows = getElectronAPI()?.appWindows;
	if (appWindows == null) {
		window.open(route, '_blank');
		return;
	}
	appWindows.open(route).catch((error: unknown) => {
		logger.warn('Failed to open another app window', error);
	});
}

// For onAuxClick: a middle click opens the route in another window. With place tabs on it does nothing,
// as upstream's own handlers open the route in a background tab (OpenInLocationTab.ts).
export function openRouteInNewWindowOnMiddleClick(event: React.MouseEvent, route: string): void {
	if (event.button !== 1 || isLocationTabsActive() || !canOpenRouteInNewWindow()) return;
	event.preventDefault();
	event.stopPropagation();
	openRouteInNewWindow(route);
}

// A click on a control inside the item, such as the button that closes a DM. Shift means something
// else there (skip the confirmation).
function isOnInnerControl(event: React.MouseEvent | MouseEvent): boolean {
	const {target, currentTarget} = event;
	if (!(target instanceof Element) || !(currentTarget instanceof Element)) return false;
	const control = target.closest(INNER_CONTROL_SELECTOR);
	return control !== null && control !== currentTarget && currentTarget.contains(control);
}

// Shift+click opens the route in another window, as in a browser. Desktop only: a browser does what it
// always does. Returns whether it opened one.
export function openRouteInNewWindowOnShiftClick(
	event: React.MouseEvent | MouseEvent,
	route: string | null | undefined,
): boolean {
	if (event.button !== 0 || !event.shiftKey || event.ctrlKey || event.metaKey || event.altKey) return false;
	if (route == null || THREAD_ROUTE.test(route) || getElectronAPI()?.appWindows == null) return false;
	if (!canOpenRouteInNewWindow() || isOnInnerControl(event)) return false;
	event.preventDefault();
	event.stopPropagation();
	openRouteInNewWindow(route);
	return true;
}

// Without this, Shift+click also selects the text between the last click and this one.
export function preventShiftSelection(event: React.MouseEvent): void {
	if (event.button === 0 && event.shiftKey) event.preventDefault();
}

// For onMouseDown on an item that a middle click opens. In a list that scrolls, the middle button starts
// to scroll on Windows, and then its click never comes. A browser spares links from that, and most of
// the app's items are not links.
export function preventMiddleScroll(event: React.MouseEvent): void {
	if (event.button === 1) event.preventDefault();
}

interface NewWindowLinkProps {
	readonly onClickCapture?: (event: React.MouseEvent) => void;
	readonly onMouseDownCapture?: (event: React.MouseEvent) => void;
}

// The part of locationTabLinkProps (OpenInLocationTab.ts) that works without place tabs.
export function newWindowLinkProps(route: string): NewWindowLinkProps {
	if (getElectronAPI()?.appWindows == null || !canOpenRouteInNewWindow()) return {};
	return {
		onClickCapture: (event) => {
			openRouteInNewWindowOnShiftClick(event, route);
		},
		onMouseDownCapture: preventShiftSelection,
	};
}

// Every open window hears about the same new message. Resolves true in the one window that
// should notify and play a sound for it, and always true where there is only one window.
export async function claimNotificationAcrossWindows(key: string, channelId: string | null = null): Promise<boolean> {
	const appWindows = getElectronAPI()?.appWindows;
	if (appWindows == null) return true;
	try {
		return await appWindows.claimNotification(key, channelId);
	} catch (error) {
		logger.warn('Failed to ask the other windows about a notification', error);
		return true;
	}
}
