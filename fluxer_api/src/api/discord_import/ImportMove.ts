// SPDX-License-Identifier: AGPL-3.0-or-later
// Fork: what the Discord import (tyne-chat/tyne#608) wrote, moved when a channel's decision sends it somewhere else, or
// skips it, after it was imported (tyne-chat/tyne#984). The plan says where it was (moved_from, removal; tyne-tools
// discord_import/dimport/plan.py).
//
// - A channel's messages move from the channel or DM they were written to into the new one, ids kept and everything
//   people did on Tyne since with them (edits, reactions, pins): each row is written under the new channel through the
//   repository, as the importer writes one (author index, pins, attachment lookups, history buckets), with its
//   reactions and command chip; its files (attachments, preview media hosted on Tyne, audio covers and waveforms) are
//   copied to the new channel's keys; then the old row goes as Tyne deletes one, and its files with it. Search: the old
//   documents are deleted, and the importer reindexes the new channel.
// - Replies and forwards that point at a moved message, wherever they are and whoever wrote them, point at its new
//   place (channel and community). Links to the old channel or its messages, and mentions of it, in messages people wrote
//   on Tyne point at the new one (Chiara, 2026-11-29); only their text changes: no "edited" mark, no notification.
//   Imported messages are left to their own plans (run.sh sync plans them again), so that the importer's three-way
//   comparison stays whole.
// - A thread keeps its id (that of the message it was started from, if any), and its messages stay under it: it moves
//   to its new parent. Within a community, its rows are re-parented; into another community or a DM, its rows are made
//   again under the new parent (members, counts and state as they were), as the importer makes a thread.
// - A channel, DM or thread an import made, and that a move or removal left empty of messages and threads, is deleted
//   and the apps told (Chiara, 2026-11-29). Tyne never deletes a DM: one is closed for its people instead. A channel
//   that was on Tyne before the import is never deleted, nor one people set up on Tyne since (an invite, a webhook, the
//   community's system, rules or AFK channel): kept, empty, to be safe.
//
// The dry run counts all of it and writes nothing.
import type {ChannelID, GuildID, MessageID, UserID} from '@app/api/BrandedTypes';
import {mapChannelToResponse} from '@app/api/channel/ChannelMappers';
import type {ChannelRepository} from '@app/api/channel/ChannelRepository';
import {forkAttachmentExtraKeys} from '@app/api/channel/services/message/ForkAudioExtras';
import {
	collectMessageAttachments,
	collectOwnedEmbedAttachments,
	makeAttachmentCdnKey,
	purgeMessageAttachments,
} from '@app/api/channel/services/message/MessageHelpers';
import {addDmThreadParticipants, isDmThreadParent} from '@app/api/channel/services/thread/ForkDmThreads';
import {dispatchThreadEvents, threadDeleteEvent} from '@app/api/channel/services/thread/ThreadDispatch';
import {deleteOneOrMany, fetchMany, fetchOne, upsertOne} from '@app/api/database/CassandraQueryExecution';
import {Db} from '@app/api/database/CassandraTypes';
import type {MessageReactionRow, MessageRow} from '@app/api/database/types/MessageTypes';
import {ensureActiveGuildTainted} from '@app/api/experiment/ChannelThreadsGate';
import type {GuildRepository} from '@app/api/guild/repositories/GuildRepository';
import type {GuildCommandRepository} from '@app/api/guild_command/GuildCommandRepository';
import type {IPurgeQueue} from '@app/api/infrastructure/CachePurgeQueue';
import type {IGatewayService} from '@app/api/infrastructure/IGatewayService';
import {type IStorageService, isStorageObjectMissing} from '@app/api/infrastructure/IStorageService';
import type {UserCacheService} from '@app/api/infrastructure/UserCacheService';
import type {InviteRepository} from '@app/api/invite/InviteRepository';
import {createRequestCache} from '@app/api/middleware/RequestCacheMiddleware';
import {Message} from '@app/api/models/Message';
import {getMessageSearchService} from '@app/api/SearchFactory';
import {
	ActiveThreadsByGuild,
	ArchivedThreadsByParent,
	Channels,
	MessageReactions,
	Messages,
	MessagesByAuthorV2,
	ThreadState,
	ThreadsByParent,
} from '@app/api/Tables';
import type {UserRepository} from '@app/api/user/repositories/UserRepository';
import type {WebhookRepository} from '@app/api/webhook/WebhookRepository';
import {ChannelTypes} from '@fluxer/constants/src/ChannelConstants';
import * as BucketUtils from '@fluxer/snowflake/src/SnowflakeBuckets';
import {getDefaultPostgresClient} from '@pkgs/postgres/src/Client';

