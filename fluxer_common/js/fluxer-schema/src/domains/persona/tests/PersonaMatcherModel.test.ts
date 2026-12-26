// SPDX-License-Identifier: AGPL-3.0-or-later

// The matcher against its model in Lean (`formal/`, tyne-chat/tyne#1385): the same answer in every case of
// the table that the model writes. tyne-mobile runs the same table (`persona_matcher_model_test.dart`).
// PERSONA_MATCHER_CASES names another file, for a longer comparison with random cases (`formal/README.md`).

import {readFileSync} from 'node:fs';
import {describe, expect, it} from 'vitest';
import {
	type MatchResult,
	matchPersona,
	type PersonaLike,
	type PersonaTagEmoji,
	previewPersona,
} from '../PersonaMatcher';

interface Case {
	text: string;
	selected: string | null;
	bareOk: boolean;
	by: 'tag' | 'selection' | 'account' | 'escape';
	id?: string;
	endsSelection?: true;
	said: string;
}

interface Group {
	personas: Array<PersonaLike>;
	cases: Array<Case>;
}

const file = process.env.PERSONA_MATCHER_CASES || new URL('./PersonaMatcher.cases.jsonl', import.meta.url);
const [header, ...lines] = readFileSync(file, 'utf8')
	.split('\n')
	.filter((line) => line !== '')
	.map((line) => JSON.parse(line));

const table: Record<string, string> = header.emoji;
/** The model's emoji. */
const emoji: PersonaTagEmoji = {
	named: (name) => table[name] ?? null,
	namesOf(bareEmoji) {
		const names = Object.keys(table).filter((name) => table[name].replaceAll('\uFE0F', '') === bareEmoji);
		return names.length > 0 ? names : null;
	},
};

const groups: Array<Group> = [];
for (const line of lines) {
	if (line.personas) {
		const personas = line.personas.map(
			(p: {id: string; tags: Array<[string, string]>; tagsOff: boolean}): PersonaLike => ({
				id: p.id,
				name: p.id,
				persona_tags: p.tags.map(([prefix, suffix]) => ({prefix, suffix})),
				auto_tag_disabled: p.tagsOff,
			}),
		);
		groups.push({personas, cases: []});
	} else {
		groups.at(-1)!.cases.push(line);
	}
}

function answerOf(result: MatchResult): Omit<Case, 'text' | 'selected' | 'bareOk'> {
	const said = result.strippedContent;
	if (result.wasEscaped) return {by: 'escape', ...(result.clearedLatch ? {endsSelection: true} : {}), said};
	if (!result.matched) return {by: 'account', said};
	return {by: result.isFromTag ? 'tag' : 'selection', id: result.persona!.id, said};
}

describe('the matcher answers as its model in Lean', () => {
	it('has a table to compare with', () => {
		expect(groups.length).toBeGreaterThan(0);
		expect(groups.every((group) => group.cases.length > 0)).toBe(true);
	});

	it.each(groups.map((group, index) => [index + 1, group] as const))('group %i', (_index, {personas, cases}) => {
		for (const {text, selected, bareOk, ...expected} of cases) {
			for (const order of [personas, [...personas].reverse()]) {
				for (const [hasAttachments, allowEmptyContent] of bareOk
					? [
							[true, false],
							[false, true],
						]
					: [[false, false]]) {
					const result = matchPersona(text, order, selected, hasAttachments, {allowEmptyContent, emoji});
					expect({text, selected, bareOk, ...answerOf(result)}).toEqual({text, selected, bareOk, ...expected});
				}
				if (bareOk) {
					const speaks = expected.by === 'tag' || expected.by === 'selection' ? expected.id : undefined;
					expect(previewPersona(text, order, selected, false, {emoji}).persona?.id).toBe(speaks);
				}
			}
		}
	});
});
