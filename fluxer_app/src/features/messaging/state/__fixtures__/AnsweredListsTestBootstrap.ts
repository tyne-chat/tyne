// SPDX-License-Identifier: AGPL-3.0-or-later

// Fork: the lists of messages with requests of their own (tyne-chat/tyne#1412) for tests, with everything real between the
// gateway's events, the commands and what a list has. The stores around them are deaf, and the test itself answers each request,
// so it decides what lands in which order. A test imports this file first, and has `@vitest-environment happy-dom` at its top.

import {vi} from 'vitest';

export interface Call {
	method: string;
	url: string;
	answer: (body: unknown) => void;
	fail: () => void;
}

const state = vi.hoisted(() => ({calls: [] as Array<Call>, waiting: [] as Array<() => void>, blocked: ''}));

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
		new Promise((resolve, reject) => {
			state.calls.push({
				method,
				url,
				answer: (body: unknown) => resolve({ok: true, status: 200, body}),
				fail: () => reject(new Error('offline')),
			});
			for (const notify of state.waiting.splice(0)) notify();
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
	default: {currentChannelId: null, selectedChannelIds: new Map<string, string>()},
}));
vi.mock('@app/features/navigation/state/SelectedGuild', () => ({default: {selectedGuildId: null}}));
vi.mock('@app/features/channel/state/Channels', () => ({
	default: {
		getChannel: (id: string) => ({
			id,
			type: 0,
			guildId: '1555752678099779000',
			lastMessageId: null,
			isPrivate: () => false,
			isGuildText: () => true,
			isThreadOnly: () => true,
			rateLimitPerUser: 0,
		}),
		getPrivateChannels: () => [],
		handleMessageCreate: vi.fn(),
		handleThreadMessageDelete: vi.fn(),
		handleThreadMessageDeleteBulk: vi.fn(),
	},
}));
vi.mock('@app/features/guild/state/Guilds', () => ({default: {getGuild: () => ({})}}));
vi.mock('@app/features/guild/state/GuildMatureContentAgree', () => ({default: {shouldShowGate: () => false}}));
vi.mock('@app/features/member/state/GuildMembers', () => ({
	default: {hydrateIfMissing: () => {}, getMember: () => undefined},
}));
vi.mock('@app/features/permissions/state/Permission', () => ({default: {can: () => true}}));
vi.mock('@app/features/threads/state/ThreadGuilds', () => ({default: {isActive: () => true, anyActive: false}}));
vi.mock('@app/features/threads/commands/ThreadCommands', () => ({loadThreadsForMessages: async () => {}}));
vi.mock('@app/features/user/state/SyncedField', () => ({
	makeSyncedField: async () => {},
	setSyncedFieldUserSettings: () => {},
}));
vi.mock('@app/features/user/state/UserGuildSettings', () => ({
	default: {isEveryoneMentionSuppressed: () => false, isRoleMentionSuppressed: () => false},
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
vi.mock('@app/features/relationship/state/Relationships', () => ({
	default: {isBlocked: (id: string) => id === state.blocked},
}));
vi.mock('@app/features/user/state/Users', () => {
	const me = {id: '1546500000000000005'};
	return {default: {cacheUsers: () => {}, getUser: () => null, getCurrentUser: () => me, currentUser: me}};
});
vi.mock('@app/features/messaging/state/MessageReactions', () => ({
	default: {
		hydrateMessageReactions: () => {},
		replaceMessageReactions: () => {},
		getMessageReactions: () => [],
		handleMessageDelete: () => {},
		batch: (run: () => void) => run(),
	},
}));
// Stores that the events tell too, and that have no part in what these lists show.
const deaf = vi.hoisted(() => () => ({default: new Proxy({}, {get: () => () => undefined})}));
vi.mock('@app/features/guild/state/GuildReadState', deaf);
vi.mock('@app/features/read_state/state/ReadStates', deaf);
vi.mock('@app/features/threads/state/ChannelThreads', () => ({
	default: {ingestMessageThreads: () => {}, upsert: (thread: {id: string}) => ({id: thread.id, parentId: FORUM.id})},
}));
vi.mock('@app/features/ui/state/Notification', deaf);
vi.mock('@app/features/voice/state/CallState', deaf);
vi.mock('@app/features/voice/utils/VoiceTtsUtils', deaf);
vi.mock('@app/features/favorites/commands/BookmarkCommands', () => ({markMessagesGone: () => {}}));

export const {default: ChannelPins} = await import('@app/features/channel/state/ChannelPins');
export const ChannelPinsCommands = await import('@app/features/channel/commands/ChannelPinsCommands');
export const {handleChannelPinsUpdate} = await import('@app/features/channel/events/ChannelPinsUpdate');
export const {default: ForumPosts} = await import('@app/features/forum/state/ForumPosts');
const {default: Messages} = await import('@app/features/messaging/state/MessagingMessages');
export const {default: MessageReferences} = await import('@app/features/messaging/state/MessageReferences');
export const {default: MentionFeed} = await import('@app/features/notification/state/MentionFeed');
export const RecentMentionCommands = await import('@app/features/notification/commands/RecentMentionCommands');
export const {forkForgetDeletedMessages} = await import('@app/features/messaging/state/ForkMessageNews');
export const {handleMessageCreate} = await import('@app/features/messaging/events/MessageCreate');
export const {handleMessageUpdate} = await import('@app/features/messaging/events/MessageUpdate');
export const {handleMessageDelete} = await import('@app/features/messaging/events/MessageDelete');
export const {handleMessageDeleteBulk} = await import('@app/features/messaging/events/MessageDeleteBulk');
export const {handleRecentMentionDelete} = await import('@app/features/messaging/events/RecentMentionDelete');

import type {Channel} from '@app/features/channel/models/Channel';
import type {Message as WireMessage} from '@fluxer/schema/src/domains/message/MessageResponseSchemas';

/** The requests that nobody has taken yet, and whom I have blocked. */
export const net = state;

export const CHANNEL = '1555752678099779601';
export const FORUM = {
	id: '1555752678099779700',
	guildId: '1555752678099779000',
	isThreadOnly: () => true,
} as unknown as Channel;
export const ME = '1546500000000000005';
export const THEM = '1546500000000000006';
export const FOX = {id: '1546500000000000077', name: 'Fox'};

export function wireMessage(id: string, extra: Record<string, unknown> = {}): WireMessage {
	return {
		id,
		channel_id: CHANNEL,
		author: {
			id: THEM,
			username: 'them',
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
		content: '',
		timestamp: '2026-12-27T20:00:00.000Z',
		mentions: [],
		mention_roles: [],
		embeds: [],
		attachments: [],
		...extra,
	} as unknown as WireMessage;
}

/** The request that the app makes now or later. */
export async function nextCall(method: string, path = ''): Promise<Call> {
	for (;;) {
		const index = net.calls.findIndex((call) => call.method === method && call.url.includes(path));
		if (index !== -1) return net.calls.splice(index, 1)[0]!;
		await new Promise<void>((resolve) => net.waiting.push(resolve));
	}
}

/** Lets the promises run that hang on an answer. */
export async function settle(): Promise<void> {
	for (let turn = 0; turn < 50; turn++) await Promise.resolve();
}

/** The app was away and gets a new session, as `GatewayReady.ts` begins one. */
export function newSession(): void {
	Messages.handleSessionInvalidated();
	ForumPosts.handleGatewayReady();
	MentionFeed.handleGatewayReady();
	ChannelPins.handleGatewayReady();
}
