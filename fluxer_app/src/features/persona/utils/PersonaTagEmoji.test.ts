// SPDX-License-Identifier: AGPL-3.0-or-later
// @vitest-environment happy-dom

import {readFileSync, writeFileSync} from 'node:fs';
import path from 'node:path';
import {installVoiceMenuTestBootstrap} from '@app/features/ui/action_menu/items/__fixtures__/VoiceMenuTestBootstrap';
import emojiData from '@app/media/data/emojis.json';
import {matchPersona, type PersonaLike} from '@fluxer/schema/src/domains/persona/PersonaMatcher';
import {afterAll, describe, expect, it, vi} from 'vitest';

// Vitest has no address for emoji pictures, and without one the table leaves the skin tones out.
vi.mock('@app/features/expressions/utils/EmojiUtils', async (importOriginal) => ({
	...(await importOriginal<typeof import('@app/features/expressions/utils/EmojiUtils')>()),
	getEmojiURL: () => 'https://static.example/emoji.svg',
}));

interface TableEntry {
	surrogates: string;
	names: Array<string>;
	skins?: Array<{surrogates: string; names: Array<string>}>;
}

installVoiceMenuTestBootstrap();

const {personaTagEmoji} = await import('./PersonaTagEmoji');

/** Every emoji and skin tone of the web's table, each as all the ways to write it. */
const everyEmoji = (Object.values(emojiData.categories).flat() as Array<TableEntry>).flatMap(
	({surrogates, names, skins = []}) =>
		[{surrogates, names}, ...skins].map((form, index) => {
			const toned = index > 0 && index <= 5 ? names.map((name) => `${name}::skin-tone-${index}`) : [];
			const written = [...form.names, ...toned].map((name) => `:${name}:`);
			return [...new Set([form.surrogates, form.surrogates.replaceAll('\uFE0F', ''), ...written])];
		}),
);

// With PERSONA_MATCHER_ANSWERS=<file>, every answer that the tests below get is written there as lines of the
// table of cases, and with many more random ones. tyne-mobile's `persona_matcher_model_test.dart` then asks the
// phone's matcher, with the phone's emoji, the same (`formal/README.md` in fluxer-schema, "Web against phone").
const answersFile = process.env.PERSONA_MATCHER_ANSWERS;
const RANDOM_GROUPS = answersFile ? 40_000 : 1_000;
const lines: Array<string> = [JSON.stringify({about: "the web app's answers, with its own emoji", emoji: {}})];

afterAll(() => {
	if (answersFile) writeFileSync(answersFile, `${lines.join('\n')}\n`);
});

interface Asked {
	text: string;
	selected: string | null;
	bareOk: boolean;
}

/** The matcher's answers with the web's emoji, each as the table of cases writes it. */
function answers(personas: Array<PersonaLike>, asked: Array<Asked>) {
	return asked.map(({text, selected, bareOk}) => {
		const result = matchPersona(text, personas, selected, bareOk, {emoji: personaTagEmoji});
		const who = result.isFromTag ? 'tag' : 'selection';
		const nobody = result.wasEscaped ? 'escape' : 'account';
		return {
			text,
			selected,
			bareOk,
			by: result.matched ? who : nobody,
			...(result.persona && {id: result.persona.id}),
			...(result.clearedLatch && {endsSelection: true}),
			said: result.strippedContent,
		};
	});
}

/** Keeps the answers for the file. */
function record(personas: Array<PersonaLike>, found: ReturnType<typeof answers>) {
	if (!answersFile) return;
	const tagsOf = (persona: PersonaLike) =>
		persona.persona_tags!.map(({prefix, suffix}) => [prefix ?? '', suffix ?? '']);
	lines.push(JSON.stringify({personas: personas.map((p) => ({id: p.id, tags: tagsOf(p), tagsOff: false}))}));
	for (const answer of found) lines.push(JSON.stringify(answer));
}

