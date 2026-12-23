// SPDX-License-Identifier: AGPL-3.0-or-later

// Fork: how the desktop main process asks the app before it closes, reloads or restarts a window whose
// settings hold unsaved edits (tyne-chat/tyne#1271). The main process side is ForkUnsavedEdits.ts in
// fluxer_desktop; the app side is fluxer_app's ForkLeaveGuard.tsx.

export const FORK_UNSAVED_EDITS_CHANNELS = Object.freeze({
	report: 'fork-unsaved-edits:report',
	ask: 'fork-unsaved-edits:ask',
	shown: 'fork-unsaved-edits:shown',
	answer: 'fork-unsaved-edits:answer',
} as const);

export interface ForkUnsavedEditsAPI {
	// Whether this window holds edits that closing it would lose.
	report: (unsaved: boolean) => void;
	// The main process wants to close, reload or restart. The question's id comes back with the answer.
	onAsk: (listener: (questionId: number) => void) => () => void;
	// The question is on screen. Without this the main process takes the page for hung and goes on.
	shown: (questionId: number) => void;
	answer: (questionId: number, discard: boolean) => void;
}
