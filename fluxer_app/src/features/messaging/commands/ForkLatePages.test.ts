// SPDX-License-Identifier: AGPL-3.0-or-later
// @vitest-environment happy-dom

// What the gateway said while a request was out must still be on the screen once the request is answered: pages
// (tyne-chat/tyne#1403, #1406), sends with files (#1407), pending copies (#1408, #1439), and updates that the server
// announced in the wrong order (#1404). The events go through the real handlers, the requests through the real
// commands; a test answers each request itself, so it decides what lands in which order.

import {beforeEach, describe, expect, it, vi} from 'vitest';

interface Call {
	method: string;
	url: string;
	answer: (body: unknown) => void;
}

const net = vi.hoisted(() => ({calls: [] as Array<unknown>, waiting: [] as Array<() => void>, selected: ''}));

vi.mock('@app/app/I18n', () => ({default: {_: (d: {message?: string}) => d.message ?? '', locale: 'en'}}));
vi.mock('@lingui/core/macro', () => {
	const descriptor = (value: unknown): unknown => (typeof value === 'string' ? {message: value} : value);
	return {msg: descriptor, t: descriptor, plural: () => '', select: () => '', selectOrdinal: () => ''};
});
vi.mock('@lingui/react/macro', () => ({
	Trans: () => null,
	useLingui: () => ({i18n: {_: (d: {message?: string}) => d.message ?? '', locale: 'en'}}),
}));
vi.mock('@app/features/platform/transport/RestTransport', () => {
	const request = (method: string) => (url: string) =>
		new Promise((resolve) => {
			net.calls.push({method, url, answer: (body: unknown) => resolve({ok: true, status: 200, body})});
			for (const notify of net.waiting.splice(0)) notify();
		});
	return {
		http: {
			get: request('get'),
			post: request('post'),
			patch: request('patch'),
			delete: request('delete'),
			put: request('put'),
			configure: vi.fn(),
		},
	};
});
vi.mock('@app/features/gateway/transport/GatewaySessionPool', () => ({
	default: {foregroundConnection: {isReady: true, isConnected: true, connectionEpoch: 1, socket: null}, sessions: []},
}));
vi.mock('@app/features/navigation/state/SelectedChannel', () => ({
	default: {
		get currentChannelId() {
			return net.selected;
		},
		selectedChannelIds: new Map<string, string>(),
	},
}));
vi.mock('@app/features/channel/state/Channels', () => ({
	default: {
		getChannel: (id: string) => ({
			id,
			guildId: null,
			lastMessageId: null,
			isPrivate: () => true,
			isGuildText: () => false,
			rateLimitPerUser: 0,
		}),
		getPrivateChannels: () => [],
		handleMessageCreate: vi.fn(),
		handleThreadMessageDelete: vi.fn(),
	},
}));
vi.mock('@app/features/app/state/RuntimeConfig', () => ({
	default: {
		localInstanceDomain: 'local',
		isSelfHosted: () => false,
		inviteUrlBase: 'https://invite.test',
		getSnapshotOrNull: () => null,
	},
}));
vi.mock('@app/features/auth/state/Authentication', () => ({default: {currentUserId: '1546500000000000005'}}));
vi.mock('@app/features/relationship/state/Relationships', () => ({default: {isBlocked: () => false}}));
vi.mock('@app/features/user/state/Users', () => ({
	default: {cacheUsers: () => {}, getUser: () => null, getCurrentUser: () => null, currentUser: null},
}));
vi.mock('@app/features/messaging/state/MessageReactions', () => ({
	default: {
		hydrateMessageReactions: () => {},
		replaceMessageReactions: () => {},
		getMessageReactions: () => [],
		handleMessageDelete: () => {},
	},
}));
// Stores that the events tell too, and that have no part in what the list shows.
const deaf = vi.hoisted(() => () => ({default: new Proxy({}, {get: () => () => undefined})}));
vi.mock('@app/features/guild/state/GuildReadState', deaf);
vi.mock('@app/features/notification/state/MentionFeed', deaf);
vi.mock('@app/features/read_state/state/ReadStates', deaf);
vi.mock('@app/features/threads/state/ChannelThreads', deaf);
vi.mock('@app/features/ui/state/Notification', deaf);
vi.mock('@app/features/voice/state/CallState', deaf);
vi.mock('@app/features/voice/utils/VoiceTtsUtils', deaf);
vi.mock('@app/features/forum/state/ForumPosts', deaf);
vi.mock('@app/features/channel/state/ChannelPins', deaf);
vi.mock('@app/features/favorites/commands/BookmarkCommands', () => ({markMessagesGone: () => {}}));

