// SPDX-License-Identifier: AGPL-3.0-or-later
// @vitest-environment happy-dom

import {installVoiceMenuTestBootstrap} from '@app/features/ui/action_menu/items/__fixtures__/VoiceMenuTestBootstrap';
import {beforeEach, describe, expect, it, vi} from 'vitest';

vi.mock('@app/app/I18n', () => ({default: {_: (descriptor: {message?: string}) => descriptor.message ?? ''}}));
vi.mock('@lingui/core/macro', () => {
	const descriptor = (value: unknown): unknown => (typeof value === 'string' ? {message: value} : value);
	return {msg: descriptor, t: descriptor, plural: () => '', select: () => '', selectOrdinal: () => ''};
});
vi.mock('@lingui/react/macro', () => ({
	Trans: () => null,
	useLingui: () => ({i18n: {_: (descriptor: {message?: string}) => descriptor.message ?? '', locale: 'en'}}),
}));

const http = vi.hoisted(() => ({
	get: vi.fn(),
	post: vi.fn(),
	patch: vi.fn(),
	put: vi.fn(),
	delete: vi.fn(),
	configure: vi.fn(),
}));
vi.mock('@app/features/platform/transport/RestTransport', () => ({http}));

const toast = vi.hoisted(() => ({success: vi.fn(() => 'toast'), error: vi.fn(() => 'toast')}));
vi.mock('@app/features/ui/commands/ToastCommands', async (importOriginal) => ({
	...(await importOriginal<typeof import('@app/features/ui/commands/ToastCommands')>()),
	...toast,
}));

installVoiceMenuTestBootstrap();
// Loaded first, as the app does, so the commands' import chain finds its classes defined.
await import('@app/features/messaging/models/MessagingMessage');
const PersonaCommands = await import('@app/features/persona/commands/PersonaCommands');
const {PersonaStore} = await import('./PersonaStore');
const {addTestPersona} = await import('@app/features/persona/state/__fixtures__/PersonaTestFixtures');

const SETTINGS = '/users/@me/personas/settings';
const STORED_SETTINGS = {
	active_persona_mode: 'last',
	active_persona_scope: 'global',
	multi_persona_reactions: true,
	active_persona_id: null,
	is_latched: false,
	display_tag_text: '',
	display_tag_icon: null,
};

interface Deferred<T> {
	promise: Promise<T>;
	resolve: (value: T) => void;
}

function deferred<T>(): Deferred<T> {
	let resolve!: (value: T) => void;
	const promise = new Promise<T>((res) => {
		resolve = res;
	});
	return {promise, resolve};
}

function settingsPatches(): Array<Record<string, unknown>> {
	return http.patch.mock.calls
		.filter(([url]) => url === SETTINGS)
		.map(([, options]) => (options as {body: Record<string, unknown>}).body);
}

// tyne-chat/tyne#1140: the account's persona mode ("Last used" or "Manual") changed to "Manual" by
// itself. Choosing or clearing a persona sent the store's mode along, which before the settings
// load (or after their request failed) is the default, "manual", and so overwrote the account's on
// every device. The mode now goes out only when the person changes it.
describe('PersonaStore: the persona mode is sent only when it changes (tyne-chat/tyne#1140)', () => {
	beforeEach(() => {
		PersonaStore.reset();
		for (const mock of [http.get, http.post, http.patch, http.put, http.delete]) {
			mock.mockReset();
			mock.mockResolvedValue({ok: true, status: 200, body: {}});
		}
	});

	it('a pick while the settings are still loading leaves the mode out', async () => {
		const settings = deferred<unknown>();
		http.get.mockReturnValueOnce(settings.promise);
		const alice = addTestPersona(PersonaStore, {name: 'Alice'});
		const loading = PersonaCommands.fetchPersonaSettings();

		await PersonaStore.setActivePersona(alice.id, true);

		expect(settingsPatches()).toEqual([{active_persona_id: alice.id, is_latched: true}]);
		settings.resolve({ok: true, status: 200, body: STORED_SETTINGS});
		await loading;
		expect(PersonaStore.activePersonaMode).toBe('last');
	});

	it('a bare tag typed after the settings failed to load leaves the mode out', async () => {
		http.get.mockRejectedValueOnce(new Error('network'));
		const alice = addTestPersona(PersonaStore, {name: 'Alice', persona_tags: [{prefix: 'a:'}]});
		await PersonaCommands.fetchPersonaSettings();

		expect(PersonaStore.handleInChatCommand('one', 'a:')).toEqual({isCommand: true, handled: true});

		await vi.waitFor(() => expect(settingsPatches()).toHaveLength(1));
		expect(settingsPatches()[0]).toEqual({active_persona_id: alice.id, is_latched: true});
	});

	it('a pick after the settings loaded leaves the mode out too', async () => {
		http.get.mockResolvedValueOnce({ok: true, status: 200, body: STORED_SETTINGS});
		const alice = addTestPersona(PersonaStore, {name: 'Alice'});
		await PersonaCommands.fetchPersonaSettings();

		await PersonaStore.setActivePersona(alice.id, true);

		expect(settingsPatches()).toEqual([{active_persona_id: alice.id, is_latched: true}]);
	});

	it('"Last used" following a tagged message moves the selection without sending the mode', async () => {
		http.get.mockResolvedValueOnce({ok: true, status: 200, body: STORED_SETTINGS});
		const alice = addTestPersona(PersonaStore, {name: 'Alice', persona_tags: [{prefix: 'a:'}]});
		await PersonaCommands.fetchPersonaSettings();

		PersonaStore.matchOutgoingMessage('one', 'a: hello');

		await vi.waitFor(() => expect(settingsPatches()).toHaveLength(1));
		expect(settingsPatches()[0]).toEqual({active_persona_id: alice.id, is_latched: true});
		expect(PersonaStore.activePersonaMode).toBe('last');
	});

	it('clearing the selection leaves the mode out', async () => {
		const alice = addTestPersona(PersonaStore, {name: 'Alice'});
		http.get.mockResolvedValueOnce({
			ok: true,
			status: 200,
			body: {...STORED_SETTINGS, active_persona_id: alice.id, is_latched: true},
		});
		await PersonaCommands.fetchPersonaSettings();

		await PersonaStore.unlatch();
		PersonaStore.removePersona(alice.id);

		expect(settingsPatches()).toEqual([{is_latched: false, active_persona_id: null}]);
	});

	it('a pick that changes the mode sends it', async () => {
		const alice = addTestPersona(PersonaStore, {name: 'Alice'});

		await PersonaStore.setActivePersona(alice.id, true, 'last');

		expect(settingsPatches()).toEqual([{active_persona_id: alice.id, is_latched: true, active_persona_mode: 'last'}]);
	});

	it('changing the mode in settings sends it', async () => {
		http.get.mockResolvedValueOnce({ok: true, status: 200, body: STORED_SETTINGS});
		await PersonaCommands.fetchPersonaSettings();

		await PersonaStore.setActivePersonaMode('manual');

		expect(settingsPatches()).toHaveLength(1);
		expect(settingsPatches()[0]).toMatchObject({active_persona_mode: 'manual'});
	});
});
