// SPDX-License-Identifier: AGPL-3.0-or-later
// @vitest-environment happy-dom

// The lists of messages with requests of their own (tyne-chat/tyne#1412): a channel's pins, my mentions and the first
// messages of a forum's posts. Once everything has arrived, a list must show what the server has, whatever landed first.
// The events go through the real handlers, the requests through the real commands; a test answers each request itself.

import {
	type Call,
	CHANNEL,
	ChannelPins,
	ChannelPinsCommands,
	FORUM,
	FOX,
	ForumPosts,
	forkForgetDeletedMessages,
	handleChannelPinsUpdate,
	handleMessageCreate,
	handleMessageDelete,
	handleMessageDeleteBulk,
	handleMessageUpdate,
	handleRecentMentionDelete,
	ME,
	MentionFeed,
	MessageReferences,
	net,
	newSession,
	nextCall,
	RecentMentionCommands,
	settle,
	wireMessage,
} from '@app/features/messaging/state/__fixtures__/AnsweredListsTestBootstrap';

import {MAX_MESSAGES_PER_CHANNEL} from '@fluxer/constants/src/LimitConstants';
import type {Message as WireMessage} from '@fluxer/schema/src/domains/message/MessageResponseSchemas';
import {fromTimestamp, extractTimestamp as sentAt} from '@fluxer/snowflake/src/SnowflakeUtils';
import {beforeEach, describe, expect, it, vi} from 'vitest';

const T0 = Date.parse('2026-12-27T20:00:00.000Z');
/** Ids in the order the messages were sent: `a` first. */
const idOf = (name: string) => fromTimestamp(T0 + 60_000 * (name.charCodeAt(0) - 97));
const nameOf = (id: string) => String.fromCharCode(97 + (sentAt(id) - T0) / 60_000);
const context = {} as never;

function wire(name: string, version: number | null, extra: Record<string, unknown> = {}): WireMessage {
	return wireMessage(idOf(name), {content: `copy ${version ?? 0}`, ...(version === null ? {} : {version}), ...extra});
}

const create = (message: WireMessage) => handleMessageCreate(message, context);
const update = (message: WireMessage) => handleMessageUpdate(message, context);
const remove = (name: string) => handleMessageDelete({id: idOf(name), channel_id: CHANNEL}, context);
const removeMany = (...names: Array<string>) =>
	handleMessageDeleteBulk({channel_id: CHANNEL, ids: names.map(idOf)}, context);

/** The versions of a server that sends them, and of one that does not (Fluxer's, or an older Tyne). */
const SERVERS: ReadonlyArray<[string, (version: number) => number | null]> = [
	['with versions', (version) => version],
	['without versions', () => null],
];

interface Asked {
	call: Call;
	done: Promise<unknown>;
}

beforeEach(() => {
	newSession();
	MessageReferences.reset();
	forkForgetDeletedMessages();
	MentionFeed.updateFilters({includeEveryone: true, includeRoles: true, includeGuilds: true});
	net.calls.length = 0;
	net.blocked = '';
});

