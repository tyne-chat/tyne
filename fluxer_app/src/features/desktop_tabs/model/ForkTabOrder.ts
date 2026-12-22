// SPDX-License-Identifier: AGPL-3.0-or-later

// Fork: where a tab opened in the background goes (tyne-chat/tyne#1311). Upstream puts each one right
// after the current tab, so several opened in a row end up last to first. As in Chrome, a tab goes
// after those already opened from the same tab, and from them in turn, as long as they still stand
// next to it.

import type {TabStripModel} from '@app/features/desktop_tabs/model/TabStripModel';

// Which tab each tab was opened from. Only for this session, as in Chrome.
const openedFrom = new Map<string, string>();

// Called with the new tab already where upstream puts it, right after the current one.
export function forkPlaceAfterTabsOpenedBefore(
	model: Pick<TabStripModel, 'tabs' | 'pairedSplit'>,
	sourceId: string | undefined,
	tabId: string,
	background: boolean,
): void {
	if (sourceId === undefined) return;
	openedFrom.set(tabId, sourceId);
	if (!background) return;
	const {tabs, pairedSplit} = model;
	const index = tabs.findIndex((tab) => tab.id === tabId);
	const family = new Set([sourceId]);
	let last = index;
	for (let next = index + 1; next < tabs.length; next++) {
		const {id} = tabs[next];
		if (family.has(openedFrom.get(id) ?? '')) {
			family.add(id);
			last = next;
		} else if (id !== pairedSplit?.rightId) {
			// The other half of split view always stands between the current tab and the rest.
			break;
		}
	}
	if (last !== index) tabs.splice(last, 0, ...tabs.splice(index, 1));
}
