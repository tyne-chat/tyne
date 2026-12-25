// SPDX-License-Identifier: AGPL-3.0-or-later
// Fork: a placeholder handed to the Tyne user it stood for (tyne-chat/tyne#1356), on the repositories production uses
// over the in-memory store: its DMs become the user's with old and new messages together, everything that named it
// names the user, and it is deleted only then.
import type {ChannelID, GuildID, MessageID, PersonaID, UserID} from '@app/api/BrandedTypes';
import {addDmThreadParticipants} from '@app/api/channel/services/thread/ForkDmThreads';
import {SYSTEM_USER_ID} from '@app/api/constants/Core';
import {fetchMany, setCassandraQueryExecutorForTesting, upsertOne} from '@app/api/database/CassandraQueryExecution';
import {Db, type KvQueryMeta, type PreparedQuery} from '@app/api/database/CassandraTypes';
import type {MessageReactionRow, MessageRow} from '@app/api/database/types/MessageTypes';
import {EMPTY_USER_ROW} from '@app/api/database/types/UserTypes';
import {applyClaims, type ClaimDeps, type ClaimEntry, type PlanClaim} from '@app/api/discord_import/ImportClaim';
import type {NamedRow} from '@app/api/discord_import/ImportClaimRows';
import {NoopPurgeQueue} from '@app/api/infrastructure/CachePurgeQueue';
import type {IGatewayService} from '@app/api/infrastructure/IGatewayService';
import {LimitConfigService, resetGlobalLimitConfigServiceForTesting} from '@app/api/limits/LimitConfigService';
import {getPersonaRepository} from '@app/api/middleware/ForkServiceSingletons';
import {
	getChannelRepository,
	getGuildRepository,
	getInstanceConfigRepository,
	getReadStateRepository,
	getUserCacheService,
	getUserRepository,
} from '@app/api/middleware/ServiceSingletons';
import {storeThreadOwnerPersona} from '@app/api/persona/ThreadOwnerPersonaStore';
import {
	ChannelState,
	GuildMembers,
	MessageReactions,
	Messages,
	PersonaBlocks,
	PinnedDms,
	SavedMessageSnapshots,
	SavedMessages,
} from '@app/api/Tables';
import {InMemoryCassandraQueryExecutor} from '@app/api/test/InMemoryCassandraQueryExecutor';
import {MockStorageService} from '@app/api/test/mocks/MockStorageService';
import {ChannelTypes, MessageTypes} from '@fluxer/constants/src/ChannelConstants';
import {ThreadMemberFlags} from '@fluxer/constants/src/ThreadConstants';
import {UserFlags} from '@fluxer/constants/src/UserConstants';
import * as BucketUtils from '@fluxer/snowflake/src/SnowflakeBuckets';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

type Row = Record<string, unknown>;

// Ids as Tyne's are: a time and a number. Days after Tyne's first.
const at = (day: number, n = 0) => (BigInt(day * 86_400_000) << 22n) + BigInt(n);
const PLACEHOLDER = at(900, 1) as UserID;
const USER = at(1000, 2) as UserID;
const FRIEND = at(100, 3) as UserID;
const OLD_DM = at(900, 10) as ChannelID;
const NEW_DM = at(1001, 11) as ChannelID;
const COMMUNITY = at(50, 12) as GuildID;
const CHANNEL = at(50, 13) as ChannelID;
const OLD_FOX = at(900, 20) as PersonaID;
const OLD_SELF = at(900, 21) as PersonaID;
const FOX = at(1000, 22) as PersonaID;
const ORIGIN = 'https://tyne.example';

const CLAIM: PlanClaim = {
	discord_id: '555',
	placeholder_id: PLACEHOLDER.toString(),
	user_id: USER.toString(),
	persona_id: null,
	name: 'Robin',
	personas: {[OLD_FOX.toString()]: FOX.toString(), [OLD_SELF.toString()]: null},
};

class CrashingExecutor extends InMemoryCassandraQueryExecutor {
	writes = 0;
	crashAt: number | null = null;

	private wrote(): void {
		this.writes++;
		if (this.writes === this.crashAt) throw new Error('the run was interrupted');
	}

	override async executeQuery<T = Row>(query: PreparedQuery): Promise<Array<T>> {
		if (!/^\s*SELECT/i.test(query.cql)) this.wrote();
		return super.executeQuery<T>(query);
	}

	// One write, as in production: all of it or nothing.
	override async executeBatch(queries: Array<{query: string; params: object; meta?: KvQueryMeta}>): Promise<void> {
		this.wrote();
		const crashAt = this.crashAt;
		const writes = this.writes;
		this.crashAt = null;
		await super.executeBatch(queries);
		this.crashAt = crashAt;
		this.writes = writes;
	}

	rows(): Array<NamedRow> {
		const {tables} = this as unknown as {tables: Map<string, Map<string, Row>>};
		return [...tables].flatMap(([table, rows]) => [...rows.values()].map((row) => ({table, row})));
	}
}