describe.each(SERVERS)('pins, %s', (_name, v) => {
	const pin = (name: string, version: number, extra: Record<string, unknown> = {}) =>
		wire(name, v(version), {content: `copy ${version}`, pinned: true, ...extra});
	const page = (messages: Array<WireMessage>, hasMore = false) => ({
		items: messages.map((message) => ({message, pinned_at: new Date(sentAt(message.id)).toISOString()})),
		has_more: hasMore,
	});
	const shown = () => ChannelPins.getPins(CHANNEL).map(({message}) => `${nameOf(message.id)}: ${message.content}`);
	const announceChange = () => handleChannelPinsUpdate({channel_id: CHANNEL, last_pin_timestamp: null}, context);

	async function ask(kind: 'fetch' | 'loadMore' = 'fetch'): Promise<Asked> {
		const done = ChannelPinsCommands[kind](CHANNEL);
		return {done, call: await nextCall('get')};
	}

	async function land({call, done}: Asked, ...answer: Parameters<typeof page>): Promise<void> {
		call.answer(page(...answer));
		await done;
	}

	it('keep an edit made while they loaded', async () => {
		const asked = await ask();
		update(pin('b', 2));
		await land(asked, [pin('b', 1), pin('a', 1)]);
		expect(shown()).toEqual(['b: copy 2', 'a: copy 1']);
	});

	it('do not bring back a message that was deleted while they loaded', async () => {
		const asked = await ask();
		remove('b');
		await land(asked, [pin('b', 1), pin('a', 1)]);
		expect(shown()).toEqual(['a: copy 1']);
	});

	it('keep the later answer when the earlier one comes last', async () => {
		const old = await ask();
		announceChange();
		const anew = await ask();
		await land(anew, [pin('a', 1)]);
		await land(old, [pin('b', 1), pin('a', 1)]);
		expect(shown()).toEqual(['a: copy 1']);
	});

	it('wait for the later answer when the earlier one comes first', async () => {
		const old = await ask();
		announceChange();
		const anew = await ask();
		await land(old, [pin('b', 1), pin('a', 1)]);
		expect([shown(), ChannelPins.isFetched(CHANNEL), ChannelPins.getIsLoading(CHANNEL)]).toEqual([[], false, true]);
		await land(anew, [pin('a', 1)]);
		expect(shown()).toEqual(['a: copy 1']);
	});

	it('wait for the later answer when the earlier request fails', async () => {
		const old = await ask();
		announceChange();
		const anew = await ask();
		old.call.fail();
		await old.done;
		expect([ChannelPins.isFetched(CHANNEL), ChannelPins.getIsLoading(CHANNEL)]).toEqual([false, true]);
		await land(anew, [pin('a', 1)], true);
		expect([shown(), ChannelPins.getHasMore(CHANNEL)]).toEqual([['a: copy 1'], true]);
	});

	it('do not take a further page for the whole list once they were emptied', async () => {
		await land(await ask(), [pin('c', 1), pin('b', 1)], true);
		const more = await ask('loadMore');
		announceChange();
		await land(more, [pin('a', 1)]);
		expect([shown(), ChannelPins.isFetched(CHANNEL)]).toEqual([[], false]);
	});

	it('do not take an answer from before a new session', async () => {
		const old = await ask();
		newSession();
		const anew = await ask();
		await land(anew, [pin('a', 3)]);
		await land(old, [pin('b', 1), pin('a', 1)]);
		expect(shown()).toEqual(['a: copy 3']);
	});

	it('keep what changed while a further page loaded', async () => {
		await land(await ask(), [pin('d', 1), pin('c', 1)], true);
		const more = await ask('loadMore');
		update(pin('d', 2));
		remove('c');
		update(pin('b', 2));
		await land(more, [pin('b', 1), pin('a', 1)]);
		expect(shown()).toEqual(['d: copy 2', 'b: copy 2', 'a: copy 1']);
	});

	it('do not put an edited pin on top that is further down than they were loaded', async () => {
		await land(await ask(), [pin('d', 1), pin('c', 1)], true);
		update(pin('a', 2));
		expect(shown()).toEqual(['d: copy 1', 'c: copy 1']);
		await land(await ask('loadMore'), [pin('b', 1), pin('a', 2)]);
		expect(shown()).toEqual(['d: copy 1', 'c: copy 1', 'b: copy 1', 'a: copy 2']);
	});

	it('do not get a deleted message back from a change that is announced late', async () => {
		await land(await ask(), [pin('b', 1), pin('a', 1)]);
		remove('b');
		update(pin('b', 2));
		expect(shown()).toEqual(['a: copy 1']);
	});

	it.runIf(v(1) !== null)('keep a pin when a change from before it is announced late', async () => {
		await land(await ask(), [pin('b', 3), pin('a', 1)], true);
		update(pin('b', 2, {pinned: false}));
		update(pin('b', 3));
		expect(shown()).toEqual(['b: copy 3', 'a: copy 1']);
	});

	it('lose the messages of a bulk deletion', async () => {
		await land(await ask(), [pin('b', 1), pin('a', 1)]);
		removeMany('b');
		expect(shown()).toEqual(['a: copy 1']);
	});

	it("show the account once a message is no longer a persona's", async () => {
		await land(await ask(), [pin('a', 1, {subprofile: FOX})]);
		update(pin('a', 2));
		expect(ChannelPins.getPins(CHANNEL)[0]?.message.subprofile ?? null).toBe(null);
	});
});

