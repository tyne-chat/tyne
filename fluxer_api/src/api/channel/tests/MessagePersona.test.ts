import {createTestAccount} from '@app/api/auth/tests/AuthTestUtils';
import {ensureSessionStarted, getMessages} from '@app/api/message/tests/MessageTestUtils';
import {type ApiTestHarness, createApiTestHarness} from '@app/api/test/ApiTestHarness';
import {HTTP_STATUS} from '@app/api/test/TestConstants';
import {createBuilder} from '@app/api/test/TestRequestBuilder';
import {MessageTypes} from '@fluxer/constants/src/ChannelConstants';
import {
	MessageRequestSchema,
	MessageUpdateRequestSchema,
} from '@fluxer/schema/src/domains/message/MessageRequestSchemas';
import {type MessageResponse, MessageResponseSchema} from '@fluxer/schema/src/domains/message/MessageResponseSchemas';
import type {NatsConnection} from '@nats-io/transport-node';
import type {INatsConnectionManager} from '@pkgs/nats/src/INatsConnectionManager';
import {afterAll, beforeAll, beforeEach, describe, expect, it} from 'vitest';
import {createChannelID, createGuildID, createMessageID, createPersonaID, createUserID} from '../../BrandedTypes';
import {Message} from '../../models/Message';
import {normalizeMessageSubprofile} from '../services/message/MessageHelpers';
import {MessageResponseDataService} from '../services/message/MessageResponseDataService';

const encoder = new TextEncoder();
const decoder = new TextDecoder();

class FakeConnectionManager implements INatsConnectionManager {
	readonly payloads: Array<Record<string, unknown>> = [];

	async connect(): Promise<void> {}
	async drain(): Promise<void> {}
	isClosed(): boolean {
		return false;
	}

	getConnection(): NatsConnection {
		return {
			request: async (_subject: string, data: Uint8Array) => {
				const payload = JSON.parse(decoder.decode(data)) as Record<string, unknown>;
				this.payloads.push(payload);
				if (payload.op === 'BuildResponses') {
					const messages = payload.messages as Array<Record<string, unknown>>;
					return {
						data: encoder.encode(
							JSON.stringify({
								FoundApiMany: messages.map((m) => ({
									id: String(m.message_id),
									channel_id: String(m.channel_id),
									author: {id: '3', username: 'author', discriminator: '0001', avatar: null, flags: 0},
									type: MessageTypes.DEFAULT,
									flags: 0,
									content: m.content ?? '',
									timestamp: '2026-01-01T00:00:00.000Z',
									edited_timestamp: null,
									pinned: false,
									mention_everyone: false,
									tts: false,
									mentions: [],
									mention_roles: [],
									embeds: [],
									attachments: [],
									stickers: [],
									persona_id: m.persona_id ?? null,
								})),
							}),
						),
					};
				}
				if (payload.op === 'ExtractMentions') {
					const contents = payload.contents as Array<string>;
					return {
						data: encoder.encode(
							JSON.stringify({
								FoundMentions: contents.map((c) => {
									const userMatches = [...c.matchAll(/<@!?(\d+)(?::[a-zA-Z0-9_-]+)?>/g)].map((m) => m[1]);
									return {
										users: userMatches,
										roles: [],
										channels: [],
										everyone: false,
										here: false,
									};
								}),
							}),
						),
					};
				}
				return {
					data: encoder.encode(JSON.stringify({FoundApi: {id: '2', channel_id: '1'}})),
				};
			},
		} as unknown as NatsConnection;
	}
}

