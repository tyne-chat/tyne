// SPDX-License-Identifier: AGPL-3.0-or-later
// @vitest-environment happy-dom

// An unkeyed `ModalCommands.pop()` ("close the dialog on top") asks a guarded dialog first
// (tyne-chat/tyne#1259): the settings window's own close popped the persona editor above it,
// edits and all.

import * as ModalCommands from '@app/features/ui/commands/ModalCommands';
import Modal from '@app/features/ui/state/Modal';
import {registerModalCloseGuard} from '@app/features/ui/unsaved_changes/ForkModalCloseGuards';
import {createElement} from 'react';
import {afterEach, describe, expect, it, vi} from 'vitest';

const unregister: Array<() => void> = [];

function open(key: string): void {
	Modal.push(
		ModalCommands.modal(() => createElement('div')),
		key,
	);
}

function guard(key: string, refuse: () => boolean): () => boolean {
	const spy = vi.fn(refuse);
	unregister.push(registerModalCloseGuard(key, spy));
	return spy;
}

function openKeys(): Array<string> {
	return Modal.getOrderedModals(document).map((entry) => entry.key);
}

afterEach(() => {
	for (const off of unregister.splice(0)) off();
	Modal.popAll();
});

describe('ModalCommands.pop with close guards (fork)', () => {
	it('keeps a dialog with unsaved edits open and asks it', () => {
		open('settings');
		open('editor');
		const refuse = guard('editor', () => true);
		ModalCommands.pop();
		expect(refuse).toHaveBeenCalledTimes(1);
		expect(openKeys()).toEqual(['settings', 'editor']);
	});

	it('closes a guarded dialog that has nothing to lose', () => {
		open('settings');
		open('editor');
		guard('editor', () => false);
		ModalCommands.pop();
		expect(openKeys()).toEqual(['settings']);
	});

	it('asks only the dialog on top', () => {
		open('editor');
		open('confirm');
		const refuse = guard('editor', () => true);
		ModalCommands.pop();
		expect(refuse).not.toHaveBeenCalled();
		expect(openKeys()).toEqual(['editor']);
	});

	it('does not ask when the dialog is closed by its own key', () => {
		open('editor');
		const refuse = guard('editor', () => true);
		ModalCommands.popWithKey('editor');
		expect(refuse).not.toHaveBeenCalled();
		expect(openKeys()).toEqual([]);
	});

	it('stops asking once the guard is unregistered', () => {
		open('editor');
		const refuse = guard('editor', () => true);
		for (const off of unregister.splice(0)) off();
		ModalCommands.pop();
		expect(refuse).not.toHaveBeenCalled();
		expect(openKeys()).toEqual([]);
	});

	it('keeps a newer guard for the same key when an older one unregisters', () => {
		open('editor');
		const older = registerModalCloseGuard('editor', () => false);
		const newer = guard('editor', () => true);
		older();
		ModalCommands.pop();
		expect(newer).toHaveBeenCalledTimes(1);
		expect(openKeys()).toEqual(['editor']);
	});
});
