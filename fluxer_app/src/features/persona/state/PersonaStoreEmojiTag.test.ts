// SPDX-License-Identifier: AGPL-3.0-or-later
// @vitest-environment happy-dom

import {installVoiceMenuTestBootstrap} from '@app/features/ui/action_menu/items/__fixtures__/VoiceMenuTestBootstrap';
import {beforeEach, describe, expect, it, vi} from 'vitest';

const http = vi.hoisted(() => ({
	get: vi.fn(),
	post: vi.fn(),
	patch: vi.fn(),
	put: vi.fn(),
	delete: vi.fn(),
	configure: vi.fn(),
}));
vi.mock('@app/features/platform/transport/RestTransport', () => ({http}));
// Vitest has no address for emoji pictures, and without one the table leaves the skin tones out.
vi.mock('@app/features/expressions/utils/EmojiUtils', async (importOriginal) => ({
	...(await importOriginal<typeof import('@app/features/expressions/utils/EmojiUtils')>()),
	getEmojiURL: () => 'https://static.example/emoji.svg',
}));

installVoiceMenuTestBootstrap();

const {PersonaStoreClass} = await import('./PersonaStore');
const {addTestPersona} = await import('@app/features/persona/state/__fixtures__/PersonaTestFixtures');

// tyne-chat/tyne#357: a tag with an emoji matches the emoji and its `:name:`, whichever was saved.
describe('PersonaStore: persona tags with an emoji', () => {
	let store: InstanceType<typeof PersonaStoreClass>;
	let fox: string;
	let dragon: string;

	beforeEach(() => {
		for (const mock of [http.get, http.post, http.patch, http.put, http.delete]) {
			mock.mockReset();
			mock.mockResolvedValue({ok: true, status: 200, body: {}});
		}
		store = new PersonaStoreClass();
		fox = addTestPersona(store, {name: 'Fox', persona_tags: [{prefix: ':fox:'}]}).id;
		dragon = addTestPersona(store, {name: 'Dragon', persona_tags: [{prefix: '🐉'}]}).id;
	});

	it('sends as the persona in both spellings, without the tag', () => {
		for (const [text, id] of [
			['🦊 hello', fox],
			[':fox: hello', fox],
			['🐉 hello', dragon],
			[':dragon: hello', dragon],
		] as const) {
			expect(store.previewOutgoingContent('c1', text)).toBe('hello');
			expect(store.getEffectivePersonaForText('c1', text).persona?.id).toBe(id);
			expect(store.matchTagOnly(text, null).persona?.id).toBe(id);
			expect(store.matchEditMessage(text).subprofile?.id).toBe(id);
			const sent = store.matchOutgoingMessage('c1', text);
			expect([sent.persona?.id, sent.strippedContent]).toEqual([id, 'hello']);
		}
	});

	it('selects the persona when the other spelling is all there is', () => {
		expect(store.handleInChatCommand('c1', '🦊')).toEqual({isCommand: true, handled: true});
		expect(store.latchedPersonaFor('c1')?.id).toBe(fox);
	});

	it('says a tag is unfinished while any name of its emoji is typed', () => {
		for (const text of [':', ':drag', ':dragon', ':fox_f']) {
			expect({text, unfinished: store.getEffectivePersonaForText('c1', text).isTagUnfinished}).toEqual({
				text,
				unfinished: true,
			});
		}
		for (const text of [':dragon:', '🐉', ':cat', ':drag hi']) {
			expect({text, unfinished: store.getEffectivePersonaForText('c1', text).isTagUnfinished}).toEqual({
				text,
				unfinished: false,
			});
		}
	});

	it('sends as the persona saved with the emoji when two tags are one emoji, however it is written', () => {
		addTestPersona(store, {name: 'Other dragon', persona_tags: [{prefix: ':dragon:'}]});
		expect(store.getEffectivePersonaForText('c1', '🐉 hello').persona?.id).toBe(dragon);
		expect(store.getEffectivePersonaForText('c1', ':dragon: hello').persona?.id).toBe(dragon);
	});

	it('matches an emoji with a skin tone by its name, a sequence too', () => {
		const beard = addTestPersona(store, {name: 'Beard', persona_tags: [{prefix: '🧔🏻‍♂️'}]}).id;
		expect(store.getEffectivePersonaForText('c1', ':man_beard::skin-tone-1: hello').persona?.id).toBe(beard);
		expect(store.getEffectivePersonaForText('c1', ':man_beard: hello').persona).toBeNull();
	});
});
