// SPDX-License-Identifier: AGPL-3.0-or-later
// Fork: when a re-import or custom picture changes an emoji's or sticker's image bytes, allocate a new
// snowflake id instead of overwriting emojis/<id> or stickers/<id> in place (tyne-chat/tyne#971). Because
// fluxer_media_proxy serves immutable 1-year headers, reusing an id leaves clients with stale bytes in cache;
// swapping to a new id and migrating every reference in Postgres lets clients see the new image at once.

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
	type GuildID,
	type MessageID,
	type PersonaID,
} from '@app/api/BrandedTypes';
import {recountReactions} from '@app/api/channel/repositories/MessageReactionCountStore';
import type {MessageRepository} from '@app/api/channel/repositories/MessageRepository';
import type {ThreadRepository} from '@app/api/channel/repositories/ThreadRepository';
import {BatchBuilder, fetchMany, fetchOne} from '@app/api/database/CassandraQueryExecution';
import type {PreparedQuery} from '@app/api/database/CassandraTypes';
import type {GuildEmojiRow, GuildStickerRow} from '@app/api/database/types/GuildTypes';
import type {
	MessageEmbed,
	MessageEmbedChild,
	MessageReactionRow,
	MessageRow,
	MessageSnapshot,
	MessageStickerItem,
} from '@app/api/database/types/MessageTypes';
import type {ThreadParentConfigRow} from '@app/api/database/types/ThreadTypes';
import type {UserSettingsRow} from '@app/api/database/types/UserTypes';
import {mergeFields} from '@app/api/discord_import/ImportMerge';
import type {GuildRepository} from '@app/api/guild/repositories/GuildRepository';
import type {AvatarService} from '@app/api/infrastructure/AvatarService';
import type {IGatewayService} from '@app/api/infrastructure/IGatewayService';
import type {IMediaService} from '@app/api/infrastructure/IMediaService';
import type {IStorageService} from '@app/api/infrastructure/IStorageService';
import {Logger} from '@app/api/Logger';
import type {IPersonaRepository} from '@app/api/persona/IPersonaRepository';
import {dropRetiredSyncedPreferenceFields} from '@app/api/persona/RetiredSyncedPreferenceFields';
import {
	GuildEmojis,
	GuildEmojisByEmojiId,
	GuildStickers,
	GuildStickersByStickerId,
	MessageReactions,
	Messages,
} from '@app/api/Tables';
import {UserSettingsRepository} from '@app/api/user/repositories/UserSettingsRepository';
import {UserAccountUpdatePropagator} from '@app/api/user/services/UserAccountUpdatePropagator';
import {create} from '@bufbuild/protobuf';
import {
	decodeSyncedPreferences,
	encodeSyncedPreferences,
	type SyncedPreferences,
} from '@fluxer/schema/src/domains/user/SyncedPreferencesCodec';
import {type UsageStat, UsageStatSchema} from '@fluxer/schema/src/gen/fluxer/user/preferences/v1/pickers_pb';
import {type IPostgresClient, quoteIdentifier} from '@pkgs/postgres/src/Client';

interface PlanReplacementFile {
	path: string;
	name: string;
	root?: string;
	sha256?: string;
}

export interface PlanReplacement {
	kind: 'emoji' | 'sticker';
	old_id: string;
	new_id: string;
	guild_id: string | null;
	prev_guild_id?: string | null;
	name: string;
	prev_name?: string;
	animated: boolean;
	file: PlanReplacementFile;
	sha256?: string;
	/** When set (backfill of already-overwritten objects), migrate even if S3 old_id already holds the new bytes. */
	force?: boolean;
	/** Original native Tyne id when replacing via tyne_picture. */
	origin_tyne_id?: string;
}

export interface ReplacedEntry {
	kind: 'emoji' | 'sticker';
	old_id: string;
	new_id: string;
	guild_id: string | null;
	name: string;
	animated: boolean;
	sha256: string;
	origin_tyne_id?: string;
}

export interface UnchangedReplacement {
	kind: 'emoji' | 'sticker';
	old_id: string;
	new_id: string;
	sha256: string;
	origin_tyne_id?: string;
}

export interface MigrationCounts {
	messages: number;
	reactions: number;
	user_settings: number;
	personas: number;
	thread_parent_configs: number;
}

export interface ReplaceResult {
	done: Array<ReplacedEntry>;
	unchanged: Array<UnchangedReplacement>;
	emojiGuilds: Array<string>;
	stickerGuilds: Array<string>;
	storageKeys: Array<string>;
	kept: Array<string>;
	migrated: MigrationCounts;
}

interface ReplaceStoreOps {
	executeBatch?: (queries: ReadonlyArray<PreparedQuery>) => Promise<void>;
	fetchMessage?: (channelId: ChannelID, bucket: number, messageId: MessageID) => Promise<MessageRow | null>;
	fetchMessageReactions?: (
		channelId: ChannelID,
		bucket: number,
		messageId: MessageID,
	) => Promise<Array<MessageReactionRow>>;
	userSettingsRepository?: Pick<UserSettingsRepository, 'findSettings' | 'upsertSettings'>;
	recountReactions?: (message: {channel_id: ChannelID; bucket: number; message_id: MessageID}) => Promise<void>;
}

