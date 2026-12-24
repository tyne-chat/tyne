// SPDX-License-Identifier: AGPL-3.0-or-later

import {createHash} from 'node:crypto';
import {
	type ChannelID,
	createChannelID,
	createEmojiID,
	createGuildID,
	createMessageID,
	createPersonaID,
	createStickerID,
	createUserID,
	type EmojiID,
	type GuildID,
	type MessageID,
	type PersonaID,
	type StickerID,
	type UserID,
} from '@app/api/BrandedTypes';
import type {PreparedQuery} from '@app/api/database/CassandraTypes';
import type {GuildEmojiRow, GuildStickerRow} from '@app/api/database/types/GuildTypes';
import type {MessageReactionRow, MessageRow} from '@app/api/database/types/MessageTypes';
import type {PersonaRow} from '@app/api/database/types/PersonaTypes';
import type {ThreadParentConfigRow} from '@app/api/database/types/ThreadTypes';
import type {UserSettingsRow} from '@app/api/database/types/UserTypes';
import {
	applyExpressionReplacements,
	migrateExpressionReferences,
	type PlanReplacement,
	type ReplaceDeps,
	type ReplacedEntry,
	rewriteSyncedPreferences,
	snowflakeBoundaryRegex,
} from '@app/api/discord_import/ImportExpressionReplace';
import type {Guild} from '@app/api/models/Guild';
import {GuildEmoji} from '@app/api/models/GuildEmoji';
import {GuildSticker} from '@app/api/models/GuildSticker';
import {Persona} from '@app/api/models/Persona';
import {ThreadParentConfig} from '@app/api/models/ThreadParentConfig';
import {UserSettings} from '@app/api/models/UserSettings';
import {create} from '@bufbuild/protobuf';
import {
	decodeSyncedPreferences,
	encodeSyncedPreferences,
	SyncedPreferencesSchema,
} from '@fluxer/schema/src/domains/user/SyncedPreferencesCodec';
import {
	EmojiPinsStateSchema,
	PersonaEmojiPinsSchema,
} from '@fluxer/schema/src/gen/fluxer/user/preferences/v1/fork_emoji_pins_pb';
import {
	EmojiPickerStateSchema,
	StickerPickerStateSchema,
	UsageStatSchema,
} from '@fluxer/schema/src/gen/fluxer/user/preferences/v1/pickers_pb';
import {ReactionEmojiSchema} from '@fluxer/schema/src/gen/fluxer/user/preferences/v1/preferences_pb';
import {describe, expect, it} from 'vitest';

interface FakeEnvOptions {
	emojis?: Array<GuildEmojiRow>;
	stickers?: Array<GuildStickerRow>;
	s3?: Record<string, Uint8Array>;
	messages?: Array<MessageRow>;
	reactions?: Array<MessageReactionRow>;
	userSettings?: Array<UserSettingsRow>;
	personas?: Array<PersonaRow>;
	threadParentConfigs?: Array<ThreadParentConfigRow>;
	stripBytes?: (buf: Uint8Array) => Uint8Array | null;
}

function sha256(buf: Uint8Array): string {
	return createHash('sha256').update(buf).digest('hex');
}