const text = (value: unknown): string =>
	JSON.stringify(value, (_, v) => {
		if (typeof v === 'bigint') return v.toString();
		return v instanceof Set || v instanceof Map ? [...v] : v;
	});

let store: CrashingExecutor;
let storage: MockStorageService;
let dispatched: Array<{userId: UserID; event: string; id: string | undefined}>;
let read: Array<string>;
let reindexed: Array<ChannelID>;
let lines: Array<string>;

const rowsNaming = async (ids: ReadonlyArray<string>): Promise<Array<NamedRow>> => {
	const name = new RegExp(`\\b(${ids.join('|')})\\b`);
	return structuredClone(store.rows().filter(({row}) => name.test(text(row))));
};

function deps(): ClaimDeps {
	return {
		channelRepository: getChannelRepository(),
		userRepository: getUserRepository(),
		personaRepository: getPersonaRepository(),
		userCacheService: getUserCacheService(),
		storageService: storage,
		purgeQueue: new NoopPurgeQueue(),
		gatewayService: {
			dispatchPresence: async ({userId, event, data}: {userId: UserID; event: string; data: {id?: string}}) => {
				dispatched.push({userId, event, id: data.id});
			},
			dispatchGuild: async () => {},
			dispatchGuildMany: async () => {},
		} as unknown as IGatewayService,
		commands: {findUses: async () => [], recordUse: async () => true, deleteUse: async () => {}},
		invites: {listChannelInvites: async () => []},
		webhooks: {listByChannel: async () => []},
		guilds: getGuildRepository(),
		members: getGuildRepository(),
		readStates: getReadStateRepository(),
		readStateService: {
			ackMessage: async ({userId, channelId, messageId}) => {
				read.push(`${userId}/${channelId}/${messageId}`);
				return (await getReadStateRepository().upsertReadState(userId, channelId, messageId, 0)).readState;
			},
		},
		cdn: 'cdn',
		rowsNaming,
		reindex: async (channelId) => {
			reindexed.push(channelId);
		},
		log: (line) => lines.push(line),
	};
}

async function run(options: {dryRun?: boolean; claim?: PlanClaim; refused?: boolean} = {}) {
	await listsWritten();
	const ledger: Array<ClaimEntry> = [];
	const {refused} = await applyClaims({
		claims: [options.claim ?? CLAIM],
		deps: deps(),
		dryRun: options.dryRun ?? false,
		record: (entry) => ledger.push(entry),
		save: () => {},
	});
	if (!options.refused) expect(refused).toEqual([]);
	return {entry: ledger[0], refused};
}

async function addUser(userId: UserID, username: string, flags = 0n): Promise<void> {
	await getUserRepository().create({
		...EMPTY_USER_ROW,
		user_id: userId,
		username,
		discriminator: 1,
		global_name: username,
		bot: false,
		system: false,
		email_verified: true,
		authenticator_types: new Set(),
		flags,
		version: 1,
	});
}

function message(channelId: ChannelID, messageId: bigint, authorId: UserID, fields: Partial<MessageRow> = {}) {
	return getChannelRepository().messages.upsertMessage({
		channel_id: channelId,
		bucket: BucketUtils.makeBucket(messageId as MessageID),
		message_id: messageId as MessageID,
		author_id: authorId,
		type: MessageTypes.DEFAULT,
		webhook_id: null,
		webhook_name: null,
		webhook_avatar_hash: null,
		content: `message ${messageId}`,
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
		has_reaction: false,
		version: 1,
		persona_id: null,
		mention_personas: null,
		...fields,
	});
}

function reactionRow(channelId: ChannelID, messageId: bigint, userId: UserID, name: string, personaId = 0n) {
	const row: MessageReactionRow = {
		channel_id: channelId,
		bucket: BucketUtils.makeBucket(messageId as MessageID),
		message_id: messageId as MessageID,
		user_id: userId,
		emoji_id: 0n as MessageReactionRow['emoji_id'],
		emoji_name: name,
		emoji_animated: false,
		created_at: new Date(0),
		persona_id: personaId,
	};
	return row;
}

async function react(...args: Parameters<typeof reactionRow>): Promise<void> {
	const row = reactionRow(...args);
	await upsertOne(MessageReactions.upsertAll(row));
	const {channel_id, bucket, message_id} = row;
	await upsertOne(Messages.patchByPk({channel_id, bucket, message_id}, {has_reaction: Db.set(true)}));
}

async function reactionsOf(channelId: ChannelID, messageId: bigint): Promise<Array<string>> {
	const where = [
		MessageReactions.where.eq('channel_id'),
		MessageReactions.where.eq('bucket'),
		MessageReactions.where.eq('message_id'),
	];
	const {channel_id, bucket, message_id} = reactionRow(channelId, messageId, USER, '');
	const rows = await fetchMany<MessageReactionRow>(
		MessageReactions.select({where}).bind({channel_id, bucket, message_id}),
	);
	return rows.map((r) => `${r.emoji_name} ${r.user_id} ${r.persona_id}`).sort();
}