export interface ReplaceDeps {
	guildRepository: Pick<GuildRepository, 'findUnique' | 'getEmojiById' | 'getStickerById'>;
	avatarService: Pick<AvatarService, 'processEmoji' | 'uploadEmoji' | 'processSticker' | 'uploadSticker'>;
	storageService: Pick<IStorageService, 'readObject'>;
	mediaService: Pick<IMediaService, 'stripImageMetadata'>;
	channelRepository: {
		messages: Pick<MessageRepository, 'upsertMessage'>;
		threads: Pick<ThreadRepository, 'getParentConfig' | 'patchParentConfig'>;
	};
	personaRepository: Pick<IPersonaRepository, 'findById' | 'update' | 'writeImport'>;
	gatewayService: IGatewayService;
	postgres: Pick<IPostgresClient, 'query' | 'kvTable'>;
	ops?: ReplaceStoreOps;
}

export interface ReplaceOptions {
	dryRun: boolean;
	bucket: string;
	read: (file: PlanReplacementFile) => string;
	operatorUserId: string;
}

const SNOWFLAKE_RE = /^\d+$/;

const FETCH_MESSAGE = Messages.select({
	where: [Messages.where.eq('channel_id'), Messages.where.eq('bucket'), Messages.where.eq('message_id')],
	limit: 1,
});

const FETCH_MESSAGE_REACTIONS = MessageReactions.select({
	where: [
		MessageReactions.where.eq('channel_id'),
		MessageReactions.where.eq('bucket'),
		MessageReactions.where.eq('message_id'),
	],
});

function emptyCounts(): MigrationCounts {
	return {messages: 0, reactions: 0, user_settings: 0, personas: 0, thread_parent_configs: 0};
}

function sha256Hex(bytes: Uint8Array): string {
	return createHash('sha256').update(bytes).digest('hex');
}

function validateReplacement(r: PlanReplacement): void {
	if (!SNOWFLAKE_RE.test(r.old_id) || !SNOWFLAKE_RE.test(r.new_id)) {
		throw new Error(`replacement ids must be numeric snowflakes (got ${r.old_id} -> ${r.new_id})`);
	}
	if (r.old_id === r.new_id) {
		throw new Error(`replacement old_id and new_id must differ (got ${r.old_id})`);
	}
}

/** Postgres POSIX regex uses `\\b` for backspace (0x08), so snowflake boundaries match non-digits instead. */
export function snowflakeBoundaryRegex(ids: ReadonlyArray<string>): string {
	return `(^|[^0-9])(${ids.join('|')})([^0-9]|$)`;
}

interface Placement {
	targetGuildId: string | null;
	targetName: string;
	notifyGuildIds: Array<string>;
}

interface ExistingPlacement {
	guildId: GuildID;
	name: string;
}

function resolvePlacement(r: PlanReplacement, existing: ExistingPlacement | null, kept: Array<string>): Placement {
	// Native Tyne expressions (no prev_* history) keep whatever applyEmojiFates or Tyne itself left on the row.
	if (r.prev_guild_id === undefined) {
		if (existing) {
			const gid = existing.guildId.toString();
			return {targetGuildId: gid, targetName: existing.name, notifyGuildIds: [gid]};
		}
		return {targetGuildId: null, targetName: r.name, notifyGuildIds: []};
	}

	if (r.guild_id === null) {
		if (existing) {
			const existingGuild = existing.guildId.toString();
			if (r.prev_guild_id === null || existingGuild !== r.prev_guild_id) {
				kept.push(`${r.kind} moved on Tyne`);
				return {targetGuildId: existingGuild, targetName: existing.name, notifyGuildIds: [existingGuild]};
			}
			return {targetGuildId: null, targetName: r.name, notifyGuildIds: [existingGuild]};
		}
		return {targetGuildId: null, targetName: r.name, notifyGuildIds: []};
	}

	if (!existing) {
		if (r.prev_guild_id) {
			kept.push(`${r.kind} deleted on Tyne`);
			return {targetGuildId: null, targetName: r.name, notifyGuildIds: []};
		}
		return {targetGuildId: r.guild_id, targetName: r.name, notifyGuildIds: [r.guild_id]};
	}

	const existingGuild = existing.guildId.toString();
	const notify = new Set<string>();
	let targetGuildId = r.guild_id;
	if (existingGuild !== r.guild_id) {
		if (existingGuild !== r.prev_guild_id) {
			kept.push(`${r.kind} moved on Tyne`);
			targetGuildId = existingGuild;
		} else {
			notify.add(existingGuild);
		}
	}
	notify.add(targetGuildId);

	let targetName = existing.name;
	if (r.prev_name !== undefined) {
		const merge = mergeFields({name: r.prev_name}, {name: existing.name}, {name: r.name}, ['name']);
		for (const field of merge.kept) kept.push(`${r.kind} ${field}`);
		targetName = merge.patch.name ?? existing.name;
	}
	return {targetGuildId, targetName, notifyGuildIds: [...notify]};
}

async function defaultExecuteBatch(queries: ReadonlyArray<PreparedQuery>): Promise<void> {
	if (queries.length === 0) return;
	const batch = new BatchBuilder();
	for (const query of queries) batch.addPrepared(query);
	await batch.execute(true);
}