function makeFakeEnv(init: FakeEnvOptions = {}) {
	const emojiMap = new Map<EmojiID, GuildEmojiRow>((init.emojis ?? []).map((e) => [e.emoji_id, e]));
	const stickerMap = new Map<StickerID, GuildStickerRow>((init.stickers ?? []).map((s) => [s.sticker_id, s]));
	const s3 = new Map<string, Uint8Array>(Object.entries(init.s3 ?? {}));
	const messageRows = new Map<string, MessageRow>(
		(init.messages ?? []).map((m) => [`${m.channel_id}:${m.bucket}:${m.message_id}`, m]),
	);
	const reactionRows = [...(init.reactions ?? [])];
	const userSettingsMap = new Map<UserID, UserSettingsRow>((init.userSettings ?? []).map((u) => [u.user_id, u]));
	const personaMap = new Map<string, PersonaRow>((init.personas ?? []).map((p) => [`${p.user_id}:${p.persona_id}`, p]));
	const tpcMap = new Map<string, ThreadParentConfigRow>(
		(init.threadParentConfigs ?? []).map((c) => [`${c.guild_id}:${c.channel_id}`, c]),
	);

	const uploads: Array<{kind: string; id: string; bytes: Uint8Array}> = [];
	const batches: Array<ReadonlyArray<PreparedQuery>> = [];
	const upsertedMessages: Array<{next: MessageRow; prev: MessageRow | null | undefined}> = [];
	const dispatchedUserSettings: Array<{userId: UserID; settings: UserSettings}> = [];
	const personaWrites: Array<{mode: 'update' | 'writeImport'; userId: UserID; personaId: PersonaID; sigs: unknown}> =
		[];
	const tpcPatches: Array<{guildId: GuildID; channelId: ChannelID; patch: unknown}> = [];
	const sqlCalls: Array<{text: string; values: Array<unknown>}> = [];
	const recounts: Array<string> = [];

	const stripFn = init.stripBytes ?? ((buf: Uint8Array) => buf);

	const deps: ReplaceDeps = {
		guildRepository: {
			findUnique: async () => ({features: new Set<string>()}) as unknown as Guild,
			getEmojiById: async (id) => {
				const row = emojiMap.get(id);
				return row ? new GuildEmoji(row) : null;
			},
			getStickerById: async (id) => {
				const row = stickerMap.get(id);
				return row ? new GuildSticker(row) : null;
			},
		},
		avatarService: {
			processEmoji: async ({base64Image}) => ({
				imageBuffer: Buffer.from(base64Image, 'base64'),
				animated: true,
				format: 'gif',
			}),
			uploadEmoji: async ({emojiId, imageBuffer}) => {
				const key = `emojis/${emojiId}`;
				const finalBytes = stripFn(imageBuffer) ?? imageBuffer;
				s3.set(key, finalBytes);
				uploads.push({kind: 'emoji', id: emojiId.toString(), bytes: finalBytes});
			},
			processSticker: async ({base64Image}) => ({
				imageBuffer: Buffer.from(base64Image, 'base64'),
				animated: false,
				format: 'png',
			}),
			uploadSticker: async ({stickerId, imageBuffer}) => {
				const key = `stickers/${stickerId}`;
				const finalBytes = stripFn(imageBuffer) ?? imageBuffer;
				s3.set(key, finalBytes);
				uploads.push({kind: 'sticker', id: stickerId.toString(), bytes: finalBytes});
			},
		},
		storageService: {
			readObject: async (_bucket, key) => {
				const val = s3.get(key);
				if (!val) throw new Error(`missing S3 object: ${key}`);
				return val;
			},
		},
		mediaService: {
			stripImageMetadata: async (image) => stripFn(image),
		},
		channelRepository: {
			messages: {
				upsertMessage: async (next, prev) => {
					messageRows.set(`${next.channel_id}:${next.bucket}:${next.message_id}`, next);
					upsertedMessages.push({next, prev});
					return null as never;
				},
			},
			threads: {
				getParentConfig: async (gid, cid) => {
					const row = tpcMap.get(`${gid}:${cid}`);
					return row ? new ThreadParentConfig(row) : null;
				},
				patchParentConfig: async (gid, cid, patch) => {
					const key = `${gid}:${cid}`;
					const cur = tpcMap.get(key);
					if (cur) tpcMap.set(key, {...cur, ...patch});
					tpcPatches.push({guildId: gid, channelId: cid, patch});
				},
			},
		},
		personaRepository: {
			findById: async (uid, pid) => {
				const row = personaMap.get(`${uid}:${pid}`);
				return row ? new Persona(row) : null;
			},
			update: async (uid, pid, params) => {
				personaWrites.push({mode: 'update', userId: uid, personaId: pid, sigs: params.signature_emojis});
				return null;
			},
			writeImport: async (uid, write) => {
				const step = write.steps[0];
				if ('update' in step) {
					personaWrites.push({
						mode: 'writeImport',
						userId: uid,
						personaId: step.update.id,
						sigs: step.params.signature_emojis,
					});
				}
				return [];
			},
		},
		gatewayService: {
			dispatchPresence: async ({userId, data}) => {
				dispatchedUserSettings.push({userId, settings: data as unknown as UserSettings});
			},
		} as ReplaceDeps['gatewayService'],
		postgres: {
			kvTable: () => 'fluxer_kv',
			query: async (text: string, values: Array<unknown> = []) => {
				sqlCalls.push({text, values});
				if (text.includes("table_name = 'messages'")) {
					const re = new RegExp(String(values[0]));
					const rows = [...messageRows.values()]
						.filter((m) => re.test(JSON.stringify(m, (_k, v) => (typeof v === 'bigint' ? v.toString() : v))))
						.map((m) => ({
							channel_id: m.channel_id.toString(),
							bucket: m.bucket,
							message_id: m.message_id.toString(),
						}));
					return {rows} as never;
				}
				if (text.includes("table_name = 'message_reactions'")) {
					const wanted = new Set(values[0] as Array<string>);
					const seen = new Set<string>();
					const rows: Array<{channel_id: string; bucket: number; message_id: string}> = [];
					for (const rx of reactionRows) {
						if (!wanted.has(rx.emoji_id.toString())) continue;
						const k = `${rx.channel_id}:${rx.bucket}:${rx.message_id}`;
						if (seen.has(k)) continue;
						seen.add(k);
						rows.push({
							channel_id: rx.channel_id.toString(),
							bucket: rx.bucket,
							message_id: rx.message_id.toString(),
						});
					}
					return {rows} as never;
				}
				if (text.includes("table_name = 'user_settings'")) {
					const rows = [...userSettingsMap.values()].map((u) => ({user_id: u.user_id.toString()}));
					return {rows} as never;
				}
				if (text.includes("table_name = 'personas'")) {
					const re = new RegExp(String(values[0]));
					const rows = [...personaMap.values()]
						.filter((p) => p.signature_emojis && re.test(p.signature_emojis))
						.map((p) => ({user_id: p.user_id.toString(), persona_id: p.persona_id.toString()}));
					return {rows} as never;
				}
				if (text.includes("table_name = 'thread_parent_config'")) {
					const wanted = new Set(values[0] as Array<string>);
					const re = new RegExp(String(values[1]));
					const rows = [...tpcMap.values()]
						.filter(
							(c) =>
								(c.default_reaction_emoji_id && wanted.has(c.default_reaction_emoji_id.toString())) ||
								(c.available_tags &&
									re.test(JSON.stringify(c.available_tags, (_k, v) => (typeof v === 'bigint' ? v.toString() : v)))),
						)
						.map((c) => ({guild_id: c.guild_id.toString(), channel_id: c.channel_id.toString()}));
					return {rows} as never;
				}
				return {rows: []} as never;
			},
		},
		ops: {
			executeBatch: async (queries) => {
				batches.push(queries);
				for (const q of queries) {
					const tableName = q.kvMeta?.table.name;
					if (tableName === 'message_reactions') {
						if (q.cql.startsWith('DELETE')) {
							const p = q.params as {
								channel_id: ChannelID;
								bucket: number;
								message_id: MessageID;
								emoji_id: EmojiID;
								emoji_name: string;
								user_id: UserID;
								persona_id: PersonaID | null;
							};
							const idx = reactionRows.findIndex(
								(r) =>
									r.channel_id === p.channel_id &&
									r.bucket === p.bucket &&
									r.message_id === p.message_id &&
									r.emoji_id === p.emoji_id &&
									r.emoji_name === p.emoji_name &&
									r.user_id === p.user_id &&
									(r.persona_id ?? null) === (p.persona_id ?? null),
							);
							if (idx >= 0) reactionRows.splice(idx, 1);
						} else {
							reactionRows.push(q.params as unknown as MessageReactionRow);
						}
					}
				}
			},
			recountReactions: async ({channel_id, bucket, message_id}) => {
				recounts.push(`${channel_id}:${bucket}:${message_id}`);
			},
			fetchMessage: async (cid, bucket, mid) => messageRows.get(`${cid}:${bucket}:${mid}`) ?? null,
			fetchMessageReactions: async (cid, bucket, mid) =>
				reactionRows.filter((r) => r.channel_id === cid && r.bucket === bucket && r.message_id === mid),
			userSettingsRepository: {
				findSettings: async (uid) => {
					const row = userSettingsMap.get(uid);
					return row ? new UserSettings(row) : null;
				},
				upsertSettings: async (next) => {
					const updated = {...next, version: (next.version ?? 1) + 1};
					userSettingsMap.set(next.user_id, updated);
					return new UserSettings(updated);
				},
			},
		},
	};

	return {
		recounts,
		deps,
		s3,
		uploads,
		batches,
		messageRows,
		upsertedMessages,
		reactionRows,
		userSettingsMap,
		dispatchedUserSettings,
		personaWrites,
		tpcMap,
		tpcPatches,
		sqlCalls,
	};
}

