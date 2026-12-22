// SPDX-License-Identifier: AGPL-3.0-or-later

// Fork: dragging a tab off the strip, into a window of its own or onto another window's strip
// (tyne-chat/tyne#1311). useTabStripMotion.ts asks here first while a tab is dragged; as long as the
// tab is on the strip, upstream's reordering and split view go on as they are.

import styles from '@app/features/desktop_tabs/components/ForkTabTear.module.css';
import {tabsToMove} from '@app/features/desktop_tabs/model/ForkTabTransfer';
import {canLeaveWindow, moveToAnotherWindow} from '@app/features/desktop_tabs/state/ForkWindowTabs';
import LocationTabs from '@app/features/desktop_tabs/state/LocationTabs';
import {Logger} from '@app/features/platform/utils/AppLogger';
import {appZoomPx} from '@app/features/ui/utils/AppZoomUtils';

const logger = new Logger('ForkTabTear');

// Far enough that a tab moved along the strip by an unsteady hand stays on it.
const LEAVE_BELOW_PX = 40;
const LEAVE_WINDOW_PX = 16;
const GHOST_EDGE_PX = 8;

interface DraggedTab {
	readonly id: string;
	readonly element: HTMLElement;
}

interface PointerPlace {
	readonly clientX: number;
	readonly clientY: number;
}

export interface ForkTabTearRules {
	// Whether the dragged tab is off the strip, showing it under the pointer if so.
	follow(dragged: DraggedTab, pointer: PointerPlace, tablist: HTMLElement, isOverSplitDrop: () => boolean): boolean;
	isOff(): boolean;
	drop(id: string): void;
}

interface OffStripQuestion {
	readonly pointer: PointerPlace;
	readonly viewport: {readonly width: number; readonly height: number};
	readonly stripBottom: number;
	readonly leaveBelow: number;
	readonly leaveWindow: number;
	readonly isWholeWindow: boolean;
	readonly isOverSplitDrop: () => boolean;
}

export function isOffStrip(question: OffStripQuestion): boolean {
	const {pointer, viewport, leaveWindow} = question;
	if (
		pointer.clientX < -leaveWindow ||
		pointer.clientX > viewport.width + leaveWindow ||
		pointer.clientY < -leaveWindow ||
		pointer.clientY > viewport.height + leaveWindow
	) {
		return true;
	}
	// The only tab of a window has nowhere to go inside it.
	if (question.isWholeWindow || pointer.clientY < question.stripBottom + question.leaveBelow) return false;
	return !question.isOverSplitDrop();
}

// The dragged tab under the pointer: a copy of it, as the strip clips its own tabs.
let ghost: {readonly source: HTMLElement; readonly element: HTMLElement} | null = null;

function clamp(value: number, max: number): number {
	return Math.max(GHOST_EDGE_PX, Math.min(max - GHOST_EDGE_PX, value));
}

function showGhost(source: HTMLElement, pointer: PointerPlace): void {
	const page = source.ownerDocument;
	if (ghost?.source !== source) {
		hideGhost();
		const element = page.createElement('div');
		element.className = styles.ghost;
		element.inert = true;
		element.setAttribute('aria-hidden', 'true');
		element.dataset.flx = 'desktop-tabs.fork-tab-tear.ghost';
		element.style.width = `${source.offsetWidth}px`;
		const copy = source.cloneNode(true) as HTMLElement;
		copy.style.transform = '';
		element.append(copy);
		page.body.append(element);
		source.dataset.offStrip = '';
		ghost = {source, element};
	}
	const {offsetWidth: width, offsetHeight: height} = ghost.element;
	const {clientWidth, clientHeight} = page.documentElement;
	// Off the window the pointer cannot be followed, so the copy waits at the nearest edge.
	const left = clamp(pointer.clientX - width / 2, clientWidth - width);
	const top = clamp(pointer.clientY - height / 2, clientHeight - height);
	ghost.element.style.transform = `translate(${Math.round(left)}px, ${Math.round(top)}px)`;
}

function hideGhost(): void {
	if (ghost === null) return;
	delete ghost.source.dataset.offStrip;
	ghost.element.remove();
	ghost = null;
}

// A clear pane over the page while a tab is dragged. The strip has hold of the pointer, but the message
// list goes by the pointer's place (MessageHoverTracking.ts) and lit up every message on the way.
let pagePane: HTMLElement | null = null;

function coverPage(id: string): void {
	uncoverPage();
	const strip = document.querySelector(`[data-strip-item="${CSS.escape(id)}"]`)?.closest('[role="tablist"]');
	pagePane = document.createElement('div');
	pagePane.className = styles.pagePane;
	pagePane.setAttribute('aria-hidden', 'true');
	pagePane.dataset.flx = 'desktop-tabs.fork-tab-tear.page-pane';
	pagePane.style.top = `${strip?.getBoundingClientRect().bottom ?? 0}px`;
	document.body.append(pagePane);
}

function uncoverPage(): void {
	pagePane?.remove();
	pagePane = null;
}

const tearOut: ForkTabTearRules = {
	follow: (dragged, pointer, tablist, isOverSplitDrop) => {
		const page = tablist.ownerDocument;
		const off =
			canLeaveWindow(LocationTabs, dragged.id, true) &&
			isOffStrip({
				pointer,
				viewport: {width: page.documentElement.clientWidth, height: page.documentElement.clientHeight},
				stripBottom: tablist.getBoundingClientRect().bottom,
				leaveBelow: appZoomPx(LEAVE_BELOW_PX, page),
				leaveWindow: appZoomPx(LEAVE_WINDOW_PX, page),
				isWholeWindow: tabsToMove(LocationTabs, dragged.id)?.isWholeWindow === true,
				isOverSplitDrop,
			});
		if (off) showGhost(dragged.element, pointer);
		else hideGhost();
		return off;
	},
	isOff: () => ghost !== null,
	drop: (id) => {
		moveToAnotherWindow(LocationTabs, id, {byPointer: true}).catch((error: unknown) =>
			logger.error('Failed to move a tab to another window', error),
		);
	},
};

// Spread into the strip's drag rules (LocationTabStrip.tsx).
export const FORK_TAB_TEAR_RULES = {
	tearOut,
	dragging: (id: string | null): void => {
		if (id !== null) {
			coverPage(id);
			return;
		}
		uncoverPage();
		hideGhost();
	},
};
