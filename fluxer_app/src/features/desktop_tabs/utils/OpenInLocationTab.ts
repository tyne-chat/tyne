// SPDX-License-Identifier: AGPL-3.0-or-later

import {openRouteInLocationTab} from '@app/features/desktop_tabs/state/DesktopTabsCommands';
import {isLocationTabsActive} from '@app/features/desktop_tabs/state/DesktopTabsMode';
import type React from 'react';

// Fork imports.

import {
	newWindowLinkProps,
	openRouteInNewWindowOnShiftClick,
	preventMiddleScroll,
	preventShiftSelection,
} from '@app/features/platform/utils/ForkAppWindows';

interface PointerIntent {
	readonly button: number;
	readonly metaKey: boolean;
	readonly ctrlKey: boolean;
}

function wantsLocationTab(event: PointerIntent): boolean {
	return event.button === 1 || (event.button === 0 && (event.metaKey || event.ctrlKey));
}

export function openInLocationTabFromEvent(
	event: React.MouseEvent | MouseEvent,
	route: string | null | undefined,
): boolean {
	// Fork: the clicks of Chrome and Firefox. Shift opens a window, and with a click that opens a tab
	// it brings the tab to the front.
	if (openRouteInNewWindowOnShiftClick(event, route)) return true;
	if (route == null || !isLocationTabsActive() || !wantsLocationTab(event)) return false;
	event.preventDefault();
	event.stopPropagation();
	openRouteInLocationTab(route, {background: !event.shiftKey});
	return true;
}

export function openInLocationTab(route: string): void {
	if (!isLocationTabsActive()) return;
	openRouteInLocationTab(route, {background: true});
}

interface LocationTabLinkProps {
	readonly onClickCapture?: (event: React.MouseEvent) => void;
	readonly onAuxClickCapture?: (event: React.MouseEvent) => void;
	readonly onMouseDownCapture?: (event: React.MouseEvent) => void;
}

export function locationTabLinkProps(route: string | null | undefined): LocationTabLinkProps {
	// Fork: Shift+click opens a window with tabs off, too.
	if (route != null && !isLocationTabsActive()) return newWindowLinkProps(route);
	if (route == null || !isLocationTabsActive()) return {};
	const open = (event: React.MouseEvent) => {
		openInLocationTabFromEvent(event, route);
	};
	return {
		onClickCapture: open,
		onAuxClickCapture: open,
		onMouseDownCapture: (event) => {
			if (event.button === 1) event.preventDefault();
			preventShiftSelection(event);
		},
	};
}

// Fork: for onMouseDown beside an onAuxClick that calls openInLocationTabFromEvent. locationTabLinkProps
// does the same by itself.
export function keepMiddleClickForTab(event: React.MouseEvent): void {
	if (isLocationTabsActive()) preventMiddleScroll(event);
}
