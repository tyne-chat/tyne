// SPDX-License-Identifier: AGPL-3.0-or-later

// Fork: place tabs in every app window (tyne-chat/tyne#1311). Upstream has one window and keeps its
// tabs in the app's storage, which all windows share: a second window would show the first one's tabs
// and write over them. So only the main window keeps its tabs there. An extra window reports its tabs
// to the main process, which stores them with the window (fluxer_desktop's ForkWindowTabs.ts) and also
// carries a tab from one window to another.

import {closeMovedTabs, receiveTabs, tabsToMove} from '@app/features/desktop_tabs/model/ForkTabTransfer';
import {readStoredTabSet, type StoredTabSet, type TabStripModel} from '@app/features/desktop_tabs/model/TabStripModel';
import {isLocationTabsActive} from '@app/features/desktop_tabs/state/DesktopTabsMode';
import AppStorage, {
	flushAppStorageWrites,
	getAppStorageScope,
	subscribeAppStorageScope,
} from '@app/features/platform/state/PersistentStorage';
import {Logger} from '@app/features/platform/utils/AppLogger';
import {canOpenRouteInNewWindow} from '@app/features/platform/utils/ForkAppWindows';
import {isForkExtraAppWindow} from '@app/features/platform/utils/ForkExtraAppWindow';
import {flushPendingPersistWrites, makePersistent} from '@app/features/platform/utils/MobXPersistence';
import {getElectronAPI} from '@app/features/ui/utils/NativeUtils';
import {DESKTOP_TABS_MAX_LOCATION_TABS, isDesktopTabsNewTabTarget} from '@fluxer/desktop_ipc/src/DesktopTabsContract';
import type {ForkWindowTabSet} from '@fluxer/desktop_ipc/src/ForkAppWindowContract';
import {compareStructural, reaction, runInAction} from 'mobx';

const logger = new Logger('ForkWindowTabs');

const NO_TABS: StoredTabSet = {tabs: [], groups: [], split: null, activeId: null};

function packTabs(set: StoredTabSet): ForkWindowTabSet {
	const {tabs, groups, split, activeId} = set;
	return {
		account: getAppStorageScope(),
		count: tabs.length,
		state: JSON.stringify({tabs, groups, split, activeId}),
	};
}

function parseRecord(json: string | null): Record<string, unknown> | null {
	if (json === null) return null;
	try {
		const value: unknown = JSON.parse(json);
		return typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : null;
	} catch {
		return null;
	}
}

function unpackTabs(packed: ForkWindowTabSet): StoredTabSet {
	return readStoredTabSet(parseRecord(packed.state), DESKTOP_TABS_MAX_LOCATION_TABS, () => null);
}

async function startTabs(): Promise<ForkWindowTabSet | null> {
	try {
		return (await getElectronAPI()?.appWindows?.startTabs()) ?? null;
	} catch (error) {
		logger.warn('Failed to ask for the tabs of this window', error);
		return null;
	}
}

// What a new tab opens is a setting, so it is the same in every window. Upstream stores it with the
// main window's tabs: every window takes a change made elsewhere from there, and an extra window
// writes its own change there without touching the rest.
function shareNewTabTarget(model: TabStripModel, storageKey: string): void {
	const adopt = () => {
		const target = parseRecord(AppStorage.getItem(storageKey))?.newTabTarget;
		if (isDesktopTabsNewTabTarget(target) && target !== model.newTabTarget) model.setNewTabTarget(target);
	};
	AppStorage.subscribe(adopt, {key: storageKey, source: 'external'});
	if (!isForkExtraAppWindow()) return;
	adopt();
	reaction(
		() => model.newTabTarget,
		(newTabTarget) => {
			const stored = parseRecord(AppStorage.getItem(storageKey)) ?? {};
			if (stored.newTabTarget === newTabTarget) return;
			AppStorage.setItem(storageKey, JSON.stringify({...stored, newTabTarget}));
		},
	);
}

// Takes makePersistent's place for the tab strip (LocationTabs.ts).
export async function makeWindowTabsPersistent(
	model: TabStripModel,
	storageKey: string,
	properties: Array<keyof TabStripModel>,
	options: {readonly onRehydrated: () => void},
): Promise<void> {
	const isExtraWindow = isForkExtraAppWindow();
	const start = await startTabs();
	if (!isExtraWindow) await makePersistent(model, storageKey, properties, options);
	if (start !== null && start.account === getAppStorageScope()) {
		const stored = unpackTabs(start);
		if (stored.tabs.length > 0) model.load(stored);
	}
	shareNewTabTarget(model, storageKey);
	if (isExtraWindow) {
		// Another account's places mean nothing here. The main window's tabs are stored per account.
		subscribeAppStorageScope(() => {
			model.load(NO_TABS);
			options.onRehydrated();
		});
	}
	reaction(
		() => ({
			count: isLocationTabsActive() ? model.tabs.length : 0,
			tabs: isExtraWindow && model.tabs.length > 0 ? packTabs(model) : null,
		}),
		({count, tabs}) => getElectronAPI()?.appWindows?.reportTabs(count, tabs),
		{fireImmediately: true, equals: compareStructural},
	);
	getElectronAPI()?.appWindows?.onReceiveTabs((packed) => {
		runInAction(() => receiveTabs(model, unpackTabs(packed)));
	});
}

// Whether a tab, or a group of tabs, can leave this window. The main window keeps its last tab. An
// extra window's last tab can only join another window, which a drag may do and the menu cannot.
export function canLeaveWindow(model: TabStripModel, stripItemId: string, byPointer: boolean): boolean {
	if (getElectronAPI()?.appWindows == null || !canOpenRouteInNewWindow()) return false;
	const move = tabsToMove(model, stripItemId);
	return move !== null && (!move.isWholeWindow || (byPointer && isForkExtraAppWindow()));
}

// Moves a tab or a group to the window under the pointer, or to a new one. It is closed here only
// once the main process has said that another window has it.
export async function moveToAnotherWindow(
	model: TabStripModel,
	stripItemId: string,
	{byPointer}: {readonly byPointer: boolean},
): Promise<void> {
	const appWindows = getElectronAPI()?.appWindows;
	const move = tabsToMove(model, stripItemId);
	if (appWindows == null || move === null || !canLeaveWindow(model, stripItemId, byPointer)) return;
	// The other window reads drafts and the like from the storage this one is still writing to.
	flushPendingPersistWrites();
	flushAppStorageWrites().catch((error: unknown) => logger.warn('Failed to store pending changes', error));
	const outcome = await appWindows.moveTabs({
		tabs: packTabs(move.set),
		route: move.route,
		isWholeWindow: move.isWholeWindow,
		byPointer,
	});
	switch (outcome) {
		case 'new_window':
		case 'other_window':
			if (move.isWholeWindow) getElectronAPI()?.windowClose?.();
			else runInAction(() => closeMovedTabs(model, move.set));
			return;
		case 'cap_reached':
			// Upstream's own note that a tab found no room, which shows its message.
			runInAction(() => {
				model.capRefusals += 1;
			});
			return;
		case 'refused':
			logger.info('The tab stays where it is');
			return;
	}
}

// Ctrl+W on the last tab of an extra window closes the window, as in a browser. The main window keeps
// its last tab, as upstream does. On macOS the menu does the same (closeTabInForkExtraWindow).
export function closeExtraWindowWithLastTab(model: TabStripModel): boolean {
	if (!isForkExtraAppWindow() || model.tabs.length > 1) return false;
	getElectronAPI()?.windowClose?.();
	return true;
}