async function addDm(channelId: ChannelID, a: UserID, b: UserID): Promise<void> {
	const users = getUserRepository();
	const dm = await users.createDmChannelAndState(a, b, channelId);
	for (const userId of [a, b]) await users.openPrivateChannelForUser(userId, dm);
}

async function addThread(
	threadId: ChannelID,
	parentId: ChannelID,
	guildId: GuildID | null,
	ownerId: UserID,
	memberIds: Array<UserID>,
): Promise<void> {
	const channels = getChannelRepository();
	const parent = await channels.channelData.findUnique(parentId);
	const members = memberIds.map((userId) => ({userId, flags: ThreadMemberFlags.ALL_MESSAGES}));
	if (!guildId) addDmThreadParticipants(members, parent!);
	await channels.threads.create({
		channel: {
			...parent!.toRow(),
			channel_id: threadId,
			guild_id: guildId,
			type: ChannelTypes.PUBLIC_THREAD,
			name: 'a thread',
			parent_id: parentId,
			owner_id: ownerId,
			recipient_ids: null,
			last_message_id: null,
		},
		parentType: parent!.type,
		autoArchiveDuration: 1440,
		invitable: null,
		flags: 0,
		appliedTags: [],
		hasStarter: false,
		createdAt: new Date(0),
		members,
	});
}

async function addCommunity(): Promise<void> {
	await getChannelRepository().channelData.create({
		...(await getChannelRepository().channelData.findUnique(OLD_DM))!.toRow(),
		channel_id: CHANNEL,
		guild_id: COMMUNITY,
		type: ChannelTypes.GUILD_TEXT,
		name: 'general',
		recipient_ids: null,
		last_message_id: null,
	});
}

/** Who started a thread, and as which persona, as its channel and both persona tables say. */
async function startedBy(threadId: ChannelID): Promise<[unknown, unknown]> {
	const owner = (await getChannelRepository().channelData.findUnique(threadId))?.ownerId;
	const rows = store
		.rows()
		.filter(({table, row}) => /^thread_owner_personas/.test(table) && row.thread_id === threadId);
	expect(rows.map(({row}) => row.user_id)).toEqual([owner, owner]);
	expect(rows[0]!.row.persona_id).toBe(rows[1]!.row.persona_id);
	return [owner, rows[0]!.row.persona_id];
}

/** Who a thread has, as its members, each member's own list and its state say. */
async function membersOf(threadId: ChannelID): Promise<Array<UserID>> {
	const members = await getChannelRepository().threads.listMembers(threadId, {limit: 100});
	const listed = store
		.rows()
		.filter(({table, row}) => table === 'thread_members_by_user' && row.thread_id === threadId);
	expect(listed.map(({row}) => row.user_id).sort()).toEqual(members.map((m) => m.userId).sort());
	const state = await getChannelRepository().threads.getState(threadId);
	expect(state?.memberCount).toBe(members.length);
	expect([...state!.memberIdsPreview].sort()).toEqual(members.map((m) => m.userId).sort());
	return members.map((m) => m.userId).sort();
}

const nameOf = new Map<UserID | null, string>([
	[USER, 'user'],
	[FRIEND, 'friend'],
]);
const contents = async (channelId: ChannelID) =>
	(await getChannelRepository().messages.listMessages(channelId, undefined, 100))
		.map((m) => `${m.id} ${nameOf.get(m.authorId) ?? m.authorId}: ${m.content}`)
		.reverse();

/** The last message id in people's DM lists, which the repository writes without waiting. */
const listsWritten = () =>
	vi.waitFor(() => {
		const rows = store.rows();
		const last = new Map(
			rows.flatMap(({table, row}) => (table === 'channels' ? [[row.channel_id, row.last_message_id ?? null]] : [])),
		);
		for (const {table, row} of rows)
			if (table === 'private_channels')
				expect(row.channel_last_message_id ?? null).toBe(last.get(row.channel_id) ?? null);
	});

const image = () => text(store.rows().map(({table, row}) => [table, Object.entries(row).sort()]));

beforeEach(async () => {
	store = new CrashingExecutor();
	setCassandraQueryExecutorForTesting(store);
	storage = new MockStorageService();
	new LimitConfigService(getInstanceConfigRepository(), null as never).setAsGlobalInstance();
	[dispatched, read, reindexed, lines] = [[], [], [], []];
	await addUser(PLACEHOLDER, 'robin-old', UserFlags.IMPORTED);
	await addUser(USER, 'robin');
	await addUser(FRIEND, 'friend');
	const personas = getPersonaRepository();
	await personas.create({user_id: PLACEHOLDER, persona_id: OLD_FOX, name: 'Fox'} as Parameters<
		typeof personas.create
	>[0]);
	await personas.create({user_id: PLACEHOLDER, persona_id: OLD_SELF, name: 'Robin'} as Parameters<
		typeof personas.create
	>[0]);
	await personas.create({user_id: USER, persona_id: FOX, name: 'Fox'} as Parameters<typeof personas.create>[0]);
	await addDm(OLD_DM, PLACEHOLDER, FRIEND);
});