describe('MessagePersona Backend Pipeline', () => {
	it('validates MessageRequest with subprofile', () => {
		const parsed = MessageRequestSchema.safeParse({
			content: 'Hello from Alice',
			subprofile: {
				id: 'persona-1',
				name: 'Alice',
				avatar: 'https://example.com/alice.png',
				display_tag_text: 'Wonderland',
				display_tag_icon: 'https://example.com/icon.png',
				system_name: 'The System',
				pronouns: 'she/her',
				color: 0xff0000,
			},
		});

		expect(parsed.success).toBe(true);
		if (parsed.success) {
			expect(parsed.data.subprofile?.name).toBe('Alice');
			expect(parsed.data.subprofile?.display_tag_text).toBe('Wonderland');
			expect(parsed.data.subprofile?.display_tag_icon).toBe('https://example.com/icon.png');
			expect(parsed.data.subprofile?.system_name).toBe('The System');
		}
	});

	it('validates MessageUpdateRequest with subprofile', () => {
		const parsed = MessageUpdateRequestSchema.safeParse({
			content: 'Updated content from Bob',
			subprofile: {
				id: 'persona-2',
				name: 'Bob',
				avatar: 'https://example.com/bob.png',
				system_name: 'The System',
				pronouns: 'he/him',
				color: 0x0000ff,
			},
		});

		expect(parsed.success).toBe(true);
		if (parsed.success) {
			expect(parsed.data.subprofile?.name).toBe('Bob');
		}

		// Also allows clearing subprofile with null
		const cleared = MessageUpdateRequestSchema.safeParse({
			content: 'Reverted to root',
			subprofile: null,
		});
		expect(cleared.success).toBe(true);
		if (cleared.success) {
			expect(cleared.data.subprofile).toBeNull();
		}
	});

	it('validates MessageResponse with subprofile', () => {
		const parsed = MessageResponseSchema.safeParse({
			id: '1546500000000000000',
			channel_id: '1546500000000000001',
			author: {
				id: '1546500000000000002',
				username: 'root_user',
				discriminator: '0001',
				global_name: null,
				avatar: null,
				avatar_color: null,
				flags: 0,
			},
			type: MessageTypes.DEFAULT,
			flags: 0,
			content: 'Hello from Bob',
			timestamp: '2026-01-01T00:00:00.000Z',
			pinned: false,
			mention_everyone: false,
			tts: false,
			mentions: [],
			mention_roles: [],
			subprofile: {
				id: 'persona-2',
				name: 'Bob',
				avatar: null,
				system_name: 'The System',
				pronouns: 'he/him',
				color: 0x0000ff,
				bio: 'Bob bio',
			},
		});

		expect(parsed.success).toBe(true);
		if (parsed.success) {
			expect(parsed.data.subprofile?.name).toBe('Bob');
			expect(parsed.data.author.username).toBe('root_user');
		}
	});

	it('persists and serializes subprofile on Message model', () => {
		const message = new Message({
			channel_id: createChannelID(10n),
			bucket: 0,
			message_id: createMessageID(20n),
			author_id: createUserID(30n),
			type: MessageTypes.DEFAULT,
			webhook_id: null,
			webhook_name: null,
			webhook_avatar_hash: null,
			content: 'Proxied text',
			edited_timestamp: null,
			pinned_timestamp: null,
			flags: 0,
			mention_everyone: false,
			mention_users: null,
			mention_roles: null,
			mention_channels: null,
			attachments: null,
			embeds: null,
			poll: null,
			sticker_items: null,
			message_reference: null,
			message_snapshots: null,
			call: null,
			has_reaction: null,
			version: 1,
			persona_id: createPersonaID(12345n),
		});

		expect(message.personaId).toBe(createPersonaID(12345n));
		const row = message.toRow();
		expect(row.persona_id).toBe(createPersonaID(12345n));
	});

	it('forwards persona_id to NATS svc.messages in buildMessages', async () => {
		const fakeManager = new FakeConnectionManager();
		const service = new MessageResponseDataService(fakeManager);

		const message = new Message({
			channel_id: createChannelID(10n),
			bucket: 0,
			message_id: createMessageID(20n),
			author_id: createUserID(30n),
			type: MessageTypes.DEFAULT,
			webhook_id: null,
			webhook_name: null,
			webhook_avatar_hash: null,
			content: 'Hello!',
			edited_timestamp: null,
			pinned_timestamp: null,
			flags: 0,
			mention_everyone: false,
			mention_users: null,
			mention_roles: null,
			mention_channels: null,
			attachments: null,
			embeds: null,
			poll: null,
			sticker_items: null,
			message_reference: null,
			message_snapshots: null,
			call: null,
			has_reaction: null,
			version: 1,
			persona_id: createPersonaID(12345n),
		});

		const results = await service.buildMessages({
			userId: createUserID(30n),
			messages: [message],
			access: {sourceGuildId: createGuildID(1n), messageHistoryCutoff: null, canReadMessageHistory: true},
		});

		expect(results).toHaveLength(1);
		expect(results[0].subprofile).toEqual({
			id: '12345',
			name: 'Unknown Persona',
			avatar: null,
			avatar_color: null,
			pronouns: null,
			color: null,
		});

		expect(fakeManager.payloads).toHaveLength(1);
		const sentMessages = fakeManager.payloads[0].messages as Array<Record<string, unknown>>;
		expect(sentMessages[0].persona_id).toBe('12345');
	});

	it('extracts underlying user id from persona mention wire format in extractMentions', async () => {
		const fakeManager = new FakeConnectionManager();
		const service = new MessageResponseDataService(fakeManager);

		const result = await service.extractMentions(['Hello <@1481621807877361924:1550229100331794432> and <@123456>']);

		expect(fakeManager.payloads).toHaveLength(1);
		expect(fakeManager.payloads[0].op).toBe('ExtractMentions');
		expect(fakeManager.payloads[0].contents).toEqual([
			'Hello <@1481621807877361924:1550229100331794432> and <@123456>',
		]);

		expect(result).toHaveLength(1);
		expect(result[0].users).toEqual(['1481621807877361924', '123456']);
	});

	describe('normalizeMessageSubprofile', () => {
		it('returns null for nullish input', () => {
			expect(normalizeMessageSubprofile(null)).toBeNull();
			expect(normalizeMessageSubprofile(undefined)).toBeNull();
		});

		it('normalizes complete subprofile data', () => {
			const input = {
				id: 'p-1',
				name: 'Alice',
				avatar: 'https://example.com/avatar.png',
				avatar_color: 0x123456,
				display_tag_text: 'System Tag',
				display_tag_icon: 'https://example.com/icon.png',
				system_name: 'SysName',
				pronouns: 'she/they',
				color: 0xff0000,
				bio: 'Bio text',
			};
			expect(normalizeMessageSubprofile(input)).toEqual({
				id: 'p-1',
				name: 'Alice',
				avatar: 'https://example.com/avatar.png',
				avatar_color: 0x123456,
				banner: null,
				display_tag_text: 'System Tag',
				display_tag_icon: 'https://example.com/icon.png',
				system_name: 'SysName',
				pronouns: 'she/they',
				color: 0xff0000,
				bio: 'Bio text',
			});
		});

		it('falls back between display_tag_text and system_name', () => {
			const tagOnly = normalizeMessageSubprofile({
				id: 'p-1',
				name: 'Alice',
				display_tag_text: 'OnlyTag',
			});
			expect(tagOnly?.display_tag_text).toBe('OnlyTag');
			expect(tagOnly?.system_name).toBe('OnlyTag');

			const sysOnly = normalizeMessageSubprofile({
				id: 'p-1',
				name: 'Alice',
				system_name: 'OnlySys',
			});
			expect(sysOnly?.display_tag_text).toBe('OnlySys');
			expect(sysOnly?.system_name).toBe('OnlySys');
		});
	});
});