describe.each(SERVERS)('mentions, %s', (_name, v) => {
	const mention = (name: string, version: number, extra: Record<string, unknown> = {}) =>
		wire(name, v(version), {content: `copy ${version}`, mentions: [{id: ME, username: 'me'}], ...extra});
	const shown = () => MentionFeed.getAccessibleMentions().map((message) => `${nameOf(message.id)}: ${message.content}`);
	/** A page that is full, so that the server has more: its newest are the given ones, its oldest is older than `a`. */
	const full = (...messages: Array<WireMessage>) => [
		...messages,
		...Array.from({length: MAX_MESSAGES_PER_CHANNEL - messages.length}, (_, index) => ({
			...mention('a', 1),
			id: fromTimestamp(T0 - 60_000 * (index + 1)),
		})),
	];

	async function ask(kind: 'fetch' | 'loadMore' = 'fetch'): Promise<Asked> {
		const done = RecentMentionCommands[kind]();
		return {done, call: await nextCall('get')};
	}

	async function land({call, done}: Asked, answer: Array<WireMessage>): Promise<void> {
		call.answer(answer);
		await done;
	}

	it('keep one that came while they loaded', async () => {
		const asked = await ask();
		create(mention('b', 1));
		await land(asked, [mention('a', 1)]);
		expect(shown()).toEqual(['b: copy 1', 'a: copy 1']);
	});

	it('keep one that came before they were asked for, and that the server had not filed yet', async () => {
		create(mention('b', 1));
		await land(await ask(), [mention('a', 1)]);
		expect(shown()).toEqual(['b: copy 1', 'a: copy 1']);
	});

	it('are in the order they were sent, once each', async () => {
		create(mention('b', 1));
		const asked = await ask();
		create(mention('d', 1));
		await land(asked, [mention('c', 1), mention('b', 1), mention('a', 1)]);
		expect(shown()).toEqual(['d: copy 1', 'c: copy 1', 'b: copy 1', 'a: copy 1']);
	});

	it('leave one to a further page that is older than a full page', async () => {
		create(mention('a', 1));
		const newer = Array.from({length: MAX_MESSAGES_PER_CHANNEL}, (_, index) => ({
			...mention('b', 1),
			id: fromTimestamp(T0 + 60_000 * (MAX_MESSAGES_PER_CHANNEL - index)),
		}));
		await land(await ask(), newer);
		expect([MentionFeed.recentMentions.length, MentionFeed.hasMore]).toEqual([MAX_MESSAGES_PER_CHANNEL, true]);
		await land(await ask('loadMore'), [mention('a', 1)]);
		expect(MentionFeed.recentMentions.at(-1)?.id).toBe(idOf('a'));
		expect(MentionFeed.recentMentions.length).toBe(MAX_MESSAGES_PER_CHANNEL + 1);
	});

	it('still know that there are more when one of a full page is gone', async () => {
		const asked = await ask();
		remove('b');
		await land(asked, full(mention('b', 1), mention('a', 1)));
		expect([shown()[0], MentionFeed.hasMore]).toEqual(['a: copy 1', true]);
	});

	it('leave out what the filters do not want', async () => {
		create(mention('b', 1, {mention_everyone: true}));
		create(mention('c', 1));
		RecentMentionCommands.updateFilters({includeEveryone: false});
		await land(await ask(), [mention('a', 1)]);
		expect(shown()).toEqual(['c: copy 1', 'a: copy 1']);
	});

	it('leave out who was blocked since', async () => {
		create(mention('b', 1, {author: {id: '1546500000000000009', username: 'x', discriminator: '1', flags: 0}}));
		net.blocked = '1546500000000000009';
		await land(await ask(), [mention('a', 1)]);
		expect(shown()).toEqual(['a: copy 1']);
	});

	it('do not bring back what was removed while they loaded', async () => {
		await land(await ask(), [mention('c', 1), mention('b', 1), mention('a', 1)]);
		RecentMentionCommands.updateFilters({includeRoles: false});
		const asked = await ask();
		handleRecentMentionDelete({message_id: idOf('a')}, context);
		remove('b');
		create(mention('d', 1));
		handleRecentMentionDelete({message_id: idOf('d')}, context);
		await land(asked, [mention('d', 1), mention('c', 1), mention('b', 1), mention('a', 1)]);
		expect(shown()).toEqual(['c: copy 1']);
	});

	it('do not bring back what was deleted before they had it', async () => {
		const asked = await ask();
		remove('b');
		await land(asked, [mention('b', 1), mention('a', 1)]);
		expect(shown()).toEqual(['a: copy 1']);
	});

	it('keep an edit made while they loaded', async () => {
		const asked = await ask();
		update(mention('a', 2));
		await land(asked, [mention('a', 1)]);
		expect(shown()).toEqual(['a: copy 2']);
	});

	it.runIf(v(1) !== null)('keep a copy that is newer than the news that it was sent', async () => {
		await land(await ask(), [mention('b', 2), mention('a', 1)]);
		create(mention('b', 1));
		expect(shown()).toEqual(['b: copy 2', 'a: copy 1']);
	});

	it('let one go that the server no longer has', async () => {
		await land(await ask(), [mention('b', 1), mention('a', 1)]);
		RecentMentionCommands.updateFilters({includeRoles: false});
		await land(await ask(), [mention('a', 1)]);
		expect(shown()).toEqual(['a: copy 1']);
	});

	it('keep what changed while a further page loaded', async () => {
		await land(await ask(), full(mention('d', 1), mention('c', 1)));
		const more = await ask('loadMore');
		const [older, oldest] = [-100, -101].map((index) => ({
			...mention('a', 1),
			id: fromTimestamp(T0 + 60_000 * index),
		}));
		create(mention('e', 1));
		update({...older!, ...(v(2) === null ? {} : {version: 2}), content: 'copy 2'});
		handleMessageDelete({id: oldest!.id, channel_id: CHANNEL}, context);
		await land(more, [older!, oldest!]);
		expect(shown().slice(0, 3)).toEqual(['e: copy 1', 'd: copy 1', 'c: copy 1']);
		expect(MentionFeed.recentMentions.at(-1)?.content).toBe('copy 2');
		expect(MentionFeed.recentMentions.length).toBe(MAX_MESSAGES_PER_CHANNEL + 2);
	});

	it('are asked for once more when a new session begins meanwhile', async () => {
		const old = await ask();
		newSession();
		old.call.answer([mention('b', 1), mention('a', 1)]);
		const anew = await nextCall('get');
		anew.answer([mention('a', 1)]);
		await old.done;
		expect([shown(), MentionFeed.fetched]).toEqual([['a: copy 1'], true]);
		expect(net.calls).toHaveLength(0);
	});

	it('are not asked for twice when somebody has asked for them again', async () => {
		const old = await ask();
		newSession();
		const anew = await ask();
		await land(old, [mention('b', 1), mention('a', 1)]);
		await land(anew, [mention('a', 1)]);
		expect(shown()).toEqual(['a: copy 1']);
		expect(net.calls).toHaveLength(0);
	});

	it('are not asked for again by a request that another one had overtaken', async () => {
		const first = await ask();
		await land(await ask(), [mention('a', 1)]);
		newSession();
		first.call.answer([mention('a', 1)]);
		await settle();
		expect([shown(), net.calls.length]).toEqual([[], 0]);
	});

	it('are not asked for again after a failure', async () => {
		const asked = await ask();
		asked.call.fail();
		await expect(asked.done).rejects.toThrow('offline');
		expect(net.calls).toHaveLength(0);
	});

	it('lose the messages of a bulk deletion', async () => {
		await land(await ask(), [mention('b', 1), mention('a', 1)]);
		removeMany('b');
		expect(shown()).toEqual(['a: copy 1']);
	});

	it("show the account once a message is no longer a persona's", async () => {
		await land(await ask(), [mention('a', 1, {subprofile: FOX})]);
		update(mention('a', 2));
		expect(MentionFeed.recentMentions[0]?.subprofile ?? null).toBe(null);
	});
});