/** Where an earlier import of the plan's channel wrote, when its decision has since sent it elsewhere (plan.py). */
export interface PlanMovedFrom {
	kind: 'channel' | 'thread';
	channel_id: string;
	/** Its path in Tyne links (`<community or @me>/<channel>`, `<community or @me>/<parent>/threads/<thread>`). */
	path: string;
	guild_id: string | null;
	/** A channel's: whether an import made the channel or DM (then deleted once empty). */
	created?: boolean;
	/** A channel's: the Tyne ids of the messages imports of it wrote there. */
	messages?: Array<string>;
	/** A thread's: its old parent, and whether an import made that one. */
	parent_id?: string | null;
	parent_created?: boolean;
}

/** A plan that removes what imports of a channel or thread wrote, now that its decision skips it (plan.py). */
export interface PlanRemoval {
	thread: boolean;
	created: boolean;
}

export interface MoveDeps {
	channelRepository: ChannelRepository;
	userRepository: UserRepository;
	storageService: IStorageService;
	purgeQueue: IPurgeQueue;
	gatewayService: IGatewayService;
	userCacheService: UserCacheService;
	commands: Pick<GuildCommandRepository, 'findUses' | 'recordUse' | 'deleteUse'>;
	/** What people may have set up on Tyne in a channel an import made, which keeps it (deleteIfEmpty). */
	invites: Pick<InviteRepository, 'listChannelInvites'>;
	webhooks: Pick<WebhookRepository, 'listByChannel'>;
	guilds: Pick<GuildRepository, 'findUnique'>;
	cdn: string;
}

/** A place in Tyne links: a channel, DM or thread, with its path. */
export interface LinkPlace {
	channelId: string;
	path: string;
}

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
const FETCH_THREADS_BY_PARENT = ThreadsByParent.select({where: ThreadsByParent.where.eq('parent_id'), limit: 1});

/** Tyne links to `from` (and its messages) pointing at `to` instead, and mentions of it (<#id>) too: a mention of a DM
 * becomes a link, the apps showing mentions of community channels only. `origins` are the instance's link hosts.
 * With `onlyMessages`, only links to those messages change: `from` stays on Tyne (a channel people made, which the
 * imported history leaves), so a link to it or a mention of it still means it. */
export function rewriteLinks(
	text: string,
	from: LinkPlace,
	to: LinkPlace,
	origins: ReadonlyArray<string>,
	onlyMessages?: ReadonlySet<string>,
): string {
	let out = text;
	for (const origin of new Set(origins.map((o) => o.replace(/\/+$/, '')))) {
		const old = `${origin}/channels/${from.path}`;
		out = out.split(old).reduce((acc, part, i) => {
			if (i === 0) return part;
			// Only the path itself: not a longer id that starts with the same digits.
			if (/^\d/.test(part)) return `${acc}${old}${part}`;
			if (onlyMessages && !onlyMessages.has(/^\/(\d+)/.exec(part)?.[1] ?? '')) return `${acc}${old}${part}`;
			return `${acc}${origin}/channels/${to.path}${part}`;
		});
	}
	if (onlyMessages) return out;
	const mention = `<#${from.channelId}>`;
	const instead = to.path.startsWith('@me/')
		? `${origins[0]?.replace(/\/+$/, '')}/channels/${to.path}`
		: `<#${to.channelId}>`;
	return out.split(mention).join(instead);
}

/** `value` with ids and texts replaced wherever they are in it (lists, sets, objects). Everything else keeps its type:
 * a copy through JSON made a forward's date text, and the messages service refused every page of history with it. */
export function replaced<T>(value: T, id: (value: bigint) => bigint, text: (value: string) => string): T {
	const walk = (v: unknown): unknown => {
		if (typeof v === 'bigint') return id(v);
		if (typeof v === 'string') return text(v);
		if (v instanceof Set) return new Set([...v].map(walk));
		if (v instanceof Map) return new Map([...v].map(([key, item]) => [walk(key), walk(item)]));
		if (Array.isArray(v)) return v.map(walk);
		if (v !== null && typeof v === 'object' && [Object.prototype, null].includes(Object.getPrototypeOf(v)))
			return Object.fromEntries(Object.entries(v).map(([key, item]) => [key, walk(item)]));
		return v;
	};
	return walk(value) as T;
}

