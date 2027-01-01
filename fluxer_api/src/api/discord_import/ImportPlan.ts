// SPDX-License-Identifier: AGPL-3.0-or-later
// Fork: Discord history import (tyne-chat/tyne#608). Applies an import plan made by the operator's
// review tool (tyne-tools discord_import, plan.py): creates the placeholder accounts, personas,
// emoji and stickers it lists, then writes each message through the message repository, so every
// index row (history buckets, pins, attachment lookups, last message) is written as Tyne writes it,
// but nothing is sent: no message events, notifications or unread changes. The one exception is at
// the end: the emoji and sticker lists of the communities the plan adds to go to the gateway
// (ImportExpressionLists.ts), or the apps would never show them. Run by an operator, one plan at a
// time, in a container of the API's image:
//
//   tsx src/api/discord_import/ImportPlan.ts <plan.json> <exports dir> <ledger.json>
//   tsx src/api/discord_import/ImportPlan.ts <plan.json> <exports dir> <ledger.json> --copy-media <origin>
//
// Ids are stable across plans (the review tool's registry), so a plan can be applied again, after a
// fix or a changed decision, or as part of a larger one (tyne-chat/tyne#657). What is not there yet
// is created. What an earlier import wrote is brought up to date by a three-way comparison
// (ImportMerge.ts) with the plan's `previous` entries, which say what that import wrote: changes made
// on Tyne since (edits, reactions, pins, renamed or deleted things) are kept. Messages in `remove`,
// which an earlier import wrote and the plan no longer has, are deleted unless someone changed them.
// Anything else already there is left alone. The ledger lists what was created, updated, removed and
// kept; `--dry-run` works it all out and writes nothing else. `--copy-media` (scratch copies only)
// first copies the avatars, persona avatars, emoji and stickers the plan's messages show from another
// instance's public media route, because a scratch copy of the database starts with empty storage.

import {readFileSync, writeFileSync} from 'node:fs';
import {dirname, join} from 'node:path';
import type {
	AttachmentID,
	ChannelID,
	EmojiID,
	GuildID,
	MessageID,
	PersonaID,
	RoleID,
	StickerID,
	UserID,
} from '@app/api/BrandedTypes';
import {Config, initializeConfig} from '@app/api/Config';
import {recountReactions} from '@app/api/channel/repositories/MessageReactionCountStore';
import type {MessageRepository} from '@app/api/channel/repositories/MessageRepository';
import {
	EMBED_MEDIA_OWNED_ATTACHMENT_FLAG,
	purgeMessageAttachments,
} from '@app/api/channel/services/message/MessageHelpers';
import {addDmThreadParticipants, isDmThreadParent} from '@app/api/channel/services/thread/ForkDmThreads';
import {
	deleteOneOrMany,
	fetchMany,
	fetchOne,
	setDatabaseQueryExecutor,
	upsertOne,
} from '@app/api/database/CassandraQueryExecution';
import {Db} from '@app/api/database/CassandraTypes';
import {ensurePostgresKvSchema, PostgresKvQueryExecutor} from '@app/api/database/PostgresKvQueryExecutor';
import type {
	ChannelStateRow,
	MessageAttachment,
	MessageEmbed,
	MessageEmbedMedia,
	MessageReactionRow,
	MessageRow,
	MessageSnapshot,
} from '@app/api/database/types/MessageTypes';
import {EMPTY_USER_ROW, type UserRow} from '@app/api/database/types/UserTypes';
import {applyClaims, type ClaimEntry, type PlanClaim} from '@app/api/discord_import/ImportClaim';
import {rowsNaming} from '@app/api/discord_import/ImportClaimRows';
import {applyEmojiFates, type PlanEmojiFate} from '@app/api/discord_import/ImportEmojiFates';
import {sendExpressionLists} from '@app/api/discord_import/ImportExpressionLists';
import {moveEmojiRow, moveStickerRow} from '@app/api/discord_import/ImportExpressionMoves';
import {
	applyExpressionReplacements,
	type PlanReplacement,
	type ReplacedEntry,
	type UnchangedReplacement,
} from '@app/api/discord_import/ImportExpressionReplace';
import {fitFilename} from '@app/api/discord_import/ImportFilenames';
import {canonical, changedSince, mergeFields, mergeSets, same} from '@app/api/discord_import/ImportMerge';
import {
	deleteIfEmpty,
	type MoveDeps,
	type MoveResult,
	moveMessages,
	moveThread,
	type PlanMovedFrom,
	type PlanRemoval,
	rewriteTyneLinks,
	updateReferences,
} from '@app/api/discord_import/ImportMove';
import {createNewChannel, type PlanNewChannel} from '@app/api/discord_import/ImportNewChannel';
import {createNewDm, markNewDmRead, type PlanNewDm} from '@app/api/discord_import/ImportNewDm';
import {PersonaTagHolders} from '@app/api/discord_import/ImportPersonaTags';
import {applyPictures, type PicturesResult, type PlanPicture} from '@app/api/discord_import/ImportPictures';
import {stripExportedPicture} from '@app/api/discord_import/ImportStrip';
import {ensureActiveGuildTainted} from '@app/api/experiment/ChannelThreadsGate';
import {mediaProxyMetadataPolicy} from '@app/api/infrastructure/IMediaService';
import {JobLedgerRepository} from '@app/api/jobs/JobLedgerRepository';
import {initializeLogger, Logger} from '@app/api/Logger';
import {getGuildCommandRepository} from '@app/api/middleware/ForkServiceSingletons';
import {
	createSnowflakeService,
	getMediaService,
	setInjectedSnowflakeService,
	setInjectedWorkerService,
} from '@app/api/middleware/ServiceRegistry';
import {
	getCacheService,
	getEntityAssetService,
	getInviteRepository,
	getReadStateRepository,
} from '@app/api/middleware/ServiceSingletons';
import {getMessageSearchService, initializeSearch} from '@app/api/SearchFactory';
import {ChannelState, MessageReactions, Messages, MessagesByAuthorV2} from '@app/api/Tables';
import {JetStreamWorkerQueue} from '@app/api/worker/JetStreamWorkerQueue';
import {initializeWorkerDependencies} from '@app/api/worker/WorkerDependencies';
import {WorkerService} from '@app/api/worker/WorkerService';
import {Config as AppConfig} from '@app/Config';
import {Logger as AppLogger} from '@app/Logger';
import {ChannelTypes, MessageTypes} from '@fluxer/constants/src/ChannelConstants';
import {ServerMessageFlags, THREAD_CHANNEL_TYPES, ThreadMemberFlags} from '@fluxer/constants/src/ThreadConstants';
import {UserFlags} from '@fluxer/constants/src/UserConstants';
import type {PersonaTag} from '@fluxer/schema/src/domains/persona/PersonaSchemas';
import {normalizeFilename} from '@fluxer/schema/src/primitives/FileValidators';
import * as BucketUtils from '@fluxer/snowflake/src/SnowflakeBuckets';
import {JetStreamConnectionManager} from '@pkgs/nats/src/JetStreamConnectionManager';
import {getDefaultPostgresClient, initPostgres} from '@pkgs/postgres/src/Client';

const FETCH_CHANNEL_STATE = ChannelState.select({where: ChannelState.where.eq('channel_id'), limit: 1});
const FETCH_MESSAGE = Messages.select({
	where: [Messages.where.eq('channel_id'), Messages.where.eq('bucket'), Messages.where.eq('message_id')],
	limit: 1,
});
const FETCH_REACTIONS = MessageReactions.select({
	where: [
		MessageReactions.where.eq('channel_id'),
		MessageReactions.where.eq('bucket'),
		MessageReactions.where.eq('message_id'),
	],
});

interface PlanFile {
	path: string;
	name: string;
	/** "custom": a custom picture from the review tool's state folder (CUSTOM_DIR), not from the exports. */
	root?: string;
	sha256?: string;
}

function sameFile(a?: PlanFile | null, b?: PlanFile | null): boolean {
	if (!a || !b) return !a && !b;
	if (a.sha256 && b.sha256) return a.sha256 === b.sha256;
	return a.path === b.path && (a.root ?? '') === (b.root ?? '');
}

function remapTokensDeep<T>(value: T, emojiBack: ReadonlyMap<string, string>): T {
	if (emojiBack.size === 0 || value == null) return value;
	if (typeof value === 'string') {
		// Fork: undoes the review tool's own id choice (tyne-tools discord_import, plan.py's EMOJI.sub, undone by
		// imports.py's _remap_unchanged_plan with this pattern), which swapped every match, code included; reading
		// the text through the parser would leave the ids it wrote inside code pointing at emoji never made.
		// eslint-disable-next-line fluxer/no-message-syntax-scan -- reason above
		return value.replace(/<(a?):([^:<>\s]+):(\d+)>/g, (full, anim, name, eid: string) => {
			const oldId = emojiBack.get(eid);
			return oldId ? `<${anim}:${name}:${oldId}>` : full;
		}) as unknown as T;
	}
	if (Array.isArray(value)) return value.map((item) => remapTokensDeep(item, emojiBack)) as unknown as T;
	if (typeof value === 'object') {
		const out: Record<string, unknown> = {};
		for (const [k, v] of Object.entries(value)) out[k] = remapTokensDeep(v, emojiBack);
		return out as T;
	}
	return value;
}

