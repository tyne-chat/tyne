// SPDX-License-Identifier: AGPL-3.0-or-later

// The dialog someone is editing stays in view under "Discard unsaved changes?" (tyne-chat/tyne#1258),
// where upstream's stack hides every dialog under the top one but the settings windows.

import {
	forkQuestionAboutModalBelowKey,
	forkShowModalUnderQuestion,
} from '@app/features/ui/unsaved_changes/ForkModalStackVisibility';
import {describe, expect, it} from 'vitest';

interface Entry {
	name: string;
	key: string;
	isBackground: boolean;
	isVisible: boolean;
	needsBackdrop: boolean;
}

/** Entries as upstream's getOrderedModals places them: only the top regular one and backgrounds shown. */
function stack(...entries: Array<{name: string; key?: string; isBackground?: boolean}>): Array<Entry> {
	const topRegular = entries.findLastIndex((entry) => !entry.isBackground);
	return entries.map((entry, index) => {
		const isBackground = entry.isBackground ?? false;
		const shown = isBackground || index === topRegular;
		return {name: entry.name, key: entry.key ?? entry.name, isBackground, isVisible: shown, needsBackdrop: shown};
	});
}

function shown(entries: Array<Entry>): Array<string> {
	return entries.filter((entry) => entry.isVisible).map((entry) => entry.name);
}

describe('forkShowModalUnderQuestion', () => {
	it('keeps the persona editor in view, with its backdrop, under the question', () => {
		const question = forkQuestionAboutModalBelowKey();
		const result = forkShowModalUnderQuestion(stack({name: 'editor'}, {name: 'question', key: question}));
		expect(shown(result)).toEqual(['editor', 'question']);
		expect(result[0].needsBackdrop).toBe(true);
	});

	it('shows only the dialog just under the question, not the ones further down', () => {
		const question = forkQuestionAboutModalBelowKey();
		const result = forkShowModalUnderQuestion(
			stack({name: 'profile'}, {name: 'editor'}, {name: 'question', key: question}),
		);
		expect(shown(result)).toEqual(['editor', 'question']);
	});

	it('shows the editor opened over the settings, with the settings still in the background', () => {
		const question = forkQuestionAboutModalBelowKey();
		const result = forkShowModalUnderQuestion(
			stack({name: 'settings', isBackground: true}, {name: 'editor'}, {name: 'question', key: question}),
		);
		expect(shown(result)).toEqual(['settings', 'editor', 'question']);
	});

	it('leaves the settings as they are: they stay in view under the question already', () => {
		const question = forkQuestionAboutModalBelowKey();
		const before = stack({name: 'other'}, {name: 'settings', isBackground: true}, {name: 'question', key: question});
		const result = forkShowModalUnderQuestion(before);
		expect(result).toBe(before);
		expect(shown(result)).toEqual(['settings', 'question']);
	});

	it("leaves upstream's other dialogs as they are", () => {
		const before = stack({name: 'editor'}, {name: 'confirm'});
		expect(forkShowModalUnderQuestion(before)).toBe(before);
		expect(shown(before)).toEqual(['confirm']);
	});

	it('does nothing once another dialog opens over the question', () => {
		const question = forkQuestionAboutModalBelowKey();
		const before = stack({name: 'editor'}, {name: 'question', key: question}, {name: 'over'});
		expect(forkShowModalUnderQuestion(before)).toBe(before);
	});

	it('does nothing for a question with no dialog under it', () => {
		const question = forkQuestionAboutModalBelowKey();
		const before = stack({name: 'question', key: question});
		expect(forkShowModalUnderQuestion(before)).toBe(before);
		expect(forkShowModalUnderQuestion([])).toEqual([]);
	});
});