/** A message row as it is under the new channel: the channel, a same-channel reply's reference, and the keys of the
 * files Tyne hosts for it (in its embeds and forwards) named after the new channel. */
export function movedRow(row: MessageRow, from: ChannelID, to: ChannelID, toGuild: GuildID | null): MessageRow {
	const swap = <T>(value: T): T =>
		replaced(
			value,
			(id) => id,
			(text) => text.replaceAll(`/attachments/${from}/`, `/attachments/${to}/`),
		);
	const reference = row.message_reference;
	return {
		...row,
		channel_id: to,
		message_reference:
			reference && reference.channel_id === from ? {...reference, channel_id: to, guild_id: toGuild} : reference,
		embeds: swap(row.embeds),
		message_snapshots: swap(row.message_snapshots),
	};
}

/** A stored file's key under the new channel. */
export function movedKey(key: string, from: ChannelID, to: ChannelID): string {
	return key.replace(`/${from}/`, `/${to}/`);
}

/** The keys of the files Tyne keeps for a message: attachments (its forwards' too), preview media it hosts, audio
 * covers and stored waveforms (what purgeMessageAttachments deletes with it). */
function storedKeys(message: Message): Array<string> {
	const keys = new Set<string>();
	const attachments = collectMessageAttachments(message);
	for (const a of attachments) keys.add(makeAttachmentCdnKey(message.channelId, a.id, a.filename));
	for (const {key} of collectOwnedEmbedAttachments(message)) keys.add(key);
	for (const key of forkAttachmentExtraKeys(message.channelId, attachments)) keys.add(key);
	return [...keys];
}

export interface MoveResult {
	moved: Array<string>;
	missing: Array<string>;
	reactions: number;
	files: number;
	filesMissing: number;
	minBucket: number | null;
}

/** Moves the messages `ids` from `from` into `to` (see the file's comment); a message no longer in `from` (deleted on
 * Tyne) is left out and reported. */
export async function moveMessages(params: {
	ids: ReadonlyArray<string>;
	from: ChannelID;
	to: ChannelID;
	toGuild: GuildID | null;
	deps: MoveDeps;
	dryRun: boolean;
}): Promise<MoveResult> {
	const {from, to, toGuild, deps, dryRun} = params;
	const result: MoveResult = {moved: [], missing: [], reactions: 0, files: 0, filesMissing: 0, minBucket: null};
	for (const raw of params.ids) {
		const messageId = BigInt(raw) as MessageID;
		const bucket = BucketUtils.makeBucket(messageId);
		const row = await fetchOne<MessageRow>(FETCH_MESSAGE.bind({channel_id: from, bucket, message_id: messageId}));
		if (!row) {
			result.missing.push(raw);
			continue;
		}
		const reactions = await fetchMany<MessageReactionRow>(
			FETCH_REACTIONS.bind({channel_id: from, bucket, message_id: messageId}),
		);
		const old = new Message(row);
		const keys = storedKeys(old);
		result.moved.push(raw);
		result.reactions += reactions.length;
		result.files += keys.length;
		result.minBucket = Math.min(result.minBucket ?? bucket, bucket);
		if (dryRun) continue;
		for (const key of keys) {
			try {
				await deps.storageService.copyObject({
					sourceBucket: deps.cdn,
					sourceKey: key,
					destinationBucket: deps.cdn,
					destinationKey: movedKey(key, from, to),
				});
			} catch (error) {
				if (!isStorageObjectMissing(error)) throw error;
				result.filesMissing++;
			}
		}
		const next = movedRow(row, from, to, toGuild);
		await deps.channelRepository.messages.upsertMessage({...next, version: 1}, null);
		for (const r of reactions) await upsertOne(MessageReactions.upsertAll({...r, channel_id: to}));
		for (const use of await deps.commands.findUses(from, [messageId])) {
			await deps.commands.recordUse({...use, channel_id: to});
			await deps.commands.deleteUse(from, messageId);
		}
		// The old row goes as Tyne deletes one (its reactions, pin, attachment lookups and author index row with it);
		// the author index row is keyed by author and message, not channel, so the new one is written again after.
		await deps.channelRepository.messages.deleteMessage(
			from,
			messageId,
			row.author_id as UserID,
			row.pinned_timestamp ?? undefined,
		);
		if (row.author_id != null)
			await upsertOne(MessagesByAuthorV2.upsertAll({author_id: row.author_id, channel_id: to, message_id: messageId}));
		await purgeMessageAttachments(old, deps.storageService, deps.purgeQueue);
	}
	if (!dryRun && result.moved.length)
		await getMessageSearchService()?.deleteMessages(result.moved.map((m) => BigInt(m) as MessageID));
	return result;
}

