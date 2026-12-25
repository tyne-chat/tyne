// SPDX-License-Identifier: AGPL-3.0-or-later
// Fork: a placeholder account the Discord import made (tyne-chat/tyne#682) handed to the Tyne user its person has
// since joined as, then deleted (tyne-chat/tyne#1356). The plan names the pairs (`claims`; tyne-tools
// discord_import/dimport/plan.py, Planner.build_claims), which the operator confirmed on the review page. Imports
// planned since write the person's messages as the user already; this takes over what is left.
//
// - Everything that names the placeholder names the user: messages it wrote, mentions of it (and of its personas, which
//   become the user's persona their identity row is decided as), its reactions, threads it owns or is in. No "edited"
//   mark, no notification.
// - Its DMs become the user's. With someone the user has no DM with, the DM stays as it is, id, messages, threads and
//   pins, and the user takes the placeholder's place in it. With someone they have a DM with, everything in the
//   placeholder's DM moves into theirs, ids and dates kept, so old and new messages are one conversation, links to it
//   follow, and the placeholder's DM is deleted: Tyne itself never deletes a DM, but this one would be a second DM
//   between the same two people, one of them gone.
// - Then every table is searched for what still names the placeholder. When only its own rows do (and records of what
//   happened, such as the audit log, which stay as written), the account is deleted for good, with its personas and
//   their pictures. Anything else keeps it, and the ledger says what.
//
// A claim is refused whole, before anything is written, when it could not be finished: a persona in use with no
// decision, a poll in a DM that would move, a DM between the two themselves, a row of a kind this file does not know. A
// run that was interrupted is finished by applying the plan again. The dry run counts all of it and writes nothing.
//
// Known gap: ids inside stored bytes are not seen, so a merged DM someone had pinned to their web favourites is gone
// from them.
import type {ChannelID, GuildID, MessageID, PersonaID, UserID} from '@app/api/BrandedTypes';
import {Config} from '@app/api/Config';
import {mapChannelToResponse} from '@app/api/channel/ChannelMappers';
import {privateChannelMetadataPatch} from '@app/api/channel/PrivateChannelSnapshot';
import {recountReactions} from '@app/api/channel/repositories/MessageReactionCountStore';
import {isMessageSearchIndexable} from '@app/api/channel/services/message/MessageSearchService';
import {isDmThreadState} from '@app/api/channel/services/thread/ForkDmThreads';
import {
	BatchBuilder,
	deleteOneOrMany,
	executeConditional,
	fetchMany,
	fetchOne,
	upsertOne,
} from '@app/api/database/CassandraQueryExecution';
import {Db} from '@app/api/database/CassandraTypes';
import type {ChannelRow, DmStateRow} from '@app/api/database/types/ChannelTypes';
import type {ChannelStateRow, MessageReactionRow, MessageRow} from '@app/api/database/types/MessageTypes';
import {
	ACCOUNT_TABLES,
	CHANNEL_TABLES,
	COPY_TABLES,
	isHistory,
	type NamedRow,
	OWN_TABLES,
	PARENT_TABLES,
	type RowTable,
	type rowsNaming,
} from '@app/api/discord_import/ImportClaimRows';
import {same} from '@app/api/discord_import/ImportMerge';
import {type MoveDeps, moveMessages} from '@app/api/discord_import/ImportMove';
import type {GuildRepository} from '@app/api/guild/repositories/GuildRepository';
import {createRequestCache} from '@app/api/middleware/RequestCacheMiddleware';
import {Channel} from '@app/api/models/Channel';
import type {Message} from '@app/api/models/Message';
import type {ThreadMember} from '@app/api/models/ThreadMember';
import type {ThreadState} from '@app/api/models/ThreadState';
import type {User} from '@app/api/models/User';
import type {IPersonaRepository} from '@app/api/persona/IPersonaRepository';
import {deletePersonaImagesOfUser} from '@app/api/persona/PersonaImageDeletion';
import {
	forgetThreadOwnerPersona,
	loadThreadOwnerPersonaId,
	storeThreadOwnerPersona,
} from '@app/api/persona/ThreadOwnerPersonaStore';
import type {ReadStateRepository} from '@app/api/read_state/ReadStateRepository';
import type {ReadStateService} from '@app/api/read_state/ReadStateService';
import {getMessageSearchService, getUserSearchService} from '@app/api/SearchFactory';
import {
	ChannelState,
	Channels,
	DmStates,
	MessageReactions,
	Messages,
	MessagesByAuthorV2,
	PinnedDms,
	PrivateChannels,
	ThreadMembers,
	ThreadMembersByUser,
	ThreadOwnerPersonasByUser,
	ThreadState as ThreadStates,
	Users,
} from '@app/api/Tables';
import {isImportedPlaceholder} from '@app/api/user/ForkImportedAccounts';
import {forkUserDeletionCleanups} from '@app/api/user/services/ForkUserDeletionCleanups';
import {ChannelTypes} from '@fluxer/constants/src/ChannelConstants';
import {MAX_THREAD_MEMBERS, THREAD_CHANNEL_TYPES} from '@fluxer/constants/src/ThreadConstants';
import {UserFlags} from '@fluxer/constants/src/UserConstants';
import * as BucketUtils from '@fluxer/snowflake/src/SnowflakeBuckets';

