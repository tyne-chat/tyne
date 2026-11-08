// SPDX-License-Identifier: AGPL-3.0-or-later
// @vitest-environment happy-dom

import type {GatewayHandlerContext} from '@app/features/gateway/events/EventRouter';
import {installVoiceMenuTestBootstrap} from '@app/features/ui/action_menu/items/__fixtures__/VoiceMenuTestBootstrap';
import type {PersonaResponse} from '@fluxer/schema/src/domains/persona/PersonaApiSchemas';
import {beforeEach, describe, expect, it, vi} from 'vitest';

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
		isHydrated: () => true,
	},
}));

vi.mock('@app/features/messaging/state/MessagingMessages', () => ({
	default: {
		handlePersonaUpdate: vi.fn(),
		handleAuthorDisplayTagUpdate: vi.fn(),
		getPersonaIdsByAuthor: vi.fn(() => []),
	},
}));

installVoiceMenuTestBootstrap();

// Upstream's counted sets import each other in a cycle (CountedSetManager → … → MessagingMessage →
// MessagePollVotes, which extends CountedSetManager). The app's start-up loads MessagingMessage first;
// so does this test, which would otherwise reach the cycle through MessageReactions (tyne-chat/tyne#1204).
await import('@app/features/messaging/models/MessagingMessage');
const {normalizeSubprofile, PersonaStore} = await import('../state/PersonaStore');
const {
	handleGuildPersonasDirty,
	handleUserPersonaCreate,
	handleUserPersonaDelete,
	handleUserPersonasUpdate,
	handleUserPersonaSettingsUpdate,
	handleUserPersonaUpdate,
} = await import('./PersonaEvents');
const MessageReactions = (await import('@app/features/messaging/state/MessageReactions')).default;
const Messages = (await import('@app/features/messaging/state/MessagingMessages')).default;

const mockContext = {} as GatewayHandlerContext;

const samplePersona: PersonaResponse = {
	id: '1540000000000000001',
	name: 'Gateway Persona 1',
	avatar_hash: '2e2af845',
	banner_hash: null,
	pronouns: 'they/them',
	color: 0x112233,
	bio: 'Created via gateway',
	auto_tag_disabled: false,
	persona_tags: [{prefix: 'g1:', suffix: ''}],
	signature_emojis: [],
	use_count: 5,
	last_used_at_ms: null,
	visibility: 'unlisted',
	external_uuid: null,
	created_at: '2026-01-01T00:00:00Z',
	updated_at: '2026-01-01T00:00:00Z',
};

const samplePersona2: PersonaResponse = {
	id: '1540000000000000002',
	name: 'Gateway Persona 2',
	avatar_hash: null,
	banner_hash: null,
	pronouns: 'she/her',
	color: null,
	bio: null,
	auto_tag_disabled: true,
	persona_tags: [],
	signature_emojis: [],
	use_count: 0,
	last_used_at_ms: null,
	visibility: 'public',
	external_uuid: null,
	created_at: '2026-01-01T00:00:00Z',
	updated_at: '2026-01-01T00:00:00Z',
};

