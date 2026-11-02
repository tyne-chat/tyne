// SPDX-License-Identifier: AGPL-3.0-or-later
// @vitest-environment happy-dom

import {ForkEndpoints} from '@app/features/app/constants/ForkEndpoints';
import {http} from '@app/features/platform/transport/RestTransport';
import {HttpError} from '@app/features/platform/types/EndpointError';
import {installVoiceMenuTestBootstrap} from '@app/features/ui/action_menu/items/__fixtures__/VoiceMenuTestBootstrap';
import type {
	PersonaCreateRequest,
	PersonaResponse,
	PublicPersonaResponse,
} from '@fluxer/schema/src/domains/persona/PersonaApiSchemas';
import {reaction} from 'mobx';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

vi.mock('@lingui/core/macro', () => {
	const descriptor = (value: unknown): unknown => (typeof value === 'string' ? {message: value} : value);
	return {msg: descriptor, t: descriptor, plural: () => '', select: () => '', selectOrdinal: () => ''};
});
vi.mock('@lingui/react/macro', () => ({
	Trans: () => null,
	useLingui: () => ({i18n: {_: (descriptor: {message?: string}) => descriptor.message ?? '', locale: 'en'}}),
}));

vi.mock('@app/features/user/state/UserSettings', () => ({
	default: {
		getSubPreference: () => undefined,
		setSubPreference: () => Promise.resolve(),
		isHydrated: true,
	},
}));

installVoiceMenuTestBootstrap();

// Upstream's counted sets import each other in a cycle (CountedSetManager → … → MessagingMessage →
// MessagePollVotes, which extends CountedSetManager). The app's start-up loads MessagingMessage first;
// so does this test, which would otherwise reach the cycle through MessageReactions (tyne-chat/tyne#1204).
await import('@app/features/messaging/models/MessagingMessage');
const PersonaCommands = await import('./PersonaCommands');
const {PersonaStore} = await import('../state/PersonaStore');
const {default: EmojiPins} = await import('@app/features/emoji/state/EmojiPins');

vi.mock('@app/features/platform/transport/RestTransport', () => ({
	http: {
		get: vi.fn(),
		post: vi.fn(),
		patch: vi.fn(),
		delete: vi.fn(),
		configure: vi.fn(),
	},
}));

vi.mock('@app/features/ui/commands/ToastCommands', () => ({
	createToast: vi.fn(),
	success: vi.fn(),
	error: vi.fn(),
}));