export async function applyExpressionReplacements(
	replacements: Array<PlanReplacement>,
	deps: ReplaceDeps,
	options: ReplaceOptions,
): Promise<ReplaceResult> {
	const result: ReplaceResult = {
		done: [],
		unchanged: [],
		emojiGuilds: [],
		stickerGuilds: [],
		storageKeys: [],
		kept: [],
		migrated: emptyCounts(),
	};
	if (replacements.length === 0) return result;

	const executeBatch = deps.ops?.executeBatch ?? defaultExecuteBatch;
	const emojiGuilds = new Set<string>();
	const stickerGuilds = new Set<string>();

	for (const r of replacements) {
		validateReplacement(r);
		const isEmoji = r.kind === 'emoji';
		const existingEmoji = isEmoji ? await deps.guildRepository.getEmojiById(createEmojiID(BigInt(r.old_id))) : null;
		const existingSticker = isEmoji
			? null
			: await deps.guildRepository.getStickerById(createStickerID(BigInt(r.old_id)));
		let existingPlacement: ExistingPlacement | null = null;
		if (existingEmoji) existingPlacement = {guildId: existingEmoji.guildId, name: existingEmoji.name};
		else if (existingSticker) existingPlacement = {guildId: existingSticker.guildId, name: existingSticker.name};

		const featureGuildId = r.guild_id ?? existingPlacement?.guildId.toString() ?? null;
		const guild = featureGuildId ? await deps.guildRepository.findUnique(createGuildID(BigInt(featureGuildId))) : null;
		const guildFeatures = guild ? [...guild.features] : [];

		const base64Image = options.read(r.file);
		const processed = isEmoji
			? await deps.avatarService.processEmoji({errorPath: 'image', base64Image, guildFeatures})
			: await deps.avatarService.processSticker({errorPath: 'image', base64Image, guildFeatures});

		// The bytes the upload will store: AvatarService strips metadata from every format but SVG.
		const stripped =
			processed.format.toLowerCase() === 'svg'
				? null
				: await deps.mediaService.stripImageMetadata(processed.imageBuffer);
		const newSha = sha256Hex(stripped ?? processed.imageBuffer);
		const oldObjectKey = `${isEmoji ? 'emojis' : 'stickers'}/${r.old_id}`;

		if (!r.force) {
			let oldBytes: Uint8Array | null = null;
			try {
				oldBytes = await deps.storageService.readObject(options.bucket, oldObjectKey);
			} catch {
				oldBytes = null;
			}
			if (oldBytes !== null && sha256Hex(oldBytes) === newSha) {
				console.log(
					`skipping replacement of ${r.kind} ${r.old_id} -> ${r.new_id}: stored bytes already match (${newSha.slice(0, 12)})`,
				);
				result.unchanged.push({
					kind: r.kind,
					old_id: r.old_id,
					new_id: r.new_id,
					sha256: r.sha256 ?? newSha,
					...(r.origin_tyne_id ? {origin_tyne_id: r.origin_tyne_id} : {}),
				});
				continue;
			}
		}

		const placement = resolvePlacement(r, existingPlacement, result.kept);
		const guildSet = isEmoji ? emojiGuilds : stickerGuilds;
		for (const gid of placement.notifyGuildIds) guildSet.add(gid);

		const newObjectKey = `${isEmoji ? 'emojis' : 'stickers'}/${r.new_id}`;
		console.log(
			`${options.dryRun ? 'would replace' : 'replacing'} ${r.kind} ${placement.targetName}: ${r.old_id} -> ${r.new_id}` +
				(placement.targetGuildId ? ` in community ${placement.targetGuildId}` : ' (archive-only)'),
		);

		if (!options.dryRun) {
			if (isEmoji) {
				await deps.avatarService.uploadEmoji({
					prefix: 'emojis',
					emojiId: BigInt(r.new_id),
					imageBuffer: processed.imageBuffer,
					format: processed.format,
				});
			} else {
				await deps.avatarService.uploadSticker({
					prefix: 'stickers',
					stickerId: BigInt(r.new_id),
					imageBuffer: processed.imageBuffer,
					format: processed.format,
					animated: processed.animated,
				});
			}

			const queries: Array<PreparedQuery> = [];
			if (isEmoji) {
				if (existingEmoji) {
					queries.push(
						GuildEmojis.deleteByPk({guild_id: existingEmoji.guildId, emoji_id: existingEmoji.id}),
						GuildEmojisByEmojiId.deleteByPk({emoji_id: existingEmoji.id}),
					);
				}
				if (placement.targetGuildId !== null) {
					const oldRow = existingEmoji?.toRow();
					const row: GuildEmojiRow = {
						guild_id: createGuildID(BigInt(placement.targetGuildId)),
						emoji_id: createEmojiID(BigInt(r.new_id)),
						name: placement.targetName,
						creator_id: oldRow?.creator_id ?? createUserID(BigInt(options.operatorUserId)),
						animated: processed.animated,
						version: 1,
					};
					queries.push(GuildEmojis.insert(row), GuildEmojisByEmojiId.insert(row));
				}
			} else {
				if (existingSticker) {
					queries.push(
						GuildStickers.deleteByPk({guild_id: existingSticker.guildId, sticker_id: existingSticker.id}),
						GuildStickersByStickerId.deleteByPk({sticker_id: existingSticker.id}),
					);
				}
				if (placement.targetGuildId !== null) {
					const oldRow = existingSticker?.toRow();
					const row: GuildStickerRow = {
						guild_id: createGuildID(BigInt(placement.targetGuildId)),
						sticker_id: createStickerID(BigInt(r.new_id)),
						name: placement.targetName,
						description: oldRow?.description ?? null,
						animated: processed.animated,
						tags: oldRow?.tags?.length ? oldRow.tags : null,
						creator_id: oldRow?.creator_id ?? createUserID(BigInt(options.operatorUserId)),
						version: 1,
					};
					queries.push(GuildStickers.insert(row), GuildStickersByStickerId.insert(row));
				}
			}
			await executeBatch(queries);
		}

		result.storageKeys.push(newObjectKey);
		result.done.push({
			kind: r.kind,
			old_id: r.old_id,
			new_id: r.new_id,
			guild_id: placement.targetGuildId,
			name: placement.targetName,
			animated: processed.animated,
			sha256: r.sha256 ?? newSha,
			...(r.origin_tyne_id ? {origin_tyne_id: r.origin_tyne_id} : {}),
		});
	}

	result.emojiGuilds = [...emojiGuilds];
	result.stickerGuilds = [...stickerGuilds];

	if (result.done.length > 0) {
		result.migrated = await migrateExpressionReferences(result.done, deps, options.dryRun);
		console.log(
			`${options.dryRun ? 'would migrate' : 'migrated'} references for ${result.done.length} expression(s): ` +
				`${result.migrated.messages} messages, ${result.migrated.reactions} reactions, ` +
				`${result.migrated.user_settings} user_settings, ${result.migrated.personas} personas, ` +
				`${result.migrated.thread_parent_configs} thread_parent_configs`,
		);
	}

	return result;
}

