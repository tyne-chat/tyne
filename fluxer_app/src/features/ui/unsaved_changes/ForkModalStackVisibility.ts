// SPDX-License-Identifier: AGPL-3.0-or-later

// Fork: the dialog someone is editing stays in view under "Discard unsaved changes?"
// (tyne-chat/tyne#1258).
//
// Upstream's modal stack shows only the topmost dialog, plus the settings windows, which stay in the
// background; every other dialog under it is hidden. So Reset on the settings kept the settings in
// view under the question, while the persona editor vanished, and the question seemed to be about
// nothing. Under the question, the dialog just below it now stays visible: dimmed by the question's
// backdrop, hidden from assistive technology and not clickable, since only the dialog on top is.

// The question is told apart by its key: the store makes its entries observable, and MobX wraps the
// render functions in them, so the render pushed is not the one the stack reads back.
const QUESTION_KEY_PREFIX = 'fork-question-about-modal-below-';
let questionCount = 0;

/** A new key for a question whose answer is about the dialog under it. */
export function forkQuestionAboutModalBelowKey(): string {
	questionCount += 1;
	return `${QUESTION_KEY_PREFIX}${questionCount}`;
}

export function forkIsQuestionAboutModalBelow(key: string): boolean {
	return key.startsWith(QUESTION_KEY_PREFIX);
}

interface StackedModal {
	key: string;
	isBackground: boolean;
	isVisible: boolean;
	needsBackdrop: boolean;
}

/** Upstream's ordered stack, with the dialog under a question shown as upstream shows the top one. */
export function forkShowModalUnderQuestion<T extends StackedModal>(modals: Array<T>): Array<T> {
	const top = modals.findLastIndex((entry) => !entry.isBackground);
	if (top < 1 || !forkIsQuestionAboutModalBelow(modals[top].key)) return modals;
	const below = modals[top - 1];
	// A settings window under the question is in view already, and covers whatever is under it.
	if (below.isBackground) return modals;
	return modals.map((entry, index) => (index === top - 1 ? {...entry, isVisible: true, needsBackdrop: true} : entry));
}
