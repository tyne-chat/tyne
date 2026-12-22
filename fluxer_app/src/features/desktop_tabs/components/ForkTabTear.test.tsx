// SPDX-License-Identifier: AGPL-3.0-or-later
// @vitest-environment happy-dom

import type {TabStripDragRules} from '@app/features/desktop_tabs/components/useTabStripMotion';
import {act, useRef} from 'react';
import {createRoot, type Root} from 'react-dom/client';
import {afterEach, beforeEach, describe, expect, test, vi} from 'vitest';

(globalThis as {IS_REACT_ACT_ENVIRONMENT?: boolean}).IS_REACT_ACT_ENVIRONMENT = true;

const world = vi.hoisted(() => ({
	canLeave: true,
	isWholeWindow: false,
	move: vi.fn(async (_model: unknown, _id: string, _options: {byPointer: boolean}) => undefined),
}));

vi.mock('@app/features/desktop_tabs/state/LocationTabs', () => ({default: {}}));
vi.mock('@app/features/desktop_tabs/model/ForkTabTransfer', () => ({
	tabsToMove: () => ({isWholeWindow: world.isWholeWindow}),
}));
vi.mock('@app/features/desktop_tabs/state/ForkWindowTabs', () => ({
	canLeaveWindow: () => world.canLeave,
	moveToAnotherWindow: world.move,
}));
vi.mock('@app/features/ui/utils/AppZoomUtils', () => ({appZoomPx: (px: number) => px}));

const {FORK_TAB_TEAR_RULES, isOffStrip} = await import('@app/features/desktop_tabs/components/ForkTabTear');
const {forkHearPointerOffStrip} = await import('@app/features/desktop_tabs/components/ForkStripPointer');
const {useTabStripMotion} = await import('@app/features/desktop_tabs/components/useTabStripMotion');

const VIEWPORT = {width: 1000, height: 700};
const STRIP_BOTTOM = 40;
const TAB_WIDTH = 100;

const place = vi.fn();
const split = vi.fn();
const showSplitDrop = vi.fn();

const RULES: TabStripDragRules = {
	...FORK_TAB_TEAR_RULES,
	slotsFor: () => ({
		slots: [
			{index: 0, groupId: null},
			{index: 1, groupId: null},
		],
		current: 0,
	}),
	blockOf: (id) => [id],
	colorOf: () => undefined,
	place,
	canSplit: () => true,
	split,
	showSplitDrop,
};

function Strip() {
	const ref = useRef<HTMLDivElement | null>(null);
	const motion = forkHearPointerOffStrip(ref, useTabStripMotion(ref, 'a b', RULES));
	return (
		<>
			<div ref={ref} role="tablist" {...motion} data-flx="desktop-tabs.fork-tab-tear-test.strip">
				{['a', 'b'].map((id) => (
					<div
						key={id}
						data-strip-item={id}
						data-strip-draggable=""
						role="tab"
						tabIndex={0}
						data-flx="desktop-tabs.fork-tab-tear-test.tab"
					>
						{id}
					</div>
				))}
			</div>
			<div data-split-drop-root="" data-flx="desktop-tabs.fork-tab-tear-test.page" />
		</>
	);
}

let root: Root;
let host: HTMLElement;

function tab(id: string): HTMLElement {
	const element = host.querySelector<HTMLElement>(`[data-strip-item="${id}"]`);
	if (element === null) throw new Error(`no tab ${id}`);
	return element;
}

type PointerEventType = 'pointerdown' | 'pointermove' | 'pointerup' | 'pointercancel';

function pointer(type: PointerEventType, x: number, y: number, target: Element = tab('a')): void {
	act(() => {
		target.dispatchEvent(new PointerEvent(type, {bubbles: true, pointerId: 1, button: 0, clientX: x, clientY: y}));
	});
}

// The clear pane that keeps the page from lighting up under the pointer.
const pane = () => document.querySelector<HTMLElement>('[data-flx="desktop-tabs.fork-tab-tear.page-pane"]');
const ghost = () => document.querySelector<HTMLElement>('[data-flx="desktop-tabs.fork-tab-tear.ghost"]');

beforeEach(() => {
	world.canLeave = true;
	world.isWholeWindow = false;
	vi.clearAllMocks();
	vi.stubGlobal(
		'ResizeObserver',
		class {
			observe() {}
			disconnect() {}
		},
	);
	vi.spyOn(document.documentElement, 'clientWidth', 'get').mockReturnValue(VIEWPORT.width);
	vi.spyOn(document.documentElement, 'clientHeight', 'get').mockReturnValue(VIEWPORT.height);
	host = document.createElement('div');
	document.body.append(host);
	root = createRoot(host);
	act(() => root.render(<Strip data-flx="desktop-tabs.fork-tab-tear-test.strip-host" />));
	const strip = host.querySelector<HTMLElement>('[role="tablist"]');
	if (strip === null) throw new Error('no strip');
	strip.getBoundingClientRect = () => new DOMRect(0, 0, VIEWPORT.width, STRIP_BOTTOM);
	const page = host.querySelector<HTMLElement>('[data-split-drop-root]');
	if (page === null) throw new Error('no page');
	page.getBoundingClientRect = () => new DOMRect(0, STRIP_BOTTOM, VIEWPORT.width, VIEWPORT.height - STRIP_BOTTOM);
	strip.setPointerCapture = () => undefined;
	strip.releasePointerCapture = () => undefined;
	strip.hasPointerCapture = () => false;
	['a', 'b'].forEach((id, index) => {
		Object.defineProperty(tab(id), 'offsetLeft', {value: index * TAB_WIDTH});
		Object.defineProperty(tab(id), 'offsetWidth', {value: TAB_WIDTH});
	});
});

