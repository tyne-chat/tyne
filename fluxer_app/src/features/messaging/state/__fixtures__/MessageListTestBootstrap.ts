// SPDX-License-Identifier: AGPL-3.0-or-later

// Fork: the message list for tests, with everything real between the gateway's events, the commands and what the
// list shows. The stores around it are deaf, and the test itself answers each request, so it decides what lands in
// which order. A test imports this file first, and has `@vitest-environment happy-dom` at its top.

import {vi} from 'vitest';

export interface Call {
	method: string;
	/** What was asked for: the `before`, `after`, `around` and `limit` of a page. */
	query: Record<string, string | number | undefined>;
	body: Record<string, unknown> | undefined;
	answer: (body: unknown) => void;
	refuse: () => void;
}

const state = vi.hoisted(() => ({
	calls: [] as Array<unknown>,
	selected: '',
	lastMessageId: null as string | null,
	connection: {isReady: true, isConnected: true, connectionEpoch: 1, socket: null},
}));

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
	const request = (method: string) => (_url: string, options?: Partial<Pick<Call, 'query' | 'body'>>) =>
		new Promise((resolve, reject) => {
			state.calls.push({
				method,
				query: options?.query ?? {},
				body: options?.body,
				answer: (body: unknown) => resolve({ok: true, status: 200, body}),
				refuse: () => reject(new Error('refused')),
			} satisfies Call);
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
	default: {foregroundConnection: state.connection, sessions: []},
}));
vi.mock('@app/features/navigation/state/SelectedChannel', () => ({
	default: {
		get currentChannelId() {
			return state.selected;
		},
		selectedChannelIds: new Map<string, string>(),
	},
}));
vi.mock('@app/features/channel/state/Channels', () => ({
	default: {
		getChannel: (id: string) => ({
			id,
			guildId: null,
			lastMessageId: state.lastMessageId,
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

export const {default: Messages} = await import('@app/features/messaging/state/MessagingMessages');
const {default: MessageQueue} = await import('@app/features/messaging/state/MessageQueue');
export const {ChannelMessages} = await import('@app/features/messaging/state/ChannelMessages');
export const MessageCommands = await import('@app/features/messaging/commands/MessageCommands');
const {forkForgetDeletedMessages} = await import('@app/features/messaging/state/ForkMessageNews');
const {handleMessageCreate} = await import('@app/features/messaging/events/MessageCreate');
const {handleMessageDelete} = await import('@app/features/messaging/events/MessageDelete');

import type {Message as WireMessage} from '@fluxer/schema/src/domains/message/MessageResponseSchemas';

/** The app's connection to the gateway, for the test to change. */
export const connection = state.connection;

/** What the app knows to be the channel's newest message. */
export function setLastMessageId(id: string | null): void {
	state.lastMessageId = id;
}

/** The requests that nobody has taken yet. */
export const calls = state.calls as Array<Call>;

export const ME = '1546500000000000005';
export const SOMEBODY = '1546500000000000009';

/** Starts with nothing loaded and nothing remembered, looking at this channel. */
export function startOver(channel: string): void {
	Messages.handleSessionInvalidated();
	forkForgetDeletedMessages();
	calls.length = 0;
	state.selected = channel;
	state.lastMessageId = null;
	Object.assign(connection, {isConnected: true, connectionEpoch: 1});
	// Tests send more often than a person may, and have uploaded their files already.
	vi.spyOn(MessageQueue, 'consumeLocalSendReservation').mockReturnValue(true);
	vi.spyOn(MessageQueue, 'prepareAttachmentsForSend').mockResolvedValue({attachments: [], files: []} as never);
}

export function wireMessage(channel: string, id: string, extra: Record<string, unknown> = {}): WireMessage {
	return {
		id,
		channel_id: channel,
		author: {
			id: SOMEBODY,
			username: 'somebody',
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
		content: `message ${id}`,
		timestamp: '2026-12-28T20:00:00.000Z',
		mentions: [],
		mention_roles: [],
		embeds: [],
		attachments: [],
		version: 1,
		...extra,
	} as unknown as WireMessage;
}

/** What the gateway tells the app. */
export const hearCreate = (message: WireMessage): void => handleMessageCreate(message, {} as never);
export const hearDelete = (channel: string, id: string): void =>
	handleMessageDelete({id, channel_id: channel}, {} as never);

/** The request that the app makes now, which takes it a few promises. */
export async function nextCall(method: string): Promise<Call> {
	for (let turn = 0; turn < 1000; turn++) {
		const index = calls.findIndex((call) => call.method === method);
		if (index !== -1) return calls.splice(index, 1)[0]!;
		await Promise.resolve();
	}
	throw new Error(`the app made no ${method} request`);
}

/** Lets the promises run that hang on an answer. */
export async function settle(): Promise<void> {
	for (let turn = 0; turn < 50; turn++) await Promise.resolve();
}
