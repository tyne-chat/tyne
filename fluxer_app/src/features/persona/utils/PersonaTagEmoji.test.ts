// SPDX-License-Identifier: AGPL-3.0-or-later
// @vitest-environment happy-dom

import {readFileSync} from 'node:fs';
import path from 'node:path';
import {installVoiceMenuTestBootstrap} from '@app/features/ui/action_menu/items/__fixtures__/VoiceMenuTestBootstrap';
import emojiData from '@app/media/data/emojis.json';
import {matchPersona} from '@fluxer/schema/src/domains/persona/PersonaMatcher';
import {describe, expect, it, vi} from 'vitest';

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

	it('makes every emoji one character, with its variation selectors or without, and by every name', () => {
		const wrong: Array<string> = [];
		let emojiSeen = 0;
		for (const {surrogates, names, skins = []} of Object.values(emojiData.categories).flat() as Array<TableEntry>) {
			for (const [index, form] of [{surrogates, names}, ...skins].entries()) {
				emojiSeen++;
				const tag = [{id: '1', name: 'x', persona_tags: [{prefix: form.surrogates}]}];
				const toned = index > 0 && index <= 5 ? names.map((name) => `${name}::skin-tone-${index}`) : [];
				const written = [...form.names, ...toned].map((name) => `:${name}:`);
				for (const way of [form.surrogates, form.surrogates.replaceAll('\uFE0F', ''), ...written]) {
					const result = matchPersona(`${way}hi`, tag, null, false, {emoji: personaTagEmoji});
					if (result.persona?.id !== '1' || result.strippedContent !== 'hi')
						wrong.push(`${way} for ${form.surrogates}`);
				}
			}
		}
		expect(emojiSeen).toBeGreaterThan(3000);
		expect(wrong).toEqual([]);
	});
});