// Whole emoji, and pieces that make one only next to the right others.
const PIECES = [
	...['a', ' ', '-', '1', ':', '::', '\\', '\u200D', '\uFE0F', '\u20E3', '1️⃣', '™', '©️'],
	...['🏻', '🏽', '🦰', '🇫', '🇷', '🇩', '🇪', '👨', '👩', '👧', '🧔', '♂', '♂️', '❤', '❤️', '👍'],
	...['🏴', '🏴‍☠️', '👁️‍🗨️', ':fox:', ':thumbsup:', ':skin-tone-3:', ':thumbsup::skin-tone-3:', ':nosuch', 'fox:'],
];

/** The same numbers in every run, each below what is asked for. */
function randomNumbers(seed: number) {
	let state = seed;
	return (below: number) => {
		state = (Math.imul(state, 1103515245) + 12345) >>> 0;
		return Math.floor((state / 2 ** 32) * below);
	};
}

describe('personaTagEmoji', () => {
	it('has the emoji that the table of cases was written with', () => {
		const table = path.resolve(
			import.meta.dirname,
			'../../../../../fluxer_common/js/fluxer-schema/src/domains/persona/tests/PersonaMatcher.cases.jsonl',
		);
		const {emoji} = JSON.parse(readFileSync(table, 'utf8').split('\n')[0]!) as {emoji: Record<string, string>};
		expect(Object.keys(emoji).length).toBeGreaterThan(0);
		for (const [name, sign] of Object.entries(emoji)) {
			expect({name, sign: personaTagEmoji.named(name)}).toEqual({name, sign});
			expect(personaTagEmoji.namesOf(sign.replaceAll('\uFE0F', ''))).toContain(name);
		}
	});

	it('knows nothing else', () => {
		for (const name of ['nosuchemoji', 'constructor', 'skin-tone-9', '']) {
			expect(personaTagEmoji.named(name)).toBeNull();
		}
		for (const text of ['a', '1', '\u200D', '']) {
			expect(personaTagEmoji.namesOf(text)).toBeNull();
		}
	});

	it('makes every emoji one character, saved and written in any way', () => {
		const wrong: Array<string> = [];
		for (const ways of everyEmoji) {
			for (const tag of ways) {
				const personas = [{id: '1', name: 'x', persona_tags: [{prefix: tag}]}];
				const texts = ways.flatMap((way) => [`${way}hi`, `${way} hi`]);
				const found = answers(
					personas,
					texts.map((text) => ({text, selected: null, bareOk: false})),
				);
				record(personas, found);
				for (const {text, id, said} of found) {
					if (id !== '1' || said !== 'hi') wrong.push(`${text} for ${tag}`);
				}
			}
		}
		expect(everyEmoji.length).toBeGreaterThan(3000);
		expect(wrong).toEqual([]);
	});

	it('gives one answer for any order of the personas, in random texts of whole and broken emoji', () => {
		const random = randomNumbers(12345);
		const pick = <T>(list: ReadonlyArray<T>): T => list[random(list.length)]!;
		const piece = () => (random(3) ? pick(PIECES) : pick(pick(everyEmoji)));
		const some = (most: number) => Array.from({length: 1 + random(most)}, piece).join('');
		let fromTags = 0;
		for (let group = 0; group < RANDOM_GROUPS; group++) {
			const personas = Array.from({length: 1 + random(3)}, (_, index) => ({
				id: String(index + 1),
				name: 'x',
				persona_tags: [{prefix: random(5) ? some(2) : '', suffix: random(3) ? '' : some(2)}],
			}));
			const asked = Array.from({length: 5}, () => {
				const {prefix, suffix} = pick(personas).persona_tags[0]!;
				return {
					text: random(4) ? prefix + (random(8) ? some(3) : '') + suffix : some(5),
					selected: random(3) ? null : pick(personas).id,
					bareOk: random(3) === 0,
				};
			});
			const found = answers(personas, asked);
			record(personas, found);
			expect(found).toEqual(answers([...personas].reverse(), asked));
			fromTags += found.filter(({by}) => by === 'tag').length;
		}
		expect(fromTags).toBeGreaterThan(RANDOM_GROUPS);
	});
});