describe('Personal Notes Persona Integration', () => {
	let harness: ApiTestHarness;

	beforeAll(async () => {
		harness = await createApiTestHarness();
	});

	beforeEach(async () => {
		await harness.reset();
	});

	afterAll(async () => {
		await harness?.shutdown();
	});

	it('preserves and dynamically hydrates persona subprofile when sending and retrieving a message in personal notes', async () => {
		const account = await createTestAccount(harness);
		await ensureSessionStarted(harness, account.token);
		const personalNotesChannelId = account.userId;

		const persona = await createBuilder<{id: string; name: string; avatar_url: string; system_name: string}>(
			harness,
			account.token,
		)
			.post('/users/@me/personas')
			.body({
				name: 'Alice in Notes',
				avatar_url: 'https://example.com/alice.png',
				system_name: 'Wonderland',
			})
			.expect(HTTP_STATUS.CREATED)
			.execute();

		const subprofile = {
			id: persona.id,
			name: persona.name,
			avatar: persona.avatar_url,
			display_tag_text: persona.system_name,
		};

		const sentMessage = await createBuilder<MessageResponse>(harness, account.token)
			.post(`/channels/${personalNotesChannelId}/messages`)
			.body({
				content: 'Note from Alice',
				subprofile,
			})
			.expect(HTTP_STATUS.OK)
			.execute();

		expect(sentMessage.content).toBe('Note from Alice');
		expect(sentMessage.subprofile).toBeDefined();
		expect(sentMessage.subprofile?.id).toBe(persona.id);
		expect(sentMessage.subprofile?.name).toBe('Alice in Notes');
		expect(sentMessage.subprofile?.avatar).toBe('https://example.com/alice.png');
		expect(sentMessage.subprofile?.display_tag_text).toBe('Wonderland');

		const messages = await getMessages(harness, account.token, personalNotesChannelId);
		const fetched = messages.find((m) => m.id === sentMessage.id);
		expect(fetched).toBeDefined();
		expect(fetched?.subprofile?.name).toBe('Alice in Notes');
		expect(fetched?.subprofile?.id).toBe(persona.id);

		// Dynamic update verification: update persona name and ensure historical message reflects update
		await createBuilder(harness, account.token)
			.patch(`/users/@me/personas/${persona.id}`)
			.body({
				name: 'Alice Renamed',
			})
			.expect(HTTP_STATUS.OK)
			.execute();

		const updatedMessages = await getMessages(harness, account.token, personalNotesChannelId);
		const fetchedUpdated = updatedMessages.find((m) => m.id === sentMessage.id);
		expect(fetchedUpdated?.subprofile?.name).toBe('Alice Renamed');
	});
});
