// SPDX-License-Identifier: AGPL-3.0-or-later
// @vitest-environment happy-dom

// Escape goes to the dialog on top even after a dialog underneath re-renders (tyne-chat/tyne#1259).
// A modal re-registers its Escape layer through an effect cleanup (remove) and setup (add); before
// the fork's fix, that moved the dialog underneath to the top of the Escape order.

import LayerManager from '@app/features/ui/state/LayerManager';
import {afterEach, beforeAll, describe, expect, it, vi} from 'vitest';

const used = new Set<string>();

function add(key: string, onClose: () => void = () => {}): void {
	used.add(key);
	LayerManager.addLayer('modal', key, onClose, document);
}

/** What a modal's layer effect does when its close handler changes: cleanup, then setup. */
function reRender(key: string, onClose: () => void = () => {}): void {
	LayerManager.removeLayer('modal', key);
	add(key, onClose);
}

function pressEscape(): void {
	document.body.dispatchEvent(new KeyboardEvent('keydown', {key: 'Escape', bubbles: true, cancelable: true}));
}

const nextTask = () => new Promise<void>((resolve) => queueMicrotask(resolve));

beforeAll(() => {
	LayerManager.init();
});

afterEach(async () => {
	for (const key of used) LayerManager.removeLayer('modal', key);
	used.clear();
	await nextTask();
});

describe('LayerManager Escape order (fork)', () => {
	it('keeps Escape with the editor when the settings window underneath re-renders', () => {
		const closeSettings = vi.fn();
		const closeEditor = vi.fn();
		add('settings', vi.fn());
		add('editor', closeEditor);
		reRender('settings', closeSettings);
		expect(LayerManager.isTopLayer('modal', 'editor')).toBe(true);
		pressEscape();
		expect(closeEditor).toHaveBeenCalledTimes(1);
		expect(closeSettings).not.toHaveBeenCalled();
	});

	it('uses the handler of the latest render', () => {
		const first = vi.fn();
		const latest = vi.fn();
		add('settings', first);
		reRender('settings', latest);
		pressEscape();
		expect(latest).toHaveBeenCalledTimes(1);
		expect(first).not.toHaveBeenCalled();
	});

	it('keeps the order when both dialogs re-render in one commit', () => {
		add('settings');
		add('editor');
		LayerManager.removeLayer('modal', 'settings');
		LayerManager.removeLayer('modal', 'editor');
		add('settings');
		add('editor');
		expect(LayerManager.isTopLayer('modal', 'editor')).toBe(true);
	});

	it('puts a layer back before its next neighbour when the one before it went away', () => {
		add('first');
		add('middle');
		add('last');
		LayerManager.removeLayer('modal', 'middle');
		LayerManager.removeLayer('modal', 'first');
		add('middle');
		expect(LayerManager.isTopLayer('modal', 'last')).toBe(true);
	});

	it('puts a dialog opened again in a later task on top, as before', async () => {
		add('settings');
		add('editor');
		LayerManager.removeLayer('modal', 'settings');
		await nextTask();
		add('settings');
		expect(LayerManager.isTopLayer('modal', 'settings')).toBe(true);
	});

	it('moves a layer added twice without removal to the top, as upstream does', () => {
		add('settings');
		add('editor');
		add('settings');
		expect(LayerManager.isTopLayer('modal', 'settings')).toBe(true);
	});
});