afterEach(() => {
	act(() => root.unmount());
	host.remove();
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
});

describe('dragging a tab off the strip', () => {
	test('let go of over the page, it goes to another window and is not reordered', () => {
		pointer('pointerdown', 50, 20);
		pointer('pointermove', 500, 200);
		expect(ghost()?.textContent).toBe('a');
		expect(tab('a').dataset.offStrip).toBe('');
		pointer('pointerup', 500, 200);
		expect(world.move).toHaveBeenCalledTimes(1);
		expect(world.move.mock.calls[0].slice(1)).toEqual(['a', {byPointer: true}]);
		expect(place).not.toHaveBeenCalled();
		expect(ghost()).toBeNull();
		expect(tab('a').dataset.offStrip).toBeUndefined();
	});

	test('brought back to the strip, it is reordered as before', () => {
		pointer('pointerdown', 50, 20);
		pointer('pointermove', 500, 200);
		pointer('pointermove', 160, 20);
		expect(ghost()).toBeNull();
		pointer('pointerup', 160, 20);
		expect(world.move).not.toHaveBeenCalled();
		expect(place).toHaveBeenCalledTimes(1);
	});

	test.each(['Escape', 'pointercancel'])('%s puts it back', (how) => {
		pointer('pointerdown', 50, 20);
		pointer('pointermove', 500, 200);
		if (how === 'Escape') act(() => void window.dispatchEvent(new KeyboardEvent('keydown', {key: 'Escape'})));
		else pointer('pointercancel', 500, 200);
		pointer('pointerup', 500, 200);
		expect(ghost()).toBeNull();
		expect(world.move).not.toHaveBeenCalled();
		expect(place).not.toHaveBeenCalled();
	});

	// Until the drag has begun, the browser gives a move to whatever is under the pointer.
	test('pulled off so quickly that the strip hears neither a move nor the release, it still goes', () => {
		pointer('pointerdown', 50, 20);
		pointer('pointermove', 500, 200, document.body);
		expect(ghost()?.textContent).toBe('a');
		pointer('pointerup', 500, 200, document.body);
		expect(world.move).toHaveBeenCalledTimes(1);
		pointer('pointermove', 160, 20);
		expect(ghost()).toBeNull();
		expect(tab('a').dataset.dragging).toBeUndefined();
	});

	test("over the page's sides it still opens in split view", () => {
		pointer('pointerdown', 50, 20);
		pointer('pointermove', 500, 200);
		pointer('pointermove', 950, 200);
		expect(ghost()).toBeNull();
		expect(showSplitDrop).toHaveBeenLastCalledWith('right');
		pointer('pointerup', 950, 200);
		expect(split).toHaveBeenCalledWith('a', 'right');
		expect(world.move).not.toHaveBeenCalled();
	});

	// MessageHoverTracking.ts goes by what is under the pointer, whoever has hold of it.
	test.each(['drop', 'Escape', 'pointercancel'])('the page is covered below the strip until %s', (how) => {
		expect(pane()).toBeNull();
		pointer('pointerdown', 50, 20);
		pointer('pointermove', 90, 20);
		expect(pane()?.style.top).toBe(`${STRIP_BOTTOM}px`);
		pointer('pointermove', 500, 200);
		expect(document.querySelectorAll('[data-flx="desktop-tabs.fork-tab-tear.page-pane"]')).toHaveLength(1);
		if (how === 'Escape') act(() => void window.dispatchEvent(new KeyboardEvent('keydown', {key: 'Escape'})));
		else pointer(how === 'drop' ? 'pointerup' : 'pointercancel', 500, 200);
		expect(pane()).toBeNull();
	});

	test('a press that does not drag covers nothing', () => {
		pointer('pointerdown', 50, 20);
		expect(pane()).toBeNull();
		pointer('pointerup', 50, 20);
		expect(pane()).toBeNull();
	});

	test('a tab that cannot leave the window stays on the strip', () => {
		world.canLeave = false;
		pointer('pointerdown', 50, 20);
		pointer('pointermove', 500, 200);
		expect(ghost()).toBeNull();
		pointer('pointerup', 500, 200);
		expect(world.move).not.toHaveBeenCalled();
	});
});

describe('isOffStrip', () => {
	const ask = (x: number, y: number, over: Partial<Parameters<typeof isOffStrip>[0]> = {}) =>
		isOffStrip({
			pointer: {clientX: x, clientY: y},
			viewport: VIEWPORT,
			stripBottom: STRIP_BOTTOM,
			leaveBelow: 40,
			leaveWindow: 16,
			isWholeWindow: false,
			isOverSplitDrop: () => false,
			...over,
		});

	test('a tab leaves well below the strip, or outside the window on any side', () => {
		expect(ask(500, 79)).toBe(false);
		expect(ask(500, 80)).toBe(true);
		expect(ask(500, -10)).toBe(false);
		expect(ask(500, -17)).toBe(true);
		expect(ask(-17, 20)).toBe(true);
		expect(ask(1017, 20)).toBe(true);
		expect(ask(500, 717)).toBe(true);
	});

	test("the page's sides stay upstream's split view", () => {
		expect(ask(980, 300, {isOverSplitDrop: () => true})).toBe(false);
		expect(ask(1020, 300, {isOverSplitDrop: () => true})).toBe(true);
	});

	test('the only tab of a window can only leave it for another', () => {
		expect(ask(500, 300, {isWholeWindow: true})).toBe(false);
		expect(ask(500, 720, {isWholeWindow: true})).toBe(true);
	});
});