describe('PersonaCommands', () => {
	beforeEach(() => {
		PersonaStore.reset();
		vi.clearAllMocks();
	});

	afterEach(() => {
		vi.restoreAllMocks();
	});

	describe('fetchPersonas', () => {
		it('fetches personas from REST API and updates PersonaStore', async () => {
			const mockPersonas: Array<PersonaResponse> = [
				{
					id: '1540000000000000001',
					name: 'Alice',
					avatar_hash: '2e2af845',
					banner_hash: null,
					pronouns: 'she/her',
					color: 0x123456,
					bio: 'Alice bio',
					auto_tag_disabled: false,
					persona_tags: [{prefix: '[', suffix: ']'}],
					signature_emojis: [],
					use_count: 5,
					last_used_at_ms: '1700000000000',
					visibility: 'unlisted',
					external_uuid: null,
					created_at: '2026-01-01T00:00:00Z',
					updated_at: '2026-01-01T00:00:00Z',
				},
			];

			vi.mocked(http.get).mockResolvedValueOnce({
				ok: true,
				status: 200,
				body: mockPersonas,
			} as any);

			const result = await PersonaCommands.fetchPersonas();
			expect(http.get).toHaveBeenCalledWith(ForkEndpoints.USER_PERSONAS);
			expect(result).toEqual(mockPersonas);
			expect(PersonaStore.personas.length).toBe(1);
			expect(PersonaStore.personas[0].name).toBe('Alice');
		});

		it('returns empty array on failure without crashing', async () => {
			vi.mocked(http.get).mockResolvedValueOnce({
				ok: false,
				status: 500,
				body: null,
			} as any);

			const result = await PersonaCommands.fetchPersonas();
			expect(result).toEqual([]);
		});

		it('returns empty array when http request throws an error', async () => {
			vi.mocked(http.get).mockRejectedValueOnce(new Error('Network failure'));

			const result = await PersonaCommands.fetchPersonas();
			expect(result).toEqual([]);
		});

		it('replaces existing personas and clears them when server returns an empty array', async () => {
			PersonaCommands.resetFetchPersonasCooldown();
			PersonaStore.upsertPersona({
				id: 'old_persona',
				name: 'Old Persona',
			} as any);
			expect(PersonaStore.personas.length).toBe(1);

			vi.mocked(http.get).mockResolvedValueOnce({
				ok: true,
				status: 200,
				body: [],
			} as any);

			const result = await PersonaCommands.fetchPersonas(true);
			expect(result).toEqual([]);
			expect(PersonaStore.personas.length).toBe(0);
		});

		it('bypasses cooldown when force is true', async () => {
			vi.mocked(http.get).mockResolvedValue({
				ok: true,
				status: 200,
				body: [],
			} as any);

			// First call
			await PersonaCommands.fetchPersonas(true);
			expect(http.get).toHaveBeenCalledTimes(1);

			// Immediate second call with force=true should call http.get again despite cooldown
			await PersonaCommands.fetchPersonas(true);
			expect(http.get).toHaveBeenCalledTimes(2);
		});
	});

	describe('fetchPersonaSettings', () => {
		it('fetches persona settings from REST API and updates PersonaStore', async () => {
			const mockSettings = {
				user_id: '1540000000000000001',
				active_persona_mode: 'manual',
				active_persona_id: '1540000000000000001',
				is_latched: true,
				display_tag_text: 'SYS',
				display_tag_icon: '19191919',
			};

			vi.mocked(http.get).mockResolvedValueOnce({
				ok: true,
				status: 200,
				body: mockSettings,
			} as any);

			const result = await PersonaCommands.fetchPersonaSettings();
			expect(http.get).toHaveBeenCalledWith(ForkEndpoints.USER_PERSONA_SETTINGS);
			expect(result).toEqual(mockSettings);
			expect(PersonaStore.activePersonaMode).toBe('manual');
			expect(PersonaStore.activePersonaId).toBe('1540000000000000001');
			expect(PersonaStore.isPersonaLatched).toBe(true);
			expect(PersonaStore.displayTagText).toBe('SYS');
			expect(PersonaStore.displayTagIcon).toBe('19191919');
		});

		it('returns null on failure without crashing', async () => {
			vi.mocked(http.get).mockResolvedValueOnce({
				ok: false,
				status: 500,
				body: null,
			} as any);

			const result = await PersonaCommands.fetchPersonaSettings();
			expect(result).toBeNull();
		});

		it('returns null when http request throws an error', async () => {
			vi.mocked(http.get).mockRejectedValueOnce(new Error('Network failure'));

			const result = await PersonaCommands.fetchPersonaSettings();
			expect(result).toBeNull();
		});
	});

	describe('createPersona', () => {
		it('creates persona via POST and upserts to store', async () => {
			const request: PersonaCreateRequest = {
				name: 'Bob',
				visibility: 'public',
				persona_tags: [{prefix: 'b:'}],
			};

			const createdResponse: PersonaResponse = {
				id: '1540000000000000002',
				name: 'Bob',
				avatar_hash: null,
				banner_hash: null,
				pronouns: null,
				color: null,
				bio: null,
				auto_tag_disabled: false,
				persona_tags: [{prefix: 'b:'}],
				signature_emojis: [],
				use_count: 0,
				last_used_at_ms: null,
				visibility: 'public',
				external_uuid: null,
				created_at: '2026-01-01T00:00:00Z',
				updated_at: '2026-01-01T00:00:00Z',
			};

			vi.mocked(http.post).mockResolvedValueOnce({
				ok: true,
				status: 201,
				body: createdResponse,
			} as any);

			const res = await PersonaCommands.createPersona(request);
			expect(http.post).toHaveBeenCalledWith(ForkEndpoints.USER_PERSONAS, {body: request});
			expect(res).toEqual(createdResponse);
			expect(PersonaStore.personas.length).toBe(1);
			expect(PersonaStore.personas[0].id).toBe('1540000000000000002');
			expect(PersonaStore.personas[0].visibility).toBe('public');
		});

		// When the REST API rejects the creation request (e.g. limit reached, duplicate tag, or validation failure),
		// createPersona extracts the specific human-readable error message provided in the API response JSON.
		it('throws an error with message from response body on failure', async () => {
			vi.mocked(http.post).mockResolvedValueOnce({
				ok: false,
				status: 400,
				body: {message: 'Persona limit reached'},
			} as any);

			await expect(PersonaCommands.createPersona({name: 'Over limit'})).rejects.toThrow('Persona limit reached');
		});

		// If the server returns a non-200 status without a valid error body (e.g. proxy gateway failure or 500 error),
		// it falls back to a standardized error string including the HTTP status code.
		it('throws fallback error message when response has no body', async () => {
			vi.mocked(http.post).mockResolvedValueOnce({
				ok: false,
				status: 500,
				body: null,
			} as any);

			await expect(PersonaCommands.createPersona({name: 'Server error'})).rejects.toThrow(
				'Failed to create persona: status 500',
			);
		});
	});

	describe('updatePersona', () => {
		it('updates persona via PATCH and updates store', async () => {
			// Seed store
			PersonaStore.upsertPersona({
				id: '1540000000000000001',
				name: 'Old Name',
				visibility: 'unlisted',
			} as any);

			const updatedResponse: PersonaResponse = {
				id: '1540000000000000001',
				name: 'New Name',
				avatar_hash: null,
				banner_hash: null,
				pronouns: null,
				color: null,
				bio: null,
				auto_tag_disabled: false,
				persona_tags: [],
				signature_emojis: [],
				use_count: 0,
				last_used_at_ms: null,
				visibility: 'private',
				external_uuid: null,
				created_at: '2026-01-01T00:00:00Z',
				updated_at: '2026-01-02T00:00:00Z',
			};

			vi.mocked(http.patch).mockResolvedValueOnce({
				ok: true,
				status: 200,
				body: updatedResponse,
			} as any);

			const res = await PersonaCommands.updatePersona('1540000000000000001', {
				name: 'New Name',
				visibility: 'private',
			});

			expect(http.patch).toHaveBeenCalledWith(ForkEndpoints.USER_PERSONA('1540000000000000001'), {
				body: {name: 'New Name', visibility: 'private'},
			});
			expect(res.name).toBe('New Name');
			expect(PersonaStore.personas[0].name).toBe('New Name');
			expect(PersonaStore.personas[0].visibility).toBe('private');
		});

		it('throws an error when update fails', async () => {
			vi.mocked(http.patch).mockResolvedValueOnce({
				ok: false,
				status: 400,
				body: {message: 'Duplicate tag'},
			} as any);

			await expect(PersonaCommands.updatePersona('1540000000000000001', {name: 'New Name'})).rejects.toThrow(
				'Duplicate tag',
			);
		});

		// Updating persona attributes (name, avatar, bio, tags) must invalidate the client-side
		// publicPersonaCache for this persona so that other users viewing profile popouts/cards
		// receive the fresh data on the next fetch rather than stale cached values.
		it('invalidates public persona cache when updating', async () => {
			const publicData: PublicPersonaResponse = {
				id: '1540000000000000001',
				name: 'Old Name',
				avatar_hash: null,
				banner_hash: null,
				pronouns: null,
				color: null,
				bio: null,
				visibility: 'public',
			};
			vi.mocked(http.get).mockResolvedValueOnce({ok: true, status: 200, body: publicData} as any);
			await PersonaCommands.fetchPersonaProfile('user_123', '1540000000000000001');

			vi.mocked(http.patch).mockResolvedValueOnce({
				ok: true,
				status: 200,
				body: {...publicData, name: 'New Name'},
			} as any);

			await PersonaCommands.updatePersona('1540000000000000001', {name: 'New Name'});

			vi.mocked(http.get).mockResolvedValueOnce({
				ok: true,
				status: 200,
				body: {...publicData, name: 'New Name'},
			} as any);
			await PersonaCommands.fetchPersonaProfile('user_123', '1540000000000000001');
			expect(http.get).toHaveBeenCalledTimes(2);
		});
	});

	describe('deletePersona', () => {
		it('deletes persona via DELETE and removes from store', async () => {
			PersonaStore.upsertPersona({
				id: '1540000000000000001',
				name: 'Alice',
				visibility: 'unlisted',
			} as any);

			vi.mocked(http.delete).mockResolvedValueOnce({
				ok: true,
				status: 204,
				body: null,
			} as any);

			await PersonaCommands.deletePersona('1540000000000000001');
			expect(http.delete).toHaveBeenCalledWith(ForkEndpoints.USER_PERSONA('1540000000000000001'));
			expect(PersonaStore.personas.length).toBe(0);
		});

		// Deletion is designed to be idempotent: if a persona was already deleted on the server
		// (e.g. concurrent deletion or out-of-order sync returning 404), the client should still
		// cleanly remove it from the local store and succeed without throwing an unhandled error.
		it('does not throw when delete returns 404 (already deleted)', async () => {
			PersonaStore.upsertPersona({
				id: '1540000000000000001',
				name: 'Alice',
				visibility: 'unlisted',
			} as any);

			vi.mocked(http.delete).mockResolvedValueOnce({
				ok: false,
				status: 404,
				body: null,
			} as any);

			await expect(PersonaCommands.deletePersona('1540000000000000001')).resolves.toBeUndefined();
			expect(PersonaStore.personas.length).toBe(0);
		});

		// Unexpected server errors (5xx/4xx other than 404) must reject with an error so that UI callers
		// can display an error toast or prompt the user.
		it('throws an error when delete fails with non-404 status', async () => {
			vi.mocked(http.delete).mockResolvedValueOnce({
				ok: false,
				status: 500,
				body: null,
			} as any);

			await expect(PersonaCommands.deletePersona('1540000000000000001')).rejects.toThrow(
				'Failed to delete persona: status 500',
			);
		});

		// Deleting a persona must evict its entry from publicPersonaCache so future lookups do not
		// serve stale data from memory.
		it('invalidates public persona cache when deleting', async () => {
			const publicData: PublicPersonaResponse = {
				id: '1540000000000000001',
				name: 'To Delete',
				avatar_hash: null,
				banner_hash: null,
				pronouns: null,
				color: null,
				bio: null,
				visibility: 'public',
			};
			vi.mocked(http.get).mockResolvedValueOnce({ok: true, status: 200, body: publicData} as any);
			await PersonaCommands.fetchPersonaProfile('user_123', '1540000000000000001');

			vi.mocked(http.delete).mockResolvedValueOnce({ok: true, status: 204, body: null} as any);
			await PersonaCommands.deletePersona('1540000000000000001');

			vi.mocked(http.get).mockResolvedValueOnce({ok: false, status: 404, body: null} as any);
			await PersonaCommands.fetchPersonaProfile('user_123', '1540000000000000001');
			expect(http.get).toHaveBeenCalledTimes(2);
		});
	});

	describe('importPersonas', () => {
		it('imports personas by sending personas array directly in request body', async () => {
			const toImport: Array<PersonaCreateRequest> = [
				{
					name: 'Imported 1',
					visibility: 'unlisted',
				},
				{
					name: 'Imported 2',
					visibility: 'public',
				},
			];

			const importedResponses: Array<PersonaResponse> = [
				{
					id: '1540000000000000010',
					name: 'Imported 1',
					avatar_hash: null,
					banner_hash: null,
					pronouns: null,
					color: null,
					bio: null,
					auto_tag_disabled: false,
					persona_tags: [],
					signature_emojis: [],
					use_count: 0,
					last_used_at_ms: null,
					visibility: 'unlisted',
					external_uuid: null,
					created_at: '2026-01-01T00:00:00Z',
					updated_at: '2026-01-01T00:00:00Z',
				},
				{
					id: '1540000000000000011',
					name: 'Imported 2',
					avatar_hash: null,
					banner_hash: null,
					pronouns: null,
					color: null,
					bio: null,
					auto_tag_disabled: false,
					persona_tags: [],
					signature_emojis: [],
					use_count: 0,
					last_used_at_ms: null,
					visibility: 'public',
					external_uuid: null,
					created_at: '2026-01-01T00:00:00Z',
					updated_at: '2026-01-01T00:00:00Z',
				},
			];

			vi.mocked(http.post).mockResolvedValueOnce({
				ok: true,
				status: 200,
				body: importedResponses,
			} as any);

			const result = await PersonaCommands.importPersonas(toImport);

			expect(http.post).toHaveBeenCalledWith(ForkEndpoints.USER_PERSONA_IMPORT, {
				body: toImport,
			});
			expect(result).toHaveLength(2);
			expect(PersonaStore.personas).toHaveLength(2);
			expect(PersonaStore.personas[0].name).toBe('Imported 1');
			expect(PersonaStore.personas[1].name).toBe('Imported 2');
		});

		it('throws an error when import request fails', async () => {
			vi.mocked(http.post).mockResolvedValueOnce({
				ok: false,
				status: 400,
				body: {message: 'Too many personas'},
			} as any);

			await expect(PersonaCommands.importPersonas([{name: 'Test'}])).rejects.toThrow('Too many personas');
		});

		// "Replace all" is one request: the server deletes the old personas in the write that brings in
		// the new ones, so this side deletes nothing itself (tyne-chat/tyne#359).
		describe('replacing', () => {
			const personaResponse = (id: string, name: string): PersonaResponse => ({
				id,
				name,
				avatar_hash: null,
				banner_hash: null,
				pronouns: null,
				color: null,
				bio: null,
				auto_tag_disabled: false,
				persona_tags: [],
				signature_emojis: [],
				use_count: 0,
				last_used_at_ms: null,
				visibility: 'unlisted',
				external_uuid: null,
				created_at: '2026-01-01T00:00:00Z',
				updated_at: '2026-01-01T00:00:00Z',
			});
			const OLD_A = '1540000000000000020';
			const OLD_B = '1540000000000000021';

			beforeEach(() => {
				EmojiPins.reset();
				PersonaStore.setPersonas([personaResponse(OLD_A, 'Old A'), personaResponse(OLD_B, 'Old B')]);
				EmojiPins.pinEmoji('unicode:fox', OLD_A);
				EmojiPins.pinEmoji('unicode:owl', OLD_B);
			});

			it('sends one request and drops the replaced personas, with their pins in one change', async () => {
				const imported = [personaResponse('1540000000000000030', 'New')];
				vi.mocked(http.post).mockResolvedValueOnce({ok: true, status: 200, body: imported} as any);
				const pinChanges = vi.fn();
				const stop = reaction(() => EmojiPins.personaPinnedEmojis, pinChanges);

				await PersonaCommands.importPersonas([{name: 'New'}], {replace: true});
				stop();

				expect(http.post).toHaveBeenCalledTimes(1);
				expect(http.post).toHaveBeenCalledWith(ForkEndpoints.USER_PERSONA_IMPORT, {
					body: [{name: 'New'}],
					query: {replace: true},
				});
				expect(http.delete).not.toHaveBeenCalled();
				expect(PersonaStore.personas.map((p) => p.name)).toEqual(['New']);
				expect(EmojiPins.getPersonaPinnedEmojiKeys(OLD_A)).toEqual([]);
				expect(EmojiPins.getPersonaPinnedEmojiKeys(OLD_B)).toEqual([]);
				expect(pinChanges).toHaveBeenCalledTimes(1);
			});

			it('keeps the personas and their pins when the server refuses the import', async () => {
				vi.mocked(http.post).mockResolvedValueOnce({
					ok: false,
					status: 400,
					body: {code: 'DUPLICATE_PERSONA_TAG', message: 'This tag is already taken.'},
				} as any);

				await expect(PersonaCommands.importPersonas([{name: 'New'}], {replace: true})).rejects.toThrow();

				expect(http.delete).not.toHaveBeenCalled();
				expect(PersonaStore.personas.map((p) => p.name)).toEqual(['Old A', 'Old B']);
				expect(EmojiPins.getPersonaPinnedEmojiKeys(OLD_A)).toEqual(['unicode:fox']);
			});
		});
	});

	describe('fetchPersonaProfile', () => {
		const publicData: PublicPersonaResponse = {
			id: '1540000000000000099',
			name: 'Public Alice',
			avatar_hash: null,
			banner_hash: null,
			pronouns: 'she/her',
			color: null,
			bio: 'Extended biography here',
			visibility: 'public',
		};

		it('caches a profile so opening it again does not ask again', async () => {
			vi.mocked(http.get).mockResolvedValueOnce({ok: true, status: 200, body: publicData} as any);

			const first = await PersonaCommands.fetchPersonaProfile('user_123', '1540000000000000099');
			expect(first).toEqual({status: 'ready', profile: publicData});

			const second = await PersonaCommands.fetchPersonaProfile('user_123', '1540000000000000099');
			expect(second).toEqual({status: 'ready', profile: publicData});
			expect(http.get).toHaveBeenCalledTimes(1);
		});

		// The server refuses a private persona with its own code, so the card can say the profile is
		// private. The transport throws on a refusal; both shapes of that answer are recognised.
		it('reports a private persona as private, and remembers it', async () => {
			vi.mocked(http.get).mockRejectedValueOnce(
				new HttpError({
					method: 'GET',
					path: '/users/user_123/personas/1540000000000000077',
					status: 403,
					body: {code: 'PRIVATE_PERSONA', message: 'This persona’s profile is private'},
				} as any),
			);

			expect(await PersonaCommands.fetchPersonaProfile('user_123', '1540000000000000077')).toEqual({
				status: 'private',
			});
			expect(await PersonaCommands.fetchPersonaProfile('user_123', '1540000000000000077')).toEqual({
				status: 'private',
			});
			expect(http.get).toHaveBeenCalledTimes(1);

			vi.mocked(http.get).mockResolvedValueOnce({ok: false, status: 403, body: {code: 'PRIVATE_PERSONA'}} as any);
			expect(await PersonaCommands.fetchPersonaProfile('user_123', '1540000000000000078')).toEqual({
				status: 'private',
			});
		});

		it('does not take another refusal for a private persona', async () => {
			vi.mocked(http.get).mockRejectedValueOnce(
				new HttpError({method: 'GET', path: '/x', status: 403, body: {code: 'MISSING_ACCESS'}} as any),
			);
			expect(await PersonaCommands.fetchPersonaProfile('user_123', '1540000000000000079')).toEqual({
				status: 'unavailable',
			});
		});

		// A persona that is gone, or a request that failed, is asked for again next time.
		it('reports unavailable for an unknown persona or a failed request, without remembering it', async () => {
			vi.mocked(http.get).mockResolvedValueOnce({ok: false, status: 404, body: null} as any);
			expect(await PersonaCommands.fetchPersonaProfile('user_123', 'nonexistent')).toEqual({status: 'unavailable'});

			vi.mocked(http.get).mockRejectedValueOnce(new Error('Network error'));
			expect(await PersonaCommands.fetchPersonaProfile('user_123', 'nonexistent')).toEqual({status: 'unavailable'});
			expect(http.get).toHaveBeenCalledTimes(2);
		});
	});

	// The HTTP client throws HttpError for a refused request (its default `strict` mode), with only the
	// method and path as its message; the server's explanation is in the body.
	describe('when the server refuses a request', () => {
		const refused = (method: 'POST' | 'PATCH' | 'DELETE', status: number, body: unknown) =>
			new HttpError({method, path: '/users/@me/personas', status, body});

		it("shows the server's message for a refused save", async () => {
			const message = "Tag pair '[text]' is already in use by persona 'Alice'";
			vi.mocked(http.post).mockRejectedValueOnce(refused('POST', 400, {code: 'DUPLICATE_PERSONA_TAG', message}));

			const err = await PersonaCommands.createPersona({name: 'Bob'}).catch((e: unknown) => e);

			expect(err).toBeInstanceOf(PersonaCommands.PersonaRequestError);
			expect(PersonaCommands.personaErrorMessage(err, 'Failed to save persona')).toBe(message);
		});

		it('falls back to the given text when the server sent no message', async () => {
			vi.mocked(http.patch).mockRejectedValueOnce(refused('PATCH', 502, null));

			const err = await PersonaCommands.updatePersona('p1', {name: 'Bob'}).catch((e: unknown) => e);

			expect(PersonaCommands.personaErrorMessage(err, 'Failed to save persona')).toBe('Failed to save persona');
		});

		it('shows nothing more for blocked text, which already has its dialog', async () => {
			vi.mocked(http.post).mockRejectedValueOnce(
				refused('POST', 403, {code: 'CONTENT_BLOCKED', message: 'This content was blocked by safety systems.'}),
			);

			const err = await PersonaCommands.importPersonas([{name: 'Bob'}]).catch((e: unknown) => e);

			expect(err).toBeInstanceOf(PersonaCommands.PersonaRequestError);
			expect(PersonaCommands.personaErrorMessage(err, 'Failed to import personas')).toBeNull();
		});

		it('passes on errors that are not refusals, and uses the fallback for them', async () => {
			const offline = new TypeError('Failed to fetch');
			vi.mocked(http.post).mockRejectedValueOnce(offline);

			await expect(PersonaCommands.createPersona({name: 'Bob'})).rejects.toBe(offline);
			expect(PersonaCommands.personaErrorMessage(offline, 'Failed to save persona')).toBe('Failed to save persona');
		});

		it("passes on the server's message when storing a picked image fails", async () => {
			vi.mocked(http.post).mockRejectedValueOnce(refused('POST', 400, {message: 'Image is too large'}));

			const err = await PersonaCommands.uploadPersonaImage('banner', 'data:image/png;base64,AA').catch(
				(e: unknown) => e,
			);

			expect(http.post).toHaveBeenCalledWith(ForkEndpoints.USER_PERSONA_BANNER, {
				body: {banner: 'data:image/png;base64,AA'},
			});
			expect(PersonaCommands.personaErrorMessage(err, 'Failed to upload banner')).toBe('Image is too large');
		});

		it('returns the hash and colour of a stored avatar', async () => {
			vi.mocked(http.post).mockResolvedValueOnce({
				ok: true,
				status: 200,
				headers: {},
				body: {avatar_hash: 'abc', avatar_color: 7},
			});

			await expect(PersonaCommands.uploadPersonaImage('avatar', 'data:image/png;base64,AA')).resolves.toEqual({
				hash: 'abc',
				avatarColor: 7,
			});
			expect(http.post).toHaveBeenCalledWith(ForkEndpoints.USER_PERSONA_AVATAR, {
				body: {avatar: 'data:image/png;base64,AA'},
			});
		});

		it('treats deleting a persona that is already gone as deleted', async () => {
			PersonaStore.setPersonas([{id: 'p1', name: 'Gone'} as unknown as PersonaResponse]);
			vi.mocked(http.delete).mockRejectedValueOnce(refused('DELETE', 404, {code: 'UNKNOWN_PERSONA'}));

			await expect(PersonaCommands.deletePersona('p1')).resolves.toBeUndefined();
			expect(PersonaStore.personas.map((p) => p.id)).not.toContain('p1');
		});

		it('keeps the persona when deleting it fails for another reason', async () => {
			PersonaStore.setPersonas([{id: 'p1', name: 'Kept'} as unknown as PersonaResponse]);
			vi.mocked(http.delete).mockRejectedValueOnce(refused('DELETE', 500, {message: 'Internal error'}));

			await expect(PersonaCommands.deletePersona('p1')).rejects.toBeInstanceOf(PersonaCommands.PersonaRequestError);
			expect(PersonaStore.personas.map((p) => p.id)).toContain('p1');
		});
	});
});