function remapUnchangedPlanIds(plan: Plan, unchanged: ReadonlyArray<UnchangedReplacement>): void {
	if (unchanged.length === 0) return;
	const emojiBack = new Map<string, string>();
	const stickerBack = new Map<string, string>();
	for (const u of unchanged) {
		if (u.kind === 'emoji') emojiBack.set(u.new_id, u.old_id);
		else stickerBack.set(u.new_id, u.old_id);
	}
	for (const e of plan.emoji) {
		const oldId = emojiBack.get(e.emoji_id);
		if (oldId) e.emoji_id = oldId;
	}
	for (const s of plan.stickers) {
		const oldId = stickerBack.get(s.sticker_id);
		if (oldId) s.sticker_id = oldId;
	}
	for (const m of plan.messages) {
		if (m.content) m.content = remapTokensDeep(m.content, emojiBack);
		if (m.embeds.length) m.embeds = remapTokensDeep(m.embeds, emojiBack);
		if (m.snapshot) {
			m.snapshot = remapTokensDeep(m.snapshot, emojiBack);
			const snapStickers = (m.snapshot as {sticker_items?: Array<{sticker_id: string}>}).sticker_items;
			if (snapStickers) {
				for (const si of snapStickers) {
					const oldId = stickerBack.get(si.sticker_id);
					if (oldId) si.sticker_id = oldId;
				}
			}
		}
		for (const r of m.reactions) {
			if (r.emoji.id) {
				const oldId = emojiBack.get(r.emoji.id);
				if (oldId) r.emoji.id = oldId;
			}
		}
		for (const si of m.sticker_items) {
			const oldId = stickerBack.get(si.sticker_id);
			if (oldId) si.sticker_id = oldId;
		}
	}
}
interface PlanAttachment extends PlanFile {
	attachment_id: string;
	filename: string;
	size: number | null;
	content_type: string;
}
interface PlanMedia {
	url: string | null;
	width?: number | null;
	height?: number | null;
	/** The export's copy, stored on Tyne because the original no longer loads (tyne-chat/tyne#662). */
	local?: PlanFile;
	attachment_id?: string;
	content_type?: string;
}
interface PlanEmbed {
	type: string;
	title: string | null;
	url: string | null;
	description: string | null;
	color: number | null;
	timestamp: string | null;
	author: {name: string | null; url: string | null; icon_url: string | null} | null;
	footer: {text: string | null; icon_url: string | null} | null;
	fields: Array<{name: string; value: string; inline: boolean}>;
	thumbnail: PlanMedia | null;
	image: PlanMedia | null;
	video: PlanMedia | null;
	provider?: {name: string; url: string | null} | null;
}
/** What a forward forwarded, as Tyne keeps a forward's copy (tyne-chat/tyne#661). */
interface PlanSnapshot {
	content: string | null;
	timestamp: string;
	edited_timestamp: string | null;
	mention_user_ids: Array<string>;
	/** Tyne roles it mentions; plans made before 2026-11-21 have none. */
	mention_role_ids?: Array<string>;
	attachments: Array<PlanAttachment>;
	embeds: Array<PlanEmbed>;
}
interface PlanMessage {
	discord_id: string;
	message_id: string;
	type: number;
	author_id: string;
	persona_id: string | null;
	timestamp: string;
	edited_timestamp: string | null;
	pinned_timestamp: string | null;
	content: string | null;
	mention_user_ids: Array<string>;
	/**
	 * Tyne roles the text mentions as real mentions (the review tool's Roles tab), so they highlight for the
	 * role's members as on Tyne. Nothing is notified: the import never queues the send path's mention job.
	 * Plans made before 2026-11-21 have none.
	 */
	mention_role_ids?: Array<string>;
	mention_everyone: boolean;
	/** A reply's target; for a "started a thread" notice, the thread (no message). */
	reference: {message_id: string | null; channel_id: string; guild_id: string | null} | null;
	attachments: Array<PlanAttachment>;
	embeds: Array<PlanEmbed>;
	sticker_items: Array<{sticker_id: string; name: string; animated: boolean}>;
	reactions: Array<{
		emoji: {id: string | null; name: string; animated: boolean};
		users: Array<{user_id: string; persona_id: string | null}>;
	}>;
	snapshot?: PlanSnapshot | null;
	/** The forwarded original, when its channel is on Tyne: the "go to original" link. */
	forward?: {message_id: string; channel_id: string; guild_id: string | null} | null;
	/** A message a thread was started from: the thread hangs from it (and has its id). */
	has_thread?: boolean;
	/** The command the message answered, shown as Tyne's server commands are: a /name chip. */
	command?: {name: string; command_id: string; guild_id: string} | null;
}
/** A Discord thread going to a new thread under its parent's destination: a community channel, or a DM. */
interface PlanThread {
	/** None for a thread in a DM (tyne-chat/tyne#699). */
	guild_id: string | null;
	parent_id: string;
	name: string;
	owner_id: string;
	created_at: string;
	archived: boolean;
	archive_timestamp: string | null;
	auto_archive_duration: number;
	/** Started from a message in the parent, whose id it has: the app shows that message at its top. */
	has_starter: boolean;
	/** A thread moved to a DM: its "started a thread" notice, written in the DM at the thread's time. */
	notice?: {message_id: string; author_id: string; timestamp: string; content: string} | null;
	/** A thread moved to a DM: the DM's Tyne users, who get its history read. */
	read_for?: Array<string>;
}
interface PlanPlaceholder {
	user_id: string;
	username: string;
	global_name: string;
	bot: boolean;
	avatar: PlanFile | null;
}
interface PlanPersona {
	persona_id: string;
	user_id: string;
	name: string;
	tags: Array<{prefix: string | null; suffix: string | null}>;
	deleted: boolean;
	avatar: PlanFile | null;
}
interface PlanEmoji {
	emoji_id: string;
	name: string;
	guild_id: string | null;
	animated: boolean;
	file: PlanFile | null;
}
interface PlanSticker {
	sticker_id: string;
	name: string;
	guild_id: string | null;
	animated: boolean;
	file: PlanFile | null;
}
/** An entry as an earlier import wrote it, with the avatar hash that write produced, if known. */
type Written<T> = T & {_avatar_hash?: string | null};
interface Plan {
	version: number;
	/** The instance the plan was made for: its links point there. */
	origin?: string;
	destination: {
		channel_id: string;
		path: string;
		dm: boolean;
		thread?: PlanThread | null;
		/** A Discord channel going to a new channel in the archive community: created first (ImportNewChannel). */
		new_channel?: PlanNewChannel | null;
		/** A Discord channel going to a DM or group DM not on Tyne yet: created after the placeholders (ImportNewDm). */
		new_dm?: PlanNewDm | null;
	};
	operator_user_id: string;
	placeholders: Array<PlanPlaceholder>;
	personas: Array<PlanPersona>;
	emoji: Array<PlanEmoji>;
	stickers: Array<PlanSticker>;
	/** Tyne emoji the plan's messages show, renamed, moved or taken off their list first (ImportEmojiFates.ts). */
	emoji_fates?: Array<PlanEmojiFate>;
	/** Tyne emoji and stickers whose own picture a custom one replaces (ImportPictures.ts). */
	pictures?: Array<PlanPicture>;
	/** Existing emoji and stickers whose image changed, replaced with new ids (ImportExpressionReplace.ts). */
	replacements?: Array<PlanReplacement>;
	messages: Array<PlanMessage>;
	/** What earlier imports wrote for the objects in this plan, by Tyne id: the base of the three-way
	 * comparison (ImportMerge.ts). An object with no entry here is created, or left alone if it exists. */
	previous?: {
		messages?: Record<string, PlanMessage>;
		placeholders?: Record<string, Written<PlanPlaceholder>>;
		personas?: Record<string, Written<PlanPersona>>;
		emoji?: Record<string, PlanEmoji>;
		stickers?: Record<string, PlanSticker>;
	};
	/** Messages earlier imports wrote that the plan no longer has, as they wrote them, each with the channel it was
	 * written to (`written_in`; this one when absent): removed from there unless someone changed them on Tyne. */
	remove?: Array<PlanMessage & {written_in?: string | null}>;
	/** Where an earlier import of this channel wrote, when its decision has since sent it elsewhere (ImportMove.ts). */
	moved_from?: PlanMovedFrom | null;
	/** Its decision skips it now: what imports of it wrote is removed (ImportMove.ts). */
	removal?: (PlanRemoval & {parent_id?: string | null; parent_created?: boolean}) | null;
	/** Placeholders whose people have joined Tyne, handed to their accounts and deleted, last (ImportClaim.ts). */
	claims?: Array<PlanClaim>;
}
type Kind = 'message' | 'placeholder' | 'persona' | 'emoji' | 'sticker';
interface Ledger {
	plan: string;
	started_at: string;
	finished_at: string | null;
	destination: string;
	placeholders: Array<string>;
	personas: Array<{user_id: string; persona_id: string}>;
	emoji: Array<{emoji_id: string; guild_id: string | null}>;
	stickers: Array<{sticker_id: string; guild_id: string | null}>;
	/** Tyne emoji this run renamed, moved or took off their list as planned, or found so already. */
	emoji_fates?: Array<string>;
	/** Tyne emoji and stickers whose picture this run replaced ("<kind>:<id>"), and where each old one was kept. */
	pictures?: Array<string>;
	replaced_pictures?: PicturesResult['kept'];
	replacements?: Array<ReplacedEntry>;
	unchanged_replacements?: Array<UnchangedReplacement>;
	messages: Array<string>;
	reactions: number;
	storage_keys: Array<string>;
	skipped_existing: number;
	/** Messages an earlier import wrote that the plan has exactly as then: not read back from Tyne, nothing to do. */
	unchanged?: number;
	copied_media: number;
	/** Objects an earlier import wrote that this run brought up to date. */
	updated: Record<Kind, Array<string>>;
	removed: {message: Array<string>; placeholder?: Array<string>; persona?: Array<string>};
	/** Placeholders handed to the Tyne users they stood for, and those the run would not (ImportClaim.ts). */
	claims?: Array<ClaimEntry>;
	refused_claims?: Awaited<ReturnType<typeof applyClaims>>['refused'];
	/** Messages this run moved here from where an earlier import wrote them (ImportMove.ts). */
	moved?: Array<string>;
	/** Changes made on Tyne that this run kept, by what they were. */
	kept: Record<string, number>;
	/** The avatar hash each placeholder or persona got when this run wrote its avatar. */
	hashes: {placeholder: Record<string, string | null>; persona: Record<string, string | null>};
	dry_run: boolean;
}

const [planPath, exportsDir, ledgerPath, ...rest] = process.argv.slice(2);
if (!planPath || !exportsDir || !ledgerPath) {
	console.error('usage: ImportPlan.ts <plan.json> <exports dir> <ledger.json> [--copy-media <origin>] [--dry-run]');
	process.exit(2);
}
const copyMediaFrom = rest.includes('--copy-media') ? rest[rest.indexOf('--copy-media') + 1] : null;
// Works out everything the run would do and writes nothing: the ledger then says what it would have done.
const dryRun = rest.includes('--dry-run');

const id = <T>(value: string) => BigInt(value) as unknown as T;

/** The bio a placeholder starts with; one written on Tyne is kept (tyne-chat/tyne#682). */
const PLACEHOLDER_BIO = 'Placeholder account: messages imported from Discord.';
// Custom pictures made on the review page (tyne-chat/tyne#608, 2026-11-18): run.sh mounts them here.
const CUSTOM_DIR = process.env.DIMPORT_CUSTOM_DIR || '/custom';
const readBase64 = (file: PlanFile) =>
	readFileSync(join(file.root === 'custom' ? CUSTOM_DIR : exportsDir, file.path)).toString('base64');

/** Where the export's copy of a preview's media goes: next to the channel's attachments, flagged as the
 * preview's own, as Tyne keeps media it hosts for a preview itself (MessageHelpers.ts). */
function ownedMediaKey(channelId: ChannelID, m: PlanMedia): string | null {
	return m.local && m.attachment_id
		? `attachments/${channelId}/${m.attachment_id}/${normalizeFilename(m.local.name) || 'file'}`
		: null;
}

function embedMedia(m: PlanMedia | null, channelId: ChannelID): MessageEmbedMedia | null {
	if (!m) return null;
	const owned = ownedMediaKey(channelId, m);
	const url = owned ? `${Config.endpoints.media}/${owned}` : m.url;
	if (!url) return null;
	return {
		url,
		width: m.width ?? null,
		height: m.height ?? null,
		description: null,
		content_type: owned ? (m.content_type ?? null) : null,
		content_hash: null,
		placeholder: null,
		flags: owned ? EMBED_MEDIA_OWNED_ATTACHMENT_FLAG : 0,
		duration: null,
	};
}

function toEmbed(e: PlanEmbed, channelId: ChannelID): MessageEmbed {
	return {
		type: e.type,
		title: e.title,
		description: e.description,
		url: e.url,
		timestamp: e.timestamp ? new Date(e.timestamp) : null,
		color: e.color,
		author: e.author ? {name: e.author.name, url: e.author.url, icon_url: e.author.icon_url} : null,
		provider: e.provider ? {name: e.provider.name, url: e.provider.url} : null,
		thumbnail: embedMedia(e.thumbnail, channelId),
		image: embedMedia(e.image, channelId),
		video: embedMedia(e.video, channelId),
		footer: e.footer ? {text: e.footer.text, icon_url: e.footer.icon_url} : null,
		fields: e.fields.length ? e.fields.map((f) => ({name: f.name, value: f.value, inline: f.inline})) : null,
		nsfw: null,
	};
}