function rewriteEmojiTokens(
	text: string,
	emojiMap: ReadonlyMap<string, ReplacedEntry>,
): {text: string; changed: boolean} {
	if (emojiMap.size === 0) return {text, changed: false};
	let changed = false;
	// Fork: an id swap in stored text, not a reading of the message: the rows are found by the id's text
	// (row_data::text ~ above), and the review tool (tyne-tools discord_import, plan.py's EMOJI.sub) wrote
	// these tokens the same way, code included, so every place the text names the old id moves with it.
	// eslint-disable-next-line fluxer/no-message-syntax-scan -- reason above
	const next = text.replace(/<(a?):([^:<>\s]+):(\d+)>/g, (full, _anim, _name, eid: string) => {
		const rep = emojiMap.get(eid);
		if (!rep) return full;
		changed = true;
		return `<${rep.animated ? 'a' : ''}:${rep.name}:${rep.new_id}>`;
	});
	return {text: next, changed};
}

function rewriteEmbedBase<T extends MessageEmbedChild>(
	embed: T,
	emojiMap: ReadonlyMap<string, ReplacedEntry>,
): {embed: T; changed: boolean} {
	let changed = false;
	const next: T = {...embed};
	if (embed.title) {
		const r = rewriteEmojiTokens(embed.title, emojiMap);
		if (r.changed) {
			next.title = r.text;
			changed = true;
		}
	}
	if (embed.description) {
		const r = rewriteEmojiTokens(embed.description, emojiMap);
		if (r.changed) {
			next.description = r.text;
			changed = true;
		}
	}
	if (embed.author?.name) {
		const r = rewriteEmojiTokens(embed.author.name, emojiMap);
		if (r.changed) {
			next.author = {...embed.author, name: r.text};
			changed = true;
		}
	}
	if (embed.footer?.text) {
		const r = rewriteEmojiTokens(embed.footer.text, emojiMap);
		if (r.changed) {
			next.footer = {...embed.footer, text: r.text};
			changed = true;
		}
	}
	if (embed.fields?.length) {
		let fieldsChanged = false;
		const fields = embed.fields.map((field) => {
			let fieldChanged = false;
			const copy = {...field};
			if (field.name) {
				const r = rewriteEmojiTokens(field.name, emojiMap);
				if (r.changed) {
					copy.name = r.text;
					fieldChanged = true;
				}
			}
			if (field.value) {
				const r = rewriteEmojiTokens(field.value, emojiMap);
				if (r.changed) {
					copy.value = r.text;
					fieldChanged = true;
				}
			}
			if (fieldChanged) fieldsChanged = true;
			return fieldChanged ? copy : field;
		});
		if (fieldsChanged) {
			next.fields = fields;
			changed = true;
		}
	}
	return {embed: next, changed};
}

function rewriteEmbeds(
	embeds: Array<MessageEmbed> | null,
	emojiMap: ReadonlyMap<string, ReplacedEntry>,
): {embeds: Array<MessageEmbed> | null; changed: boolean} {
	if (!embeds?.length || emojiMap.size === 0) return {embeds, changed: false};
	let anyChanged = false;
	const next = embeds.map((embed) => {
		const base = rewriteEmbedBase(embed, emojiMap);
		let changed = base.changed;
		const copy: MessageEmbed = base.embed;
		if (embed.children?.length) {
			let childrenChanged = false;
			const children: Array<MessageEmbedChild> = embed.children.map((child) => {
				const cr = rewriteEmbedBase(child, emojiMap);
				if (cr.changed) childrenChanged = true;
				return cr.changed ? cr.embed : child;
			});
			if (childrenChanged) {
				copy.children = children;
				changed = true;
			}
		}
		if (changed) anyChanged = true;
		return changed ? copy : embed;
	});
	return {embeds: anyChanged ? next : embeds, changed: anyChanged};
}