const {default: Messages} = await import('@app/features/messaging/state/MessagingMessages');
const {default: MessageQueue} = await import('@app/features/messaging/state/MessageQueue');
const {default: MessageReferences} = await import('@app/features/messaging/state/MessageReferences');
const {ChannelMessages} = await import('@app/features/messaging/state/ChannelMessages');
const {forkForgetDeletedMessages} = await import('@app/features/messaging/state/ForkMessageNews');
const MessageCommands = await import('@app/features/messaging/commands/MessageCommands');
const {newLocalMessageId} = await import('@app/features/messaging/utils/ForkLocalMessageId');
const {handleMessageCreate} = await import('@app/features/messaging/events/MessageCreate');
const {handleMessageUpdate} = await import('@app/features/messaging/events/MessageUpdate');
const {handleMessageDelete} = await import('@app/features/messaging/events/MessageDelete');

import type {Message as WireMessage} from '@fluxer/schema/src/domains/message/MessageResponseSchemas';
import {fromTimestamp} from '@fluxer/snowflake/src/SnowflakeUtils';

const CHANNEL = '1555752678099779601';
const T0 = Date.parse('2026-12-27T20:00:00.000Z');
const ID = fromTimestamp(T0);
const EARLIER = fromTimestamp(T0 - 60_000);
const LATER = fromTimestamp(T0 + 60_000);
const context = {} as never;

function wire(id: string, version: number | null, extra: Record<string, unknown> = {}): WireMessage {
	return {
		id,
		channel_id: CHANNEL,
		author: {
			id: '1546500000000000005',
			username: 'me',
			discriminator: '0001',
			global_name: null,
			avatar: null,
			avatar_color: null,
			flags: 0,
		},
		type: 0,
		flags: 0,
		pinned: false,
		mention_everyone: false,
		tts: false,
		content: `copy ${version}`,
		timestamp: '2026-12-27T20:00:00.000Z',
		mentions: [],
		mention_roles: [],
		embeds: [],
		attachments: [],
		...(version === null ? {} : {version}),
		...extra,
	} as unknown as WireMessage;
}

async function nextCall(method: string): Promise<Call> {
	for (;;) {
		const index = (net.calls as Array<Call>).findIndex((call) => call.method === method);
		if (index !== -1) return (net.calls as Array<Call>).splice(index, 1)[0]!;
		await new Promise<void>((resolve) => net.waiting.push(resolve));
	}
}

const shown = () =>
	(ChannelMessages.get(CHANNEL)?.toArray() ?? []).map(
		(message) => `${message.id === ID ? 'it' : message.id}: ${message.content}`,
	);
const earlier = `${EARLIER}: copy 1`;
const create = (message: WireMessage) => handleMessageCreate(message, context);
const update = (message: WireMessage) => handleMessageUpdate(message, context);
const remove = (id: string) => handleMessageDelete({id, channel_id: CHANNEL}, context);

/** Asks for the channel's latest page, and gives the request and a promise of its end. */
async function askPage(): Promise<{answer: (messages: Array<WireMessage>) => Promise<void>}> {
	const done = MessageCommands.fetchMessages(CHANNEL, null, null, 50);
	const call = await nextCall('get');
	return {
		answer: async (messages) => {
			call.answer(messages);
			await done;
		},
	};
}

async function open(...messages: Array<WireMessage>): Promise<void> {
	await (await askPage()).answer([...messages, wire(EARLIER, 1)]);
}

beforeEach(() => {
	Messages.handleSessionInvalidated();
	MessageReferences.reset();
	forkForgetDeletedMessages();
	net.calls.length = 0;
	net.selected = CHANNEL;
	// The tests send more often than a person may.
	vi.spyOn(MessageQueue, 'consumeLocalSendReservation').mockReturnValue(true);
	vi.spyOn(MessageQueue, 'prepareAttachmentsForSend').mockResolvedValue({attachments: [], files: []} as never);
});

