// SPDX-License-Identifier: AGPL-3.0-or-later

// Fork: a dialog holding unsaved edits is asked before anything closes it as "the dialog on top"
// (tyne-chat/tyne#1259).
//
// Upstream's `ModalCommands.pop()` closes whichever dialog is on top of a window. Many callers use
// it to close themselves, assuming they are on top: the settings windows' own close, a channel's
// settings when the channel is deleted. When the persona editor sat on top of them, that closed the
// editor without asking it, and its edits were lost. A dialog registers a guard under its stack key;
// an unkeyed pop that would close it asks the guard first, and the guard flashes the dialog's
// unsaved-changes bar instead. Closing by key (the dialog's own close, a deletion) is not asked.

import Modal from '@app/features/ui/state/Modal';

/** True when the dialog refused to close: it has unsaved edits, and has told the person so. */
type CloseGuard = () => boolean;

const guards = new Map<string, CloseGuard>();

export function registerModalCloseGuard(modalKey: string, guard: CloseGuard): () => void {
	guards.set(modalKey, guard);
	return () => {
		if (guards.get(modalKey) === guard) guards.delete(modalKey);
	};
}

/** Whether the dialog on top of `ownerDocument` refuses to be closed by an unkeyed pop. */
export function forkTopModalRefusesPop(ownerDocument: Document): boolean {
	const top = Modal.getModal(ownerDocument);
	if (top == null) return false;
	return guards.get(top.key)?.() === true;
}
