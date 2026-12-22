// SPDX-License-Identifier: AGPL-3.0-or-later

// Fork: taking tabs out of one window's strip and putting them into another's (tyne-chat/tyne#1311).
// Works on upstream's TabStripModel through what it already offers.

import {
	groupIdOfStripItem,
	type StoredTabSet,
	type TabStripModel,
} from '@app/features/desktop_tabs/model/TabStripModel';
import {toJS} from 'mobx';

export interface TabsToMove {
	readonly set: StoredTabSet;
	// The place of the tab that is in front among those moved.
	readonly route: string;
	readonly isWholeWindow: boolean;
}

// A copy of a tab, or of a group with its tabs. A tab moved on its own leaves its group and its split
// view behind; a pinned one stays pinned.
export function tabsToMove(model: TabStripModel, stripItemId: string): TabsToMove | null {
	const groupId = groupIdOfStripItem(stripItemId);
	const group = groupId === null ? undefined : model.group(groupId);
	const tabs = (groupId === null ? model.tabs.filter((tab) => tab.id === stripItemId) : model.groupTabs(groupId)).map(
		(tab) => ({...toJS(tab), groupId}),
	);
	if (tabs.length === 0) return null;
	const active = tabs.find((tab) => tab.id === model.focusedTabId) ?? tabs[0];
	return {
		set: {tabs, groups: group === undefined ? [] : [toJS(group)], split: null, activeId: active.id},
		route: active.route,
		isWholeWindow: tabs.length === model.tabs.length,
	};
}

// Closes tabs another window now has. One of the tabs that stay comes to the front first, so closing
// several does not open each neighbour on the way.
export function closeMovedTabs(model: TabStripModel, moved: StoredTabSet): void {
	const ids = new Set(moved.tabs.map((tab) => tab.id));
	const index = model.tabs.findIndex((tab) => tab.id === model.activeId);
	if (index !== -1 && ids.has(model.tabs[index].id)) {
		const next =
			model.tabs.slice(index).find((tab) => !ids.has(tab.id)) ??
			model.tabs
				.slice(0, index)
				.reverse()
				.find((tab) => !ids.has(tab.id));
		if (next !== undefined) model.activate(next.id);
	}
	for (const id of ids) model.close(id, {evenIfPinned: true});
}

// Adds tabs from another window at the end and shows the one that was in front.
export function receiveTabs(model: TabStripModel, received: StoredTabSet): void {
	if (received.tabs.length === 0) return;
	const taken = new Set(model.tabs.map((tab) => tab.id));
	const tabs = received.tabs.map((tab) => (taken.has(tab.id) ? {...tab, id: crypto.randomUUID()} : tab));
	const active =
		tabs[
			Math.max(
				0,
				received.tabs.findIndex((tab) => tab.id === received.activeId),
			)
		];
	model.groups.push(...received.groups.filter((group) => model.group(group.id) === undefined));
	model.tabs.push(...tabs);
	model.normalizeLayout();
	model.selectTab(active.id);
}
