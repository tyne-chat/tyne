// @vitest-environment happy-dom
// SPDX-License-Identifier: AGPL-3.0-or-later

// Before the page goes with unsaved settings, someone asks (tyne-chat/tyne#1271): the browser from
// `beforeunload`, or in the desktop app this page, when the main process says it wants to close.

import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

const desktopApp = vi.hoisted(() => ({api: null as null | Record<string, unknown>}));

vi.mock('@app/features/ui/utils/ElectronRuntime', () => ({
	isElectron: () => desktopApp.api != null,
	hasUnavailableElectronNativeContext: () => false,
}));
vi.mock('@app/features/ui/utils/NativeUtils', () => ({getElectronAPI: () => desktopApp.api}));
vi.mock('@app/features/ui/unsaved_changes/ForkDiscardChangesModal', () => ({
	ForkDiscardChangesModal: ({onDiscard}: {onDiscard: () => void}) => (
		<button type="button" onClick={onDiscard} data-flx="ui.unsaved-changes.fork-leave-guard-test.button.discard">
			Discard changes
		</button>
	),
}));

import {act} from 'react';
import {createRoot, type Root} from 'react-dom/client';

const TAB = 'my_profile';

async function loadGuard() {
	vi.resetModules();
	const UnsavedChangesCommands = await import('@app/features/ui/commands/UnsavedChangesCommands');
	const guard = await import('@app/features/ui/unsaved_changes/ForkLeaveGuard');
	const {forkUnloadMayBeCancelled} = await import('@app/features/ui/unsaved_changes/ForkUnsavedTab');
	const {default: ModalState} = await import('@app/features/ui/state/Modal');
	return {...guard, UnsavedChangesCommands, forkUnloadMayBeCancelled, ModalState};
}

describe('in a browser', () => {
	const added: Array<EventListener> = [];

	beforeEach(() => {
		desktopApp.api = null;
		const add = window.addEventListener.bind(window);
		vi.spyOn(window, 'addEventListener').mockImplementation((type: string, listener: unknown, options?: unknown) => {
			if (type === 'beforeunload') added.push(listener as EventListener);
			add(type, listener as EventListener, options as AddEventListenerOptions);
		});
	});

	afterEach(() => {
		for (const listener of added.splice(0)) window.removeEventListener('beforeunload', listener);
		vi.restoreAllMocks();
	});

	function leave(): boolean {
		const event = new Event('beforeunload', {cancelable: true});
		window.dispatchEvent(event);
		return !event.defaultPrevented;
	}

	it('lets the browser ask only while a settings tab has unsaved edits', async () => {
		const {startForkLeaveGuard, UnsavedChangesCommands, forkUnloadMayBeCancelled} = await loadGuard();
		startForkLeaveGuard();
		startForkLeaveGuard();
		expect(added).toHaveLength(1);
		expect(leave()).toBe(true);
		UnsavedChangesCommands.setUnsavedChanges(TAB, true);
		expect(leave()).toBe(false);
		expect(forkUnloadMayBeCancelled()).toBe(true);
		UnsavedChangesCommands.setUnsavedChanges(TAB, false);
		expect(leave()).toBe(true);
		expect(forkUnloadMayBeCancelled()).toBe(false);
	});

	it('does not ask about a selection, whose bar renames Reset', async () => {
		const {startForkLeaveGuard, UnsavedChangesCommands} = await loadGuard();
		startForkLeaveGuard();
		UnsavedChangesCommands.setUnsavedChanges('authorized_apps', true);
		UnsavedChangesCommands.setTabData('authorized_apps', {resetLabel: 'Clear selection'});
		expect(leave()).toBe(true);
	});
});

describe('in the desktop app', () => {
	let ask: (questionId: number) => void;
	const report = vi.fn();
	const shown = vi.fn();
	const answer = vi.fn();
	let root: Root;
	let container: HTMLDivElement;

	beforeEach(() => {
		for (const mock of [report, shown, answer]) mock.mockReset();
		desktopApp.api = {
			unsavedEdits: {report, shown, answer, onAsk: (listener: typeof ask) => void (ask = listener)},
		};
		container = document.createElement('div');
		root = createRoot(container);
	});

	afterEach(() => act(() => root.unmount()));

	it('reports unsaved edits as they come and go, and never refuses to unload by itself', async () => {
		const {startForkLeaveGuard, UnsavedChangesCommands, forkUnloadMayBeCancelled} = await loadGuard();
		startForkLeaveGuard();
		expect(report).not.toHaveBeenCalled();
		UnsavedChangesCommands.setUnsavedChanges(TAB, true);
		UnsavedChangesCommands.setUnsavedChanges('privacy_safety', true);
		UnsavedChangesCommands.clearUnsavedChanges(TAB);
		UnsavedChangesCommands.clearUnsavedChanges('privacy_safety');
		expect(report.mock.calls).toEqual([[true], [false]]);
		UnsavedChangesCommands.setUnsavedChanges(TAB, true);
		const event = new Event('beforeunload', {cancelable: true});
		window.dispatchEvent(event);
		expect(event.defaultPrevented).toBe(false);
		expect(forkUnloadMayBeCancelled()).toBe(false);
	});

	async function openQuestion() {
		const {startForkLeaveGuard, ModalState} = await loadGuard();
		startForkLeaveGuard();
		ask(7);
		const [question] = ModalState.getOrderedModals(document);
		expect(shown).not.toHaveBeenCalled();
		await act(async () => root.render(question.modal()));
		expect(shown.mock.calls).toEqual([[7]]);
		expect(answer).not.toHaveBeenCalled();
	}

	it('answers Discard at once, and only once', async () => {
		await openQuestion();
		await act(async () => container.querySelector('button')!.click());
		expect(answer.mock.calls).toEqual([[7, true]]);
		await act(async () => root.render(null));
		expect(answer).toHaveBeenCalledTimes(1);
	});

	it('answers keep however else the question closes', async () => {
		await openQuestion();
		await act(async () => root.render(null));
		expect(answer.mock.calls).toEqual([[7, false]]);
	});
});