/** Message rows (any channel) matching `sql` on the Postgres KV table: (channel, message) pairs. */
async function findMessages(where: string, args: Array<unknown>): Promise<Array<{channel: string; message: string}>> {
	const postgres = getDefaultPostgresClient();
	const found = await postgres.query(
		`SELECT row_data->'channel_id'->>'value' AS channel, row_data->'message_id'->>'value' AS message
		   FROM ${postgres.kvTable()} WHERE table_name = 'messages' AND ${where}`,
		args,
	);
	return found.rows as Array<{channel: string; message: string}>;
}

async function fetchRow(channel: string, message: string): Promise<MessageRow | null> {
	const messageId = BigInt(message) as MessageID;
	return fetchOne<MessageRow>(
		FETCH_MESSAGE.bind({
			channel_id: BigInt(channel) as ChannelID,
			bucket: BucketUtils.makeBucket(messageId),
			message_id: messageId,
		}),
	);
}

/** Replies and forwards anywhere that point at a moved message in `from`: now at `to` (and its community). */
export async function updateReferences(params: {
	moved: ReadonlyArray<string>;
	from: ChannelID;
	to: ChannelID;
	toGuild: GuildID | null;
	deps: MoveDeps;
	dryRun: boolean;
}): Promise<number> {
	if (params.moved.length === 0) return 0;
	const moved = new Set(params.moved);
	const found = await findMessages(`row_data->'message_reference'->'channel_id'->>'value' = $1`, [
		params.from.toString(),
	]);
	let n = 0;
	for (const {channel, message} of found) {
		const row = await fetchRow(channel, message);
		const reference = row?.message_reference;
		if (!row || !reference?.message_id || !moved.has(reference.message_id.toString())) continue;
		n++;
		if (params.dryRun) continue;
		await params.deps.channelRepository.messages.upsertMessage(
			{...row, message_reference: {...reference, channel_id: params.to, guild_id: params.toGuild}},
			row,
		);
	}
	return n;
}

/** Messages people wrote on Tyne (not the import's: its snowflake worker is 1023) that link to `from` or mention it:
 * pointing at `to` now. Only their text and their embeds' links change. */
export async function rewriteTyneLinks(params: {
	from: LinkPlace;
	to: LinkPlace;
	origins: ReadonlyArray<string>;
	/** Only links to these messages (see rewriteLinks). */
	onlyMessages?: ReadonlySet<string>;
	deps: MoveDeps;
	dryRun: boolean;
}): Promise<number> {
	const found = await findMessages(
		`((row_data->'message_id'->>'value')::bigint >> 12) & 1023 <> 1023 AND (row_data->>'content' LIKE $1 OR row_data->>'embeds' LIKE $1)`,
		[`%${params.from.channelId}%`],
	);
	let n = 0;
	for (const {channel, message} of found) {
		const row = await fetchRow(channel, message);
		if (!row) continue;
		const content =
			row.content == null
				? null
				: rewriteLinks(row.content, params.from, params.to, params.origins, params.onlyMessages);
		const embeds = row.embeds?.map((e) => ({
			...e,
			url: e.url == null ? e.url : rewriteLinks(e.url, params.from, params.to, params.origins, params.onlyMessages),
		}));
		if (content === row.content && JSON.stringify(embeds) === JSON.stringify(row.embeds)) continue;
		n++;
		if (params.dryRun) continue;
		await params.deps.channelRepository.messages.upsertMessage({...row, content, embeds: embeds ?? null}, row);
	}
	return n;
}

/** Whether a channel or thread holds no message and no thread. */
async function isEmpty(channelId: ChannelID): Promise<boolean> {
	const left = await findMessages(`row_data->'channel_id'->>'value' = $1 LIMIT 1`, [channelId.toString()]);
	if (left.length) return false;
	return (await fetchMany(FETCH_THREADS_BY_PARENT.bind({parent_id: channelId}))).length === 0;
}