function rewriteStickerItems(
	items: Array<MessageStickerItem> | null,
	stickerMap: ReadonlyMap<string, ReplacedEntry>,
): {items: Array<MessageStickerItem> | null; changed: boolean} {
	if (!items?.length || stickerMap.size === 0) return {items, changed: false};
	let changed = false;
	const next = items.map((item) => {
		const rep = stickerMap.get(item.sticker_id.toString());
		if (!rep) return item;
		changed = true;
		return {
			...item,
			sticker_id: createStickerID(BigInt(rep.new_id)),
			name: rep.name,
			animated: rep.animated,
		};
	});
	return {items: changed ? next : items, changed};
}

function rewriteMessageRow(
	row: MessageRow,
	emojiMap: ReadonlyMap<string, ReplacedEntry>,
	stickerMap: ReadonlyMap<string, ReplacedEntry>,
): MessageRow | null {
	let changed = false;
	const next: MessageRow = {...row};

	if (row.content) {
		const r = rewriteEmojiTokens(row.content, emojiMap);
		if (r.changed) {
			next.content = r.text;
			changed = true;
		}
	}

	const embeds = rewriteEmbeds(row.embeds, emojiMap);
	if (embeds.changed) {
		next.embeds = embeds.embeds;
		changed = true;
	}

	const stickers = rewriteStickerItems(row.sticker_items, stickerMap);
	if (stickers.changed) {
		next.sticker_items = stickers.items;
		changed = true;
	}

	if (row.message_snapshots?.length) {
		let snapsChanged = false;
		const snaps: Array<MessageSnapshot> = row.message_snapshots.map((snap) => {
			let snapChanged = false;
			const copy: MessageSnapshot = {...snap};
			if (snap.content) {
				const r = rewriteEmojiTokens(snap.content, emojiMap);
				if (r.changed) {
					copy.content = r.text;
					snapChanged = true;
				}
			}
			const se = rewriteEmbeds(snap.embeds, emojiMap);
			if (se.changed) {
				copy.embeds = se.embeds;
				snapChanged = true;
			}
			const ss = rewriteStickerItems(snap.sticker_items, stickerMap);
			if (ss.changed) {
				copy.sticker_items = ss.items;
				snapChanged = true;
			}
			if (snapChanged) snapsChanged = true;
			return snapChanged ? copy : snap;
		});
		if (snapsChanged) {
			next.message_snapshots = snaps;
			changed = true;
		}
	}

	return changed ? next : null;
}

function normalizeReactionPersonaId(personaId: MessageReactionRow['persona_id']): PersonaID {
	if (personaId == null || personaId === '') return createPersonaID(0n);
	return createPersonaID(BigInt(personaId.toString()));
}

function rewriteCustomEmojiPickerKey(key: string, emojiMap: ReadonlyMap<string, ReplacedEntry>): string {
	if (!key.startsWith('custom:')) return key;
	const parts = key.split(':');
	if (parts.length !== 3) return key;
	const rep = emojiMap.get(parts[2]);
	if (!rep) return key;
	return `custom:${rep.guild_id ?? parts[1]}:${rep.new_id}`;
}

function rewriteStickerPickerKey(key: string, stickerMap: ReadonlyMap<string, ReplacedEntry>): string {
	const direct = stickerMap.get(key);
	if (direct) return direct.new_id;
	if (!key.startsWith('unicode:')) {
		const sep = key.indexOf(':');
		if (sep > 0) {
			const guildId = key.slice(0, sep);
			const stickerId = key.slice(sep + 1);
			const rep = stickerMap.get(stickerId);
			if (rep) return `${rep.guild_id ?? guildId}:${rep.new_id}`;
		}
	}
	return key;
}

function rewriteIdList(keys: Array<string>, mapKey: (k: string) => string): {next: Array<string>; changed: boolean} {
	let changed = false;
	const seen = new Set<string>();
	const next: Array<string> = [];
	for (const k of keys) {
		const mapped = mapKey(k);
		if (mapped !== k) changed = true;
		if (seen.has(mapped)) {
			changed = true;
			continue;
		}
		seen.add(mapped);
		next.push(mapped);
	}
	return {next, changed};
}

function maxBigint(a: bigint, b: bigint): bigint {
	if (a >= b) return a;
	return b;
}

function earliestDate(a: Date | null | undefined, b: Date | null | undefined): Date | null {
	if (a && b) return a.getTime() <= b.getTime() ? a : b;
	return a ?? b ?? null;
}

function rewriteUsageMap(
	usage: Record<string, UsageStat>,
	mapKey: (k: string) => string,
): {next: Record<string, UsageStat>; changed: boolean} {
	let changed = false;
	const next: Record<string, UsageStat> = {};
	for (const [k, stat] of Object.entries(usage)) {
		const mapped = mapKey(k);
		if (mapped !== k) changed = true;
		const existing = next[mapped];
		if (existing) {
			changed = true;
			next[mapped] = create(UsageStatSchema, {
				count: existing.count + stat.count,
				lastUsedMs: maxBigint(existing.lastUsedMs, stat.lastUsedMs),
			});
		} else {
			next[mapped] = stat;
		}
	}
	return {next, changed};
}