// A server that sends no versions (Fluxer's, or an older Tyne) must keep working.
describe.each([
	['with versions', (version: number) => version],
	['without versions', () => null],
])('a page that was read before the news, %s (tyne-chat/tyne#1403)', (_name, v) => {
	const at = (version: number, extra: Record<string, unknown> = {}) =>
		wire(ID, v(version), {content: `copy ${version}`, ...extra});
	const before = () => wire(EARLIER, 1);

	it('keeps a message sent while the channel was opening', async () => {
		const page = await askPage();
		create(at(1));
		await page.answer([before()]);
		expect(shown()).toEqual([earlier, 'it: copy 1']);
	});

	it('keeps a message sent while the channel was loading again', async () => {
		await open();
		const page = await askPage();
		create(at(1));
		update(at(2));
		await page.answer([before()]);
		expect(shown()).toEqual([earlier, 'it: copy 2']);
	});

	it('keeps an edit made while the channel was opening', async () => {
		const page = await askPage();
		update(at(2));
		await page.answer([at(1), before()]);
		expect(shown()).toEqual([earlier, 'it: copy 2']);
	});

	it('keeps an edit made while the channel was loading again', async () => {
		await open(at(1));
		const page = await askPage();
		update(at(2));
		update(at(3));
		await page.answer([at(1), before()]);
		expect(shown()).toEqual([earlier, 'it: copy 3']);
	});

	it('leaves out a message that was deleted while the page was on its way', async () => {
		await open(at(1));
		const page = await askPage();
		remove(ID);
		await page.answer([at(1), before()]);
		expect(shown()).toEqual([earlier]);
	});

	it('takes away a message that was deleted while the app was not listening', async () => {
		await open(at(1));
		await (await askPage()).answer([before()]);
		expect(shown()).toEqual([earlier]);
	});

	it('does not bring in an edited message that the page lacks', async () => {
		const page = await askPage();
		update(at(2));
		await page.answer([before()]);
		expect(shown()).toEqual([earlier]);
	});

	it('shows a message once that both the page and the gateway brought', async () => {
		const page = await askPage();
		create(at(1));
		await page.answer([at(1), before()]);
		expect(shown()).toEqual([earlier, 'it: copy 1']);
	});

	it('keeps older messages out of a channel whose newest messages are not loaded', async () => {
		const done = MessageCommands.fetchMessages(CHANNEL, null, null, 2, {messageId: EARLIER as never});
		const call = await nextCall('get');
		create(wire(LATER, 1));
		call.answer([wire(ID, 1), wire(EARLIER, 1)]);
		await done;
		// The page was full on its newer side, so more follows it.
		expect(Messages.getMessages(CHANNEL).hasMoreAfter).toBe(true);
		expect(shown()).toEqual([earlier, 'it: copy 1']);
	});

	it('marks a reply to a message that was deleted meanwhile', async () => {
		const page = await askPage();
		remove(EARLIER);
		await page.answer([
			wire(ID, 1, {
				message_reference: {message_id: EARLIER, channel_id: CHANNEL, type: 0},
				referenced_message: before(),
			}),
		]);
		expect(MessageReferences.getMessageReference(CHANNEL, EARLIER).state).toBe('DELETED');
	});
});

describe('versions', () => {
	it('keep what is shown when an older page arrives and the news did not come through the gateway', async () => {
		await open(wire(ID, 1));
		const page = await askPage();
		const edit = MessageCommands.edit(CHANNEL, ID, 'copy 2');
		(await nextCall('patch')).answer(wire(ID, 2));
		await edit;
		await page.answer([wire(ID, 1), wire(EARLIER, 1)]);
		expect(shown()).toEqual([earlier, 'it: copy 2']);
	});

	it('keep what an answer told of a message that the page lacks and the gateway announced as it was sent', async () => {
		await open(wire(ID, 1));
		const edit = MessageCommands.edit(CHANNEL, ID, 'copy 2');
		const call = await nextCall('patch');
		const page = await askPage();
		create(wire(ID, 1));
		call.answer(wire(ID, 2));
		await edit;
		await page.answer([wire(EARLIER, 1)]);
		expect(shown()).toEqual([earlier, 'it: copy 2']);
	});

	it('ignore an update that the server announced after a newer one (tyne-chat/tyne#1404)', async () => {
		await open(wire(ID, 1));
		update(wire(ID, 3));
		update(wire(ID, 2));
		expect(shown()).toEqual([earlier, 'it: copy 3']);
		// Loaded newer than an update that was still on its way.
		await open(wire(ID, 5));
		update(wire(ID, 4));
		expect(shown()).toEqual([earlier, 'it: copy 5']);
	});

	it('let a new session show lower ones, as after a restored backup', async () => {
		await open(wire(ID, 1));
		update(wire(ID, 9));
		Messages.handleSessionInvalidated();
		await open(wire(ID, 2));
		update(wire(ID, 3));
		expect(shown()).toEqual([earlier, 'it: copy 3']);
	});

	it("keep the embed that came after an edit's answer was made", async () => {
		await open(wire(ID, 1));
		const edit = MessageCommands.edit(CHANNEL, ID, 'copy 2');
		const call = await nextCall('patch');
		update(wire(ID, 3, {embeds: [{type: 'link', url: 'https://example.com'}]}));
		call.answer(wire(ID, 2));
		await edit;
		expect(shown()).toEqual([earlier, 'it: copy 3']);
		expect(ChannelMessages.get(CHANNEL)?.get(ID)?.embeds).toHaveLength(1);
	});
});

