// SPDX-License-Identifier: AGPL-3.0-or-later

import {mergeEditDraft, sameValue} from '@app/features/persona/utils/PersonaEditDraftMerge';
import {describe, expect, it} from 'vitest';

describe('mergeEditDraft (tyne-chat/tyne#1267)', () => {
	const base = {name: 'Mercy', pronouns: 'she/her', bio: 'Old bio', tags: [{prefix: 'm:', suffix: ''}], groupEdits: {}};

	it('takes the fields the draft changed, and the rest from the persona as it is now', () => {
		const draft = {...base, bio: 'A long bio typed and never saved'};
		const current = {...base, pronouns: 'she/they'};
		expect(mergeEditDraft(draft, base, current)).toEqual({
			...base,
			pronouns: 'she/they',
			bio: 'A long bio typed and never saved',
		});
	});

	it('compares lists and objects by value', () => {
		const draft = {...base, tags: [{prefix: 'm:', suffix: ''}], groupEdits: {g1: true}};
		const current = {...base, tags: [{prefix: 'mercy:', suffix: ''}]};
		const merged = mergeEditDraft(draft, base, current);
		expect(merged.tags).toEqual([{prefix: 'mercy:', suffix: ''}]);
		expect(merged.groupEdits).toEqual({g1: true});
	});

	it('keeps the current value of a field the draft does not have (a form that grew since)', () => {
		const draft = {name: 'Mercy', bio: 'Changed'};
		const current = {...base, visibility: 'public'};
		expect(mergeEditDraft(draft, {name: 'Mercy', bio: 'Old bio'}, current)).toEqual({
			...current,
			bio: 'Changed',
		});
	});

	it('ignores fields the persona no longer has', () => {
		const merged = mergeEditDraft({...base, retired: 'x'}, base, base);
		expect(merged).not.toHaveProperty('retired');
	});
});

describe('sameValue', () => {
	it('compares plain data deeply', () => {
		expect(sameValue({a: [1, {b: null}]}, {a: [1, {b: null}]})).toBe(true);
		expect(sameValue({a: [1, 2]}, {a: [2, 1]})).toBe(false);
		expect(sameValue({a: 1}, {a: 1, b: undefined})).toBe(true);
		expect(sameValue([], {})).toBe(false);
		expect(sameValue(null, {})).toBe(false);
		expect(sameValue('', null)).toBe(false);
	});
});