afterEach(() => {
	resetGlobalLimitConfigServiceForTesting();
});

const OLD = {fromThem: at(500, 1), fromMe: at(500, 2), pinned: at(501, 1)};

async function oldMessages(): Promise<void> {
	await message(OLD_DM, OLD.fromThem, PLACEHOLDER, {content: 'hello from Discord', persona_id: OLD_FOX});
	await message(OLD_DM, OLD.fromMe, FRIEND, {
		content: `hi <@${PLACEHOLDER}:${OLD_FOX}>`,
		mention_users: new Set([PLACEHOLDER]),
		type: MessageTypes.REPLY,
		message_reference: {channel_id: OLD_DM, message_id: OLD.fromThem as MessageID, guild_id: null, type: 0},
	});
	await message(OLD_DM, OLD.pinned, PLACEHOLDER, {content: 'keep this', pinned_timestamp: new Date(5)});
	await react(OLD_DM, OLD.fromMe, PLACEHOLDER, '👍');
	// An import's messages are older than their channel, whose history it starts at the oldest.
	await upsertOne(
		ChannelState.patchByPk(
			{channel_id: OLD_DM},
			{created_bucket: Db.set(BucketUtils.makeBucket(OLD.fromThem as MessageID)), updated_at: Db.set(new Date(0))},
		),
	);
}

describe('a DM with someone the user has no DM with', () => {
	it('stays, with its id, messages and pins, and the user takes the place of the placeholder', async () => {
		await oldMessages();
		await getReadStateRepository().upsertReadState(FRIEND, OLD_DM, OLD.pinned as MessageID, 0);
		const {entry} = await run();

		const dm = await getUserRepository().findExistingDmState(USER, FRIEND);
		expect(dm?.id).toBe(OLD_DM);
		expect([...dm!.recipientIds].sort()).toEqual([FRIEND, USER].sort());
		expect(await contents(OLD_DM)).toEqual([
			`${OLD.fromThem} user: hello from Discord`,
			`${OLD.fromMe} friend: hi <@${USER}:${FOX}>`,
			`${OLD.pinned} user: keep this`,
		]);
		const [first, second] = (await getChannelRepository().messages.listMessages(OLD_DM, undefined, 100)).reverse();
		expect(first!.personaId).toBe(FOX);
		expect([...second!.mentionedUserIds]).toEqual([USER]);
		expect(await reactionsOf(OLD_DM, OLD.fromMe)).toEqual([`👍 ${USER} 0`]);
		expect(entry).toMatchObject({done: true, left: [], dms: [{from: `${OLD_DM}`, to: `${OLD_DM}`, with: `${FRIEND}`}]});
	});

	it('is in both lists under its new people, read, and their apps are told', async () => {
		await oldMessages();
		await getReadStateRepository().upsertReadState(FRIEND, OLD_DM, OLD.pinned as MessageID, 0);
		await run();
		for (const userId of [USER, FRIEND]) {
			const listed = await getUserRepository().listPrivateChannels(userId);
			expect(listed.map((c) => [c.id, [...c.recipientIds].sort()])).toEqual([[OLD_DM, [FRIEND, USER].sort()]]);
		}
		expect(dispatched).toEqual([
			{userId: USER, event: 'CHANNEL_CREATE', id: `${OLD_DM}`},
			{userId: FRIEND, event: 'CHANNEL_DELETE', id: `${OLD_DM}`},
			{userId: FRIEND, event: 'CHANNEL_CREATE', id: `${OLD_DM}`},
		]);
		expect(read).toEqual([`${USER}/${OLD_DM}/${OLD.pinned}`, `${FRIEND}/${OLD_DM}/${OLD.pinned}`]);
	});

	it('stays unread for someone who had not read it', async () => {
		await oldMessages();
		await getReadStateRepository().upsertReadState(FRIEND, OLD_DM, OLD.fromMe as MessageID, 0);
		await run();
		expect(dispatched.map((d) => d.userId)).toEqual([USER, FRIEND, FRIEND]);
		expect(read).toEqual([`${USER}/${OLD_DM}/${OLD.pinned}`]);
	});

	it('stays closed for someone who had closed it', async () => {
		await oldMessages();
		await getUserRepository().closeDmForUser(FRIEND, OLD_DM);
		await run();
		expect(await getUserRepository().listPrivateChannels(FRIEND)).toEqual([]);
		expect(dispatched.map((d) => d.userId)).toEqual([USER]);
		expect(read).toEqual([`${USER}/${OLD_DM}/${OLD.pinned}`]);
	});
});

const NEW = {hello: at(1001, 1), answer: at(1002, 1), unread: at(1002, 2)};

async function bothDms(): Promise<void> {
	await oldMessages();
	await addDm(NEW_DM, USER, FRIEND);
	await message(NEW_DM, NEW.hello, USER, {content: 'I am here now'});
	await message(NEW_DM, NEW.answer, FRIEND, {content: `as in ${ORIGIN}/channels/@me/${OLD_DM}/${OLD.pinned}`});
	for (const userId of [USER, FRIEND])
		await getReadStateRepository().upsertReadState(userId, NEW_DM, NEW.answer as MessageID, 0);
}