// The message fields an import writes and a re-import compares (attachments and reactions apart).
const MESSAGE_FIELDS = [
	'author_id',
	'persona_id',
	'type',
	'content',
	'edited_timestamp',
	'pinned_timestamp',
	'mention_everyone',
	'mention_users',
	'mention_roles',
	'embeds',
	'sticker_items',
	'message_reference',
] as const;
type MessageFields = Pick<MessageRow, (typeof MESSAGE_FIELDS)[number]>;

/** A reply's reference, or a forward's (type 1) when its original's channel is on Tyne. */
function messageReference(m: PlanMessage): MessageRow['message_reference'] {
	const target = m.reference ?? m.forward;
	if (!target) return null;
	return {
		channel_id: id<ChannelID>(target.channel_id),
		message_id: target.message_id ? id<MessageID>(target.message_id) : null,
		guild_id: target.guild_id ? id<GuildID>(target.guild_id) : null,
		type: m.reference ? 0 : 1,
	};
}

/**
 * A thread moved to a DM: Tyne's "started a thread" notice in the DM at the thread's time, pointing at it, as
 * the thread's starter writes one on Tyne. Written once; nothing else in the DM changes.
 */
async function writeDmThreadNotice(
	notice: NonNullable<PlanThread['notice']>,
	dmId: ChannelID,
	threadId: ChannelID,
	deps: {channelRepository: {messages: Pick<MessageRepository, 'getMessage' | 'upsertMessage'>}},
	dryRun: boolean,
): Promise<void> {
	const messageId = id<MessageID>(notice.message_id);
	if (await deps.channelRepository.messages.getMessage(dmId, messageId)) return;
	console.log(`${dryRun ? 'would write' : 'wrote'} the thread's notice in the DM`);
	if (dryRun) return;
	const m: PlanMessage = {
		discord_id: '',
		message_id: notice.message_id,
		type: MessageTypes.THREAD_CREATED,
		author_id: notice.author_id,
		persona_id: null,
		timestamp: notice.timestamp,
		edited_timestamp: null,
		pinned_timestamp: null,
		content: notice.content,
		mention_user_ids: [],
		mention_everyone: false,
		reference: {message_id: null, channel_id: threadId.toString(), guild_id: null},
		attachments: [],
		embeds: [],
		sticker_items: [],
		reactions: [],
	};
	await deps.channelRepository.messages.upsertMessage(
		{
			channel_id: dmId,
			bucket: BucketUtils.makeBucket(messageId),
			message_id: messageId,
			...messageFields(m, dmId),
			webhook_id: null,
			webhook_name: null,
			webhook_avatar_hash: null,
			flags: 0,
			mention_channels: null,
			attachments: null,
			message_snapshots: null,
			call: null,
			poll: null,
			has_reaction: false,
			version: 1,
		},
		null,
	);
}

function messageFields(m: PlanMessage, channelId: ChannelID): MessageFields {
	return {
		author_id: id<UserID>(m.author_id),
		persona_id: m.persona_id ? id<PersonaID>(m.persona_id) : null,
		type: m.type,
		content: m.content,
		edited_timestamp: m.edited_timestamp ? new Date(m.edited_timestamp) : null,
		pinned_timestamp: m.pinned_timestamp ? new Date(m.pinned_timestamp) : null,
		mention_everyone: m.mention_everyone,
		mention_users: m.mention_user_ids.length ? new Set(m.mention_user_ids.map((u) => id<UserID>(u))) : null,
		mention_roles: m.mention_role_ids?.length ? new Set(m.mention_role_ids.map((r) => id<RoleID>(r))) : null,
		embeds: m.embeds.length ? m.embeds.map((e) => toEmbed(e, channelId)) : null,
		sticker_items: m.sticker_items.length
			? m.sticker_items.map((s) => ({sticker_id: id<StickerID>(s.sticker_id), name: s.name, animated: s.animated}))
			: null,
		message_reference: messageReference(m),
	};
}

// A forward's copy, comparable between a plan entry and a stored row. Nobody can edit a forward on
// Tyne, so the copy is compared as a whole; its files by id and stored name, as attachments are.
function plannedSnapshot(s: PlanSnapshot | null | undefined, channelId: ChannelID): string {
	if (!s) return canonical(null);
	return canonical({
		content: s.content,
		timestamp: new Date(s.timestamp),
		edited_timestamp: s.edited_timestamp ? new Date(s.edited_timestamp) : null,
		mention_users: new Set(s.mention_user_ids),
		mention_roles: new Set(s.mention_role_ids ?? []),
		embeds: s.embeds.map((e) => toEmbed(e, channelId)),
		attachments: s.attachments.map((a) => ({id: a.attachment_id, filename: storedFilename(a)})),
	});
}

function storedSnapshot(row: MessageRow): string {
	const s = row.message_snapshots?.[0];
	if (!s) return canonical(null);
	return canonical({
		content: s.content,
		timestamp: s.timestamp,
		edited_timestamp: s.edited_timestamp,
		mention_users: s.mention_users,
		mention_roles: s.mention_roles,
		embeds: s.embeds,
		attachments: (s.attachments ?? []).map((a) => ({id: a.attachment_id, filename: a.filename})),
	});
}

/** A plan's forward copy including where its files come from, to tell whether the plan changed it. */
function snapshotSource(s: PlanSnapshot | null | undefined, channelId: ChannelID): string {
	return canonical([plannedSnapshot(s, channelId), s?.attachments.map((a) => a.path) ?? null]);
}

function rowFields(row: MessageRow): MessageFields {
	return Object.fromEntries(MESSAGE_FIELDS.map((field) => [field, row[field]])) as MessageFields;
}

function storedFilename(a: PlanAttachment): string {
	return fitFilename(normalizeFilename(a.filename) || 'file');
}

function attachmentKey(channelId: ChannelID, a: PlanAttachment): string {
	return `attachments/${channelId}/${a.attachment_id}/${storedFilename(a)}`;
}

/** What a plan's attachments are: ids, source files and names (the stored metadata follows from them). */
function attachmentIdentity(attachments: Array<PlanAttachment>): string {
	return canonical(attachments.map((a) => ({id: a.attachment_id, path: a.path, filename: storedFilename(a)})));
}

interface ReactionWrite {
	emoji_id: EmojiID;
	emoji_name: string;
	emoji_animated: boolean;
	user_id: UserID;
	persona_id: bigint;
}

/** A reaction row's key; stored rows may carry the persona as a string, or none for the account (0). */
function reactionKey(r: {
	emoji_id: bigint;
	emoji_name: string;
	user_id: bigint;
	persona_id?: bigint | string | null;
}): string {
	return `${r.emoji_id}|${r.emoji_name}|${r.user_id}|${r.persona_id ?? 0}`;
}

/** The reaction rows a plan message asks for, by key. */
function planReactions(m: PlanMessage): Map<string, ReactionWrite> {
	const rows = new Map<string, ReactionWrite>();
	for (const r of m.reactions) {
		for (const u of r.users) {
			const row: ReactionWrite = {
				emoji_id: r.emoji.id ? id<EmojiID>(r.emoji.id) : (0n as unknown as EmojiID),
				emoji_name: r.emoji.name,
				emoji_animated: r.emoji.animated,
				user_id: id<UserID>(u.user_id),
				persona_id: u.persona_id ? BigInt(u.persona_id) : 0n,
			};
			rows.set(reactionKey(row), row);
		}
	}
	return rows;
}

