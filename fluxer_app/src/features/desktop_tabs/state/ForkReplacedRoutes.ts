// SPDX-License-Identifier: AGPL-3.0-or-later

// Fork: an address that the app replaces is no step in a tab's history, as in a browser's (tyne-chat/tyne#1496).
// The first visit to a community goes to /channels/<community>, which the app replaces with the channel to show.
// Upstream's tabs kept both: going back led to the community's address, and that to the same channel again.

import type {TabStripModel} from '@app/features/desktop_tabs/model/TabStripModel';
import {getBrowserNavigation} from '@app/features/platform/components/router/BrowserNavigation';
import {runInAction} from 'mobx';

// A history entry keeps its key when its address is replaced; a new entry has a new one.
function readEntryKey(): string | null {
	const entry = getBrowserNavigation()?.currentEntry;
	const key: unknown = entry ? Reflect.get(entry, 'key') : null;
	return typeof key === 'string' && key !== '' ? key : null;
}

function withoutLastStepTo(route: string, steps: Array<string>): Array<string> {
	return steps.at(-1) === route ? steps.slice(0, -1) : steps;
}

export function withoutReplacedRoutes(model: TabStripModel, onRouteChanged: (path: string) => void) {
	let entryKey = readEntryKey();
	return (path: string): void => {
		const keyBefore = entryKey;
		entryKey = readEntryKey();
		const tab = model.activeTab;
		if (tab === null || entryKey === null || entryKey !== keyBefore) {
			onRouteChanged(path);
			return;
		}
		const {route} = tab;
		const back = tab.back.slice();
		const forward = tab.forward.slice();
		onRouteChanged(path);
		// Another tab may have taken the place over, and a step of the tab's own history has changed the route already.
		if (model.activeTab !== tab || tab.route === route) return;
		runInAction(() => {
			tab.back = withoutLastStepTo(tab.route, back);
			tab.forward = withoutLastStepTo(tab.route, forward);
		});
	};
}
