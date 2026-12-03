// SPDX-License-Identifier: AGPL-3.0-or-later
// @vitest-environment happy-dom

// Fork: upstream's NewMessageAnnouncer (#4377) tells a screen reader about new messages in the open
// channel. Messages is not deep-observable, so the announcer re-renders on a new message only because
// it reads Messages.version (tyne-chat/tyne#1041).

import type {Channel} from '@app/features/channel/models/Channel';
import type {Message as WireMessage} from '@fluxer/schema/src/domains/message/MessageResponseSchemas';
import {runInAction} from 'mobx';
import {act} from 'react';
import {createRoot, type Root} from 'react-dom/client';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

(globalThis as {IS_REACT_ACT_ENVIRONMENT?: boolean}).IS_REACT_ACT_ENVIRONMENT = true;

const CHANNEL_ID = '1546600000000000100';
const GUILD_ID = '1546600000000000050';
const EARLIER_MESSAGE_ID = '1546600000000000201';
const NEW_MESSAGE_ID = '1546600000000000202';

const {i18n} = vi.hoisted(() => ({
	i18n: {
		_: (descriptor: {message?: string}, values?: Record<string, unknown>) =>
			(descriptor.message ?? '').replace(/\{(\w+)\}/g, (_match, key: string) => String(values?.[key] ?? '')),
		locale: 'en',
	},
}));

vi.mock('@lingui/core/macro', () => {
	const descriptor = (value: unknown): unknown => (typeof value === 'string' ? {message: value} : value);
	return {msg: descriptor, t: descriptor, plural: () => '', select: () => '', selectOrdinal: () => ''};
});
vi.mock('@lingui/react/macro', () => ({
	Trans: ({children}: {children?: unknown}) => children ?? null,
	useLingui: () => ({i18n}),
}));
vi.mock('@app/features/app/state/RuntimeConfig', () => ({
	default: {
		localInstanceDomain: 'local',
		isSelfHosted: () => false,
		inviteUrlBase: 'https://invite.test',
		getSnapshotOrNull: () => null,
	},
}));
vi.mock('@app/features/auth/state/Authentication', () => ({default: {currentUserId: '1546600000000000001'}}));
vi.mock('@app/features/relationship/state/Relationships', () => ({default: {isBlocked: () => false}}));
vi.mock('@app/features/user/state/Users', () => ({
	default: {currentUserId: '1546600000000000001', cacheUsers: () => {}, getUser: () => null},
}));
vi.mock('@app/features/messaging/state/MessageReactions', () => ({
	default: {hydrateMessageReactions: () => {}, replaceMessageReactions: () => {}, getMessageReactions: () => []},
}));
vi.mock('@app/features/channel/state/Channels', () => ({
	default: {getChannel: () => undefined, handleMessageCreate: () => {}},
}));
vi.mock('@app/features/user/utils/NicknameUtils', () => ({
	getNickname: () => 'Alice',
}));
vi.mock('@app/features/notification/utils/MessageNotificationPreview', () => ({
	buildMessageNotificationBody: (message: {content: string}) => message.content,
}));

const {default: Accessibility} = await import('@app/features/accessibility/state/Accessibility');
const {default: Messages} = await import('@app/features/messaging/state/MessagingMessages');
const {NewMessageAnnouncer} = await import('@app/features/channel/components/NewMessageAnnouncer');

function makeWireMessage(id: string, content: string): WireMessage {
	return {
		id,
		channel_id: CHANNEL_ID,
		author: {
			id: '1546600000000000010',
			username: 'alice',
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
		content,
		timestamp: '2026-12-03T00:00:00.000Z',
		mentions: [],
		mention_roles: [],
		reactions: [],
	} as unknown as WireMessage;
}

describe('NewMessageAnnouncer tracked Messages.version reads (tyne-chat/tyne#1041)', () => {
	const channel = {id: CHANNEL_ID, guildId: GUILD_ID} as unknown as Channel;
	let container: HTMLDivElement;
	let root: Root;

	beforeEach(() => {
		vi.useFakeTimers();
		runInAction(() => {
			Accessibility.screenReaderAnnounceNewMessages = true;
		});
		Messages.handleSessionInvalidated();
		container = document.createElement('div');
		document.body.appendChild(container);
		root = createRoot(container);
	});

	afterEach(() => {
		act(() => root.unmount());
		container.remove();
		vi.useRealTimers();
	});

	it('announces a message that arrives while the channel is open', () => {
		act(() => {
			Messages.handleLoadMessagesSuccess({
				channelId: CHANNEL_ID,
				messages: [makeWireMessage(EARLIER_MESSAGE_ID, 'an earlier message')],
			});
		});
		act(() => {
			root.render(
				<NewMessageAnnouncer channel={channel} following data-flx="channel.fork-new-message-announcer-test" />,
			);
		});
		expect(container.textContent).toBe('');

		act(() => {
			Messages.handleIncomingMessage({channelId: CHANNEL_ID, message: makeWireMessage(NEW_MESSAGE_ID, 'hello there')});
		});
		act(() => {
			vi.advanceTimersByTime(1500);
		});

		expect(container.textContent).toBe('Alice: hello there');
	});
});