async function main(): Promise<void> {
	initializeConfig(AppConfig);
	initializeLogger(AppLogger);
	const plan = JSON.parse(readFileSync(planPath, 'utf8')) as Plan;
	if (plan.version !== 1) throw new Error(`unknown plan version ${plan.version}`);
	// A plan's links and previous entries belong to the instance it was made for.
	if (plan.origin && new URL(plan.origin).origin !== new URL(Config.endpoints.webApp).origin)
		throw new Error(`the plan was made for ${plan.origin}, but this instance is ${Config.endpoints.webApp}`);

	// The worker's start-up (worker/WorkerMain.ts), without its consumers and schedules.
	await initPostgres(Config.postgres, (diagnostic) => Logger.error(diagnostic, 'Postgres connection error'));
	const postgres = getDefaultPostgresClient();
	await ensurePostgresKvSchema(postgres);
	setDatabaseQueryExecutor(new PostgresKvQueryExecutor(postgres));
	const snowflakeService = createSnowflakeService();
	await snowflakeService.initialize();
	setInjectedSnowflakeService(snowflakeService);
	const jetStream = new JetStreamConnectionManager({
		url: Config.nats.jetStreamUrl,
		token: Config.nats.authToken || undefined,
		name: 'discord-import',
	});
	await jetStream.connect();
	const workerService = new WorkerService(
		new JetStreamWorkerQueue(jetStream),
		snowflakeService,
		new JobLedgerRepository(),
	);
	setInjectedWorkerService(workerService);
	await initializeSearch(getCacheService());
	const deps = await initializeWorkerDependencies(snowflakeService);
	const media = getMediaService();
	const assets = getEntityAssetService();
	const cdn = Config.s3.buckets.cdn;

	const channelId = id<ChannelID>(plan.destination.channel_id);
	let destination = await deps.channelRepository.channelData.findUnique(channelId);
	const thread = plan.destination.thread;
	const threadCreated = !destination && thread != null;
	// A thread in a DM comes after the DM, which the plan may create (with a placeholder this run makes).
	const dmThread = threadCreated && thread.guild_id === null;
	const makeThread = async (): Promise<void> => {
		if (!thread) return;
		// A Discord thread going to a new thread: created as Tyne creates one (ThreadCreationService), owned
		// by whoever started it, in a community then marked as having threads, which the apps need to show it.
		const parent = await deps.channelRepository.channelData.findUnique(id<ChannelID>(thread.parent_id));
		if (!parent && dryRun && plan.destination.new_dm?.channel_id === thread.parent_id) {
			console.log(
				`would create the thread ${thread.name}${thread.archived ? ' (closed)' : ''} in the DM it would create`,
			);
			return;
		}
		if (!parent) throw new Error(`the thread's parent channel ${thread.parent_id} does not exist`);
		// In a DM (tyne-chat/tyne#699) the thread has no community, its owner is one of the DM's people, and everyone
		// in the DM follows it, as when it is started on Tyne (ThreadCreationService).
		const inDm = thread.guild_id === null;
		if (inDm && !isDmThreadParent(parent)) throw new Error(`the thread's parent ${thread.parent_id} is not a DM`);
		let ownerId = id<UserID>(thread.owner_id);
		if (inDm && !parent.recipientIds.has(ownerId)) {
			const [first] = [...parent.recipientIds].sort((a, b) => (a < b ? -1 : 1));
			console.log(`the thread ${thread.name}'s owner ${ownerId} is not in the DM; owned by ${first} instead`);
			ownerId = first;
		}
		if (!dryRun) {
			const guildId = inDm ? null : id<GuildID>(thread.guild_id!);
			const createdAt = new Date(thread.created_at);
			const members = [{userId: ownerId, flags: ThreadMemberFlags.HAS_INTERACTED}];
			if (inDm) addDmThreadParticipants(members, parent);
			await deps.channelRepository.threads.create({
				channel: {
					channel_id: channelId,
					guild_id: guildId,
					type: ChannelTypes.PUBLIC_THREAD,
					name: thread.name,
					topic: null,
					icon_hash: null,
					url: null,
					parent_id: parent.id,
					position: null,
					owner_id: ownerId,
					recipient_ids: null,
					nsfw: null,
					rate_limit_per_user: 0,
					bitrate: null,
					user_limit: null,
					voice_connection_limit: null,
					rtc_region: null,
					rtc_p2p: null,
					moderators_see_anonymous_votes: null,
					last_message_id: null,
					last_pin_timestamp: null,
					permission_overwrites: null,
					nicks: null,
					soft_deleted: false,
					indexed_at: createdAt,
					version: 1,
				},
				parentType: parent.type,
				autoArchiveDuration: thread.auto_archive_duration,
				invitable: null,
				flags: 0,
				appliedTags: [],
				hasStarter: thread.has_starter,
				createdAt,
				members,
			});
			if (guildId) await ensureActiveGuildTainted(guildId);
			destination = await deps.channelRepository.channelData.findUnique(channelId);
		}
		console.log(
			`${dryRun ? 'would create' : 'created'} the thread ${thread.name}${thread.archived ? ' (closed)' : ''}`,
		);
		if (inDm && thread.notice) await writeDmThreadNotice(thread.notice, parent.id, channelId, deps, dryRun);
	};
	if (threadCreated && !dmThread) await makeThread();
	const newChannel = plan.destination.new_channel;
	const channelCreated = !destination && newChannel != null;
	if (channelCreated) {
		// Created once: when an earlier import of this channel wrote to it and it is gone, it was deleted on
		// Tyne, and the import stops rather than make it again.
		if (Object.keys(plan.previous?.messages ?? {}).length && plan.moved_from?.kind !== 'channel')
			throw new Error(`the channel ${channelId} an earlier import created is gone; not creating it again`);
		const made = await createNewChannel(newChannel, deps, dryRun);
		if (made.createdCategory)
			console.log(`${dryRun ? 'would create' : 'created'} the category ${newChannel.category?.name}`);
		const what = newChannel.type === 'voice' ? 'voice channel ' : 'channel #';
		console.log(`${dryRun ? 'would create' : 'created'} the ${what}${made.name}`);
		destination = made.channel;
	}
	const newDm = plan.destination.new_dm;
	// The plan's channel goes to a new DM; or a thread moved to a DM goes into one the plan creates.
	const dmCreated = !destination && !dmThread && newDm != null;
	const threadDmCreated = dmThread && newDm != null;
	if (dmCreated && Object.keys(plan.previous?.messages ?? {}).length && plan.moved_from?.kind !== 'channel')
		throw new Error(`the DM ${channelId} an earlier import created is gone; not creating it again`);
	if (!destination && !dmCreated && !dmThread && !(dryRun && (threadCreated || channelCreated)))
		throw new Error(`destination channel ${channelId} does not exist`);
	const ledger: Ledger = {
		plan: planPath,
		started_at: new Date().toISOString(),
		finished_at: null,
		destination: plan.destination.channel_id,
		placeholders: [],
		personas: [],
		emoji: [],
		stickers: [],
		messages: [],
		reactions: 0,
		storage_keys: [],
		skipped_existing: 0,
		unchanged: 0,
		copied_media: 0,
		updated: {message: [], placeholder: [], persona: [], emoji: [], sticker: []},
		removed: {message: []},
		kept: {},
		hashes: {placeholder: {}, persona: {}},
		dry_run: dryRun,
	};
	const save = () => writeFileSync(ledgerPath, JSON.stringify(ledger, null, 1));
	const keep = (what: string, times = 1) => {
		if (times > 0) ledger.kept[what] = (ledger.kept[what] ?? 0) + times;
	};
	const updated = (kind: Kind, tyneId: string) => {
		if (!ledger.updated[kind].includes(tyneId)) ledger.updated[kind].push(tyneId);
	};
	const previous = plan.previous ?? {};

	if (copyMediaFrom && !dryRun) ledger.copied_media = await copyMedia(plan, copyMediaFrom, deps, cdn);

	const uploadAvatar = async (userId: UserID, file: PlanFile): Promise<string | null> => {
		if (dryRun) return null;
		const prepared = await assets.prepareAssetUpload({
			assetType: 'avatar',
			entityType: 'user',
			entityId: userId,
			previousHash: null,
			base64Image: readBase64(file),
			errorPath: 'avatar',
		});
		if (prepared.newS3Key) ledger.storage_keys.push(prepared.newS3Key);
		return prepared.newHash;
	};

	// Placeholder accounts, personas, emoji and stickers are shared between channels: an earlier
	// import's are brought up to date field by field, and never deleted.
	for (const p of plan.placeholders) {
		const userId = id<UserID>(p.user_id);
		const existing = await deps.userRepository.findUnique(userId);
		const prev = previous.placeholders?.[p.user_id];
		if (!existing) {
			if (prev) {
				keep('placeholder deleted on Tyne');
				continue;
			}
			const {discriminator, available} = await deps.discriminatorService.generateDiscriminator({username: p.username});
			if (!available) throw new Error(`no free tag for username ${p.username}`);
			const avatarHash = p.avatar ? await uploadAvatar(userId, p.avatar) : null;
			if (!dryRun)
				await deps.userRepository.create({
					...EMPTY_USER_ROW,
					user_id: userId,
					username: p.username,
					discriminator,
					global_name: p.global_name,
					bot: p.bot,
					system: false,
					email_verified: true,
					authenticator_types: new Set(),
					flags: UserFlags.IMPORTED,
					bio: PLACEHOLDER_BIO,
					avatar_hash: avatarHash,
					version: 1,
				});
			if (!dryRun) await deps.userCacheService.invalidateUserCache(userId);
			ledger.placeholders.push(p.user_id);
			ledger.hashes.placeholder[p.user_id] = avatarHash;
			save();
			continue;
		}
		// A placeholder made before they were marked gets the mark, and the bio if it has none (its id is
		// the importer's own, so it is one).
		const mark: Partial<UserRow> = {};
		if ((existing.flags & UserFlags.IMPORTED) === 0n) mark.flags = existing.flags | UserFlags.IMPORTED;
		if (existing.bio === null) mark.bio = PLACEHOLDER_BIO;
		if (!prev) {
			if (Object.keys(mark).length) {
				if (!dryRun) {
					await deps.userRepository.patchUpsert(userId, mark, existing.toRow());
					await deps.userCacheService.invalidateUserCache(userId);
				}
				updated('placeholder', p.user_id);
				save();
			} else ledger.skipped_existing++;
			continue;
		}
		const merge = mergeFields(
			{global_name: prev.global_name, bot: prev.bot},
			{global_name: existing.globalName ?? '', bot: existing.isBot},
			{global_name: p.global_name, bot: p.bot},
			['global_name', 'bot'],
		);
		for (const field of merge.kept) keep(`placeholder ${field}`);
		if (p.username !== prev.username) keep('placeholder username (imports never change one: use the admin panel)');
		const patch: Partial<UserRow> = {...mark, ...merge.patch};
		if ((prev.avatar?.path ?? null) !== (p.avatar?.path ?? null)) {
			if (prev._avatar_hash !== undefined && existing.avatarHash === prev._avatar_hash) {
				patch.avatar_hash = p.avatar ? await uploadAvatar(userId, p.avatar) : null;
				ledger.hashes.placeholder[p.user_id] = patch.avatar_hash;
			} else keep('placeholder avatar');
		}
		if (Object.keys(patch).length) {
			if (!dryRun) {
				await deps.userRepository.patchUpsert(userId, patch, existing.toRow());
				await deps.userCacheService.invalidateUserCache(userId);
			}
			updated('placeholder', p.user_id);
			save();
		}
	}

	// A DM the plan creates may be with a placeholder this run made, so it comes after them.
	if (dmCreated || threadDmCreated) {
		const made = await createNewDm(newDm!, deps, dryRun);
		const done = made.created ? 'created' : 'found';
		console.log(`${dryRun ? 'would create' : done} the DM ${newDm!.channel_id}`);
		if (dmCreated) destination = made.channel;
		// Its only message so far is the thread's notice: it arrives read.
		if (threadDmCreated && made.created && thread?.notice && !dryRun)
			await markNewDmRead(newDm!, thread.notice.message_id, deps);
	}
	if (dmThread) await makeThread();

	const personaTags = (tags: PlanPersona['tags']): Array<PersonaTag> =>
		tags.map((t) => ({...(t.prefix ? {prefix: t.prefix} : {}), ...(t.suffix ? {suffix: t.suffix} : {})}));
	// No tag on two live personas of one owner (tyne-chat/tyne#962): the one that has it keeps it.
	const tagHolders = new PersonaTagHolders(async (userId) =>
		(await deps.personaRepository.findByUserId(id<UserID>(userId))).map((persona) => ({
			id: persona.id.toString(),
			tags: persona.personaTags,
			deleted: persona.isDeleted,
		})),
	);
	const freeTags = async (p: PlanPersona, tags: Array<PersonaTag>): Promise<Array<PersonaTag>> => {
		const {kept, dropped} = await tagHolders.free(p.user_id, p.persona_id, tags);
		if (dropped.length) {
			keep('persona tag another persona holds', dropped.length);
			console.log(
				`${dryRun ? 'would leave' : 'left'} ${dropped.map((t) => `${t.prefix ?? ''}text${t.suffix ?? ''}`).join(', ')} off ${p.name}: another persona of the owner holds it`,
			);
		}
		return kept;
	};
	for (const p of plan.personas) {
		const userId = id<UserID>(p.user_id);
		const personaId = id<PersonaID>(p.persona_id);
		const found = await deps.personaRepository.findById(userId, personaId, {includeDeleted: true});
		const prev = previous.personas?.[p.persona_id];
		if (!found) {
			if (prev) {
				keep('persona deleted on Tyne');
				continue;
			}
			const avatarHash = p.avatar ? await uploadAvatar(userId, p.avatar) : null;
			// A deleted one keeps its tags: it gives up any that are taken if it is ever restored.
			const tags = p.deleted ? personaTags(p.tags) : await freeTags(p, personaTags(p.tags));
			await tagHolders.record(p.user_id, p.persona_id, tags, p.deleted);
			if (!dryRun) {
				await deps.personaRepository.create({
					user_id: userId,
					persona_id: personaId,
					name: p.name,
					avatar_hash: avatarHash,
					persona_tags: tags,
					visibility: 'unlisted',
				});
				if (p.deleted) await deps.personaRepository.delete(userId, personaId);
			}
			ledger.personas.push({user_id: p.user_id, persona_id: p.persona_id});
			ledger.hashes.persona[p.persona_id] = avatarHash;
			save();
			continue;
		}
		if (!prev) {
			ledger.skipped_existing++;
			continue;
		}
		const merge = mergeFields(
			{name: prev.name, persona_tags: personaTags(prev.tags), deleted: prev.deleted},
			{name: found.name, persona_tags: found.personaTags, deleted: found.isDeleted},
			{name: p.name, persona_tags: personaTags(p.tags), deleted: p.deleted},
			['name', 'persona_tags', 'deleted'],
		);
		for (const field of merge.kept) keep(`persona ${field}`);
		const params: {name?: string; persona_tags?: Array<PersonaTag>; avatar_hash?: string | null} = {};
		if (merge.patch.name !== undefined) params.name = merge.patch.name;
		if (merge.patch.persona_tags !== undefined) params.persona_tags = merge.patch.persona_tags;
		if ((prev.avatar?.path ?? null) !== (p.avatar?.path ?? null)) {
			if (prev._avatar_hash !== undefined && found.avatarHash === prev._avatar_hash) {
				params.avatar_hash = p.avatar ? await uploadAvatar(userId, p.avatar) : null;
				ledger.hashes.persona[p.persona_id] = params.avatar_hash;
			} else keep('persona avatar');
		}
		// Live once written (restored, or live and given new tags): no tag another live persona holds.
		const live = merge.patch.deleted === false || (!found.isDeleted && merge.patch.deleted !== true);
		if (live && (params.persona_tags !== undefined || merge.patch.deleted === false)) {
			const tags = await freeTags(p, params.persona_tags ?? found.personaTags);
			if (params.persona_tags !== undefined || tags.length !== found.personaTags.length) params.persona_tags = tags;
		}
		await tagHolders.record(p.user_id, p.persona_id, params.persona_tags ?? found.personaTags, !live);
		if (!Object.keys(params).length && merge.patch.deleted === undefined) continue;
		if (!dryRun) {
			if (merge.patch.deleted === false) {
				await deps.personaRepository.writeImport(userId, {retire: [], steps: [{restore: found, params}]});
			} else if (found.isDeleted) {
				await deps.personaRepository.writeImport(userId, {retire: [], steps: [{update: found, params}]});
			} else {
				if (Object.keys(params).length) await deps.personaRepository.update(userId, personaId, params);
				if (merge.patch.deleted === true) await deps.personaRepository.delete(userId, personaId);
			}
		}
		updated('persona', p.persona_id);
		save();
	}

	// Existing Tyne emoji renamed, moved or taken off their list, before any message shows them by their new name.
	// Recorded as done only once their lists are sent, at the end: a run that stops before plans them again, and
	// finding them done sends the lists then (Carbon's review of tyne-chat/tyne#608).
	const fates = await applyEmojiFates(plan.emoji_fates ?? [], deps, dryRun, plan.operator_user_id);
	ledger.storage_keys.push(...fates.copied.map((emojiId) => `emojis/${emojiId}`));
	if (fates.missing.length) Logger.warn({emoji: fates.missing}, 'emoji to rename or move are no longer on Tyne');
	if (fates.changed.length)
		Logger.warn({emoji: fates.changed}, 'emoji renamed or moved on Tyne since the review; left as they are');
	if (fates.noCommunity.length)
		Logger.warn({emoji: fates.noCommunity}, 'emoji to move or copy to a community no longer on Tyne; left as they are');
	keep('emoji renamed or moved on Tyne', fates.changed.length);
	keep('emoji to rename or move deleted on Tyne', fates.missing.length);
	keep('emoji to move or copy to a deleted community', fates.noCommunity.length);
	save();

	// Existing emoji or stickers whose picture changed: allocate a new id, upload it alongside the old, swap any
	// community row atomically and migrate stored references so clients never stick on stale 1-year CDN caches.
	const replacements = await applyExpressionReplacements(
		plan.replacements ?? [],
		{...deps, mediaService: media, postgres},
		{dryRun, bucket: cdn, read: readBase64, operatorUserId: plan.operator_user_id},
	);
	ledger.storage_keys.push(...replacements.storageKeys);
	ledger.replacements = replacements.done;
	ledger.unchanged_replacements = replacements.unchanged;
	for (const k of replacements.kept) keep(k);
	remapUnchangedPlanIds(plan, replacements.unchanged);
	const doneReplacements = new Map<string, ReplacedEntry>(replacements.done.map((r) => [`${r.kind}:${r.new_id}`, r]));
	const unchangedReplacements = new Set<string>(replacements.unchanged.map((u) => `${u.kind}:${u.old_id}`));
	save();

	// Tyne emoji and stickers whose own picture a custom one replaces, after any move or copy (a copy keeps the old).
	const pictures = await applyPictures(plan.pictures ?? [], deps, {
		dryRun,
		bucket: cdn,
		read: readBase64,
		keepDir: join(dirname(ledgerPath), 'replaced'),
		stamp: new Date()
			.toISOString()
			.replace(/[-:]/g, '')
			.replace(/\.\d+Z$/, 'Z'),
	});
	ledger.pictures = pictures.done;
	ledger.replaced_pictures = pictures.kept;
	if (pictures.missing.length)
		Logger.warn({pictures: pictures.missing}, 'emoji or stickers to give a new picture are no longer on Tyne');
	save();

	// Communities whose list lost an emoji or sticker the plan moved elsewhere or made archive-only.
	const vacatedEmojiGuilds = new Set<string>();
	const vacatedStickerGuilds = new Set<string>();
	for (const e of plan.emoji) {
		const doneRep = doneReplacements.get(`emoji:${e.emoji_id}`);
		if (doneRep) {
			ledger.emoji.push({emoji_id: e.emoji_id, guild_id: doneRep.guild_id});
			save();
			continue;
		}
		const file = e.file;
		if (!file) {
			Logger.warn({emoji: e.name}, 'emoji has no image in the export; skipped');
			continue;
		}
		const prev = previous.emoji?.[e.emoji_id];
		const imageSame = sameFile(prev?.file, file) || unchangedReplacements.has(`emoji:${e.emoji_id}`);
		const uploadImage = async () => {
			const guild = e.guild_id ? await deps.guildRepository.findUnique(id<GuildID>(e.guild_id)) : null;
			const {imageBuffer, format} = await deps.avatarService.processEmoji({
				errorPath: 'image',
				base64Image: readBase64(file),
				guildFeatures: guild ? [...guild.features] : [],
			});
			if (!dryRun)
				await deps.avatarService.uploadEmoji({prefix: 'emojis', emojiId: BigInt(e.emoji_id), imageBuffer, format});
			ledger.storage_keys.push(`emojis/${e.emoji_id}`);
		};
		if (!e.guild_id) {
			// Stored only for the messages that show it, in no community: Tyne has no row to check. One an earlier
			// import put on a community's list comes off it, its picture kept (Carbon's review of tyne-chat/tyne#608).
			let offList = false;
			if (prev?.guild_id) {
				const row = await deps.guildRepository.getEmojiById(id<EmojiID>(e.emoji_id));
				if (row && row.guildId.toString() !== prev.guild_id) keep('emoji moved on Tyne');
				else if (row) {
					console.log(`${dryRun ? 'would take' : 'took'} :${row.name}: off community ${prev.guild_id}'s list`);
					if (!dryRun) await deps.guildRepository.deleteEmoji(row.guildId, row.id);
					vacatedEmojiGuilds.add(prev.guild_id);
					offList = true;
				}
			}
			if (prev && imageSame) {
				if (offList) {
					updated('emoji', e.emoji_id);
					save();
				} else ledger.skipped_existing++;
				continue;
			}
			if (prev) {
				throw new Error(
					`refusing to overwrite emoji ${e.emoji_id} in place when its image changed; plan must replace it with a new id`,
				);
			}
			await uploadImage();
			ledger.emoji.push({emoji_id: e.emoji_id, guild_id: null});
			save();
			continue;
		}
		const existing = await deps.guildRepository.getEmojiById(id<EmojiID>(e.emoji_id));
		if (!existing) {
			// Deleted on Tyne after an earlier import put it on a list: left deleted. One that was archive-only goes
			// on the list now, its stored picture kept unless the file changed.
			if (prev?.guild_id) {
				keep('emoji deleted on Tyne');
				continue;
			}
			if (prev && !imageSame) {
				throw new Error(
					`refusing to overwrite emoji ${e.emoji_id} in place when its image changed; plan must replace it with a new id`,
				);
			}
			if (!prev) await uploadImage();
			if (!dryRun)
				await deps.guildRepository.upsertEmoji({
					guild_id: id<GuildID>(e.guild_id),
					emoji_id: id<EmojiID>(e.emoji_id),
					name: e.name,
					creator_id: id<UserID>(plan.operator_user_id),
					animated: e.animated,
					version: 1,
				});
			if (prev) updated('emoji', e.emoji_id);
			else ledger.emoji.push({emoji_id: e.emoji_id, guild_id: e.guild_id});
			save();
			continue;
		}
		if (!prev) {
			ledger.skipped_existing++;
			continue;
		}
		// Put in another community by an earlier import: moved, unless it was moved on Tyne since.
		const moveFrom = existing.guildId.toString() === e.guild_id ? null : existing.guildId;
		if (moveFrom !== null && moveFrom.toString() !== prev.guild_id) {
			keep('emoji moved on Tyne');
			continue;
		}
		const merge = mergeFields({name: prev.name}, {name: existing.name}, {name: e.name}, ['name']);
		for (const field of merge.kept) keep(`emoji ${field}`);
		// Nobody can change an emoji's image on Tyne, only its name; image changes go through plan.replacements.
		const newImage = !imageSame;
		if (newImage) {
			throw new Error(
				`refusing to overwrite emoji ${e.emoji_id} in place when its image changed; plan must replace it with a new id`,
			);
		}
		if (merge.patch.name !== undefined || moveFrom !== null) {
			const row = {...existing.toRow(), name: merge.patch.name ?? existing.name, animated: e.animated};
			if (!dryRun) {
				if (moveFrom === null) await deps.guildRepository.upsertEmoji(row);
				else await moveEmojiRow(moveFrom, {...row, guild_id: id<GuildID>(e.guild_id), version: 1});
			}
			if (moveFrom !== null) vacatedEmojiGuilds.add(moveFrom.toString());
			updated('emoji', e.emoji_id);
			save();
		}
	}

	for (const s of plan.stickers) {
		const doneRep = doneReplacements.get(`sticker:${s.sticker_id}`);
		if (doneRep) {
			ledger.stickers.push({sticker_id: s.sticker_id, guild_id: doneRep.guild_id});
			save();
			continue;
		}
		const file = s.file;
		if (!file) {
			Logger.warn({sticker: s.name}, 'sticker has no image in the export; skipped');
			continue;
		}
		const prev = previous.stickers?.[s.sticker_id];
		const imageSame = sameFile(prev?.file, file) || unchangedReplacements.has(`sticker:${s.sticker_id}`);
		const uploadImage = async (): Promise<boolean> => {
			const guild = s.guild_id ? await deps.guildRepository.findUnique(id<GuildID>(s.guild_id)) : null;
			const processed = await deps.avatarService.processSticker({
				errorPath: 'image',
				base64Image: readBase64(file),
				guildFeatures: guild ? [...guild.features] : [],
			});
			if (!dryRun)
				await deps.avatarService.uploadSticker({
					prefix: 'stickers',
					stickerId: BigInt(s.sticker_id),
					imageBuffer: processed.imageBuffer,
					format: processed.format,
				});
			ledger.storage_keys.push(`stickers/${s.sticker_id}`);
			return processed.animated;
		};
		if (!s.guild_id) {
			// Stored only for the messages that show it, in no community, as an archive-only emoji is; one an earlier
			// import put on a community's list comes off it.
			let offList = false;
			if (prev?.guild_id) {
				const row = await deps.guildRepository.getStickerById(id<StickerID>(s.sticker_id));
				if (row && row.guildId.toString() !== prev.guild_id) keep('sticker moved on Tyne');
				else if (row) {
					console.log(
						`${dryRun ? 'would take' : 'took'} the sticker ${row.name} off community ${prev.guild_id}'s list`,
					);
					if (!dryRun) await deps.guildRepository.deleteSticker(row.guildId, row.id);
					vacatedStickerGuilds.add(prev.guild_id);
					offList = true;
				}
			}
			if (prev && imageSame) {
				if (offList) {
					updated('sticker', s.sticker_id);
					save();
				} else ledger.skipped_existing++;
				continue;
			}
			if (prev) {
				throw new Error(
					`refusing to overwrite sticker ${s.sticker_id} in place when its image changed; plan must replace it with a new id`,
				);
			}
			await uploadImage();
			ledger.stickers.push({sticker_id: s.sticker_id, guild_id: null});
			save();
			continue;
		}
		const guildId = s.guild_id;
		const existing = await deps.guildRepository.getStickerById(id<StickerID>(s.sticker_id));
		if (!existing) {
			// As for emoji: deleted on Tyne stays deleted; archive-only until now goes on the list.
			if (prev?.guild_id) {
				keep('sticker deleted on Tyne');
				continue;
			}
			if (prev && !imageSame) {
				throw new Error(
					`refusing to overwrite sticker ${s.sticker_id} in place when its image changed; plan must replace it with a new id`,
				);
			}
			const animated = !prev ? await uploadImage() : prev.animated;
			if (!dryRun)
				await deps.guildRepository.upsertSticker({
					guild_id: id<GuildID>(guildId),
					sticker_id: id<StickerID>(s.sticker_id),
					name: s.name,
					description: null,
					animated,
					tags: [],
					creator_id: id<UserID>(plan.operator_user_id),
					version: 1,
				});
			if (prev) updated('sticker', s.sticker_id);
			else ledger.stickers.push({sticker_id: s.sticker_id, guild_id: guildId});
			save();
			continue;
		}
		if (!prev) {
			ledger.skipped_existing++;
			continue;
		}
		const moveFrom = existing.guildId.toString() === guildId ? null : existing.guildId;
		if (moveFrom !== null && moveFrom.toString() !== prev.guild_id) {
			keep('sticker moved on Tyne');
			continue;
		}
		const merge = mergeFields({name: prev.name}, {name: existing.name}, {name: s.name}, ['name']);
		for (const field of merge.kept) keep(`sticker ${field}`);
		const newImage = !imageSame;
		if (newImage) {
			throw new Error(
				`refusing to overwrite sticker ${s.sticker_id} in place when its image changed; plan must replace it with a new id`,
			);
		}
		const animated = existing.animated;
		if (merge.patch.name !== undefined || moveFrom !== null) {
			const row = {...existing.toRow(), name: merge.patch.name ?? existing.name, animated};
			if (!dryRun) {
				if (moveFrom === null) await deps.guildRepository.upsertSticker(row);
				else await moveStickerRow(moveFrom, {...row, guild_id: id<GuildID>(guildId), version: 1});
			}
			if (moveFrom !== null) vacatedStickerGuilds.add(moveFrom.toString());
			updated('sticker', s.sticker_id);
			save();
		}
	}

	const uploadAttachment = async (a: PlanAttachment): Promise<MessageAttachment> => {
		let body: Uint8Array = readFileSync(join(exportsDir, a.path));
		if (a.content_type.startsWith('image/')) body = await stripExportedPicture(media, body, a.path);
		const key = attachmentKey(channelId, a);
		// safety-lint-ignore[api-file-store]: pictures are stripped above, and other files stay as the export has them.
		if (!dryRun) await deps.storageService.uploadObject({bucket: cdn, key, body, contentType: a.content_type});
		ledger.storage_keys.push(key);
		const meta = dryRun
			? null
			: await media.getMetadata({type: 's3', bucket: cdn, key, ...mediaProxyMetadataPolicy('flag')});
		return {
			attachment_id: id<AttachmentID>(a.attachment_id),
			filename: storedFilename(a),
			size: BigInt(meta?.size ?? body.length),
			title: null,
			description: null,
			width: meta?.width ?? null,
			height: meta?.height ?? null,
			content_type: meta?.content_type ?? a.content_type,
			content_hash: meta?.content_hash ?? null,
			placeholder: meta?.placeholder ?? null,
			flags: (meta?.animated ? 1 << 5 : 0) | (meta?.nsfw ? 1 << 4 : 0),
			duration: meta?.duration ?? null,
			nsfw: meta?.nsfw ?? null,
			waveform: null,
		};
	};
	const fetchMessage = (bucket: number, messageId: MessageID) =>
		fetchOne<MessageRow>(FETCH_MESSAGE.bind({channel_id: channelId, bucket, message_id: messageId}));
	const currentReactions = async (bucket: number, messageId: MessageID) =>
		new Set(
			(
				await fetchMany<MessageReactionRow>(
					FETCH_REACTIONS.bind({channel_id: channelId, bucket, message_id: messageId}),
				)
			).map(reactionKey),
		);
	// The rows written and deleted here bypass upstream's counted writes (MessageReactionCountStore.ts): a
	// message upstream already counts is counted again from its rows (tyne-chat/tyne#1134). A new message
	// has no count yet.
	const recount = async (bucket: number, messageId: MessageID) => {
		if (!dryRun) await recountReactions({channel_id: channelId, bucket, message_id: messageId});
	};
	const writeReactions = async (bucket: number, messageId: MessageID, rows: Iterable<ReactionWrite>, at: Date) => {
		for (const r of rows) {
			if (!dryRun)
				await upsertOne(
					MessageReactions.upsertAll({channel_id: channelId, bucket, message_id: messageId, ...r, created_at: at}),
				);
			ledger.reactions++;
		}
	};
	// The attachments of a stored message, and of a plan entry, as ids and stored names.
	const storedFiles = (row: MessageRow) =>
		canonical((row.attachments ?? []).map((a) => ({id: a.attachment_id, filename: a.filename})));
	const plannedFiles = (m: PlanMessage) =>
		canonical(m.attachments.map((a) => ({id: a.attachment_id, filename: storedFilename(a)})));

	// The export's copies of preview media that no longer load from their sites (tyne-chat/tyne#662),
	// stored wherever a preview is written.
	const uploadEmbedMedia = async (embeds: Array<PlanEmbed>) => {
		for (const e of embeds) {
			for (const m of [e.thumbnail, e.image, e.video]) {
				const key = m ? ownedMediaKey(channelId, m) : null;
				if (!m?.local || !key) continue;
				let body: Uint8Array = readFileSync(join(exportsDir, m.local.path));
				if ((m.content_type ?? '').startsWith('image/')) body = await stripExportedPicture(media, body, m.local.path);
				if (!dryRun)
					// safety-lint-ignore[api-file-store]: pictures are stripped above, and a preview's video was public.
					await deps.storageService.uploadObject({
						bucket: cdn,
						key,
						body,
						contentType: m.content_type ?? 'application/octet-stream',
					});
				ledger.storage_keys.push(key);
			}
		}
	};
	// A forward's copy, its files uploaded, or reused from the stored copy where they did not change.
	const buildSnapshot = async (
		s: PlanSnapshot,
		stored?: MessageSnapshot | null,
		before?: PlanSnapshot | null,
	): Promise<MessageSnapshot> => {
		const have = new Map((stored?.attachments ?? []).map((a) => [a.attachment_id.toString(), a]));
		const old = new Map((before?.attachments ?? []).map((a) => [a.attachment_id, a]));
		const attachments: Array<MessageAttachment> = [];
		for (const a of s.attachments) {
			const o = old.get(a.attachment_id);
			const unchanged =
				o && o.path === a.path && storedFilename(o) === storedFilename(a) ? have.get(a.attachment_id) : undefined;
			attachments.push(unchanged ?? (await uploadAttachment(a)));
		}
		await uploadEmbedMedia(s.embeds);
		return {
			content: s.content,
			timestamp: new Date(s.timestamp),
			edited_timestamp: s.edited_timestamp ? new Date(s.edited_timestamp) : null,
			mention_users: s.mention_user_ids.length ? new Set(s.mention_user_ids.map((u) => id<UserID>(u))) : null,
			mention_roles: s.mention_role_ids?.length ? new Set(s.mention_role_ids.map((r) => id<RoleID>(r))) : null,
			mention_channels: null,
			attachments: attachments.length ? attachments : null,
			embeds: s.embeds.length ? s.embeds.map((e) => toEmbed(e, channelId)) : null,
			sticker_items: null,
			type: 0,
			flags: 0,
		};
	};

	// Command chips, recorded as the send path records a server command's use. A command named like one of
	// the community's own takes that one's id, so its chip works like theirs; otherwise the plan's id, which
	// no command has, so the chip shows the name as a deleted command's does.
	const commands = getGuildCommandRepository();
	const commandNames = new Map<string, Promise<Map<string, bigint>>>();
	const commandId = async (c: NonNullable<PlanMessage['command']>): Promise<bigint> => {
		let names = commandNames.get(c.guild_id);
		if (!names) {
			names = commands
				.listByGuild(id<GuildID>(c.guild_id))
				.then((rows) => new Map(rows.map((row) => [row.name, row.command_id])));
			commandNames.set(c.guild_id, names);
		}
		return (await names).get(c.name) ?? BigInt(c.command_id);
	};
	const recordCommand = async (m: PlanMessage, messageId: MessageID) => {
		if (!m.command || dryRun) return;
		await commands.recordUse({
			channel_id: channelId,
			message_id: messageId,
			guild_id: id<GuildID>(m.command.guild_id),
			command_id: await commandId(m.command),
			command_name: m.command.name,
			created_at: new Date(m.timestamp),
		});
	};

	// A channel or thread its decision has sent elsewhere since an earlier import (tyne-chat/tyne#984): a channel's
	// messages move here first, from where they were, and the loop below brings them up to date as usual; a thread
	// moves to its new parent with its messages.
	const movedFrom = plan.moved_from ?? null;
	const moveDeps: MoveDeps = {
		channelRepository: deps.channelRepository,
		userRepository: deps.userRepository,
		storageService: deps.storageService,
		purgeQueue: deps.purgeQueue,
		gatewayService: deps.gatewayService,
		userCacheService: deps.userCacheService,
		commands,
		invites: getInviteRepository(),
		webhooks: deps.webhookRepository,
		guilds: deps.guildRepository,
		cdn,
	};
	const destGuild =
		destination?.guildId ?? (plan.destination.new_channel ? id<GuildID>(plan.destination.new_channel.guild_id) : null);
	let moved: MoveResult | null = null;
	if (movedFrom?.kind === 'channel') {
		moved = await moveMessages({
			ids: movedFrom.messages ?? [],
			from: id<ChannelID>(movedFrom.channel_id),
			to: channelId,
			toGuild: destGuild,
			deps: moveDeps,
			dryRun,
		});
		ledger.moved = moved.moved;
		console.log(
			`${dryRun ? 'would move' : 'moved'} ${moved.moved.length} messages (${moved.reactions} reactions, ${moved.files} files` +
				`${moved.filesMissing ? `, ${moved.filesMissing} not in storage` : ''}) from ${movedFrom.path || movedFrom.channel_id}` +
				`${moved.missing.length ? `; ${moved.missing.length} no longer there (deleted on Tyne)` : ''}`,
		);
		save();
	} else if (movedFrom?.kind === 'thread' && plan.destination.thread) {
		const how = await moveThread({
			threadId: channelId,
			parentId: id<ChannelID>(plan.destination.thread.parent_id),
			deps: moveDeps,
			dryRun,
		});
		console.log(
			`${dryRun ? 'would move' : 'moved'} the thread ${plan.destination.thread.name} from ${movedFrom.path} (${how})`,
		);
	}

	let minBucket = BucketUtils.makeBucket(channelId);
	let n = 0;
	let rewritten = 0;
	for (const m of plan.messages) {
		const messageId = id<MessageID>(m.message_id);
		const bucket = BucketUtils.makeBucket(messageId);
		minBucket = Math.min(minBucket, bucket);
		if (++n % 100 === 0) {
			save();
			console.log(`${n} of ${plan.messages.length} messages`);
		}
		const prev = previous.messages?.[m.message_id];
		// Planned exactly as an earlier import wrote it: the three-way comparison below would find nothing to bring up
		// to date (every field, file, reaction, forward and command as the base) and keep whatever people changed on
		// Tyne, so it is not read back from Tyne at all. A re-import then reads and writes only what changed
		// (tyne-chat/tyne#608: one decision changed in a 147,565-message channel).
		if (prev && same(prev, m)) {
			ledger.unchanged = (ledger.unchanged ?? 0) + 1;
			continue;
		}
		const row = await fetchMessage(bucket, messageId);
		if (!row && prev) {
			keep('message deleted on Tyne');
			continue;
		}
		if (!row || !prev) {
			// New, or written by a run that stopped before recording it: a plan's message ids are the
			// importer's own (snowflake worker 1023, which nothing else uses), so one on Tyne with no record
			// is written again in full and recorded.
			if (row) rewritten++;
			const attachments: Array<MessageAttachment> = [];
			for (const a of m.attachments) attachments.push(await uploadAttachment(a));
			await uploadEmbedMedia(m.embeds);
			const snapshots = m.snapshot ? [await buildSnapshot(m.snapshot)] : null;
			if (!dryRun)
				await deps.channelRepository.messages.upsertMessage(
					{
						channel_id: channelId,
						bucket,
						message_id: messageId,
						...messageFields(m, channelId),
						webhook_id: null,
						webhook_name: null,
						webhook_avatar_hash: null,
						flags: m.has_thread ? ServerMessageFlags.HAS_THREAD : 0,
						mention_channels: null,
						attachments: attachments.length ? attachments : null,
						message_snapshots: snapshots,
						call: null,
						poll: null,
						has_reaction: m.reactions.length > 0,
						version: row?.version ?? 1,
					},
					row,
				);
			// The repository indexes the new author; a rewritten message's old one's index row goes here.
			if (!dryRun && row?.author_id && row.author_id !== messageFields(m, channelId).author_id)
				await deleteOneOrMany(MessagesByAuthorV2.deleteByPk({author_id: row.author_id, message_id: messageId}));
			await writeReactions(bucket, messageId, planReactions(m).values(), new Date(m.timestamp));
			if (row && planReactions(m).size > 0) await recount(bucket, messageId);
			await recordCommand(m, messageId);
			if (row) updated('message', m.message_id);
			else ledger.messages.push(m.message_id);
			continue;
		}

		// Imported before: bring it up to date, keeping what people changed on Tyne since.
		const merge = mergeFields(
			messageFields(prev, channelId),
			rowFields(row),
			messageFields(m, channelId),
			MESSAGE_FIELDS,
		);
		for (const field of merge.kept) keep(`message ${field}`);
		const next: MessageRow = {...row, ...merge.patch};
		let changed = Object.keys(merge.patch).length > 0;
		if (merge.patch.embeds !== undefined) await uploadEmbedMedia(m.embeds);
		if (snapshotSource(prev.snapshot, channelId) !== snapshotSource(m.snapshot, channelId)) {
			if (storedSnapshot(row) === plannedSnapshot(prev.snapshot, channelId)) {
				next.message_snapshots = m.snapshot
					? [await buildSnapshot(m.snapshot, row.message_snapshots?.[0], prev.snapshot)]
					: null;
				changed = true;
			} else keep('message forwarded content');
		}
		if (attachmentIdentity(prev.attachments) !== attachmentIdentity(m.attachments)) {
			if (storedFiles(row) === plannedFiles(prev)) {
				const stored = new Map((row.attachments ?? []).map((a) => [a.attachment_id.toString(), a]));
				const before = new Map(prev.attachments.map((a) => [a.attachment_id, a]));
				const rebuilt: Array<MessageAttachment> = [];
				for (const a of m.attachments) {
					const old = before.get(a.attachment_id);
					const unchanged =
						old && old.path === a.path && storedFilename(old) === storedFilename(a)
							? stored.get(a.attachment_id)
							: undefined;
					rebuilt.push(unchanged ?? (await uploadAttachment(a)));
				}
				const keys = new Set(m.attachments.map((a) => attachmentKey(channelId, a)));
				for (const a of prev.attachments) {
					const key = attachmentKey(channelId, a);
					if (!keys.has(key) && !dryRun) await deps.storageService.deleteObject(cdn, key);
				}
				next.attachments = rebuilt.length ? rebuilt : null;
				changed = true;
			} else keep('message attachments');
		}
		const wrote = planReactions(prev);
		const want = planReactions(m);
		if (canonical([...wrote.keys()].sort()) !== canonical([...want.keys()].sort())) {
			const {add, remove} = mergeSets(
				new Set(wrote.keys()),
				await currentReactions(bucket, messageId),
				new Set(want.keys()),
			);
			for (const key of remove) {
				const r = wrote.get(key) as ReactionWrite;
				if (!dryRun)
					await deleteOneOrMany(
						MessageReactions.deleteByPk({
							channel_id: channelId,
							bucket,
							message_id: messageId,
							emoji_id: r.emoji_id,
							emoji_name: r.emoji_name,
							user_id: r.user_id,
							persona_id: r.persona_id,
						}),
					);
			}
			await writeReactions(
				bucket,
				messageId,
				add.map((key) => want.get(key) as ReactionWrite),
				new Date(m.timestamp),
			);
			if (add.length && !row.has_reaction) {
				next.has_reaction = true;
				changed = true;
			}
			if (add.length || remove.length) {
				await recount(bucket, messageId);
				updated('message', m.message_id);
			}
		}
		// The chip, unless it changed on Tyne since (an edit to the text drops it).
		if ((prev.command?.name ?? null) !== (m.command?.name ?? null)) {
			const current = (await commands.findUses(channelId, [messageId]))[0]?.command_name ?? null;
			if (current !== (prev.command?.name ?? null)) keep('message command');
			else {
				if (current !== null && !dryRun) await commands.deleteUse(channelId, messageId);
				await recordCommand(m, messageId);
				updated('message', m.message_id);
			}
		}
		if (changed) {
			if (!dryRun) {
				// The repository indexes the new author; the old one's index row goes here.
				if (merge.patch.author_id !== undefined && row.author_id)
					await deleteOneOrMany(MessagesByAuthorV2.deleteByPk({author_id: row.author_id, message_id: messageId}));
				await deps.channelRepository.messages.upsertMessage(next, row);
			}
			updated('message', m.message_id);
		}
	}

	// Messages an earlier import wrote here that the plan no longer has: removed with everything that
	// goes with them, unless someone changed them on Tyne (edited, reacted, pinned...).
	// Each from the channel it was written to: here, or where an earlier import wrote it before the channel moved or was
	// skipped (tyne-chat/tyne#984).
	const removable = new Map<string, Array<MessageID>>();
	for (const prev of plan.remove ?? []) {
		const from = prev.written_in ? id<ChannelID>(prev.written_in) : channelId;
		const messageId = id<MessageID>(prev.message_id);
		const bucket = BucketUtils.makeBucket(messageId);
		const row = await fetchOne<MessageRow>(FETCH_MESSAGE.bind({channel_id: from, bucket, message_id: messageId}));
		if (!row) continue;
		const wrote = planReactions(prev);
		const current = await fetchMany<MessageReactionRow>(
			FETCH_REACTIONS.bind({channel_id: from, bucket, message_id: messageId}),
		);
		const theirs = current.map(reactionKey).some((key) => !wrote.has(key));
		if (
			theirs ||
			storedFiles(row) !== plannedFiles(prev) ||
			changedSince(messageFields(prev, from), rowFields(row), MESSAGE_FIELDS)
		) {
			keep('message no longer planned, kept: changed on Tyne');
			continue;
		}
		removable.set(from.toString(), [...(removable.get(from.toString()) ?? []), messageId]);
	}
	for (const [channel, ids] of removable) {
		if (dryRun) continue;
		const from = id<ChannelID>(channel);
		const messages = await Promise.all(
			ids.map((messageId) => deps.channelRepository.messages.getMessage(from, messageId)),
		);
		await deps.channelRepository.messages.bulkDeleteMessages(from, ids);
		for (const message of messages) {
			if (message) await purgeMessageAttachments(message, deps.storageService, deps.purgeQueue);
		}
		await getMessageSearchService()?.deleteMessages(ids);
	}
	const removedIds = [...removable.values()].flat();
	ledger.removed.message.push(...removedIds.map((messageId) => messageId.toString()));
	save();

	// A thread counts its messages apart (ThreadStats), which the repository's writes leave alone: this
	// run's are added and its removals taken off. A thread this run created is then closed if Discord had
	// closed it; one that existed keeps the state people gave it on Tyne.
	if (destination && THREAD_CHANNEL_TYPES.has(destination.type) && !dryRun) {
		const created = ledger.messages.length;
		const removedHere = removable.get(channelId.toString())?.length ?? 0;
		await deps.channelRepository.channelData.adjustThreadStats(channelId, created - removedHere, created);
		if (threadCreated && thread.archived && thread.archive_timestamp) {
			const closedAt = new Date(thread.archive_timestamp);
			await deps.channelRepository.threads.updateState(channelId, () => ({
				archived: true,
				archive_timestamp: closedAt,
			}));
		}
	}

	// A DM this run created arrives read for its Tyne users, up to its last message; so does a thread moved to a DM.
	if (dmCreated && !dryRun && plan.messages.length > 0) {
		const last = plan.messages.reduce((max, m) => (BigInt(m.message_id) > BigInt(max) ? m.message_id : max), '0');
		await markNewDmRead(newDm!, last, deps);
	}
	if (dmThread && thread?.read_for?.length && !dryRun && plan.messages.length > 0) {
		const last = plan.messages.reduce((max, m) => (BigInt(m.message_id) > BigInt(max) ? m.message_id : max), '0');
		await markNewDmRead({channel_id: plan.destination.channel_id, members: [], open_for: thread.read_for}, last, deps);
	}

	// After a move (tyne-chat/tyne#984): replies and forwards to the moved messages, and links to their old place in
	// messages people wrote on Tyne, point here now; and a channel, DM or thread an import made that the move or a
	// removal left empty is deleted (ImportMove.ts).
	const origins = [Config.endpoints.webApp, plan.origin ?? Config.endpoints.webApp];
	const reindex = async (place: ChannelID) => {
		await workerService.addJob(
			'indexChannelMessages',
			{channelId: place.toString()},
			{jobKey: `discord-import-reindex-${place}-${Date.now()}`, maxAttempts: 3},
		);
	};
	const tidy = async (place: string | null | undefined, created: boolean | undefined) => {
		if (!place || !created) return;
		const done = await deleteIfEmpty({channelId: id<ChannelID>(place), deps: moveDeps, dryRun});
		if (done) console.log(dryRun ? `would have: ${done}` : done);
	};
	if (movedFrom?.kind === 'channel' && moved) {
		const from = id<ChannelID>(movedFrom.channel_id);
		const references = await updateReferences({
			moved: moved.moved,
			from,
			to: channelId,
			toGuild: destGuild,
			deps: moveDeps,
			dryRun,
		});
		const links = await rewriteTyneLinks({
			from: {channelId: movedFrom.channel_id, path: movedFrom.path},
			to: {channelId: channelId.toString(), path: plan.destination.path},
			origins,
			// A channel people made stays: links to it, and mentions of it, still mean it; only links to what moved follow.
			onlyMessages: movedFrom.created ? undefined : new Set(moved.moved),
			deps: moveDeps,
			dryRun,
		});
		console.log(
			`${dryRun ? 'would point' : 'pointed'} ${references} replies and forwards, and ${links} messages people wrote with links, at the new place`,
		);
		await tidy(movedFrom.channel_id, movedFrom.created);
	} else if (movedFrom?.kind === 'thread') {
		const links = await rewriteTyneLinks({
			from: {channelId: movedFrom.channel_id, path: movedFrom.path},
			to: {channelId: channelId.toString(), path: plan.destination.path},
			origins,
			deps: moveDeps,
			dryRun,
		});
		console.log(
			`${dryRun ? 'would point' : 'pointed'} ${links} messages people wrote with links at the thread's new place`,
		);
		await tidy(movedFrom.parent_id, movedFrom.parent_created);
	}
	if (plan.removal) {
		await tidy(channelId.toString(), plan.removal.created);
		await tidy(plan.removal.parent_id, plan.removal.parent_created);
	}

	if (plan.claims?.length) {
		const claims: Array<ClaimEntry> = [];
		ledger.claims = claims;
		const {refused} = await applyClaims({
			claims: plan.claims,
			deps: {
				...moveDeps,
				personaRepository: deps.personaRepository,
				readStateService: deps.readStateService,
				readStates: getReadStateRepository(),
				members: deps.guildRepository,
				rowsNaming,
				reindex,
				log: (line) => console.log(line),
			},
			dryRun,
			record: (entry) => claims.push(entry),
			save,
		});
		ledger.refused_claims = refused;
		const done = claims.filter((claim) => claim.done);
		ledger.removed.placeholder = done.map((claim) => claim.placeholder_id);
		ledger.removed.persona = done.flatMap((claim) => claim.removed_personas);
		save();
	}

	// A plan with no messages (emoji or stickers only) leaves the channel alone.
	if (plan.messages.length > 0 && !dryRun) {
		// The channel's oldest bucket is where the API's reads of its history start: history older than
		// the channel needs it lowered, or search reindexing and purges would not see it. Never raise
		// it: an earlier import into this channel may have lowered it further.
		const state = await fetchOne<ChannelStateRow>(FETCH_CHANNEL_STATE.bind({channel_id: channelId}));
		const oldest = Math.min(minBucket, state?.created_bucket ?? minBucket);
		await upsertOne(
			ChannelState.patchByPk({channel_id: channelId}, {created_bucket: Db.set(oldest), updated_at: Db.set(new Date())}),
		);
		// Search: the worker reindexes the channel, imported history included (it reads from the
		// bucket lowered above). A key of its own, so it is not merged with a reindex queued earlier.
		await reindex(channelId);
	}
	// Last, so a gateway that cannot be reached fails the run only after everything is written;
	// applying the plan again sends the lists again (tyne-chat/tyne#660).
	if (!dryRun) {
		const sent = await sendExpressionLists(
			plan,
			deps,
			[...fates.guilds, ...pictures.emojiGuilds, ...replacements.emojiGuilds, ...vacatedEmojiGuilds],
			[...pictures.stickerGuilds, ...replacements.stickerGuilds, ...vacatedStickerGuilds],
		);
		console.log(
			`sent the emoji list of ${sent.emoji.length} and the sticker list of ${sent.stickers.length} communities to the gateway`,
		);
	}
	ledger.emoji_fates = fates.done;
	ledger.finished_at = new Date().toISOString();
	save();
	const count = (kind: Kind) => ledger.updated[kind].length;
	if (plan.claims?.length)
		console.log(
			`${dryRun ? 'would hand' : 'handed'} ${ledger.claims?.length ?? 0} placeholders to the Tyne users they stood for` +
				`${dryRun ? '' : ` (${ledger.removed.placeholder?.length ?? 0} deleted)`}, and ` +
				`${dryRun ? 'leave' : 'left'} ${ledger.refused_claims?.length ?? 0} as they were`,
		);
	if (rewritten) console.log(`wrote again ${rewritten} messages an interrupted run had left unrecorded`);
	console.log(
		`done${dryRun ? ' (dry run: nothing written)' : ''}: created ${ledger.messages.length} messages, ` +
			`${ledger.reactions} reactions, ${ledger.placeholders.length} placeholders, ${ledger.personas.length} personas, ` +
			`${ledger.emoji.length} emoji, ${ledger.stickers.length} stickers; updated ${count('message')} messages, ` +
			`${count('placeholder')} placeholders, ${count('persona')} personas, ${count('emoji')} emoji, ` +
			`${count('sticker')} stickers; removed ${ledger.removed.message.length} messages; moved ${ledger.moved?.length ?? 0} messages; ` +
			`emoji renamed, moved or archived ${fates.done.length}, copied ${fates.copied.length}, ` +
			`replaced ${replacements.done.length} (unchanged ${replacements.unchanged.length}); ` +
			`skipped ${ledger.skipped_existing} already there, ${ledger.unchanged ?? 0} messages unchanged; kept from Tyne: ${JSON.stringify(ledger.kept)}`,
	);
	await jetStream.drain();
	process.exit(0);
}