/** What people set up on Tyne in a community channel, which deleting it would break, or null for nothing. */
async function setUpOnTyne(channelId: ChannelID, guildId: GuildID | null, deps: MoveDeps): Promise<string | null> {
	const [invites, webhooks, guild] = await Promise.all([
		deps.invites.listChannelInvites(channelId),
		deps.webhooks.listByChannel(channelId),
		guildId ? deps.guilds.findUnique(guildId) : null,
	]);
	if (invites.length > 0) return `it has ${invites.length} invites`;
	if (webhooks.length > 0) return `it has ${webhooks.length} webhooks`;
	if (guild && [guild.systemChannelId, guild.rulesChannelId, guild.afkChannelId].includes(channelId))
		return "it is the community's system, rules or AFK channel";
	return null;
}

/** Deletes a channel, DM or thread an import made once nothing is left in it (see the file's comment). Returns what
 * it did, for the log, or null when it is not empty (or gone). */
export async function deleteIfEmpty(params: {
	channelId: ChannelID;
	deps: MoveDeps;
	dryRun: boolean;
}): Promise<string | null> {
	const {channelId, deps, dryRun} = params;
	const channel = await deps.channelRepository.channelData.findUnique(channelId);
	if (!channel || !(await isEmpty(channelId))) return null;
	if (channel.isThread()) {
		const state = await deps.channelRepository.threads.getState(channelId);
		if (!dryRun) {
			const members = await deps.channelRepository.threads.listMembers(channelId, {limit: 1000});
			await deps.channelRepository.threads.purgeThread(channelId);
			if (state)
				await dispatchThreadEvents(deps.gatewayService, state.guildId, [
					threadDeleteEvent(
						state,
						members.map((m) => m.userId),
					),
				]);
		}
		return `deleted the thread ${channel.name ?? channelId}`;
	}
	if (channel.type === ChannelTypes.DM || channel.type === ChannelTypes.GROUP_DM) {
		// Tyne never deletes a DM: closed for its people, as when they close it.
		if (!dryRun) {
			for (const userId of channel.recipientIds) {
				await deps.userRepository.closeDmForUser(userId, channelId);
				await deps.gatewayService.dispatchPresence({
					userId,
					event: 'CHANNEL_DELETE',
					data: await mapChannelToResponse({
						channel,
						currentUserId: userId,
						userCacheService: deps.userCacheService,
						requestCache: createRequestCache(),
					}),
				});
			}
		}
		return `closed the DM ${channelId} for its people`;
	}
	const setUp = await setUpOnTyne(channelId, channel.guildId, deps);
	if (setUp) return `kept the channel #${channel.name ?? channelId}, empty: ${setUp}`;
	if (!dryRun) {
		const data = await mapChannelToResponse({
			channel,
			currentUserId: null,
			userCacheService: deps.userCacheService,
			requestCache: createRequestCache(),
		});
		// As upstream deletes a channel: its message history's buckets (it has no messages left) and its thread settings.
		await deps.channelRepository.messages.deleteAllChannelMessages(channelId);
		await deps.channelRepository.channelData.delete(channelId, channel.guildId ?? undefined, channel.type);
		if (channel.guildId) await deps.channelRepository.threads.deleteParentConfig(channel.guildId, channelId);
		if (channel.guildId)
			await deps.gatewayService.dispatchGuild({guildId: channel.guildId, event: 'CHANNEL_DELETE', data});
	}
	return `deleted the channel #${channel.name ?? channelId}`;
}

/** A thread moved to a parent in the same community (or from one DM to another): its rows re-parented, its indexes
 * moved, the apps told it left the old parent (they load it under the new one). */
async function reparentThread(params: {
	threadId: ChannelID;
	parentId: ChannelID;
	deps: MoveDeps;
	dryRun: boolean;
}): Promise<void> {
	const {threadId, parentId, deps, dryRun} = params;
	const state = await deps.channelRepository.threads.getState(threadId);
	if (!state) throw new Error(`the thread ${threadId} has no state`);
	if (dryRun || state.parentId === parentId) return;
	const members = await deps.channelRepository.threads.listMembers(threadId, {limit: 1000});
	await deleteOneOrMany(ThreadsByParent.deleteByPk({parent_id: state.parentId, thread_id: threadId}));
	if (state.archived && state.archiveTimestamp)
		await deleteOneOrMany(
			ArchivedThreadsByParent.deleteByPk({
				parent_id: state.parentId,
				is_private: state.isPrivate,
				archive_timestamp: state.archiveTimestamp,
				thread_id: threadId,
			}),
		);
	if (!state.archived)
		await deleteOneOrMany(ActiveThreadsByGuild.deleteByPk({guild_id: state.guildId, thread_id: threadId}));
	await upsertOne(ThreadState.patchByPk({thread_id: threadId}, {parent_id: Db.set(parentId)}));
	await upsertOne(Channels.patchByPk({channel_id: threadId, soft_deleted: false}, {parent_id: Db.set(parentId)}));
	await deps.channelRepository.threads.repairThreadIndexes([threadId]);
	await dispatchThreadEvents(deps.gatewayService, state.guildId, [
		threadDeleteEvent(
			state,
			members.map((m) => m.userId),
		),
	]);
}

