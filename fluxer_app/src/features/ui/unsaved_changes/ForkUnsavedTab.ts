// SPDX-License-Identifier: AGPL-3.0-or-later

// Fork: a settings window never leaves a tab with unsaved edits by itself (tyne-chat/tyne#1272,
// tyne-chat/tyne#1273).
//
// Upstream asks `checkUnsavedChanges` in the sidebar's click handlers only. Other ways of leaving a
// tab unmounted it, edits and all: a search, a settings link, a section of another tab, a jump to
// another tab from outside the window, losing the tab's permission. They all follow the sidebar's
// rule through these: stay, and flash the unsaved-changes bar.
//
// A tab reports its edits in `UnsavedChanges` under its own tab type and clears them when it
// unmounts, so an unsaved entry is always a form on screen.

import * as UnsavedChangesCommands from '@app/features/ui/commands/UnsavedChangesCommands';
import UnsavedChanges from '@app/features/ui/state/UnsavedChanges';
import {isElectron} from '@app/features/ui/utils/ElectronRuntime';

export function forkHasUnsavedEdits(tabId: string | null | undefined): boolean {
	return tabId != null && UnsavedChanges.unsavedChanges[tabId] === true;
}

/** True when the tab must stay: it has unsaved edits, and its bar has flashed to say so. */
export function forkRefusesToLeaveTab(tabId: string | null | undefined): boolean {
	if (tabId == null || !forkHasUnsavedEdits(tabId)) return false;
	UnsavedChangesCommands.triggerFlashEffect(tabId);
	return true;
}

/**
 * True while leaving the page would lose edits (tyne-chat/tyne#1271). A bar that renames Reset
 * (Authorized apps' "Clear selection") holds a selection, not edits, as in `forkConfirmedReset`. The
 * persona editor is not here: it keeps a draft.
 */
export function forkPageHoldsUnsavedEdits(): boolean {
	return Object.keys(UnsavedChanges.unsavedChanges).some(
		(tabId) => forkHasUnsavedEdits(tabId) && UnsavedChanges.tabData[tabId]?.resetLabel == null,
	);
}

/**
 * True in `beforeunload` when the browser is about to ask whether to leave, so the page may stay: what
 * ends something for good waits for `pagehide`. The desktop app asks before it starts to unload.
 */
export function forkUnloadMayBeCancelled(): boolean {
	return !isElectron() && forkPageHoldsUnsavedEdits();
}