// Scratch copies start with empty storage: fetch what the plan's messages show from the source
// instance's public media route and store it under the same keys.
async function copyMedia(
	plan: Plan,
	origin: string,
	deps: Awaited<ReturnType<typeof initializeWorkerDependencies>>,
	cdn: string,
): Promise<number> {
	const keys = new Map<string, string>();
	const userIds = new Set<string>();
	const personaPairs: Array<{userId: UserID; personaId: PersonaID}> = [];
	for (const m of plan.messages) {
		userIds.add(m.author_id);
		for (const u of m.mention_user_ids) userIds.add(u);
		if (m.persona_id) personaPairs.push({userId: id<UserID>(m.author_id), personaId: id<PersonaID>(m.persona_id)});
		for (const r of m.reactions) {
			for (const u of r.users) {
				userIds.add(u.user_id);
				if (u.persona_id) personaPairs.push({userId: id<UserID>(u.user_id), personaId: id<PersonaID>(u.persona_id)});
			}
			if (r.emoji.id)
				keys.set(
					`emojis/${r.emoji.id}`,
					`${origin}/media/emojis/${r.emoji.id}.webp?size=128${r.emoji.animated ? '&animated=true' : ''}`,
				);
		}
		// Emoji in the text, the embeds and a forwarded message's snapshot alike (Carbon's review of tyne-chat/tyne#608).
		const text = [m.content ?? '', JSON.stringify(m.embeds ?? []), JSON.stringify(m.snapshot ?? null)].join('\n');
		// Fork: every emoji id the plan's text names, code and embed JSON included, so its picture is fetched; an
		// extra picture costs one fetch, a missing one leaves an emoji without its picture.
		// eslint-disable-next-line fluxer/no-message-syntax-scan -- reason above
		for (const e of text.matchAll(/<(a?):\w+:(\d+)>/g))
			keys.set(`emojis/${e[2]}`, `${origin}/media/emojis/${e[2]}.webp?size=128${e[1] ? '&animated=true' : ''}`);
		for (const s of m.sticker_items)
			keys.set(
				`stickers/${s.sticker_id}`,
				`${origin}/media/stickers/${s.sticker_id}.webp?size=320${s.animated ? '&animated=true' : ''}`,
			);
	}
	// A Tyne emoji the plan moves or copies: its picture is what a copy is made from, whichever message shows it.
	for (const f of plan.emoji_fates ?? [])
		keys.set(
			`emojis/${f.emoji_id}`,
			`${origin}/media/emojis/${f.emoji_id}.webp?size=128${f.animated ? '&animated=true' : ''}`,
		);
	for (const userId of userIds) {
		const user = await deps.userRepository.findUnique(id<UserID>(userId));
		const hash = user?.avatarHash;
		if (hash)
			keys.set(
				`avatars/${userId}/${hash.replace(/^a_/, '')}`,
				`${origin}/media/avatars/${userId}/${hash}.webp?size=512${hash.startsWith('a_') ? '&animated=true' : ''}`,
			);
	}
	const personas = await deps.personaRepository.findByUserAndPersonaIds(personaPairs);
	for (const p of personas.values()) {
		const hash = p.avatarHash;
		if (hash)
			keys.set(
				`avatars/${p.userId}/${hash.replace(/^a_/, '')}`,
				`${origin}/media/avatars/${p.userId}/${hash}.webp?size=512${hash.startsWith('a_') ? '&animated=true' : ''}`,
			);
	}
	let copied = 0;
	for (const [key, url] of keys) {
		if (
			plan.emoji.some((e) => key === `emojis/${e.emoji_id}`) ||
			plan.stickers.some((s) => key === `stickers/${s.sticker_id}`) ||
			// Replacements upload their new image directly.
			(plan.replacements ?? []).some((r) => key === `${r.kind === 'emoji' ? 'emojis' : 'stickers'}/${r.new_id}`) ||
			// Copies are made here, not on the source instance.
			(plan.emoji_fates ?? []).some((f) => f.action === 'move' && f.copies?.some((c) => key === `emojis/${c.emoji_id}`))
		)
			continue;
		const res = await fetch(url);
		if (!res.ok) {
			Logger.warn({url, status: res.status}, 'media copy failed');
			continue;
		}
		// safety-lint-ignore[api-file-store]: a new WebP that the other instance's media proxy made.
		await deps.storageService.uploadObject({bucket: cdn, key, body: new Uint8Array(await res.arrayBuffer())});
		copied++;
	}
	console.log(`copied ${copied} of ${keys.size} media objects from ${origin}`);
	return copied;
}

main().catch((error) => {
	console.error(error);
	process.exit(1);
});