/** A placeholder and the Tyne user it stands for (plan.py, build_claims). */
export interface PlanClaim {
	discord_id: string;
	placeholder_id: string;
	user_id: string;
	/** The user's persona the Discord account itself is, or null for the account. */
	persona_id: string | null;
	/** The placeholder's name, for the log. */
	name: string;
	/** The placeholder's personas: the user's persona each is, or null for the account itself. One not decided is left
	 * out. */
	personas: Record<string, string | null>;
}

/** A claim as the ledger keeps it (tyne-tools imports.py, _record_claim). */
export interface ClaimEntry extends PlanClaim {
	/** Its DMs: where each was, where it is now (the same id when the user took the placeholder's place), with whom. */
	dms: Array<{from: string; to: string; with: string}>;
	/** Whether the placeholder is deleted. */
	done: boolean;
	/** The personas deleted with it. */
	removed_personas: Array<string>;
	/** What still names it, when it is not. */
	left: Array<string>;
}

export interface ClaimDeps extends MoveDeps {
	personaRepository: IPersonaRepository;
	readStateService: Pick<ReadStateService, 'ackMessage'>;
	readStates: Pick<ReadStateRepository, 'getReadState'>;
	members: Pick<GuildRepository, 'getMember'>;
	rowsNaming: typeof rowsNaming;
	/** Queues the search index's rebuild of a channel. */
	reindex(channelId: ChannelID): Promise<void>;
	log(line: string): void;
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
const FETCH_CHANNEL_STATE = ChannelState.select({where: ChannelState.where.eq('channel_id'), limit: 1});
const THREAD_TABLES: ReadonlySet<string> = new Set([
	'thread_members',
	'thread_members_by_user',
	'thread_owner_personas',
	'thread_owner_personas_by_user',
	'thread_state',
]);
/** What a claim takes over by a step of its own; a DM's snapshot in the other person's list follows its channel. */
const STEP_TABLES: ReadonlySet<string> = new Set([
	'channels',
	'dm_states',
	'message_reactions',
	'messages',
	'messages_by_author_id_v2',
	'private_channels',
	...THREAD_TABLES,
]);
/** The same in a DM that is merged: its messages and threads move, and its own row is deleted. */
const MOVED_TABLES: ReadonlySet<string> = new Set([
	'active_threads_by_guild',
	'archived_threads_by_parent',
	'channels',
	'guild_command_uses',
	'message_reactions',
	'messages',
	'messages_by_author_id_v2',
	'thread_members',
	'thread_members_by_user',
	'thread_state',
	'threads_by_parent',
]);
const INDEX_BATCH = 500;

/** An id on its own, not a part of a longer number. */
const wholeId = (id: string) => new RegExp(`(?<!\\d)${id}(?!\\d)`, 'g');

/** `value` with ids and texts replaced wherever they are in it (lists, sets, objects). */
function replaced<T>(value: T, id: (value: bigint) => bigint, text: (value: string) => string): T {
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

/** The names a claim changes: the placeholder's for the user's, and its personas' for the user's personas. */
class ClaimedNames {
	readonly from: UserID;
	readonly to: UserID;
	/** Personas something uses that have no decision. */
	readonly undecided = new Set<string>();
	/** The user's personas something is given to. */
	readonly given = new Set<string>();
	private readonly mention: RegExp;
	private readonly account: RegExp;
	private readonly renamed: Array<{old: RegExp; now: string}>;

	constructor(private readonly claim: PlanClaim) {
		this.from = BigInt(claim.placeholder_id) as UserID;
		this.to = BigInt(claim.user_id) as UserID;
		// eslint-disable-next-line fluxer/no-message-syntax-scan -- Fork: a rename of one account's id wherever a text holds it, in code too; the apps' parser decides which are mentions.
		this.mention = new RegExp(`<@!?${this.from}(?::(\\d+))?>`, 'g');
		this.account = wholeId(claim.placeholder_id);
		this.renamed = Object.entries(claim.personas).flatMap(([old, now]) => (now ? [{old: wholeId(old), now}] : []));
	}

	/** The user's persona for something the placeholder did as `id`, or as itself (none, or 0). */
	persona(id: bigint | string | null | undefined): PersonaID | null {
		const old = id == null ? '0' : id.toString();
		const now = old === '0' ? this.claim.persona_id : this.decided(old);
		if (now) this.given.add(now);
		return now ? (BigInt(now) as PersonaID) : null;
	}

	private decided(old: string): string | null {
		const now = this.claim.personas[old];
		if (now === undefined) this.undecided.add(old);
		return now ?? null;
	}

	readonly id = (value: bigint): bigint => (value === this.from ? this.to : value);

	readonly text = (value: string): string => {
		let out = value.replace(this.mention, (_, persona?: string) => {
			const now = persona ? this.decided(persona) : null;
			if (now) this.given.add(now);
			return now ? `<@${this.to}:${now}>` : `<@${this.to}>`;
		});
		out = out.replace(this.account, this.claim.user_id);
		for (const {old, now} of this.renamed) out = out.replace(old, now);
		return out;
	};

	/** A message as the user's: who wrote it, whom it mentions, its text and what it forwards. */
	message(row: MessageRow): MessageRow {
		const mine = row.author_id === this.from;
		const mentioned = [...(row.mention_personas ?? [])].flatMap((id) => {
			const now = this.claim.personas[id.toString()];
			if (now === undefined) return [id];
			return now ? [BigInt(now) as PersonaID] : [];
		});
		return {
			...row,
			author_id: mine ? this.to : row.author_id,
			persona_id: mine ? this.persona(row.persona_id) : row.persona_id,
			content: replaced(row.content, this.id, this.text),
			embeds: replaced(row.embeds, this.id, this.text),
			mention_users: replaced(row.mention_users, this.id, this.text),
			mention_personas: mentioned.length ? new Set(mentioned) : null,
			message_snapshots: replaced(row.message_snapshots, this.id, this.text),
			call: replaced(row.call, this.id, this.text),
		};
	}

	reaction(row: MessageReactionRow): MessageReactionRow {
		return {...row, user_id: this.to, persona_id: this.persona(row.persona_id) ?? 0n};
	}
}

interface PlaceholderDm {
	channel: Channel;
	other: UserID;
	/** The DM the user has with the same person: this one is merged into it. */
	into: Channel | null;
	/** What names a DM that is merged. */
	rows: Array<NamedRow>;
}

/** One claim, applied. */
class Claim {
	readonly names: ClaimedNames;
	readonly entry: ClaimEntry;
	private readonly changed: Array<Message> = [];

	constructor(
		plan: PlanClaim,
		private readonly deps: ClaimDeps,
		private readonly dryRun: boolean,
		private readonly save: () => void,
	) {
		this.names = new ClaimedNames(plan);
		this.entry = {...plan, dms: [], done: false, removed_personas: [], left: []};
	}

	private log(done: string, would: string, what: string): void {
		this.deps.log(`${this.dryRun ? would : done} ${what}`);
	}

	/** The placeholder's DMs among the rows that name it, and why the claim is refused, if it is. */
	async check(rows: ReadonlyArray<NamedRow>): Promise<{dms: Array<PlaceholderDm>; refused: Array<string>}> {
		const refused: Array<string> = [];
		const dms: Array<PlaceholderDm> = [];
		const unknown = new Map<string, number>();
		for (const named of rows) {
			const {table, row} = named;
			if (table === 'messages') this.names.message(row as unknown as MessageRow);
			else if (table === 'message_reactions') this.names.reaction(row as unknown as MessageReactionRow);
			else if (table === 'thread_owner_personas') this.names.persona(row.persona_id as bigint);
			else if (table === 'channels') {
				const channel = new Channel(row as unknown as ChannelRow);
				if (THREAD_CHANNEL_TYPES.has(channel.type)) {
					if (channel.ownerId === this.names.from) this.names.persona(null);
					continue;
				}
				// The system account's id is 0: a message to every account gave placeholders a DM with it.
				const other = [...channel.recipientIds].find((id) => id !== this.names.from);
				if (channel.type !== ChannelTypes.DM || !channel.recipientIds.has(this.names.from) || other == null)
					refused.push(`the channel ${channel.id} (type ${channel.type}) names it`);
				else if (other === this.names.to) refused.push(`it has a DM with the user themself (${channel.id})`);
				else {
					const existing = await this.deps.userRepository.findExistingDmState(this.names.to, other);
					dms.push({channel, other, into: existing && existing.id !== channel.id ? existing : null, rows: []});
				}
			} else if (!STEP_TABLES.has(table) && !COPY_TABLES.has(table) && !isHistory(table) && !this.isOwn(named))
				unknown.set(table, (unknown.get(table) ?? 0) + 1);
		}
		for (const dm of dms) {
			if (!dm.into) continue;
			const from = dm.channel.id;
			dm.rows = await this.deps.rowsNaming([from.toString()]);
			for (const {table, row} of dm.rows) {
				if (table === 'messages' && row.channel_id === from && row.poll != null)
					refused.push(`the DM ${from}, to be merged into ${dm.into.id}, has a poll (message ${row.message_id})`);
				const known = [MOVED_TABLES, CHANNEL_TABLES, COPY_TABLES].some((tables) => tables.has(table));
				if (!known && !isHistory(table)) unknown.set(table, (unknown.get(table) ?? 0) + 1);
			}
		}
		for (const id of this.names.undecided) refused.push(`its persona ${id} is in use and has no decision`);
		const given = [...this.names.given].map((id) => ({userId: this.names.to, personaId: BigInt(id) as PersonaID}));
		const there = new Set(
			[...(await this.deps.personaRepository.findByUserAndPersonaIds(given)).values()].map((p) => p.id.toString()),
		);
		for (const id of this.names.given)
			if (!there.has(id)) refused.push(`the user's persona ${id}, which something of its would get, is not on Tyne`);
		for (const [table, n] of unknown) refused.push(`${n} rows of ${table} name it, which a claim cannot take over`);
		return {dms, refused};
	}

	/** Whether a row is the placeholder's own, and goes with it. */
	private isOwn({table, row}: NamedRow): boolean {
		return row.user_id === this.names.from && (OWN_TABLES.has(table) || ACCOUNT_TABLES.has(table));
	}

	async apply(rows: ReadonlyArray<NamedRow>, dms: ReadonlyArray<PlaceholderDm>): Promise<void> {
		await this.messages(rows);
		await this.reactions(rows);
		await this.threads(rows);
		await this.copies(rows);
		if (!this.dryRun) await this.leftovers(rows);
		for (const dm of dms) await (dm.into ? this.merge(dm, dm.into) : this.takePlace(dm));
		await this.index();
		await this.finish();
	}

	/** Messages it wrote, and messages that mention it or forward one that does. */
	private async messages(rows: ReadonlyArray<NamedRow>): Promise<void> {
		const found = new Map<string, {channelId: ChannelID; messageId: MessageID}>();
		for (const {table, row} of rows) {
			if (table !== 'messages' && table !== 'messages_by_author_id_v2') continue;
			const [channelId, messageId] = [row.channel_id as ChannelID, row.message_id as MessageID];
			found.set(`${channelId}/${messageId}`, {channelId, messageId});
		}
		let [wrote, others] = [0, 0];
		for (const {channelId, messageId} of found.values()) {
			const row = await fetchMessage(channelId, messageId);
			const index = MessagesByAuthorV2.deleteByPk({author_id: this.names.from, message_id: messageId});
			const next = row && this.names.message(row);
			if (!row || !next || same(next, row)) {
				// A row of the author index whose message is gone, or is someone else's by now.
				if (!this.dryRun && row?.author_id !== this.names.from) await deleteOneOrMany(index);
				continue;
			}
			if (row.author_id === this.names.from) wrote++;
			else others++;
			if (this.dryRun) continue;
			this.changed.push(await this.deps.channelRepository.messages.upsertMessage(next, row));
			if (row.author_id === this.names.from) await deleteOneOrMany(index);
		}
		this.log('gave the user', 'would give the user', `${wrote} messages it wrote`);
		if (others) this.log('changed', 'would change', `its name in ${others} messages of others`);
	}

	/** Its reactions; one the user has made too stays once. */
	private async reactions(rows: ReadonlyArray<NamedRow>): Promise<void> {
		let [given, twice] = [0, 0];
		for (const {table, row} of rows) {
			if (table !== 'message_reactions') continue;
			const old = row as unknown as MessageReactionRow;
			const next = this.names.reaction(old);
			const key = {channel_id: old.channel_id, bucket: old.bucket, message_id: old.message_id};
			const there = (await fetchMany<MessageReactionRow>(FETCH_REACTIONS.bind(key))).some(
				(r) =>
					r.user_id === next.user_id &&
					r.emoji_id === next.emoji_id &&
					r.emoji_name === next.emoji_name &&
					BigInt(r.persona_id ?? 0) === next.persona_id,
			);
			given++;
			if (there) twice++;
			if (this.dryRun) continue;
			// The message has one fewer when it goes, the same number otherwise.
			if (there) await recountReactions(key);
			else await upsertOne(MessageReactions.upsertAll(next));
			await deleteOneOrMany(MessageReactions.deleteByPk(old));
		}
		if (given)
			this.log('gave', 'would give', `the user ${given} of its reactions${twice ? ` (${twice} theirs too)` : ''}`);
	}

	/** Threads it owns, under the persona it started them as, or is in: a community's only when the user is in it. The
	 * user's rows are written before the placeholder's go: what an interrupted run leaves, the next one finds. */
	private async threads(rows: ReadonlyArray<NamedRow>): Promise<void> {
		const {threads, channelData} = this.deps.channelRepository;
		const {from, to} = this.names;
		const byThread = new Map<ChannelID, Array<NamedRow>>();
		for (const named of rows) {
			const {table, row} = named;
			const isThread = table === 'channels' && THREAD_CHANNEL_TYPES.has(row.type as number);
			if (!isThread && !THREAD_TABLES.has(table)) continue;
			const threadId = (isThread ? row.channel_id : row.thread_id) as ChannelID;
			byThread.set(threadId, [...(byThread.get(threadId) ?? []), named]);
		}
		let [owned, joined] = [0, 0];
		for (const [threadId, named] of byThread) {
			const [channel, state, member] = await Promise.all([
				channelData.findUnique(threadId),
				threads.getState(threadId),
				threads.getMember(threadId, from),
			]);
			const inside = state != null && (isDmThreadState(state) || (await this.isMember(state.guildId)));
			if (channel?.ownerId === from) owned++;
			if (member && inside) joined++;
			if (this.dryRun) continue;
			if (state) await this.replaceMember(state, member, inside);
			const startedAs = named.find(({table}) => table === 'thread_owner_personas')?.row.persona_id as
				| bigint
				| undefined;
			if (channel && (channel.ownerId === from || startedAs)) {
				// One an interrupted run stored is the user's already.
				const stored = startedAs ? null : await loadThreadOwnerPersonaId(threadId);
				const persona = stored ?? this.names.persona(startedAs);
				if (persona) await storeThreadOwnerPersona(threadId, to, persona);
				else await forgetThreadOwnerPersona(threadId);
				const row = channel.toRow();
				await channelData.upsert({...row, owner_id: to}, row);
			}
			await deleteOneOrMany(ThreadOwnerPersonasByUser.deleteByPk({user_id: from, thread_id: threadId}));
		}
		if (byThread.size) this.log('gave', 'would give', `the user ${owned} threads it owns, and its place in ${joined}`);
	}

	/** Puts the user in the placeholder's place among a thread's members, or only takes the placeholder out of them. */
	private async replaceMember(state: ThreadState, member: ThreadMember | null, inside: boolean): Promise<void> {
		const {threads} = this.deps.channelRepository;
		const {from, to} = this.names;
		const {threadId, guildId, parentId, isPrivate} = state;
		const listed = {guild_id: guildId, parent_id: parentId, is_private: isPrivate, thread_id: threadId};
		if (member && inside) {
			const batch = new BatchBuilder().addPrepared(ThreadMembersByUser.upsertAll({...listed, user_id: to}));
			if (!(await threads.getMember(threadId, to)))
				batch.addPrepared(ThreadMembers.upsertAll({...member.toRow(), user_id: to}));
			await batch.execute();
		}
		for (let done = false; !done; ) {
			const now = await threads.getState(threadId);
			if (!now) return;
			const people = (await threads.listMembers(threadId, {limit: MAX_THREAD_MEMBERS})).map((m) => m.userId);
			const kept = new Set(people.filter((id) => id !== from));
			const preview = new Set(now.memberIdsPreview.map((id) => (id === from ? to : id)).filter((id) => kept.has(id)));
			// Again when someone joins or leaves meanwhile.
			done = await executeConditional(
				ThreadStates.conditionalPatchByPk(
					{thread_id: threadId},
					{
						member_count: Db.set(kept.size),
						member_ids_preview: preview.size ? Db.set([...preview]) : Db.clear(),
						state_version: Db.set(now.stateVersion + 1),
					},
					{state_version: now.stateVersion},
				),
			);
		}
		await new BatchBuilder()
			.addPrepared(ThreadMembersByUser.deleteByPk({...listed, user_id: from}))
			.addPrepared(ThreadMembers.deleteByPk({thread_id: threadId, user_id: from}))
			.execute();
	}

	private async isMember(guildId: GuildID): Promise<boolean> {
		return (await this.deps.members.getMember(guildId, this.names.to)) != null;
	}

	/** Bookmarks' copies of messages. */
	private async copies(rows: ReadonlyArray<NamedRow>): Promise<void> {
		const theirs = rows.filter((named) => !this.isOwn(named));
		const n = await rewriteCopies(theirs, (row) => replaced(row, this.names.id, this.names.text), this.dryRun);
		if (n) this.log('changed', 'would change', `its name in ${n} bookmarks and the like`);
	}

	/** What an interrupted run left of a DM that is the user's already, or gone: the pair, the other person's list. */
	private async leftovers(rows: ReadonlyArray<NamedRow>): Promise<void> {
		const {from} = this.names;
		for (const named of rows) {
			const {table, row} = named;
			if (table !== 'dm_states' && (table !== 'private_channels' || this.isOwn(named))) continue;
			const channel = await this.deps.channelRepository.channelData.findUnique(row.channel_id as ChannelID);
			if (channel?.recipientIds.has(from)) continue;
			if (table === 'dm_states') {
				const {hi_user_id, lo_user_id, channel_id} = row as unknown as DmStateRow;
				await deleteOneOrMany(DmStates.deleteByPk({hi_user_id, lo_user_id, channel_id}));
			} else if (channel) {
				const key = {user_id: row.user_id as UserID, channel_id: channel.id};
				await upsertOne(PrivateChannels.patchByPk(key, privateChannelMetadataPatch(channel.toRow())));
			}
		}
	}

	/** The user takes the placeholder's place in its DM with someone they have no DM with. */
	private async takePlace({channel, other}: PlaceholderDm): Promise<void> {
		const {userRepository, channelRepository} = this.deps;
		const {from, to} = this.names;
		this.entry.dms.push({from: channel.id.toString(), to: channel.id.toString(), with: other.toString()});
		this.log('put the user in', 'would put the user in', `its DM ${channel.id} with ${other}`);
		if (this.dryRun) return;
		const threads = await channelRepository.threads.listParentThreads(channel.id);
		const [open, read] = [await this.isOpen(other, channel.id), await this.hasRead(other, channel)];
		await upsertOne(DmStates.upsertAll({...pair(to, other), channel_id: channel.id}));
		const row = channel.toRow();
		// The channel row last of what makes it the user's: until then an interrupted run finds it again.
		const next = new Channel({
			...row,
			...replaced({recipient_ids: row.recipient_ids, nicks: row.nicks}, this.names.id, this.names.text),
		});
		await userRepository.openPrivateChannelForUser(to, next);
		await this.read(to, channel.id, channel.lastMessageId);
		for (const {threadId} of threads) {
			const thread = await channelRepository.channelData.findUnique(threadId);
			await this.read(to, threadId, thread?.lastMessageId ?? null);
		}
		const now = await channelRepository.channelData.upsert(next.toRow(), row);
		await deleteOneOrMany(DmStates.deleteByPk({...pair(from, other), channel_id: channel.id}));
		await this.tell(to, 'CHANNEL_CREATE', now);
		if (open) {
			// Gone and made again, so that the other person's app reads its people anew.
			await this.tell(other, 'CHANNEL_DELETE', channel);
			await this.tell(other, 'CHANNEL_CREATE', now);
		}
		if (open && read) await this.read(other, channel.id, now.lastMessageId);
		this.save();
	}

	/** Everything in the placeholder's DM with someone moves into the DM the user has with them, and it is deleted. */
	private async merge({channel, other, rows}: PlaceholderDm, into: Channel): Promise<void> {
		const {deps, dryRun} = this;
		const {to} = this.names;
		const {channelData} = deps.channelRepository;
		const ids = rows
			.flatMap(({table, row}) =>
				table === 'messages' && row.channel_id === channel.id ? [row.message_id as MessageID] : [],
			)
			.sort((a, b) => (a < b ? -1 : 1));
		const threads = await this.moveThreads(rows, channel.id, into.id, true);
		this.log(
			'merging',
			'would merge',
			`its DM ${channel.id} with ${other} (${ids.length} messages, ${threads.length} threads) into theirs, ${into.id}`,
		);
		const people = [to, other];
		const [open, pinned] = [await this.isOpen(other, channel.id), await this.pinned(other, channel.id)];
		const caughtUp = await Promise.all(people.map((userId) => this.hasRead(userId, into)));
		// Before they move: a run after an interrupted one may find none left to move.
		if (ids[0] && !dryRun) await startHistoryAt(into.id, BucketUtils.makeBucket(ids[0]));
		const moved = await moveMessages({
			ids: ids.map(String),
			from: channel.id,
			to: into.id,
			toGuild: null,
			deps,
			dryRun,
		});
		// What names it still: its threads, and what points at it or at something in it (replies and forwards, links,
		// bookmarks).
		const named = dryRun ? rows : await deps.rowsNaming([channel.id.toString()]);
		await this.moveThreads(named, channel.id, into.id, dryRun);
		const pointed = await this.pointAt(named, channel.id, into.id);
		this.log(
			'moved',
			'would move',
			`${moved.moved.length} messages (${moved.reactions} reactions, ${moved.files} files${moved.filesMissing ? `, ${moved.filesMissing} not in storage` : ''}), and ${dryRun ? 'point' : 'pointed'} ${pointed} messages elsewhere at the new place`,
		);
		this.entry.dms.push({from: channel.id.toString(), to: into.id.toString(), with: other.toString()});
		if (dryRun) return;
		this.save();
		const now = (await channelData.findUnique(into.id)) ?? into;
		await this.show(to, now);
		if (open) await this.show(other, now);
		if (pinned != null && (await this.pinned(other, into.id)) == null) {
			await upsertOne(PinnedDms.upsertAll({user_id: other, channel_id: into.id, sort_order: pinned}));
			await deleteOneOrMany(PinnedDms.deleteByPk({user_id: other, channel_id: channel.id}));
			const pins = await deps.userRepository.getPinnedDms(other);
			await deps.gatewayService.dispatchPresence({
				userId: other,
				event: 'USER_PINNED_DMS_UPDATE',
				data: pins.map(String),
			});
		}
		for (const [i, userId] of people.entries()) if (caughtUp[i]) await this.read(userId, into.id, now.lastMessageId);
		for (const threadId of threads)
			await this.read(to, threadId, (await channelData.findUnique(threadId))?.lastMessageId ?? null);
		await deps.reindex(into.id);
		await this.deleteDm(channel, other, open);
	}

	/** Threads of the DM `from`, in the DM `to`: their rows that say where they are. Returns which. */
	private async moveThreads(
		rows: ReadonlyArray<NamedRow>,
		from: ChannelID,
		to: ChannelID,
		dryRun: boolean,
	): Promise<Array<ChannelID>> {
		const inIt = rows.filter(({row}) => row.parent_id === from);
		const ids = new Set(
			inIt.map(({table, row}) => (table === 'channels' ? row.channel_id : row.thread_id) as ChannelID),
		);
		if (dryRun) return [...ids];
		for (const [name, table] of PARENT_TABLES) {
			for (const {row} of inIt.filter((named) => named.table === name)) {
				if (table.primaryKey.includes('parent_id')) {
					await upsertOne(table.upsertAll({...row, parent_id: to}));
					await deleteOneOrMany(table.deleteByPk(row));
				} else await upsertOne(table.patchByPk(row, {parent_id: Db.set(to)}));
			}
		}
		await this.deps.channelRepository.threads.repairThreadIndexes([...ids]);
		for (const threadId of ids)
			await upsertOne(Channels.patchByPk({channel_id: threadId, soft_deleted: false}, {parent_id: Db.set(to)}));
		return [...ids];
	}

	/** Messages that reply to one in `from`, forward one, link to it or mention it, and people's rows about them. */
	private async pointAt(rows: ReadonlyArray<NamedRow>, from: ChannelID, to: ChannelID): Promise<number> {
		const id = (value: bigint) => (value === from ? to : value);
		// A link to a DM names nothing else.
		const old = wholeId(from.toString());
		const text = (value: string) => value.replace(old, to.toString());
		await rewriteCopies(rows, (row) => replaced(row, id, text), this.dryRun);
		let n = 0;
		for (const {table, row: seen} of rows) {
			if (table !== 'messages' || seen.channel_id === from) continue;
			const row = await fetchMessage(seen.channel_id as ChannelID, seen.message_id as MessageID);
			if (!row) continue;
			const next = replaced(row, id, text);
			if (same(next, row)) continue;
			n++;
			if (!this.dryRun) await this.deps.channelRepository.messages.upsertMessage(next, row);
		}
		return n;
	}

	/** Deletes the DM a merge emptied, with its rows: the two people's lists, read marks and pins, and its indexes. */
	private async deleteDm(channel: Channel, other: UserID, open: boolean): Promise<void> {
		const rows = await this.deps.rowsNaming([channel.id.toString()]);
		if (rows.some(({table, row}) => table === 'messages' && row.channel_id === channel.id))
			throw new Error(`the DM ${channel.id} still has messages after its merge: apply the plan again`);
		if (open) await this.tell(other, 'CHANNEL_DELETE', channel);
		for (const {table, row} of rows) {
			const known = CHANNEL_TABLES.get(table);
			if (known && row.channel_id === channel.id) await deleteOneOrMany(known.deleteByPk(row));
		}
		await getMessageSearchService()?.deleteChannelMessages(channel.id);
		// Last: until then the next run finds the DM again.
		await this.deps.channelRepository.channelData.delete(channel.id);
	}

	/** Opens a DM in someone's list, unless it is there. */
	private async show(userId: UserID, channel: Channel): Promise<void> {
		if (await this.isOpen(userId, channel.id)) return;
		await this.deps.userRepository.openPrivateChannelForUser(userId, channel);
		await this.tell(userId, 'CHANNEL_CREATE', channel);
	}

	private isOpen(userId: UserID, channelId: ChannelID): Promise<boolean> {
		return this.deps.userRepository.isDmChannelOpen(userId, channelId);
	}

	private async pinned(userId: UserID, channelId: ChannelID): Promise<number | null> {
		const pins = await this.deps.userRepository.getPinnedDmsWithDetails(userId);
		return pins.find((pin) => pin.channel_id === channelId)?.sort_order ?? null;
	}

	private async hasRead(userId: UserID, channel: Channel): Promise<boolean> {
		if (channel.lastMessageId == null) return true;
		const mark = (await this.deps.readStates.getReadState(userId, channel.id))?.lastMessageId;
		return mark != null && mark >= channel.lastMessageId;
	}

	/** Years of history do not arrive as unread messages. */
	private async read(userId: UserID, channelId: ChannelID, messageId: MessageID | null): Promise<void> {
		if (messageId != null) await this.deps.readStateService.ackMessage({userId, channelId, messageId, mentionCount: 0});
	}

	private async tell(userId: UserID, event: 'CHANNEL_CREATE' | 'CHANNEL_DELETE', channel: Channel): Promise<void> {
		if (isImportedPlaceholder(await this.deps.userRepository.findUnique(userId))) return;
		await this.deps.gatewayService.dispatchPresence({
			userId,
			event,
			data: await mapChannelToResponse({
				channel,
				currentUserId: userId,
				userCacheService: this.deps.userCacheService,
				requestCache: createRequestCache(),
			}),
		});
	}

	/** The changed messages in search. Those a merge moved since are indexed again with the DM they are in now. */
	private async index(): Promise<void> {
		const search = getMessageSearchService();
		const gone = new Set(this.entry.dms.flatMap((dm) => (dm.from === dm.to ? [] : [dm.from])));
		const messages = this.changed.filter((m) => isMessageSearchIndexable(m) && !gone.has(m.channelId.toString()));
		if (!search || this.dryRun) return;
		const authors = [...new Set(messages.flatMap((m) => (m.authorId ? [m.authorId] : [])))];
		const bots = new Map((await this.deps.userRepository.listUsers(authors)).map((user) => [user.id, user.isBot]));
		for (let i = 0; i < messages.length; i += INDEX_BATCH)
			await search.bulkIndexMessages(messages.slice(i, i + INDEX_BATCH), bots);
	}

	/** Deletes the placeholder when nothing but its own rows, and history, names it or a DM that was merged. */
	private async finish(): Promise<void> {
		const {from} = this.names;
		if (this.dryRun) {
			this.deps.log(`would then delete the placeholder ${from}, for good, with its pictures and personas`);
			return;
		}
		const personas = await this.deps.personaRepository.findByUserId(from, {includeDeleted: true});
		const merged = this.entry.dms.flatMap((dm) => (dm.from === dm.to ? [] : [dm.from]));
		const personaIds = personas.map((p) => p.id.toString());
		const rows = await this.deps.rowsNaming([from.toString(), ...personaIds, ...merged]);
		const left = new Map<string, number>();
		for (const named of rows) {
			if (isHistory(named.table) || this.isOwn(named)) continue;
			// A number in a text that is no name of it, such as the id of a persona that became the account itself.
			if (named.table === 'messages') {
				const row = named.row as unknown as MessageRow;
				const places = [row.channel_id, row.message_reference?.channel_id].map(String);
				if (!places.some((id) => merged.includes(id)) && same(this.names.message(row), row)) continue;
			}
			left.set(named.table, (left.get(named.table) ?? 0) + 1);
		}
		this.entry.left = [...left].map(([table, n]) => `${n} rows of ${table}`);
		if (left.size) {
			this.deps.log(`kept the placeholder ${from}, still named by ${this.entry.left.join(', ')}: apply the plan again`);
			this.save();
			return;
		}
		await this.deleteAccount(rows.filter((named) => this.isOwn(named)));
		// Those an interrupted run deleted too.
		this.entry.removed_personas = [...new Set([...personaIds, ...Object.keys(this.entry.personas)])];
		this.entry.done = true;
		this.save();
		this.deps.log(`deleted the placeholder ${from} and its ${personas.length} personas`);
	}

	/** As Tyne deletes an account (UserDeletionService), but whole: nothing is left to show "Deleted User" for. */
	private async deleteAccount(own: ReadonlyArray<NamedRow>): Promise<void> {
		const {userRepository, personaRepository, storageService, purgeQueue} = this.deps;
		const {from} = this.names;
		const user = await userRepository.findUnique(from);
		const personas = await personaRepository.findByUserId(from, {includeDeleted: true});
		await deletePersonaImagesOfUser({storageService, purgeQueue, personaRepository}, from, personas);
		for (const [prefix, hash] of [
			['avatars', user?.avatarHash],
			['banners', user?.bannerHash],
		] as const) {
			if (!hash) continue;
			for (const stored of new Set([hash, hash.replace(/^a_/, '')])) {
				await storageService.deleteAvatar({prefix, key: `${from}/${stored}`});
				await purgeQueue.addUrls([`${Config.endpoints.media}/${prefix}/${from}/${stored}`]);
			}
		}
		await Promise.all(forkUserDeletionCleanups(from, personaRepository));
		for (const {table, row} of own) {
			const known = OWN_TABLES.get(table);
			if (known) await deleteOneOrMany(known.deleteByPk(row));
		}
		await userRepository.deleteUserSecondaryIndices(from);
		await deleteOneOrMany(Users.deleteByPk({user_id: from}));
		await this.deps.userCacheService.invalidateUserCache(from);
		await getUserSearchService()?.deleteDocument(from.toString());
	}
}

async function fetchMessage(channelId: ChannelID, messageId: MessageID): Promise<MessageRow | null> {
	const bucket = BucketUtils.makeBucket(messageId);
	return fetchOne<MessageRow>(FETCH_MESSAGE.bind({channel_id: channelId, bucket, message_id: messageId}));
}

/** Writes people's rows about messages (COPY_TABLES) again with `change` applied. Returns how many it changes. */
async function rewriteCopies(
	rows: ReadonlyArray<NamedRow>,
	change: (row: Record<string, unknown>) => Record<string, unknown>,
	dryRun: boolean,
): Promise<number> {
	let n = 0;
	for (const {table, row} of rows) {
		const known: RowTable | undefined = COPY_TABLES.get(table);
		const next = known && change(row);
		if (!known || !next || same(next, row)) continue;
		n++;
		if (dryRun) continue;
		await upsertOne(known.upsertAll(next));
		if (known.primaryKey.some((key) => !same(next[key], row[key]))) await deleteOneOrMany(known.deleteByPk(row));
	}
	return n;
}

function pair(a: UserID, b: UserID): {hi_user_id: UserID; lo_user_id: UserID} {
	return a > b ? {hi_user_id: a, lo_user_id: b} : {hi_user_id: b, lo_user_id: a};
}

/** Reads of a channel's history start at its oldest bucket: lowered for messages older than the channel, never raised. */
async function startHistoryAt(channelId: ChannelID, bucket: number): Promise<void> {
	const state = await fetchOne<ChannelStateRow>(FETCH_CHANNEL_STATE.bind({channel_id: channelId}));
	const oldest = Math.min(bucket, state?.created_bucket ?? bucket);
	await upsertOne(
		ChannelState.patchByPk({channel_id: channelId}, {created_bucket: Db.set(oldest), updated_at: Db.set(new Date())}),
	);
}

/** Why a claim cannot start: who the two accounts are. */
function wrongAccounts(placeholder: User, user: User | null): Array<string> {
	if (!isImportedPlaceholder(placeholder)) return ['it is not a placeholder an import made'];
	if (!user) return ['the user is not on Tyne'];
	if (isImportedPlaceholder(user)) return ['the user is a placeholder themself'];
	if ((user.flags & UserFlags.DELETED) !== 0n) return ['the user has deleted their account'];
	return [];
}

/**
 * Applies the plan's claims, one after the other. `record` gets a claim's ledger entry before anything is written, and
 * the entry changes as the claim goes on, with a `save` after each step; a refused claim is only in `refused`.
 */
export async function applyClaims(params: {
	claims: ReadonlyArray<PlanClaim>;
	deps: ClaimDeps;
	dryRun: boolean;
	record: (entry: ClaimEntry) => void;
	save: () => void;
}): Promise<{refused: Array<{placeholder_id: string; reasons: Array<string>}>}> {
	const {deps, dryRun} = params;
	const refused: Array<{placeholder_id: string; reasons: Array<string>}> = [];
	for (const plan of params.claims) {
		const placeholderId = BigInt(plan.placeholder_id) as UserID;
		const [placeholder, user] = await Promise.all([
			deps.userRepository.findUnique(placeholderId),
			deps.userRepository.findUnique(BigInt(plan.user_id) as UserID),
		]);
		deps.log(`${plan.name} (placeholder ${plan.placeholder_id}) is the Tyne user ${plan.user_id}:`);
		if (!placeholder) {
			// An earlier run deleted it and was interrupted before its ledger was recorded.
			deps.log('the placeholder is deleted already');
			params.record({...plan, dms: [], done: true, removed_personas: Object.keys(plan.personas), left: []});
			continue;
		}
		const reasons = wrongAccounts(placeholder, user);
		if (reasons.length === 0) {
			const personas = await deps.personaRepository.findByUserId(placeholderId, {includeDeleted: true});
			const rows = await deps.rowsNaming([plan.placeholder_id, ...personas.map((p) => p.id.toString())]);
			const claim = new Claim(plan, deps, dryRun, params.save);
			const checked = await claim.check(rows);
			reasons.push(...checked.refused);
			if (reasons.length === 0) {
				params.record(claim.entry);
				await claim.apply(rows, checked.dms);
				continue;
			}
		}
		refused.push({placeholder_id: plan.placeholder_id, reasons});
		deps.log(`${dryRun ? 'would leave' : 'left'} it as it is, nothing changed: ${reasons.join('; ')}`);
	}
	return {refused};
}
