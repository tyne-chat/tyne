// SPDX-License-Identifier: AGPL-3.0-or-later

// Fork: what a middle click on a community, channel or conversation does. With desktop tabs on it
// opens a background tab, as upstream's own middle click on a channel does; otherwise it opens
// another window (a new tab on the web).

import {openRouteInLocationTab} from '@app/features/desktop_tabs/state/DesktopTabsCommands';
import {isDesktopTabsActive} from '@app/features/desktop_tabs/state/DesktopTabsMode';
import {openRouteInNewWindow} from '@app/features/platform/utils/ForkAppWindows';
import type React from 'react';

// For onAuxClick.
export function openRouteOnMiddleClick(event: React.MouseEvent, route: string): void {
	if (event.button !== 1) return;
	event.preventDefault();
	event.stopPropagation();
	if (isDesktopTabsActive()) {
		openRouteInLocationTab(route, {background: true});
		return;
	}
	openRouteInNewWindow(route);
}