const MERGED = [
	`${OLD.fromThem} user: hello from Discord`,
	`${OLD.fromMe} friend: hi <@${USER}:${FOX}>`,
	`${OLD.pinned} user: keep this`,
	`${NEW.hello} user: I am here now`,
	`${NEW.answer} friend: as in ${ORIGIN}/channels/@me/${NEW_DM}/${OLD.pinned}`,
];

describe('a DM with someone the user has a DM with', () => {
	it('moves into it: one DM with the old and the new messages, and the old one is gone', async () => {
		await bothDms();
		const {entry} = await run();
		// Read from the oldest message on, as a client that scrolls up does.
		expect(await contents(NEW_DM)).toEqual(MERGED);
		expect(await getChannelRepository().channelData.findUnique(OLD_DM)).toBeNull();
		expect((await getUserRepository().findExistingDmState(USER, FRIEND))?.id).toBe(NEW_DM);
		for (const userId of [USER, FRIEND])
			expect((await getUserRepository().listPrivateChannels(userId)).map((c) => c.id)).toEqual([NEW_DM]);
		const reply = await getChannelRepository().messages.getMessage(NEW_DM, OLD.fromMe as MessageID);
		expect(reply?.reference?.channelId).toBe(NEW_DM);
		expect(await reactionsOf(NEW_DM, OLD.fromMe)).toEqual([`👍 ${USER} 0`]);
		expect(entry).toMatchObject({done: true, dms: [{from: `${OLD_DM}`, to: `${NEW_DM}`, with: `${FRIEND}`}]});
	});

	it('leaves nothing anywhere that names the placeholder, its personas or the old DM', async () => {
		await bothDms();
		await run();
		const ids = [PLACEHOLDER, OLD_FOX, OLD_SELF, OLD_DM].map(String);
		expect((await rowsNaming(ids)).map(({table}) => table)).toEqual([]);
	});

	it('tells the other person only that the old one is gone, and queues the search index', async () => {
		await bothDms();
		await run();
		expect(dispatched).toEqual([{userId: FRIEND, event: 'CHANNEL_DELETE', id: `${OLD_DM}`}]);
		expect(reindexed).toEqual([NEW_DM]);
	});

	it('is unread only for who had something in it to read', async () => {
		await bothDms();
		// The old DM has the newest message: one the friend wrote to the placeholder.
		await message(OLD_DM, at(1003, 1), FRIEND, {content: 'are you there?'});
		await message(NEW_DM, NEW.unread, USER, {content: 'not read yet'});
		await getReadStateRepository().upsertReadState(USER, NEW_DM, NEW.unread as MessageID, 0);
		await run();
		expect(read).toEqual([`${USER}/${NEW_DM}/${at(1003, 1)}`]);
	});

	it('is opened for both when it was closed', async () => {
		await bothDms();
		for (const userId of [USER, FRIEND]) await getUserRepository().closeDmForUser(userId, NEW_DM);
		await run();
		expect(dispatched).toEqual([
			{userId: USER, event: 'CHANNEL_CREATE', id: `${NEW_DM}`},
			{userId: FRIEND, event: 'CHANNEL_CREATE', id: `${NEW_DM}`},
			{userId: FRIEND, event: 'CHANNEL_DELETE', id: `${OLD_DM}`},
		]);
	});

	it('is pinned where the old one was', async () => {
		await bothDms();
		await upsertOne(PinnedDms.upsertAll({user_id: FRIEND, channel_id: OLD_DM, sort_order: 4}));
		await run();
		expect(await getUserRepository().getPinnedDmsWithDetails(FRIEND)).toMatchObject([
			{channel_id: NEW_DM, sort_order: 4},
		]);
	});

	it('takes the old one’s threads and people’s bookmarks along', async () => {
		await bothDms();
		const thread = at(502, 1) as ChannelID;
		await addThread(thread, OLD_DM, null, PLACEHOLDER, []);
		await message(thread, at(503, 1), PLACEHOLDER, {content: 'in the thread'});
		await upsertOne(
			SavedMessages.upsertAll({
				user_id: FRIEND,
				channel_id: OLD_DM,
				message_id: OLD.pinned as MessageID,
				saved_at: new Date(1),
				item_id: null,
			}),
		);
		await upsertOne(
			SavedMessageSnapshots.upsertAll({
				user_id: FRIEND,
				item_id: 7n,
				snapshot: JSON.stringify({message: {channel_id: `${OLD_DM}`, author: {id: `${PLACEHOLDER}`}}}),
				snapshot_at: new Date(1),
			} as Parameters<typeof SavedMessageSnapshots.upsertAll>[0]),
		);
		await run();
		expect((await getChannelRepository().threads.getState(thread))?.parentId).toBe(NEW_DM);
		expect((await getChannelRepository().channelData.findUnique(thread))?.ownerId).toBe(USER);
		expect(await membersOf(thread)).toEqual([FRIEND, USER].sort());
		expect(await contents(thread)).toEqual([`${at(503, 1)} user: in the thread`]);
		const saved = store.rows().filter(({table}) => table.startsWith('saved_message'));
		expect(saved.map(({row}) => row.channel_id ?? row.snapshot)).toEqual([
			NEW_DM,
			JSON.stringify({message: {channel_id: `${NEW_DM}`, author: {id: `${USER}`}}}),
		]);
		expect(await rowsNaming([PLACEHOLDER, OLD_DM].map(String))).toEqual([]);
	});

	// tyne-chat/tyne#1358: a date moved as text made the messages service refuse every page of history that held it.
	it('keeps the dates and mentions of forwards and previews as what they are', async () => {
		await bothDms();
		const [sent, edited, forwarded] = [new Date(1_700_000_000_123), new Date(1_700_000_100_000), at(502, 9)];
		const embed = {type: 'rich', timestamp: sent, url: `https://media.example/attachments/${OLD_DM}/9/cat.png`};
		const snapshot = {
			content: `from <@${PLACEHOLDER}>`,
			timestamp: sent,
			edited_timestamp: edited,
			mention_users: new Set([PLACEHOLDER, FRIEND]),
			mention_roles: new Set([4n]),
			mention_channels: new Set([5n]),
			attachments: null,
			embeds: [embed],
			sticker_items: null,
			type: 0,
			flags: 0,
		};
		await message(OLD_DM, forwarded, FRIEND, {
			embeds: [embed],
			message_snapshots: [snapshot],
		} as unknown as Partial<MessageRow>);
		await run();
		const row = store.rows().find(({table, row}) => table === Messages.name && row.message_id === forwarded)?.row;
		const moved = {...embed, url: `https://media.example/attachments/${NEW_DM}/9/cat.png`};
		expect(row?.channel_id).toBe(NEW_DM);
		expect(row?.embeds).toEqual([moved]);
		expect(row?.message_snapshots).toEqual([
			{...snapshot, content: `from <@${USER}>`, mention_users: new Set([USER, FRIEND]), embeds: [moved]},
		]);
	});

	it('starts the DM’s history at its oldest message', async () => {
		await bothDms();
		await run();
		const state = store.rows().find(({table, row}) => table === ChannelState.name && row.channel_id === NEW_DM);
		expect(state?.row.created_bucket).toBeLessThanOrEqual(BucketUtils.makeBucket(OLD.fromThem as MessageID));
	});
});