/** A thread moved into another community, or into or out of a DM: its rows (not its messages, nor their counts) made
 * again with its id under the new parent, as the importer makes a thread, with its members and closed state as they
 * were; the apps of the old place told it is gone. */
async function rehomeThread(params: {
	threadId: ChannelID;
	parentId: ChannelID;
	deps: MoveDeps;
	dryRun: boolean;
}): Promise<void> {
	const {threadId, deps, dryRun} = params;
	const threads = deps.channelRepository.threads;
	const [state, channel, parent] = await Promise.all([
		threads.getState(threadId),
		deps.channelRepository.channelData.findUnique(threadId),
		deps.channelRepository.channelData.findUnique(params.parentId),
	]);
	if (!state || !channel) throw new Error(`the thread ${threadId} is not on Tyne`);
	if (!parent) throw new Error(`the thread's new parent ${params.parentId} is not on Tyne`);
	const inDm = isDmThreadParent(parent);
	if (dryRun) return;
	const members = await threads.listMembers(threadId, {limit: 1000});
	if (members.length)
		await threads.removeMembers(
			threadId,
			members.map((m) => m.userId),
		);
	await deleteOneOrMany(ThreadsByParent.deleteByPk({parent_id: state.parentId, thread_id: threadId}));
	if (state.archived && state.archiveTimestamp)
		await deleteOneOrMany(
			ArchivedThreadsByParent.deleteByPk({
				parent_id: state.parentId,
				is_private: state.isPrivate,
				archive_timestamp: state.archiveTimestamp,
				thread_id: threadId,
			}),
		);
	if (!state.archived)
		await deleteOneOrMany(ActiveThreadsByGuild.deleteByPk({guild_id: state.guildId, thread_id: threadId}));
	await deps.channelRepository.channelData.delete(threadId, channel.guildId ?? undefined, channel.type);
	await deleteOneOrMany(ThreadState.deleteByPk({thread_id: threadId}));
	const kept = members.map((m) => ({userId: m.userId, flags: m.flags}));
	if (inDm) addDmThreadParticipants(kept, parent);
	const guildId = inDm ? null : parent.guildId;
	await threads.create({
		channel: {...channel.toRow(), guild_id: guildId, parent_id: parent.id},
		parentType: parent.type,
		autoArchiveDuration: state.autoArchiveDuration,
		invitable: state.invitable,
		flags: state.flags,
		appliedTags: [],
		hasStarter: state.hasStarter,
		createdAt: state.createdAt,
		members: kept,
	});
	if (state.archived)
		await threads.updateState(threadId, () => ({archived: true, archive_timestamp: state.archiveTimestamp}));
	if (guildId) await ensureActiveGuildTainted(guildId);
	await dispatchThreadEvents(deps.gatewayService, state.guildId, [
		threadDeleteEvent(
			state,
			members.map((m) => m.userId),
		),
	]);
}

/** A thread's move to `parentId`: re-parented within its community, made again under the new parent otherwise. */
export async function moveThread(params: {
	threadId: ChannelID;
	parentId: ChannelID;
	deps: MoveDeps;
	dryRun: boolean;
}): Promise<'reparented' | 'rehomed'> {
	const [state, parent] = await Promise.all([
		params.deps.channelRepository.threads.getState(params.threadId),
		params.deps.channelRepository.channelData.findUnique(params.parentId),
	]);
	if (!state) throw new Error(`the thread ${params.threadId} has no state`);
	if (!parent) throw new Error(`the thread's new parent ${params.parentId} is not on Tyne`);
	const sameCommunity = !isDmThreadParent(parent) && parent.guildId != null && parent.guildId === state.guildId;
	if (sameCommunity) {
		await reparentThread(params);
		return 'reparented';
	}
	await rehomeThread(params);
	return 'rehomed';
}