// Tests for real-time WebSocket Gateway event handlers that keep the client-side
// PersonaStore in sync when personas are modified on other tabs, mobile clients, or via API.
describe('PersonaEvents', () => {
	beforeEach(() => {
		PersonaStore.reset();
		vi.clearAllMocks();
	});

	// Verifies that a USER_PERSONA_CREATE gateway dispatch pushes the new persona into
	// PersonaStore so it immediately becomes selectable in the picker without reloading.
	it('handles USER_PERSONA_CREATE by upserting persona into store', () => {
		expect(PersonaStore.personas.find((p) => p.id === samplePersona.id)).toBeUndefined();

		handleUserPersonaCreate(samplePersona, mockContext);

		const stored = PersonaStore.personas.find((p) => p.id === samplePersona.id);
		expect(stored).toBeDefined();
		expect(stored?.name).toBe('Gateway Persona 1');
	});

	it('handles USER_PERSONA_CREATE with wrapped { persona } payload from API', () => {
		expect(PersonaStore.personas.find((p) => p.id === samplePersona2.id)).toBeUndefined();

		handleUserPersonaCreate({persona: samplePersona2}, mockContext);

		const stored = PersonaStore.personas.find((p) => p.id === samplePersona2.id);
		expect(stored).toBeDefined();
		expect(stored?.name).toBe('Gateway Persona 2');
	});

	// Verifies that a USER_PERSONA_UPDATE gateway dispatch updates the persona in-place
	// in PersonaStore, updating active UI components reactively.
	it('handles USER_PERSONA_UPDATE by updating existing persona in store', () => {
		handleUserPersonaCreate(samplePersona, mockContext);

		const updatedPersona: PersonaResponse = {
			...samplePersona,
			name: 'Updated Gateway Persona',
			bio: 'Updated bio',
		};

		handleUserPersonaUpdate(updatedPersona, mockContext);

		const stored = PersonaStore.personas.find((p) => p.id === samplePersona.id);
		expect(stored?.name).toBe('Updated Gateway Persona');
		expect(stored?.bio).toBe('Updated bio');
	});

	it('handles USER_PERSONA_UPDATE with wrapped { persona } payload from API', () => {
		handleUserPersonaCreate(samplePersona, mockContext);

		const updatedPersona: PersonaResponse = {
			...samplePersona,
			name: 'Updated Via Wrapped Payload',
		};

		handleUserPersonaUpdate({persona: updatedPersona}, mockContext);

		const stored = PersonaStore.personas.find((p) => p.id === samplePersona.id);
		expect(stored?.name).toBe('Updated Via Wrapped Payload');
	});

	// Verifies that a USER_PERSONA_DELETE gateway dispatch removes the persona and unlatches
	// it if it was currently selected.
	it('handles USER_PERSONA_DELETE by removing persona from store', () => {
		handleUserPersonaCreate(samplePersona, mockContext);
		expect(PersonaStore.personas.find((p) => p.id === samplePersona.id)).toBeDefined();

		handleUserPersonaDelete({id: samplePersona.id}, mockContext);

		expect(PersonaStore.personas.find((p) => p.id === samplePersona.id)).toBeUndefined();
	});

	it('handles USER_PERSONA_DELETE with { persona_id } payload from API', () => {
		handleUserPersonaCreate(samplePersona, mockContext);
		expect(PersonaStore.personas.find((p) => p.id === samplePersona.id)).toBeDefined();

		handleUserPersonaDelete({persona_id: samplePersona.id}, mockContext);

		expect(PersonaStore.personas.find((p) => p.id === samplePersona.id)).toBeUndefined();
	});

	// Verifies that a USER_PERSONAS_UPDATE gateway dispatch (sent after bulk import or mass sync)
	// atomically replaces the entire personas array in PersonaStore.
	it('handles USER_PERSONAS_UPDATE by setting the entire list of personas', () => {
		handleUserPersonaCreate(samplePersona, mockContext);
		expect(PersonaStore.personas).toHaveLength(1);

		handleUserPersonasUpdate([samplePersona, samplePersona2], mockContext);

		expect(PersonaStore.personas).toHaveLength(2);
		expect(PersonaStore.personas.find((p) => p.id === samplePersona.id)?.name).toBe('Gateway Persona 1');
		expect(PersonaStore.personas.find((p) => p.id === samplePersona2.id)?.name).toBe('Gateway Persona 2');
	});

	it('handles USER_PERSONAS_UPDATE with wrapped { personas } payload from API', () => {
		handleUserPersonasUpdate({personas: [samplePersona, samplePersona2]}, mockContext);

		expect(PersonaStore.personas).toHaveLength(2);
		expect(PersonaStore.personas.find((p) => p.id === samplePersona.id)?.name).toBe('Gateway Persona 1');
		expect(PersonaStore.personas.find((p) => p.id === samplePersona2.id)?.name).toBe('Gateway Persona 2');
	});

	it('handles USER_PERSONA_SETTINGS_UPDATE by updating persona settings in PersonaStore', () => {
		expect(PersonaStore.activePersonaMode).toBe('manual');
		expect(PersonaStore.displayTagText).toBe('');
		expect(PersonaStore.displayTagIcon).toBeNull();

		handleUserPersonaSettingsUpdate(
			{
				user_id: '1540000000000000001',
				active_persona_mode: 'manual',
				active_persona_scope: 'global',
				active_persona_id: '1540000000000000001',
				is_latched: true,
				display_tag_text: 'SYS',
				display_tag_icon: '3c4d5e6f',
				multi_persona_reactions: false,
			},
			mockContext,
		);

		expect(PersonaStore.activePersonaMode).toBe('manual');
		expect(PersonaStore.activePersonaId).toBe('1540000000000000001');
		expect(PersonaStore.isPersonaLatched).toBe(true);
		expect(PersonaStore.displayTagText).toBe('SYS');
		expect(PersonaStore.displayTagIcon).toBe('3c4d5e6f');
		expect(PersonaStore.multiPersonaReactions).toBe(false);
	});

	it('notifies MessageReactions and Messages on USER_PERSONA_UPDATE', () => {
		const reactionsSpy = vi.spyOn(MessageReactions, 'handlePersonaUpdate');
		const messagesSpy = vi.spyOn(Messages, 'handlePersonaUpdate');

		handleUserPersonaUpdate(samplePersona, mockContext);

		const expectedSubprofile = normalizeSubprofile(samplePersona);
		expect(reactionsSpy).toHaveBeenCalledWith(expectedSubprofile);
		expect(messagesSpy).toHaveBeenCalledWith({persona: expectedSubprofile});
	});

	it('handles GUILD_PERSONAS_DIRTY action update carrying the persona by notifying Messages and MessageReactions', () => {
		const reactionsSpy = vi.spyOn(MessageReactions, 'handlePersonaUpdate');
		const messagesSpy = vi.spyOn(Messages, 'handlePersonaUpdate');

		handleGuildPersonasDirty(
			{
				guild_id: 'guild-1',
				action: 'update',
				persona: samplePersona,
			},
			mockContext,
		);

		const expectedSubprofile = normalizeSubprofile(samplePersona);
		// Not shown here before, so the event alone does not make it remembered.
		expect(PersonaStore.getKnownPersona(samplePersona.id)).toBeNull();
		expect(reactionsSpy).toHaveBeenCalledWith(expectedSubprofile);
		expect(messagesSpy).toHaveBeenCalledWith({persona: expectedSubprofile});
	});

	it('handles GUILD_PERSONAS_DIRTY author display tag update by notifying Messages and MessageReactions', () => {
		const reactionsSpy = vi.spyOn(MessageReactions, 'handleAuthorDisplayTagUpdate');
		const messagesSpy = vi.spyOn(Messages, 'handleAuthorDisplayTagUpdate');

		handleGuildPersonasDirty(
			{
				guild_id: 'guild-1',
				user_id: 'user-123',
				display_tag_text: 'SYS',
				display_tag_icon: '2b3c4d5e',
			},
			mockContext,
		);

		expect(reactionsSpy).toHaveBeenCalledWith({
			userId: 'user-123',
			display_tag_text: 'SYS',
			display_tag_icon: '2b3c4d5e',
		});
		expect(messagesSpy).toHaveBeenCalledWith({
			userId: 'user-123',
			display_tag_text: 'SYS',
			display_tag_icon: '2b3c4d5e',
		});
	});
});