// A message the operators send to every account reaches placeholders too: a DM with the system account, whose id is 0.
describe('a DM with the system account', () => {
	const [SYSTEM_DM, NEW_SYSTEM_DM] = [at(900, 7) as ChannelID, at(1100, 7) as ChannelID];
	const [NOTICE, LATER] = [at(900, 8), at(1100, 8)];

	beforeEach(async () => {
		await addDm(SYSTEM_DM, SYSTEM_USER_ID, PLACEHOLDER);
		await message(SYSTEM_DM, NOTICE, SYSTEM_USER_ID, {content: 'to everyone'});
	});

	it('becomes the user’s, read, when they have none', async () => {
		const {entry} = await run();
		expect(entry).toMatchObject({done: true, left: []});
		expect(entry!.dms).toContainEqual({from: `${SYSTEM_DM}`, to: `${SYSTEM_DM}`, with: '0'});
		expect((await getUserRepository().findExistingDmState(USER, SYSTEM_USER_ID))?.id).toBe(SYSTEM_DM);
		expect(await contents(SYSTEM_DM)).toEqual([`${NOTICE} 0: to everyone`]);
		expect(read).toContain(`${USER}/${SYSTEM_DM}/${NOTICE}`);
	});

	it('is merged into the one they have', async () => {
		await addDm(NEW_SYSTEM_DM, SYSTEM_USER_ID, USER);
		await message(NEW_SYSTEM_DM, LATER, SYSTEM_USER_ID, {content: 'to everyone again'});
		const {entry} = await run();
		expect(entry).toMatchObject({done: true, left: []});
		expect(entry!.dms).toContainEqual({from: `${SYSTEM_DM}`, to: `${NEW_SYSTEM_DM}`, with: '0'});
		expect(await contents(NEW_SYSTEM_DM)).toEqual([`${NOTICE} 0: to everyone`, `${LATER} 0: to everyone again`]);
		expect(await getChannelRepository().channelData.findUnique(SYSTEM_DM)).toBeNull();
	});
});