export function rewriteSyncedPreferences(
	encoded: string | null | undefined,
	emojiMap: ReadonlyMap<string, ReplacedEntry>,
	stickerMap: ReadonlyMap<string, ReplacedEntry>,
	context?: string,
): {encoded: string | null; changed: boolean} {
	if (!encoded) return {encoded: encoded ?? null, changed: false};
	const cleaned = dropRetiredSyncedPreferenceFields(encoded);
	let prefs: SyncedPreferences;
	try {
		prefs = decodeSyncedPreferences(cleaned);
	} catch (error) {
		Logger.warn(
			{context, error: error instanceof Error ? error.message : String(error)},
			'leaving corrupt synced_preferences untouched during expression migration',
		);
		return {encoded, changed: false};
	}

	let changed = false;
	const mapEmojiKey = (k: string) => rewriteCustomEmojiPickerKey(k, emojiMap);
	const mapStickerKey = (k: string) => rewriteStickerPickerKey(k, stickerMap);

	if (prefs.emojiPicker && emojiMap.size > 0) {
		const favs = rewriteIdList(prefs.emojiPicker.favoriteEmojiIds, mapEmojiKey);
		if (favs.changed) {
			prefs.emojiPicker.favoriteEmojiIds = favs.next;
			changed = true;
		}
		const usage = rewriteUsageMap(prefs.emojiPicker.usage, mapEmojiKey);
		if (usage.changed) {
			prefs.emojiPicker.usage = usage.next;
			changed = true;
		}
	}

	if (prefs.emojiPins && emojiMap.size > 0) {
		const pinned = rewriteIdList(prefs.emojiPins.pinnedEmojiIds, mapEmojiKey);
		if (pinned.changed) {
			prefs.emojiPins.pinnedEmojiIds = pinned.next;
			changed = true;
		}
		for (const personaPins of Object.values(prefs.emojiPins.personaPins)) {
			const updated = rewriteIdList(personaPins.emojiIds, mapEmojiKey);
			if (updated.changed) {
				personaPins.emojiIds = updated.next;
				changed = true;
			}
		}
	}

	if (prefs.stickerPicker && stickerMap.size > 0) {
		const favs = rewriteIdList(prefs.stickerPicker.favoriteStickerIds, mapStickerKey);
		if (favs.changed) {
			prefs.stickerPicker.favoriteStickerIds = favs.next;
			changed = true;
		}
		const usage = rewriteUsageMap(prefs.stickerPicker.usage, mapStickerKey);
		if (usage.changed) {
			prefs.stickerPicker.usage = usage.next;
			changed = true;
		}
	}

	if (prefs.doubleTapReaction?.id && emojiMap.size > 0) {
		const rep = emojiMap.get(prefs.doubleTapReaction.id);
		if (rep) {
			prefs.doubleTapReaction.id = rep.new_id;
			prefs.doubleTapReaction.name = rep.name;
			changed = true;
		}
	}

	if (!changed) return {encoded, changed: false};
	const reencoded = dropRetiredSyncedPreferenceFields(encodeSyncedPreferences(prefs)) || null;
	return {encoded: reencoded, changed: true};
}

