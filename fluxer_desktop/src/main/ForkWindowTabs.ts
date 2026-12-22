// SPDX-License-Identifier: AGPL-3.0-or-later

// Fork: place tabs in every app window (tyne-chat/tyne#1311). The main window keeps its tabs in the
// app's storage, as upstream does. An extra window hands them to the main process, which gives them
// back when the window's document loads again, writes them into the saved layout, and passes them on
// when a tab is moved to another window. Nothing here needs Electron, so it can be unit tested.

import {DESKTOP_TABS_MAX_LOCATION_TABS} from '@fluxer/desktop_ipc/src/DesktopTabsContract';
import type {ForkTabMoveRequest, ForkWindowTabSet} from '@fluxer/desktop_ipc/src/ForkAppWindowContract';

const ACCOUNT_LENGTH_MAX = 512;
// Nine tabs with twenty routes of history each way, all of the longest route, stay below this.
const STATE_LENGTH_MAX = 256 * 1024;
// How far down from a window's top edge a tab may be dropped to join its tabs. The title bar is 32
// high at 100% zoom; the rest is for zoom and an imprecise hand.
const TAB_DROP_HEIGHT = 56;

interface Point {
	readonly x: number;
	readonly y: number;
}

interface Rectangle extends Point {
	readonly width: number;
	readonly height: number;
}

function readCount(value: unknown): number | null {
	return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= DESKTOP_TABS_MAX_LOCATION_TABS
		? value
		: null;
}

export function readForkWindowTabSet(value: unknown): ForkWindowTabSet | null {
	if (value == null || typeof value !== 'object') return null;
	const {account, count: rawCount, state} = value as Record<string, unknown>;
	const count = readCount(rawCount);
	if (typeof account !== 'string' || account.length > ACCOUNT_LENGTH_MAX) return null;
	if (typeof state !== 'string' || state.length > STATE_LENGTH_MAX) return null;
	if (count === null || count === 0) return null;
	return {account, count, state};
}

export function readForkTabMove(value: unknown): ForkTabMoveRequest | null {
	if (value == null || typeof value !== 'object') return null;
	const record = value as Record<string, unknown>;
	const tabs = readForkWindowTabSet(record.tabs);
	if (tabs === null || typeof record.route !== 'string') return null;
	return {
		tabs,
		route: record.route,
		isWholeWindow: record.isWholeWindow === true,
		byPointer: record.byPointer === true,
	};
}

// The window whose tab strip is under the pointer, or null. `windows` runs from the front of the
// stack to the back, so a window covered by another is not a target.
export function forkTabDropTarget<T>(
	windows: ReadonlyArray<{readonly window: T; readonly bounds: Rectangle}>,
	pointer: Point,
): T | null {
	for (const {window, bounds} of windows) {
		const inside =
			pointer.x >= bounds.x &&
			pointer.x < bounds.x + bounds.width &&
			pointer.y >= bounds.y &&
			pointer.y < bounds.y + bounds.height;
		if (inside) return pointer.y < bounds.y + TAB_DROP_HEIGHT ? window : null;
	}
	return null;
}

export class ForkWindowTabs {
	// What a window starts with, and from then on what an extra window last had.
	private readonly tabs = new Map<number, ForkWindowTabSet>();
	// How many tabs each window shows. Only windows whose document can take a tab are listed.
	private readonly counts = new Map<number, number>();
	private readonly closable = new Set<number>();

	give(windowId: number, tabs: ForkWindowTabSet): void {
		this.tabs.set(windowId, tabs);
	}

	start(windowId: number, isExtraWindow: boolean): ForkWindowTabSet | null {
		const tabs = this.tabs.get(windowId) ?? null;
		// The main window stores them itself from here on; given again, they would undo its changes.
		if (!isExtraWindow) this.tabs.delete(windowId);
		return tabs;
	}

	report(windowId: number, isExtraWindow: boolean, count: unknown, value: unknown): void {
		const shown = readCount(count);
		if (shown === null || shown === 0) this.counts.delete(windowId);
		else this.counts.set(windowId, shown);
		const tabs = isExtraWindow ? readForkWindowTabSet(value) : null;
		if (tabs !== null) this.tabs.set(windowId, tabs);
	}

	tabsOf(windowId: number): ForkWindowTabSet | null {
		return this.tabs.get(windowId) ?? null;
	}

	// 0 for a window without tabs, or whose document has not reported any yet.
	countOf(windowId: number): number {
		return this.counts.get(windowId) ?? 0;
	}

	hasRoomFor(windowId: number, count: number): boolean {
		return this.countOf(windowId) + count <= DESKTOP_TABS_MAX_LOCATION_TABS;
	}

	noteTabClosable(windowId: number, closable: boolean): void {
		if (closable) this.closable.add(windowId);
		else this.closable.delete(windowId);
	}

	isTabClosable(windowId: number): boolean {
		return this.closable.has(windowId);
	}

	// The window loads another document, which has not told us anything yet.
	forgetDocument(windowId: number): void {
		this.counts.delete(windowId);
		this.closable.delete(windowId);
	}

	releaseWindow(windowId: number): void {
		this.forgetDocument(windowId);
		this.tabs.delete(windowId);
	}
}
