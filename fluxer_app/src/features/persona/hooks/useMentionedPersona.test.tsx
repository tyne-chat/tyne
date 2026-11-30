// SPDX-License-Identifier: AGPL-3.0-or-later
// @vitest-environment happy-dom

import {act} from 'react';
import {createRoot, type Root} from 'react-dom/client';
import {renderToStaticMarkup} from 'react-dom/server';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

const known = vi.hoisted(() => new Map<string, {id: string; name: string}>());
const loaded = vi.hoisted(() => new Map<string, Array<{subprofile: {id: string; name: string} | null}>>());
const store = vi.hoisted(() => ({
	getKnownPersona: vi.fn((id: string) => known.get(id) ?? null),
	recordKnownPersona: vi.fn((persona: {id: string; name: string}) => {
		known.set(persona.id, persona);
	}),
	fetchPersona: vi.fn(async () => null),
}));
const getCachedMessages = vi.hoisted(() =>
	vi.fn((channelId: string) => {
		const messages = loaded.get(channelId);
		if (!messages) return undefined;
		return {
			// As ChannelMessages.forEach: newest first when reversed, stopping at `false`.
			forEach(callback: (message: unknown, index: number) => boolean | undefined, _thisArg: unknown, reverse = false) {
				const order = reverse ? [...messages].reverse() : messages;
				for (const [index, message] of order.entries()) {
					if (callback(message, index) === false) break;
				}
			},
		};
	}),
);

vi.mock('@app/features/persona/state/PersonaStore', () => ({PersonaStore: store}));
vi.mock('@app/features/messaging/state/MessagingMessages', () => ({default: {getCachedMessages}}));

const {useMentionedPersona} = await import('@app/features/persona/hooks/useMentionedPersona');

interface ProbeProps {
	personaId: string | null;
	userId: string | null;
	channelId: string | null;
	onPersona?: (persona: unknown) => void;
}

function Probe({personaId, userId, channelId, onPersona}: ProbeProps) {
	const persona = useMentionedPersona(personaId, userId, channelId);
	onPersona?.(persona);
	return null;
}

describe('useMentionedPersona (tyne-chat/tyne#121, #947)', () => {
	let container: HTMLElement;
	let root: Root;
	const show = (props: ProbeProps) =>
		act(() => {
			root.render(<Probe data-flx="persona.use-mentioned-persona-test.show.probe" {...props} />);
		});

	beforeEach(() => {
		vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
		known.clear();
		loaded.clear();
		vi.clearAllMocks();
		container = document.createElement('div');
		document.body.appendChild(container);
		root = createRoot(container);
	});

	afterEach(() => {
		act(() => root.unmount());
		container.remove();
		vi.unstubAllGlobals();
	});

	it('returns a known persona and looks nothing up', async () => {
		known.set('p1', {id: 'p1', name: 'Ash'});
		const seen: Array<unknown> = [];

		await show({personaId: 'p1', userId: 'u1', channelId: 'c1', onPersona: (persona) => seen.push(persona)});

		expect(seen.at(-1)).toEqual({id: 'p1', name: 'Ash'});
		expect(getCachedMessages).not.toHaveBeenCalled();
		expect(store.fetchPersona).not.toHaveBeenCalled();
	});

	it("records the newest loaded message's persona and sends no request", async () => {
		loaded.set('c1', [
			{subprofile: {id: 'p1', name: 'Old name'}},
			{subprofile: null},
			{subprofile: {id: 'p1', name: 'New name'}},
		]);

		await show({personaId: 'p1', userId: 'u1', channelId: 'c1'});

		expect(store.recordKnownPersona).toHaveBeenCalledTimes(1);
		expect(store.recordKnownPersona).toHaveBeenCalledWith({id: 'p1', name: 'New name'}, 'u1');
		expect(store.fetchPersona).not.toHaveBeenCalled();
	});

	it('asks once per mount for an unknown persona, not on every render, and again only for a new one', async () => {
		loaded.set('c1', [{subprofile: {id: 'other', name: 'Someone else'}}]);

		await show({personaId: 'p1', userId: 'u1', channelId: 'c1'});
		await show({personaId: 'p1', userId: 'u1', channelId: 'c1'});
		await show({personaId: 'p1', userId: 'u1', channelId: 'c1'});
		expect(store.fetchPersona).toHaveBeenCalledTimes(1);
		expect(store.fetchPersona).toHaveBeenCalledWith('u1', 'p1');

		await show({personaId: 'p2', userId: 'u1', channelId: 'c1'});
		expect(store.fetchPersona).toHaveBeenCalledTimes(2);
		expect(store.fetchPersona).toHaveBeenLastCalledWith('u1', 'p2');
	});

	it('sends nothing without a persona, or without an author to ask about', async () => {
		await show({personaId: null, userId: 'u1', channelId: 'c1'});
		await show({personaId: 'p1', userId: null, channelId: null});

		expect(store.fetchPersona).not.toHaveBeenCalled();
	});

	it('looks nothing up during render itself', () => {
		renderToStaticMarkup(
			<Probe personaId="p1" userId="u1" channelId="c1" data-flx="persona.use-mentioned-persona-test.probe" />,
		);

		expect(getCachedMessages).not.toHaveBeenCalled();
		expect(store.recordKnownPersona).not.toHaveBeenCalled();
		expect(store.fetchPersona).not.toHaveBeenCalled();
	});
});