export async function migrateExpressionReferences(
	done: ReadonlyArray<ReplacedEntry>,
	deps: ReplaceDeps,
	dryRun: boolean,
): Promise<MigrationCounts> {
	const counts = emptyCounts();
	if (done.length === 0) return counts;

	const emojiMap = new Map<string, ReplacedEntry>();
	const stickerMap = new Map<string, ReplacedEntry>();
	for (const entry of done) {
		if (entry.kind === 'emoji') emojiMap.set(entry.old_id, entry);
		else stickerMap.set(entry.old_id, entry);
	}
	const emojiIds = [...emojiMap.keys()];
	const allIds = [...emojiIds, ...stickerMap.keys()];

	const kvTable = quoteIdentifier(deps.postgres.kvTable());
	const boundaryPattern = snowflakeBoundaryRegex(allIds);
	const executeBatch = deps.ops?.executeBatch ?? defaultExecuteBatch;
	const fetchMessage =
		deps.ops?.fetchMessage ??
		((channelId: ChannelID, bucket: number, messageId: MessageID) =>
			fetchOne<MessageRow>(FETCH_MESSAGE.bind({channel_id: channelId, bucket, message_id: messageId})));
	const fetchMessageReactions =
		deps.ops?.fetchMessageReactions ??
		((channelId: ChannelID, bucket: number, messageId: MessageID) =>
			fetchMany<MessageReactionRow>(
				FETCH_MESSAGE_REACTIONS.bind({channel_id: channelId, bucket, message_id: messageId}),
			));
	const userSettingsRepo = deps.ops?.userSettingsRepository ?? new UserSettingsRepository();
	// The reaction rows rewritten below bypass upstream's counted writes: each message is counted again
	// from its rows (tyne-chat/tyne#1134).
	const recount = deps.ops?.recountReactions ?? recountReactions;
	const propagator = new UserAccountUpdatePropagator({gatewayService: deps.gatewayService});

	// 1. messages
	if (allIds.length > 0) {
		const msgRes = await deps.postgres.query<{channel_id: string; bucket: number; message_id: string}>(
			`SELECT row_data->'channel_id'->>'value' AS channel_id,
			        (row_data->>'bucket')::int AS bucket,
			        row_data->'message_id'->>'value' AS message_id
			   FROM ${kvTable}
			  WHERE table_name = 'messages'
			    AND (expires_at IS NULL OR expires_at > now())
			    AND row_data::text ~ $1`,
			[boundaryPattern],
		);
		for (const r of msgRes.rows) {
			if (!r.channel_id || r.bucket == null || !r.message_id) continue;
			const cid = createChannelID(BigInt(r.channel_id));
			const mid = createMessageID(BigInt(r.message_id));
			const row = await fetchMessage(cid, Number(r.bucket), mid);
			if (!row) continue;
			const next = rewriteMessageRow(row, emojiMap, stickerMap);
			if (!next) continue;
			counts.messages++;
			if (!dryRun) await deps.channelRepository.messages.upsertMessage(next, row);
		}
	}

	// 2. message_reactions (PK includes emoji_id, emoji_name, user_id, persona_id)
	if (emojiIds.length > 0) {
		const rxMsgRes = await deps.postgres.query<{channel_id: string; bucket: number; message_id: string}>(
			`SELECT DISTINCT
			        row_data->'channel_id'->>'value' AS channel_id,
			        (row_data->>'bucket')::int AS bucket,
			        row_data->'message_id'->>'value' AS message_id
			   FROM ${kvTable}
			  WHERE table_name = 'message_reactions'
			    AND (expires_at IS NULL OR expires_at > now())
			    AND (row_data->'emoji_id'->>'value') = ANY($1::text[])`,
			[emojiIds],
		);
		for (const r of rxMsgRes.rows) {
			if (!r.channel_id || r.bucket == null || !r.message_id) continue;
			const cid = createChannelID(BigInt(r.channel_id));
			const mid = createMessageID(BigInt(r.message_id));
			const allRows = await fetchMessageReactions(cid, Number(r.bucket), mid);
			const untouched: Array<MessageReactionRow> = [];
			const matched: Array<{rx: MessageReactionRow; rep: ReplacedEntry}> = [];
			for (const rx of allRows) {
				const rep = emojiMap.get(rx.emoji_id.toString());
				if (rep) matched.push({rx, rep});
				else untouched.push(rx);
			}
			if (matched.length === 0) continue;

			const existingKeys = new Set<string>(
				untouched.map(
					(rx) =>
						`${rx.emoji_id.toString()}|${rx.emoji_name}|${rx.user_id.toString()}|${normalizeReactionPersonaId(rx.persona_id).toString()}`,
				),
			);
			const toInsert = new Map<string, MessageReactionRow>();
			const queries: Array<PreparedQuery> = [];

			for (const {rx, rep} of matched) {
				queries.push(
					MessageReactions.deleteByPk({
						channel_id: rx.channel_id,
						bucket: rx.bucket,
						message_id: rx.message_id,
						emoji_id: rx.emoji_id,
						emoji_name: rx.emoji_name,
						user_id: rx.user_id,
						// Pass stored value verbatim (0n vs legacy null) so row_key matches the stored row.
						persona_id: (rx.persona_id ?? null) as MessageReactionRow['persona_id'],
					}),
				);
				const normalizedPersona = normalizeReactionPersonaId(rx.persona_id);
				const targetKey = `${rep.new_id}|${rep.name}|${rx.user_id.toString()}|${normalizedPersona.toString()}`;
				if (existingKeys.has(targetKey)) continue;

				const prior = toInsert.get(targetKey);
				const earliestCreated = earliestDate(prior?.created_at, rx.created_at);
				toInsert.set(targetKey, {
					...rx,
					emoji_id: createEmojiID(BigInt(rep.new_id)),
					emoji_name: rep.name,
					emoji_animated: rep.animated,
					persona_id: normalizedPersona,
					created_at: earliestCreated,
				});
			}

			for (const nextRow of toInsert.values()) {
				queries.push(MessageReactions.upsertAll(nextRow));
			}
			counts.reactions += matched.length;
			if (!dryRun) {
				await executeBatch(queries);
				await recount({channel_id: cid, bucket: Number(r.bucket), message_id: mid});
			}
		}
	}

	// 3. user_settings (custom_status + base64 protobuf synced_preferences)
	if (allIds.length > 0) {
		const usRes = await deps.postgres.query<{user_id: string}>(
			`SELECT row_data->'user_id'->>'value' AS user_id
			   FROM ${kvTable}
			  WHERE table_name = 'user_settings'
			    AND (expires_at IS NULL OR expires_at > now())
			    AND (
			      (cardinality($1::text[]) > 0 AND (row_data->'custom_status'->'emoji_id'->>'value') = ANY($1::text[]))
			      OR (
			        jsonb_typeof(row_data->'synced_preferences') = 'string'
			        AND length(row_data->>'synced_preferences') > 0
			        AND (row_data->>'synced_preferences') ~ '^[A-Za-z0-9+/_-]+={0,2}$'
			        AND length(rtrim(row_data->>'synced_preferences', '=')) % 4 <> 1
			        AND EXISTS (
			          SELECT 1
			            FROM unnest($2::text[]) AS target_id
			           WHERE position(
			                   convert_to(target_id, 'UTF8') IN
			                   decode(
			                     rtrim(translate(row_data->>'synced_preferences', '-_', '+/'), '=')
			                       || repeat('=', (4 - length(rtrim(row_data->>'synced_preferences', '=')) % 4) % 4),
			                     'base64'
			                   )
			                 ) > 0
			        )
			      )
			    )`,
			[emojiIds, allIds],
		);
		for (const r of usRes.rows) {
			if (!r.user_id) continue;
			const uid = createUserID(BigInt(r.user_id));
			const current = await userSettingsRepo.findSettings(uid);
			if (!current) continue;
			const baseRow = current.toRow();
			const nextRow: UserSettingsRow = {...baseRow};
			let changed = false;

			if (baseRow.custom_status?.emoji_id) {
				const rep = emojiMap.get(baseRow.custom_status.emoji_id.toString());
				if (rep) {
					nextRow.custom_status = {
						...baseRow.custom_status,
						emoji_id: createEmojiID(BigInt(rep.new_id)),
						emoji_name: rep.name,
						emoji_animated: rep.animated,
					};
					changed = true;
				}
			}

			const sp = rewriteSyncedPreferences(baseRow.synced_preferences, emojiMap, stickerMap, `user:${r.user_id}`);
			if (sp.changed) {
				nextRow.synced_preferences = sp.encoded;
				changed = true;
			}

			if (!changed) continue;
			counts.user_settings++;
			if (!dryRun) {
				const updated = await userSettingsRepo.upsertSettings(nextRow, baseRow);
				await propagator.dispatchUserSettingsUpdate({userId: uid, settings: updated});
			}
		}
	}

	// 4. personas.signature_emojis (live and soft-deleted)
	if (emojiIds.length > 0) {
		const emojiPattern = snowflakeBoundaryRegex(emojiIds);
		const personaRes = await deps.postgres.query<{user_id: string; persona_id: string}>(
			`SELECT row_data->'user_id'->>'value' AS user_id,
			        row_data->'persona_id'->>'value' AS persona_id
			   FROM ${kvTable}
			  WHERE table_name = 'personas'
			    AND (expires_at IS NULL OR expires_at > now())
			    AND row_data->'signature_emojis' IS NOT NULL
			    AND (row_data->'signature_emojis')::text ~ $1`,
			[emojiPattern],
		);
		for (const r of personaRes.rows) {
			if (!r.user_id || !r.persona_id) continue;
			const uid = createUserID(BigInt(r.user_id));
			const pid = createPersonaID(BigInt(r.persona_id));
			const found = await deps.personaRepository.findById(uid, pid, {includeDeleted: true});
			if (!found || found.signatureEmojis.length === 0) continue;

			let changed = false;
			const seenIds = new Set<string>();
			const nextSig = [];
			for (const item of found.signatureEmojis) {
				let mapped = item;
				if (item.id) {
					const rep = emojiMap.get(item.id);
					if (rep) {
						mapped = {...item, id: rep.new_id, name: rep.name, animated: rep.animated};
						changed = true;
					}
					if (seenIds.has(mapped.id!)) {
						changed = true;
						continue;
					}
					seenIds.add(mapped.id!);
				}
				nextSig.push(mapped);
			}
			if (!changed) continue;
			counts.personas++;
			if (!dryRun) {
				if (found.isDeleted) {
					await deps.personaRepository.writeImport(uid, {
						retire: [],
						steps: [{update: found, params: {signature_emojis: nextSig}}],
					});
				} else {
					await deps.personaRepository.update(uid, pid, {signature_emojis: nextSig});
				}
			}
		}

		// 5. thread_parent_config
		const tpcRes = await deps.postgres.query<{guild_id: string; channel_id: string}>(
			`SELECT row_data->'guild_id'->>'value' AS guild_id,
			        row_data->'channel_id'->>'value' AS channel_id
			   FROM ${kvTable}
			  WHERE table_name = 'thread_parent_config'
			    AND (expires_at IS NULL OR expires_at > now())
			    AND (
			      (row_data->'default_reaction_emoji_id'->>'value') = ANY($1::text[])
			      OR (row_data->'available_tags' IS NOT NULL AND (row_data->'available_tags')::text ~ $2)
			    )`,
			[emojiIds, emojiPattern],
		);
		for (const r of tpcRes.rows) {
			if (!r.guild_id || !r.channel_id) continue;
			const gid = createGuildID(BigInt(r.guild_id));
			const cid = createChannelID(BigInt(r.channel_id));
			const cfg = await deps.channelRepository.threads.getParentConfig(gid, cid);
			if (!cfg) continue;
			const row = cfg.toRow();
			const patch: Partial<Omit<ThreadParentConfigRow, 'guild_id' | 'channel_id'>> = {};

			if (row.default_reaction_emoji_id != null) {
				const rep = emojiMap.get(row.default_reaction_emoji_id.toString());
				if (rep) {
					patch.default_reaction_emoji_id = createEmojiID(BigInt(rep.new_id));
					patch.default_reaction_emoji_name = rep.name;
				}
			}

			if (row.available_tags?.length) {
				let tagsChanged = false;
				const nextTags: NonNullable<ThreadParentConfigRow['available_tags']> = row.available_tags.map((tag) => {
					if (tag.emoji_id == null) return tag;
					const rep = emojiMap.get(tag.emoji_id.toString());
					if (!rep) return tag;
					tagsChanged = true;
					return {
						...tag,
						emoji_id: createEmojiID(BigInt(rep.new_id)),
						emoji_name: rep.name,
					};
				});
				if (tagsChanged) patch.available_tags = nextTags;
			}

			if (Object.keys(patch).length === 0) continue;
			counts.thread_parent_configs++;
			if (!dryRun) await deps.channelRepository.threads.patchParentConfig(gid, cid, patch);
		}
	}

	return counts;
}