describe('what it did in communities', () => {
	const post = at(600, 1);

	it('gives the user its messages and reactions, one they had made too once', async () => {
		await addCommunity();
		await message(CHANNEL, post, PLACEHOLDER, {persona_id: OLD_SELF});
		await message(CHANNEL, at(600, 2), FRIEND, {
			content: `see <@!${PLACEHOLDER}>, not <@${PLACEHOLDER}1>`,
			mention_users: new Set([PLACEHOLDER, USER]),
		});
		await react(CHANNEL, post, PLACEHOLDER, '👍');
		await react(CHANNEL, post, USER, '👍');
		await react(CHANNEL, post, PLACEHOLDER, '🦊', OLD_FOX);
		await run();
		const [first, second] = (await getChannelRepository().messages.listMessages(CHANNEL, undefined, 100)).reverse();
		expect([first!.authorId, first!.personaId]).toEqual([USER, null]);
		expect(second!.content).toBe(`see <@${USER}>, not <@${PLACEHOLDER}1>`);
		expect([...second!.mentionedUserIds]).toEqual([USER]);
		expect(await reactionsOf(CHANNEL, post)).toEqual([`👍 ${USER} 0`, `🦊 ${USER} ${FOX}`]);
		const written = await getChannelRepository().messages.listMessagesByAuthor(USER);
		expect(written).toEqual([{channelId: CHANNEL, messageId: post}]);
	});

	it('gives what the account itself did to the persona the account is decided as', async () => {
		await addCommunity();
		await message(CHANNEL, post, PLACEHOLDER);
		await react(CHANNEL, post, PLACEHOLDER, '👍');
		await run({claim: {...CLAIM, persona_id: FOX.toString()}});
		const [first] = await getChannelRepository().messages.listMessages(CHANNEL, undefined, 100);
		expect([first!.authorId, first!.personaId]).toEqual([USER, FOX]);
		expect(await reactionsOf(CHANNEL, post)).toEqual([`👍 ${USER} ${FOX}`]);
	});

	it.each([true, false])('gives the user its threads, and its place in them when they are in (%s)', async (inside) => {
		await addCommunity();
		const thread = at(601, 1) as ChannelID;
		await addThread(thread, CHANNEL, COMMUNITY, PLACEHOLDER, [PLACEHOLDER, FRIEND]);
		await storeThreadOwnerPersona(thread, PLACEHOLDER, OLD_FOX);
		if (inside)
			await upsertOne(GuildMembers.patchByPk({guild_id: COMMUNITY, user_id: USER}, {joined_at: Db.set(new Date(1))}));
		const {entry} = await run();
		expect(await membersOf(thread)).toEqual(inside ? [FRIEND, USER].sort() : [FRIEND]);
		expect(await startedBy(thread)).toEqual([USER, FOX]);
		expect(entry?.done).toBe(true);
	});
});

describe('the placeholder', () => {
	it('is deleted with its personas, its pictures and its name', async () => {
		const users = getUserRepository();
		const old = (await users.findUnique(PLACEHOLDER))!;
		await users.patchUpsert(PLACEHOLDER, {avatar_hash: 'a_0123', banner_hash: '4567'}, old.toRow());
		const {entry} = await run();
		expect(await users.findUnique(PLACEHOLDER)).toBeNull();
		expect(await users.findByUsernameDiscriminator('robin-old', 1)).toBeNull();
		expect((await users.findByUsernameDiscriminator('robin', 1))?.id).toBe(USER);
		expect(storage.getDeletedObjects().map(({key}) => key)).toEqual([
			`avatars/${PLACEHOLDER}/a_0123`,
			`avatars/${PLACEHOLDER}/0123`,
			`banners/${PLACEHOLDER}/4567`,
		]);
		expect(entry?.removed_personas.sort()).toEqual([OLD_FOX, OLD_SELF].map(String).sort());
	});

	it('is kept while something the claim did not see still names it, and goes with the next run', async () => {
		await addCommunity();
		await message(CHANNEL, at(600, 1), PLACEHOLDER);
		// A block of its persona, made while the claim ran.
		const given = getChannelRepository().messages.upsertMessage.bind(getChannelRepository().messages);
		const block = {
			user_id: FRIEND,
			target_user_id: PLACEHOLDER,
			target_persona_id: OLD_FOX,
			created_at: new Date(1),
		} as Parameters<typeof PersonaBlocks.upsertAll>[0];
		const spy = vi.spyOn(getChannelRepository().messages, 'upsertMessage').mockImplementation(async (...args) => {
			await upsertOne(PersonaBlocks.upsertAll(block));
			return given(...args);
		});
		const {entry} = await run();
		spy.mockRestore();
		expect(entry).toMatchObject({done: false, left: ['1 rows of persona_blocks']});
		expect(await getUserRepository().findUnique(PLACEHOLDER)).not.toBeNull();
		(store as unknown as {tables: Map<string, unknown>}).tables.delete(PersonaBlocks.name);
		expect((await run()).entry?.done).toBe(true);
		expect(await getUserRepository().findUnique(PLACEHOLDER)).toBeNull();
	});
});