describe('a new session while a page is out (tyne-chat/tyne#1406)', () => {
	it('asks for a page of its own, once, and shows it', async () => {
		const old = MessageCommands.fetchMessages(CHANNEL, null, null, 50);
		const oldCall = await nextCall('get');
		Messages.handleSessionInvalidated();
		Messages.handleGatewayReady();
		const newCall = await nextCall('get');
		expect(net.calls).toHaveLength(0);
		oldCall.answer([wire(EARLIER, 1)]);
		await old;
		expect(ChannelMessages.get(CHANNEL)?.ready).toBe(false);
		newCall.answer([wire(ID, 1), wire(EARLIER, 1)]);
		await vi.waitFor(() => expect(ChannelMessages.get(CHANNEL)?.ready).toBe(true));
		expect(shown()).toEqual([earlier, 'it: copy 1']);
		expect(ChannelMessages.get(CHANNEL)?.loadingMore).toBe(false);
	});

	it('still shares one request between equal calls of one session', async () => {
		const first = MessageCommands.fetchMessages(CHANNEL, null, null, 50);
		const second = MessageCommands.fetchMessages(CHANNEL, null, null, 50);
		(await nextCall('get')).answer([wire(EARLIER, 1)]);
		await Promise.all([first, second]);
		expect(net.calls).toHaveLength(0);
	});
});

/** Shows the pending copy and starts the send, with a file or without. */
async function startSend(hasAttachments: boolean): Promise<{nonce: string; call: Call; done: Promise<unknown>}> {
	const nonce = newLocalMessageId(T0);
	MessageCommands.createOptimistic(CHANNEL, wire(nonce, null, {nonce, content: 'copy 1', state: 'SENDING'}) as never);
	const done = MessageCommands.send(CHANNEL, {content: 'copy 1', nonce, hasAttachments});
	return {nonce, call: await nextCall('post'), done};
}

describe.each([
	['with a file (tyne-chat/tyne#1407)', true],
	['without files', false],
])("a send's answer that arrives late, %s", (_name, hasAttachments) => {
	beforeEach(() => open());

	it('keeps the embed that the gateway brought', async () => {
		const {nonce, call, done} = await startSend(hasAttachments);
		create(wire(ID, 1, {nonce}));
		update(wire(ID, 2, {nonce}));
		call.answer(wire(ID, 1, {nonce}));
		await done;
		expect(shown()).toEqual([earlier, 'it: copy 2']);
	});

	it('leaves the message deleted', async () => {
		const {nonce, call, done} = await startSend(hasAttachments);
		create(wire(ID, 1, {nonce}));
		remove(ID);
		call.answer(wire(ID, 1, {nonce}));
		await done;
		expect(shown()).toEqual([earlier]);
	});

	it('does not bring back a message that a page took away before its deletion was announced', async () => {
		const {nonce, call, done} = await startSend(hasAttachments);
		create(wire(ID, 1, {nonce}));
		await open();
		expect(shown()).toEqual([earlier]);
		call.answer(wire(ID, 1, {nonce}));
		await done;
		expect(shown()).toEqual([earlier]);
	});

	it('shows the answer when it knows more than the gateway said', async () => {
		const {nonce, call, done} = await startSend(hasAttachments);
		create(wire(ID, 1, {nonce}));
		call.answer(wire(ID, 2, {nonce}));
		await done;
		expect(shown()).toEqual([earlier, 'it: copy 2']);
	});

	it('takes the place of the pending copy when the gateway says nothing yet', async () => {
		const {nonce, call, done} = await startSend(hasAttachments);
		expect(shown()).toEqual([earlier, `${nonce}: copy 1`]);
		call.answer(wire(ID, 1, {nonce}));
		await done;
		expect(shown()).toEqual([earlier, 'it: copy 1']);
	});

	it('does not bring back a message that a new session did not find', async () => {
		const {nonce, call, done} = await startSend(hasAttachments);
		Messages.handleSessionInvalidated();
		await open();
		call.answer(wire(ID, 1, {nonce}));
		await done;
		expect(shown()).toEqual([earlier]);
	});
});