describe.each(SERVERS)('the first messages of posts, %s', (_name, v) => {
	/** The first message of a post has the post's id. */
	const first = (version: number, extra: Record<string, unknown> = {}) =>
		wire('b', v(version), {channel_id: idOf('b'), content: `copy ${version}`, ...extra});
	const shown = () => ForumPosts.getFirstMessage(idOf('b'))?.content ?? ForumPosts.getFirstMessage(idOf('b'));
	const removeIt = () => handleMessageDelete({id: idOf('b'), channel_id: idOf('b')}, context);

	/** Asks for the card, and gives the request, which goes out a moment later. */
	const ask = (): Promise<Call> => {
		ForumPosts.requestPostData(FORUM, [idOf('b')]);
		return nextCall('post', '/post-data');
	};
	const land = async (call: Call, message: WireMessage | null) => {
		call.answer({threads: {[idOf('b')]: {first_message: message}}});
		await vi.waitFor(() => expect(shown()).toBeDefined());
	};

	/** Loads another card: whatever was answered before has landed by then. */
	async function somethingLater(): Promise<void> {
		ForumPosts.requestPostData(FORUM, [idOf('c')]);
		(await nextCall('post', '/post-data')).answer({threads: {}});
		await vi.waitFor(() => expect(ForumPosts.getFirstMessage(idOf('c'))).toBe(null));
	}

	it('keep an edit made while they loaded', async () => {
		const call = await ask();
		update(first(2));
		await land(call, first(1));
		expect(shown()).toBe('copy 2');
	});

	it('do not bring back one that was deleted while they loaded', async () => {
		const call = await ask();
		removeIt();
		await land(call, first(1));
		expect(shown()).toBe(null);
	});

	it('keep what came before the answer to a new post', async () => {
		create(first(1));
		update(first(2));
		ForumPosts.setFirstMessage(first(1));
		expect(shown()).toBe('copy 2');
	});

	it('do not take an answer from before a new session', async () => {
		const old = await ask();
		newSession();
		const anew = await ask();
		await land(anew, first(3));
		old.answer({threads: {[idOf('b')]: {first_message: first(1)}}});
		await somethingLater();
		expect(shown()).toBe('copy 3');
	});

	it('are not lost when a request from before a new session fails after they were asked for again', async () => {
		const old = await ask();
		newSession();
		const anew = await ask();
		old.fail();
		await somethingLater();
		await land(anew, first(3));
		expect(shown()).toBe('copy 3');
	});

	it('keep what is newer than a page of older posts', async () => {
		ForumPosts.loadMore(FORUM, 'archived');
		const call = await nextCall('get');
		update(first(2));
		call.answer({threads: [{id: idOf('b')}], members: [], has_more: false, first_messages: [first(1)]});
		await vi.waitFor(() => expect(shown()).toBeDefined());
		expect(shown()).toBe('copy 2');
	});

	it('do not take a page of older posts from before a new session', async () => {
		ForumPosts.loadMore(FORUM, 'archived');
		const old = await nextCall('get');
		newSession();
		ForumPosts.loadMore(FORUM, 'archived');
		const anew = await nextCall('get');
		anew.answer({threads: [{id: idOf('b')}], members: [], has_more: false, first_messages: [first(3)]});
		await vi.waitFor(() => expect(shown()).toBe('copy 3'));
		old.answer({threads: [{id: idOf('b')}, {id: idOf('c')}], members: [], has_more: true, first_messages: [first(1)]});
		await somethingLater();
		expect(shown()).toBe('copy 3');
		expect(ForumPosts.getList(FORUM.id, 'archived')).toMatchObject({ids: [idOf('b')], hasMore: false});
	});

	it("show the account once a message is no longer a persona's", async () => {
		await land(await ask(), first(1, {subprofile: FOX}));
		update(first(2));
		expect(ForumPosts.getFirstMessage(idOf('b'))?.subprofile ?? null).toBe(null);
	});
});

it('the first message of a post keeps a copy that is newer than an event (tyne-chat/tyne#1404)', async () => {
	const channel_id = idOf('b');
	ForumPosts.requestPostData(FORUM, [channel_id]);
	const call = await nextCall('post', '/post-data');
	call.answer({threads: {[channel_id]: {first_message: wire('b', 3, {channel_id})}}});
	await vi.waitFor(() => expect(ForumPosts.getFirstMessage(channel_id)?.content).toBe('copy 3'));
	update(wire('b', 2, {channel_id}));
	expect(ForumPosts.getFirstMessage(channel_id)?.content).toBe('copy 3');
});