describe('a claim that could not be finished', () => {
	it.each<[string, () => Promise<unknown>, PlanClaim, RegExp]>([
		[
			'a persona in use that has no decision',
			() => message(OLD_DM, OLD.fromThem, PLACEHOLDER, {persona_id: OLD_FOX}),
			{...CLAIM, personas: {}},
			/persona \d+ is in use and has no decision/,
		],
		[
			'a persona the user does not have yet',
			() => message(OLD_DM, OLD.fromThem, PLACEHOLDER, {persona_id: OLD_FOX}),
			{...CLAIM, personas: {[`${OLD_FOX}`]: '99'}},
			/persona 99, which something of its would get, is not on Tyne/,
		],
		['a DM between the two', () => addDm(at(901, 1) as ChannelID, PLACEHOLDER, USER), CLAIM, /a DM with the user/],
		[
			'a poll in a DM that would move',
			async () => {
				await bothDms();
				await message(OLD_DM, at(502, 9), FRIEND, {poll: {answers: []} as unknown as MessageRow['poll']});
			},
			CLAIM,
			/has a poll/,
		],
		[
			'a row of a kind it does not know',
			() =>
				upsertOne(
					PersonaBlocks.upsertAll({
						user_id: FRIEND,
						target_user_id: PLACEHOLDER,
						target_persona_id: OLD_FOX,
						created_at: new Date(1),
					} as Parameters<typeof PersonaBlocks.upsertAll>[0]),
				),
			CLAIM,
			/1 rows of persona_blocks name it/,
		],
		['a user who is a placeholder', async () => {}, {...CLAIM, user_id: `${PLACEHOLDER}`}, /a placeholder themself/],
		['someone who is no placeholder', async () => {}, {...CLAIM, placeholder_id: `${FRIEND}`}, /not a placeholder/],
	])('is refused before anything is written: %s', async (_, prepare, claim, reason) => {
		await prepare();
		await listsWritten();
		const before = image();
		const {entry, refused} = await run({claim, refused: true});
		expect(refused[0]?.reasons.join('; ')).toMatch(reason);
		expect(entry).toBeUndefined();
		expect(image()).toBe(before);
		expect(dispatched).toEqual([]);
	});
});

describe('a run', () => {
	it('that is dry counts the same and writes nothing', async () => {
		await bothDms();
		await listsWritten();
		const before = image();
		store.writes = 0;
		const {entry} = await run({dryRun: true});
		expect(store.writes).toBe(0);
		expect(image()).toBe(before);
		expect([dispatched, read, reindexed, storage.getDeletedObjects()]).toEqual([[], [], [], []]);
		expect(entry).toMatchObject({done: false, dms: [{from: `${OLD_DM}`, to: `${NEW_DM}`}]});
		expect(lines.join('\n')).toContain('would merge its DM');
	});

	it.each([
		['with a DM of the user’s own', NEW_DM, bothDms, MERGED],
		['without one', OLD_DM, oldMessages, MERGED.slice(0, 3)],
	])('that was interrupted, wherever it was, is finished by the next one: %s', async (_, dm, prepare, expected) => {
		await prepare();
		await react(OLD_DM, OLD.fromMe, USER, '👍');
		const thread = at(502, 1) as ChannelID;
		const inThread = at(503, 1);
		await addThread(thread, OLD_DM, null, PLACEHOLDER, []);
		await message(thread, inThread, PLACEHOLDER, {content: 'in the thread'});
		await storeThreadOwnerPersona(thread, PLACEHOLDER, OLD_FOX);
		await listsWritten();
		const {tables} = store as unknown as {tables: Map<string, Map<string, Row>>};
		const start = structuredClone(tables);
		store.writes = 0;
		await run();
		const total = store.writes;
		expect(total).toBeGreaterThan(20);
		for (let crash = 1; crash <= total; crash++) {
			const when = `interrupted at write ${crash}`;
			tables.clear();
			for (const [name, rows] of structuredClone(start)) tables.set(name, rows);
			[store.writes, store.crashAt] = [0, crash];
			reindexed = [];
			await run().catch(() => {});
			store.crashAt = null;
			await run();
			expect(await contents(dm), when).toEqual(expected);
			expect(await contents(thread), when).toEqual([`${inThread} user: in the thread`]);
			expect(await membersOf(thread), when).toEqual([FRIEND, USER].sort());
			expect(await startedBy(thread), when).toEqual([USER, FOX]);
			expect(
				(await getChannelRepository().threads.listParentThreads(dm)).map((t) => t.threadId),
				when,
			).toEqual([thread]);
			expect(await reactionsOf(dm, OLD.fromMe), when).toEqual([`👍 ${USER} 0`]);
			expect((await getUserRepository().findExistingDmState(USER, FRIEND))?.id, when).toBe(dm);
			for (const userId of [USER, FRIEND])
				expect(
					(await getUserRepository().listPrivateChannels(userId)).map((c) => c.id),
					when,
				).toEqual([dm]);
			expect((await getReadStateRepository().getReadState(USER, dm))?.lastMessageId, when).toBe(
				BigInt(expected.at(-1)!.split(' ')[0]!),
			);
			expect(reindexed.includes(dm), when).toBe(dm === NEW_DM);
			const gone = [PLACEHOLDER, OLD_FOX, OLD_SELF, ...(dm === NEW_DM ? [OLD_DM] : [])].map(String);
			expect(await rowsNaming(gone), when).toEqual([]);
		}
	});
});