describe('the pending copy of a message that a page brought (tyne-chat/tyne#1408)', () => {
	// The server trimmed the text, so the page's copy does not look like the pending one and both are shown.
	const PENDING = 'copy 1 ';

	async function pageBringsIt(version: number): Promise<{nonce: string; call: Call; done: Promise<unknown>}> {
		await open();
		const nonce = newLocalMessageId(T0);
		MessageCommands.createOptimistic(CHANNEL, wire(nonce, null, {nonce, content: PENDING, state: 'SENDING'}) as never);
		const done = MessageCommands.send(CHANNEL, {content: PENDING, nonce});
		const call = await nextCall('post');
		await open(wire(ID, version, {nonce}));
		return {nonce, call, done};
	}

	it('goes when the answer comes', async () => {
		const {nonce, call, done} = await pageBringsIt(2);
		call.answer(wire(ID, 1, {nonce}));
		await done;
		expect(shown()).toEqual([earlier, 'it: copy 2']);
	});

	it('goes when the live event comes, and gives way to a newer copy', async () => {
		const {nonce, call, done} = await pageBringsIt(1);
		create(wire(ID, 2, {nonce}));
		expect(shown()).toEqual([earlier, 'it: copy 2']);
		// The sends of all channels wait for each other.
		call.answer(wire(ID, 2, {nonce}));
		await done;
		expect(shown()).toEqual([earlier, 'it: copy 2']);
	});

	it('goes when the live event came while the page was on its way', async () => {
		await open();
		const nonce = newLocalMessageId(T0);
		MessageCommands.createOptimistic(CHANNEL, wire(nonce, null, {nonce, content: PENDING, state: 'SENDING'}) as never);
		const page = await askPage();
		ChannelMessages.commit(ChannelMessages.getOrCreate(CHANNEL).withPatch({ready: false}));
		create(wire(ID, 1, {nonce}));
		await page.answer([wire(ID, 1, {nonce}), wire(EARLIER, 1)]);
		expect(shown()).toEqual([earlier, 'it: copy 1']);
	});

	it('goes when the answer comes before the channel is loaded again', async () => {
		await open();
		const nonce = newLocalMessageId(T0);
		MessageCommands.createOptimistic(CHANNEL, wire(nonce, null, {nonce, content: PENDING, state: 'SENDING'}) as never);
		const done = MessageCommands.send(CHANNEL, {content: PENDING, nonce});
		const call = await nextCall('post');
		ChannelMessages.commit(ChannelMessages.getOrCreate(CHANNEL).withPatch({ready: false}));
		create(wire(ID, 1, {nonce}));
		call.answer(wire(ID, 1, {nonce}));
		await done;
		await open(wire(ID, 1, {nonce}));
		expect(shown()).toEqual([earlier, 'it: copy 1']);
	});
});

describe('a message that is sent again after it failed (tyne-chat/tyne#1439)', () => {
	it('stays in the list, and keeps its text when it fails again', async () => {
		await open();
		const nonce = newLocalMessageId(T0);
		const attempt = () =>
			MessageCommands.createOptimistic(CHANNEL, wire(nonce, null, {nonce, content: 'mine', state: 'SENDING'}) as never);
		const states = () => (ChannelMessages.get(CHANNEL)?.toArray() ?? []).map((message) => message.state);
		attempt();
		MessageCommands.sendError(CHANNEL, nonce);
		MessageCommands.retryLocal(CHANNEL, nonce);
		attempt();
		expect(shown()).toEqual([earlier, `${nonce}: mine`]);
		MessageCommands.sendError(CHANNEL, nonce);
		expect(shown()).toEqual([earlier, `${nonce}: mine`]);
		expect(states()).toEqual(['SENT', 'FAILED']);
		attempt();
		create(wire(ID, 1, {nonce}));
		expect(shown()).toEqual([earlier, 'it: copy 1']);
	});
});
