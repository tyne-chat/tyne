// SPDX-License-Identifier: AGPL-3.0-or-later
// @vitest-environment happy-dom

import {observer} from 'mobx-react-lite';
import {act} from 'react';
import {createRoot, type Root} from 'react-dom/client';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

await vi.hoisted(async () => {
	const {installVoiceMenuTestBootstrap} = await import(
		'@app/features/ui/action_menu/items/__fixtures__/VoiceMenuTestBootstrap'
	);
	installVoiceMenuTestBootstrap();
});

vi.mock('@lingui/core/macro', () => {
	const descriptor = (value: unknown): unknown => (typeof value === 'string' ? {message: value} : value);
	return {msg: descriptor, t: descriptor, plural: () => '', select: () => '', selectOrdinal: () => ''};
});
vi.mock('@lingui/react/macro', () => ({
	Trans: () => null,
	useLingui: () => ({i18n: {_: (descriptor: {message?: string}) => descriptor.message ?? '', locale: 'en'}}),
}));

import type {Channel} from '@app/features/channel/models/Channel';
import {useQuickReactionEmojis} from '@app/features/channel/state/QuickReactionStore';
import EmojiPins from '@app/features/emoji/state/EmojiPins';
import {addTestPersona} from '@app/features/persona/state/__fixtures__/PersonaTestFixtures';
import {PersonaStore} from '@app/features/persona/state/PersonaStore';
import {runInAction} from 'mobx';

// tyne-chat/tyne#1172: the bar's cache was keyed by the persona's id alone, so after the persona's
// signature emojis changed the bar kept showing the old ones until something else bumped the cache.
describe('useQuickReactionEmojis: persona edits', () => {
	const channel = {id: '1530000000000000002', guildId: null} as unknown as Channel;
	let container: HTMLDivElement;
	let root: Root;

	const Bar = observer(({personaId}: {personaId: string}) => {
		const emojis = useQuickReactionEmojis(channel, 3, true, personaId);
		return (
			<span data-flx="channel.quick-reaction-store-persona-test.bar">{emojis.map((e) => e.uniqueName).join(' ')}</span>
		);
	});

	beforeEach(() => {
		EmojiPins.reset();
		runInAction(() => PersonaStore.setPersonas([]));
		container = document.createElement('div');
		document.body.appendChild(container);
		root = createRoot(container);
	});

	afterEach(() => {
		act(() => root.unmount());
		container.remove();
	});

	it("shows a persona's new signature emojis once the persona changes", async () => {
		const persona = runInAction(() => addTestPersona(PersonaStore, {name: 'Fox', signature_emojis: [{name: '🦊'}]}));
		act(() => root.render(<Bar personaId={persona.id} data-flx="channel.quick-reaction-store-persona-test.bar" />));
		// The hook imports the emoji stores lazily; the first import is slow on a cold test worker.
		await vi.waitFor(() => expect(container.textContent?.split(' ')[0]).toBe('fox'), {timeout: 15_000});

		act(() => PersonaStore.upsertPersona({...persona, signature_emojis: [{name: '🐱'}]}));

		await vi.waitFor(() => expect(container.textContent?.split(' ')[0]).toBe('cat'));
	});
});