function baseMessage(partial: Partial<MessageRow> & Pick<MessageRow, 'channel_id' | 'message_id'>): MessageRow {
	return {
		bucket: 0,
		author_id: createUserID(10n),
		type: 0,
		webhook_id: null,
		webhook_name: null,
		webhook_avatar_hash: null,
		content: null,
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
		...partial,
	};
}

describe('ImportExpressionReplace', () => {
	it('builds POSIX non-digit boundary regex without \\b', () => {
		const pattern = snowflakeBoundaryRegex(['100', '200']);
		expect(pattern).not.toContain('\\b');
		const re = new RegExp(pattern);
		expect(re.test('<a:Foo:100>')).toBe(true);
		expect(re.test('100')).toBe(true);
		expect(re.test('91002')).toBe(false);
	});

	it('skips upload and migration when stripped bytes match S3 old_id and !force', async () => {
		const rawWithExif = Uint8Array.from([1, 2, 3, 99]);
		const strippedBytes = Uint8Array.from([1, 2, 3]);
		const env = makeFakeEnv({
			emojis: [
				{
					guild_id: createGuildID(10n),
					emoji_id: createEmojiID(100n),
					name: 'Foxxy',
					creator_id: createUserID(1n),
					animated: true,
					version: 1,
				},
			],
			s3: {'emojis/100': strippedBytes},
			messages: [
				baseMessage({channel_id: createChannelID(50n), message_id: createMessageID(1n), content: '<a:Foxxy:100>'}),
			],
			stripBytes: (buf) => (buf.length === 4 ? strippedBytes : buf),
		});

		const res = await applyExpressionReplacements(
			[
				{
					kind: 'emoji',
					old_id: '100',
					new_id: '200',
					guild_id: '10',
					prev_guild_id: '10',
					name: 'Foxxy',
					prev_name: 'Foxxy',
					animated: true,
					file: {path: 'a.gif', name: 'a.gif'},
					sha256: sha256(rawWithExif),
				},
			],
			env.deps,
			{
				dryRun: false,
				bucket: 'cdn',
				read: () => Buffer.from(rawWithExif).toString('base64'),
				operatorUserId: '1',
			},
		);

		expect(res.done).toEqual([]);
		expect(res.unchanged).toEqual([{kind: 'emoji', old_id: '100', new_id: '200', sha256: sha256(rawWithExif)}]);
		expect(env.uploads).toEqual([]);
		expect(env.batches).toEqual([]);
		expect(env.upsertedMessages).toEqual([]);
	});

	it('compares an SVG unstripped, as the upload stores it', async () => {
		const svg = Uint8Array.from([1, 2, 3, 99]);
		const env = makeFakeEnv({
			s3: {'emojis/100': svg},
			stripBytes: (buf) => buf.slice(0, 3),
		});
		env.deps.avatarService.processEmoji = async ({base64Image}) => ({
			imageBuffer: Buffer.from(base64Image, 'base64'),
			animated: false,
			format: 'svg',
		});

		const res = await applyExpressionReplacements(
			[
				{
					kind: 'emoji',
					old_id: '100',
					new_id: '200',
					guild_id: '10',
					prev_guild_id: '10',
					name: 'Foxxy',
					prev_name: 'Foxxy',
					animated: false,
					file: {path: 'a.svg', name: 'a.svg'},
				},
			],
			env.deps,
			{
				dryRun: false,
				bucket: 'cdn',
				read: () => Buffer.from(svg).toString('base64'),
				operatorUserId: '1',
			},
		);

		expect(res.done).toEqual([]);
		expect(res.unchanged).toEqual([{kind: 'emoji', old_id: '100', new_id: '200', sha256: sha256(svg)}]);
		expect(env.uploads).toEqual([]);
	});

	it('migrates even when S3 old_id holds identical bytes when force: true', async () => {
		const bytes = Uint8Array.from([5, 6, 7]);
		const env = makeFakeEnv({
			emojis: [
				{
					guild_id: createGuildID(10n),
					emoji_id: createEmojiID(100n),
					name: 'Foxxy',
					creator_id: createUserID(99n),
					animated: true,
					version: 1,
				},
			],
			s3: {'emojis/100': bytes},
			messages: [
				baseMessage({channel_id: createChannelID(50n), message_id: createMessageID(1n), content: '<a:Foxxy:100>'}),
			],
		});

		const res = await applyExpressionReplacements(
			[
				{
					kind: 'emoji',
					old_id: '100',
					new_id: '200',
					guild_id: '10',
					prev_guild_id: '10',
					name: 'Foxxy',
					prev_name: 'Foxxy',
					animated: true,
					file: {path: 'a.gif', name: 'a.gif'},
					force: true,
				},
			],
			env.deps,
			{
				dryRun: false,
				bucket: 'cdn',
				read: () => Buffer.from(bytes).toString('base64'),
				operatorUserId: '1',
			},
		);

		expect(res.unchanged).toEqual([]);
		expect(res.done).toHaveLength(1);
		expect(new Uint8Array(env.s3.get('emojis/100')!)).toEqual(bytes);
		expect(new Uint8Array(env.s3.get('emojis/200')!)).toEqual(bytes);
		expect(env.messageRows.get('50:0:1')?.content).toBe('<a:Foxxy:200>');
		// Guild swap batch: 2 deletes (old) + 2 inserts (new) preserving creator_id 99n.
		expect(env.batches[0].map((q) => q.kvMeta?.table.name)).toEqual([
			'guild_emojis',
			'guild_emojis_by_emoji_id',
			'guild_emojis',
			'guild_emojis_by_emoji_id',
		]);
		expect((env.batches[0][2].params as unknown as GuildEmojiRow).creator_id).toBe(99n);
	});

	it('preserves Tyne renames, moves, deletions, and supports archive-only removal', async () => {
		const bytes = Uint8Array.from([8, 9]);
		const env = makeFakeEnv({
			emojis: [
				// 101 renamed and moved on Tyne (prev G1/Old -> now G2/RenamedOnTyne; plan wanted G1/PlannedNew)
				{
					guild_id: createGuildID(2n),
					emoji_id: createEmojiID(101n),
					name: 'RenamedOnTyne',
					creator_id: createUserID(1n),
					animated: false,
					version: 2,
				},
				// 102 moved to archive-only cleanly (prev G1 -> plan guild_id null)
				{
					guild_id: createGuildID(1n),
					emoji_id: createEmojiID(102n),
					name: 'GoingArchive',
					creator_id: createUserID(1n),
					animated: false,
					version: 1,
				},
				// 103 deleted on Tyne (missing from emojiMap, though prev_guild_id was G1)
			],
		});

		const res = await applyExpressionReplacements(
			[
				{
					kind: 'emoji',
					old_id: '101',
					new_id: '201',
					guild_id: '1',
					prev_guild_id: '1',
					name: 'PlannedNew',
					prev_name: 'Old',
					animated: true,
					file: {path: 'a.gif', name: 'a.gif'},
				},
				{
					kind: 'emoji',
					old_id: '102',
					new_id: '202',
					guild_id: null,
					prev_guild_id: '1',
					name: 'GoingArchive',
					prev_name: 'GoingArchive',
					animated: true,
					file: {path: 'b.gif', name: 'b.gif'},
				},
				{
					kind: 'emoji',
					old_id: '103',
					new_id: '203',
					guild_id: '1',
					prev_guild_id: '1',
					name: 'DeletedOne',
					prev_name: 'DeletedOne',
					animated: true,
					file: {path: 'c.gif', name: 'c.gif'},
				},
			],
			env.deps,
			{
				dryRun: false,
				bucket: 'cdn',
				read: () => Buffer.from(bytes).toString('base64'),
				operatorUserId: '1',
			},
		);

		expect(res.kept).toEqual(['emoji moved on Tyne', 'emoji name', 'emoji deleted on Tyne']);
		expect(res.done.map((d) => [d.new_id, d.guild_id, d.name])).toEqual([
			['201', '2', 'RenamedOnTyne'],
			['202', null, 'GoingArchive'],
			['203', null, 'DeletedOne'],
		]);
		// 102 deleted without insert; 103 had no existing row & stayed archive-only so empty batch.
		expect(env.batches[1].map((q) => q.kvMeta?.table.name)).toEqual(['guild_emojis', 'guild_emojis_by_emoji_id']);
		expect(env.batches[2]).toEqual([]);
		expect(res.emojiGuilds.sort()).toEqual(['1', '2']);
	});

	it('rewrites messages, reactions (deduped + legacy null persona_id), user_settings, personas, and thread_parent_config', async () => {
		const uid1 = createUserID(700n);
		const prefs = create(SyncedPreferencesSchema, {
			emojiPicker: create(EmojiPickerStateSchema, {
				favoriteEmojiIds: ['unicode:heart', 'custom:10:100', 'custom:20:200', 'custom:10:100'],
				usage: {
					'custom:10:100': create(UsageStatSchema, {count: 3, lastUsedMs: 1000n}),
					'custom:20:200': create(UsageStatSchema, {count: 4, lastUsedMs: 2500n}),
				},
			}),
			emojiPins: create(EmojiPinsStateSchema, {
				pinnedEmojiIds: ['custom:10:100'],
				personaPins: {
					'800': create(PersonaEmojiPinsSchema, {emojiIds: ['custom:10:100', 'unicode:star']}),
				},
			}),
			stickerPicker: create(StickerPickerStateSchema, {
				favoriteStickerIds: ['10:300'],
				usage: {
					'10:300': create(UsageStatSchema, {count: 2, lastUsedMs: 1500n}),
				},
			}),
			doubleTapReaction: create(ReactionEmojiSchema, {id: '100', name: 'OldName'}),
		});
		const usRow: UserSettingsRow = {
			...UserSettings.getDefaultUserSettings({userId: uid1, locale: 'en-US', isAdult: true}),
			custom_status: {
				text: 'hi',
				emoji_id: createEmojiID(100n),
				emoji_name: 'OldName',
				emoji_animated: false,
				expires_at: null,
			},
			synced_preferences: encodeSyncedPreferences(prefs),
		};

		const msgRow = baseMessage({
			channel_id: createChannelID(50n),
			message_id: createMessageID(1n),
			content: 'hi <:OldName:100> and <:Other:999>',
			embeds: [
				{
					type: 'rich',
					title: '<:OldName:100>',
					description: 'desc <:OldName:100>',
					url: null,
					timestamp: null,
					color: null,
					author: {name: 'by <:OldName:100>', url: null, icon_url: null},
					provider: null,
					thumbnail: null,
					image: null,
					video: null,
					footer: {text: 'foot <:OldName:100>', icon_url: null},
					fields: [{name: '<:OldName:100>', value: 'val <:OldName:100>', inline: true}],
					nsfw: null,
					children: [
						{
							type: 'rich',
							title: 'child <:OldName:100>',
							description: null,
							url: null,
							timestamp: null,
							color: null,
							author: null,
							provider: null,
							thumbnail: null,
							image: null,
							video: null,
							footer: null,
							fields: null,
							nsfw: null,
						},
					],
				},
			],
			sticker_items: [{sticker_id: createStickerID(300n), name: 'OldSticker', animated: false}],
			message_snapshots: [
				{
					content: 'fwd <:OldName:100>',
					timestamp: new Date(0),
					edited_timestamp: null,
					mention_users: null,
					mention_roles: null,
					mention_channels: null,
					attachments: null,
					embeds: [
						{
							type: 'rich',
							title: null,
							description: 'snap <:OldName:100>',
							url: null,
							timestamp: null,
							color: null,
							author: null,
							provider: null,
							thumbnail: null,
							image: null,
							video: null,
							footer: null,
							fields: null,
							nsfw: null,
						},
					],
					sticker_items: [{sticker_id: createStickerID(300n), name: 'OldSticker', animated: false}],
					type: 0,
					flags: 0,
				},
			],
		});

		const reactions: Array<MessageReactionRow> = [
			// Duplicate collision between old_id 100 and already-existing new_id 200 for user 700 with legacy null persona_id
			{
				channel_id: createChannelID(50n),
				bucket: 0,
				message_id: createMessageID(1n),
				user_id: uid1,
				emoji_id: createEmojiID(100n),
				emoji_name: 'OldName',
				emoji_animated: false,
				created_at: new Date('2025-01-01T00:00:00Z'),
				persona_id: null,
			},
			// Untouched reaction at new_id 200 by user 700 persona 0n: collision skipped on insert!
			{
				channel_id: createChannelID(50n),
				bucket: 0,
				message_id: createMessageID(1n),
				user_id: uid1,
				emoji_id: createEmojiID(200n),
				emoji_name: 'NewName',
				emoji_animated: true,
				created_at: new Date('2025-02-01T00:00:00Z'),
				persona_id: createPersonaID(0n),
			},
			// Persona reaction (persona 800) with no collision -> moved to 200 preserving persona_id 800n
			{
				channel_id: createChannelID(50n),
				bucket: 0,
				message_id: createMessageID(1n),
				user_id: uid1,
				emoji_id: createEmojiID(100n),
				emoji_name: 'OldName',
				emoji_animated: false,
				created_at: new Date('2025-01-02T00:00:00Z'),
				persona_id: createPersonaID(800n),
			},
		];

		const personas: Array<PersonaRow> = [
			{
				user_id: uid1,
				persona_id: createPersonaID(801n),
				name: 'Live',
				avatar_hash: null,
				banner_hash: null,
				pronouns: null,
				color: null,
				avatar_color: null,
				bio: null,
				auto_tag_disabled: false,
				persona_tags: null,
				signature_emojis: JSON.stringify([{id: '100', name: 'OldName', animated: false}, {name: '🔥'}]),
				use_count: 0,
				last_used_at_ms: null,
				visibility: 'unlisted',
				external_uuid: null,
				created_at: new Date(0),
				updated_at: new Date(0),
				deleted_at: null,
				version: 1,
			},
			{
				user_id: uid1,
				persona_id: createPersonaID(802n),
				name: 'Deleted',
				avatar_hash: null,
				banner_hash: null,
				pronouns: null,
				color: null,
				avatar_color: null,
				bio: null,
				auto_tag_disabled: false,
				persona_tags: null,
				signature_emojis: JSON.stringify([{id: '100', name: 'OldName', animated: false}]),
				use_count: 0,
				last_used_at_ms: null,
				visibility: 'unlisted',
				external_uuid: null,
				created_at: new Date(0),
				updated_at: new Date(0),
				deleted_at: new Date(1000),
				version: 1,
			},
		];

		const tpcs: Array<ThreadParentConfigRow> = [
			{
				guild_id: createGuildID(10n),
				channel_id: createChannelID(60n),
				available_tags: [
					{
						id: 'tag1' as never,
						name: 'Help',
						moderated: false,
						emoji_id: createEmojiID(100n),
						emoji_name: 'OldName',
					},
				],
				default_reaction_emoji_id: createEmojiID(100n),
				default_reaction_emoji_name: 'OldName',
				default_sort_order: null,
				default_forum_layout: null,
				default_thread_rate_limit_per_user: null,
				flags: 0,
				default_auto_archive_duration: null,
				default_tag_setting: null,
				has_threads: true,
			},
		];

		const env = makeFakeEnv({
			messages: [msgRow],
			reactions,
			userSettings: [usRow],
			personas,
			threadParentConfigs: tpcs,
		});

		const replaced: Array<ReplacedEntry> = [
			{
				kind: 'emoji',
				old_id: '100',
				new_id: '200',
				guild_id: '20',
				name: 'NewName',
				animated: true,
				sha256: 'deadbeef',
			},
			{
				kind: 'sticker',
				old_id: '300',
				new_id: '400',
				guild_id: '30',
				name: 'NewSticker',
				animated: true,
				sha256: 'cafebabe',
			},
		];

		const counts = await migrateExpressionReferences(replaced, env.deps, false);
		expect(counts).toEqual({
			messages: 1,
			reactions: 2,
			user_settings: 1,
			personas: 2,
			thread_parent_configs: 1,
		});

		// Verify user_settings SQL scans decoded protobuf bytea directly (safe with 0x00 bytes)
		const usSql = env.sqlCalls.find((c) => c.text.includes("table_name = 'user_settings'"))!.text;
		expect(usSql).toContain('decode(');
		expect(usSql).toContain('convert_to(target_id');
		expect(usSql).not.toContain('LATIN1');
		expect(usSql).toContain("rtrim(translate(row_data->>'synced_preferences', '-_', '+/'), '=')");

		// Messages
		const savedMsg = env.messageRows.get('50:0:1')!;
		expect(savedMsg.content).toBe('hi <a:NewName:200> and <:Other:999>');
		expect(savedMsg.embeds?.[0].title).toBe('<a:NewName:200>');
		expect(savedMsg.embeds?.[0].author?.name).toBe('by <a:NewName:200>');
		expect(savedMsg.embeds?.[0].footer?.text).toBe('foot <a:NewName:200>');
		expect(savedMsg.embeds?.[0].fields?.[0]).toMatchObject({name: '<a:NewName:200>', value: 'val <a:NewName:200>'});
		expect(savedMsg.embeds?.[0].children?.[0].title).toBe('child <a:NewName:200>');
		expect(savedMsg.sticker_items?.[0]).toMatchObject({sticker_id: 400n, name: 'NewSticker', animated: true});
		expect(savedMsg.message_snapshots?.[0].content).toBe('fwd <a:NewName:200>');
		expect(savedMsg.message_snapshots?.[0].embeds?.[0].description).toBe('snap <a:NewName:200>');
		expect(savedMsg.message_snapshots?.[0].sticker_items?.[0]).toMatchObject({sticker_id: 400n, name: 'NewSticker'});

		// Reactions: legacy null row deleted using null in PK; only persona 800 inserted (200/0n kept)
		const rxDeletes = env.batches[0].filter((q) => q.cql.startsWith('DELETE'));
		expect(rxDeletes).toHaveLength(2);
		expect(rxDeletes[0].params.persona_id).toBeNull();
		expect(rxDeletes[1].params.persona_id).toBe(800n);
		expect(env.reactionRows.map((r) => `${r.emoji_id}:${r.persona_id}`)).toEqual(['200:0', '200:800']);
		// The rewritten rows bypass upstream's counters, so the message is counted again (tyne-chat/tyne#1134).
		const rx = env.reactionRows[0];
		expect(env.recounts).toEqual([`${rx.channel_id}:${rx.bucket}:${rx.message_id}`]);

		// User settings & gateway dispatch
		const updatedUs = env.userSettingsMap.get(uid1)!;
		expect(updatedUs.custom_status).toMatchObject({emoji_id: 200n, emoji_name: 'NewName', emoji_animated: true});
		const decoded = decodeSyncedPreferences(updatedUs.synced_preferences);
		expect(decoded.emojiPicker?.favoriteEmojiIds).toEqual(['unicode:heart', 'custom:20:200']);
		expect(decoded.emojiPicker?.usage['custom:20:200']).toMatchObject({count: 7, lastUsedMs: 2500n});
		expect(decoded.emojiPicker?.usage['custom:10:100']).toBeUndefined();
		expect(decoded.emojiPins?.pinnedEmojiIds).toEqual(['custom:20:200']);
		expect(decoded.emojiPins?.personaPins['800']?.emojiIds).toEqual(['custom:20:200', 'unicode:star']);
		expect(decoded.stickerPicker?.favoriteStickerIds).toEqual(['30:400']);
		expect(decoded.stickerPicker?.usage['30:400']).toMatchObject({count: 2, lastUsedMs: 1500n});
		expect(decoded.doubleTapReaction).toMatchObject({id: '200', name: 'NewName'});
		expect(env.dispatchedUserSettings).toHaveLength(1);

		// Personas: live uses update(), soft-deleted uses writeImport()
		expect(env.personaWrites).toEqual([
			{
				mode: 'update',
				userId: uid1,
				personaId: 801n,
				sigs: [{id: '200', name: 'NewName', animated: true}, {name: '🔥'}],
			},
			{
				mode: 'writeImport',
				userId: uid1,
				personaId: 802n,
				sigs: [{id: '200', name: 'NewName', animated: true}],
			},
		]);

		// Thread parent config
		expect(env.tpcPatches[0].patch).toEqual({
			default_reaction_emoji_id: 200n,
			default_reaction_emoji_name: 'NewName',
			available_tags: [{id: 'tag1', name: 'Help', moderated: false, emoji_id: 200n, emoji_name: 'NewName'}],
		});
	});

	it('leaves corrupt synced_preferences untouched without clobbering', () => {
		const emojiMap = new Map<string, ReplacedEntry>([
			['100', {kind: 'emoji', old_id: '100', new_id: '200', guild_id: '10', name: 'X', animated: false, sha256: 'aa'}],
		]);
		const out = rewriteSyncedPreferences('not-valid-base64!!!', emojiMap, new Map(), 'test');
		expect(out).toEqual({encoded: 'not-valid-base64!!!', changed: false});
	});

	it('preserves PlanReplacement order via export interface', () => {
		const item: PlanReplacement = {
			kind: 'emoji',
			old_id: '1',
			new_id: '2',
			guild_id: null,
			name: 'x',
			animated: false,
			file: {path: 'x.png', name: 'x.png'},
		};
		expect(item.kind).toBe('emoji');
	});
});
