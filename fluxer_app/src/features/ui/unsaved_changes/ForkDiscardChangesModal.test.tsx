// SPDX-License-Identifier: AGPL-3.0-or-later
// @vitest-environment happy-dom

// The discard question is hard to answer "discard" by accident (tyne-chat/tyne#1258): the focus starts
// on Keep editing, Discard ignores presses for its first moments, and held keys do nothing.

import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

// happy-dom cancels framer-motion's animations on unmount, which surfaces as unhandled errors.
vi.mock('framer-motion', async (importOriginal) => {
	const actual = await importOriginal<typeof import('framer-motion')>();
	const {forwardRef} = await import('react');
	const Div = forwardRef<HTMLDivElement, React.HTMLAttributes<HTMLDivElement> & Record<string, unknown>>(
		(
			{initial: _initial, animate: _animate, exit: _exit, transition: _transition, variants: _variants, ...props},
			ref,
		) => (
			<div
				ref={ref}
				data-flx="ui.unsaved-changes.fork-discard-changes-modal-test.div.div"
				{...(props as React.HTMLAttributes<HTMLDivElement>)}
			/>
		),
	);
	return {...actual, motion: {...actual.motion, div: Div}};
});
vi.mock('@lingui/core/macro', () => {
	const descriptor = (value: unknown): unknown => (typeof value === 'string' ? {message: value} : value);
	return {msg: descriptor, t: descriptor, plural: () => '', select: () => '', selectOrdinal: () => ''};
});
vi.mock('@lingui/react/macro', () => ({
	Trans: ({children}: {children?: unknown}) => children ?? null,
	useLingui: () => ({i18n: {_: (descriptor: {message?: string}) => descriptor?.message ?? '', locale: 'en'}}),
}));
vi.mock('@app/features/ui/commands/ModalCommands', async (importOriginal) => ({
	...(await importOriginal<Record<string, unknown>>()),
	push: vi.fn(),
	pushWithKey: vi.fn(),
	pop: vi.fn(),
	popWithKey: vi.fn(),
}));

import * as ModalCommands from '@app/features/ui/commands/ModalCommands';
import LayerManager from '@app/features/ui/state/LayerManager';
import {
	DISCARD_ARM_DELAY_MS,
	ForkDiscardChangesModal,
	forkConfirmedReset,
} from '@app/features/ui/unsaved_changes/ForkDiscardChangesModal';
import {forkShowModalUnderQuestion} from '@app/features/ui/unsaved_changes/ForkModalStackVisibility';
import type React from 'react';
import {act} from 'react';
import {createRoot, type Root} from 'react-dom/client';

(globalThis as {IS_REACT_ACT_ENVIRONMENT?: boolean}).IS_REACT_ACT_ENVIRONMENT = true;

function button(label: string): HTMLButtonElement {
	const found = Array.from(document.querySelectorAll('button')).find((candidate) => candidate.textContent === label);
	if (!found) throw new Error(`no button "${label}"`);
	return found;
}

function keydown(key: string, repeat: boolean): KeyboardEvent {
	const event = new KeyboardEvent('keydown', {key, repeat, bubbles: true, cancelable: true});
	(document.activeElement ?? document.body).dispatchEvent(event);
	return event;
}

describe('ForkDiscardChangesModal', () => {
	let container: HTMLDivElement;
	let root: Root;
	let onDiscard: ReturnType<typeof vi.fn<() => void>>;

	const render = async (element: React.ReactElement) => {
		await act(async () => {
			root.render(element);
		});
	};

	beforeEach(async () => {
		vi.useFakeTimers({toFake: ['setTimeout', 'clearTimeout']});
		vi.clearAllMocks();
		LayerManager.init();
		container = document.createElement('div');
		document.body.appendChild(container);
		root = createRoot(container);
		onDiscard = vi.fn<() => void>();
		await render(
			<ForkDiscardChangesModal
				onDiscard={onDiscard}
				data-flx="ui.unsaved-changes.fork-discard-changes-modal-test.fork-discard-changes-modal"
			/>,
		);
	});

	afterEach(() => {
		act(() => {
			root.unmount();
		});
		container.remove();
		document.body.innerHTML = '';
		vi.useRealTimers();
	});

	it('starts with the focus on Keep editing, so a second Space or Enter keeps the changes', async () => {
		await vi.waitFor(() => expect(document.activeElement).toBe(button('Keep editing')));
	});

	it('ignores Discard right after it opens, as from a double click on Reset', async () => {
		await act(async () => {
			button('Discard changes').click();
		});
		expect(onDiscard).not.toHaveBeenCalled();
		expect(button('Discard changes').getAttribute('aria-disabled')).toBe('true');

		await act(async () => {
			vi.advanceTimersByTime(DISCARD_ARM_DELAY_MS);
		});
		expect(button('Discard changes').getAttribute('aria-disabled')).toBe('false');
		await act(async () => {
			button('Discard changes').click();
		});
		expect(onDiscard).toHaveBeenCalledTimes(1);
		expect(ModalCommands.pop).toHaveBeenCalledTimes(1);
	});

	it('Keep editing closes it and keeps the changes', async () => {
		await act(async () => {
			vi.advanceTimersByTime(DISCARD_ARM_DELAY_MS);
			button('Keep editing').click();
		});
		expect(ModalCommands.pop).toHaveBeenCalledTimes(1);
		expect(onDiscard).not.toHaveBeenCalled();
	});

	it('Escape keeps the changes', async () => {
		await act(async () => {
			vi.advanceTimersByTime(DISCARD_ARM_DELAY_MS);
			keydown('Escape', false);
		});
		expect(ModalCommands.pop).toHaveBeenCalledTimes(1);
		expect(onDiscard).not.toHaveBeenCalled();
	});

	it('does nothing with the repeats of a held Enter or Space, and lets a new press through', () => {
		expect(keydown('Enter', true).defaultPrevented).toBe(true);
		expect(keydown(' ', true).defaultPrevented).toBe(true);
		expect(keydown('Enter', false).defaultPrevented).toBe(false);
		expect(keydown('Tab', true).defaultPrevented).toBe(false);
	});
});

describe('forkConfirmedReset', () => {
	beforeEach(() => {
		vi.clearAllMocks();
	});

	it('asks before resetting, and resets only from the question', () => {
		const onReset = vi.fn();
		forkConfirmedReset({onReset})?.();
		expect(onReset).not.toHaveBeenCalled();
		expect(ModalCommands.pushWithKey).toHaveBeenCalledTimes(1);
		const render = vi.mocked(ModalCommands.pushWithKey).mock.calls[0]![0] as unknown as () => React.ReactElement<{
			onDiscard: () => void;
		}>;
		render().props.onDiscard();
		expect(onReset).toHaveBeenCalledTimes(1);
	});

	it('keeps the dialog under the question in view', () => {
		forkConfirmedReset({onReset: vi.fn()})?.();
		const key = vi.mocked(ModalCommands.pushWithKey).mock.calls[0]![1];
		const result = forkShowModalUnderQuestion([
			{key: 'editor', isBackground: false, isVisible: false, needsBackdrop: false},
			{key, isBackground: false, isVisible: true, needsBackdrop: true},
		]);
		expect(result.map((entry) => entry.isVisible)).toEqual([true, true]);
	});

	it('leaves a bar that renames Reset alone (Authorized apps clears a selection)', () => {
		const onReset = vi.fn();
		expect(forkConfirmedReset({onReset, resetLabel: 'Clear selection'})).toBe(onReset);
		expect(forkConfirmedReset({})).toBeUndefined();
	});
});
