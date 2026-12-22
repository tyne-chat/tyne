// SPDX-License-Identifier: AGPL-3.0-or-later

// Fork: split view for the tab in front (tyne-chat/tyne#1311). Upstream offers split view only on the
// other tabs, to put them beside the one in front. But the tab in front is the one people take hold of:
// it opens beside its neighbour, the one upstream's own shortcut picks.

import type {LocationSplit, SplitSide, TabStripModel} from '@app/features/desktop_tabs/model/TabStripModel';

export function forkSplitWithNeighbour(
	model: Pick<TabStripModel, 'activeId' | 'tabs' | 'shownSplit' | 'canPair'>,
	side: SplitSide,
): Pick<LocationSplit, 'leftId' | 'rightId'> | null {
	const {activeId, tabs, shownSplit} = model;
	if (activeId === null) return null;
	const index = tabs.findIndex((tab) => tab.id === activeId);
	let neighbours = [...tabs.slice(index + 1), ...tabs.slice(0, index).reverse()].map((tab) => tab.id);
	// With split view on, the tab in front is its left half: it can only change sides.
	if (shownSplit !== null) neighbours = side === 'right' ? [shownSplit.rightId] : [];
	for (const id of neighbours) {
		const pair = side === 'right' ? {leftId: id, rightId: activeId} : {leftId: activeId, rightId: id};
		if (model.canPair(pair.leftId, pair.rightId)) return pair;
	}
	return null;
}
