// SPDX-License-Identifier: AGPL-3.0-or-later
// @vitest-environment happy-dom

// tyne-chat/tyne#1285, #1286, #1287: the server dispatches a send's MESSAGE_CREATE, or an edit's
// MESSAGE_UPDATE, before it answers the request, and a link's embed follows by MESSAGE_UPDATE a few
// milliseconds later. The answer comes over HTTP and the events over the gateway, so the answer can
// arrive after the embed, or after a deletion. What the gateway brought must stay.

import type {Message as WireMessage} from '@fluxer/schema/src/domains/message/MessageResponseSchemas';
import {extractTimestamp, fromTimestamp} from '@fluxer/snowflake/src/SnowflakeUtils';
import {beforeEach, describe, expect, it, vi} from 'vitest';

const knownChannels = vi.hoisted(() => new Set<string>());

vi.mock('@app/features/app/state/RuntimeConfig', () => ({
	default: {
		localInstanceDomain: 'local',
		isSelfHosted: () => false,
		inviteUrlBase: 'https://invite.test',
		getSnapshotOrNull: () => null,
	},
}));
vi.mock('@app/features/auth/state/Authentication', () => ({default: {currentUserId: 'me'}}));
vi.mock('@app/features/relationship/state/Relationships', () => ({default: {isBlocked: () => false}}));
vi.mock('@app/features/user/state/Users', () => ({default: {cacheUsers: () => {}, getUser: () => null}}));
vi.mock('@app/features/messaging/state/MessageReactions', () => ({
	default: {hydrateMessageReactions: () => {}, replaceMessageReactions: () => {}, getMessageReactions: () => []},
}));
vi.mock('@app/features/channel/state/Channels', () => ({
	default: {
		getChannel: (id: string) => (knownChannels.has(id) ? {id, guildId: 'guild-1'} : undefined),
		handleMessageCreate: () => {},
	},
}));

const {default: Messages} = await import('@app/features/messaging/state/MessagingMessages');
const {ChannelMessages} = await import('@app/features/messaging/state/ChannelMessages');
const {newLocalMessageId} = await import('@app/features/messaging/utils/ForkLocalMessageId');
const {forkHandleEditAnswer, forkHandleSendAnswer} = await import('@app/features/messaging/state/ForkLateAnswers');
const {forkForgetDeletedMessages, forkRememberDeletedMessages} = await import(
	'@app/features/messaging/state/ForkMessageNews'
);

const CHANNEL = 'channel-1284';
const ME = '1546500000000000005';
const LINK = 'https://example.com/song';
const T0 = Date.parse('2026-12-19T20:39:25.000Z');
const EDITED_AT = '2026-12-19T20:40:00.123Z';
const EMBED = {type: 'link', url: LINK, title: 'Song'};

function wire(
	id: string,
	content: string,
	nonce: string | null,
	extra: Partial<Record<'state' | 'edited_timestamp', string>> & {embeds?: Array<unknown>} = {},
): WireMessage {
	return {
		id,
		channel_id: CHANNEL,
		author: {
			id: ME,
			username: 'user-me',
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
		timestamp: new Date(extractTimestamp(id)).toISOString(),
		mentions: [],
		mention_roles: [],
		reactions: [],
		embeds: [],
		nonce,
		...extra,
	} as WireMessage;
}

const EARLIER = wire(fromTimestamp(T0 - 60_000), 'earlier', null);
const message = (id: string) => ChannelMessages.get(CHANNEL)?.get(id);

/** Sends the link and shows its pending copy. Returns the server's id and the nonce. */
function sendPending(): {id: string; nonce: string} {
	const nonce = newLocalMessageId(T0);
	Messages.handleIncomingMessage({channelId: CHANNEL, message: wire(nonce, LINK, nonce, {state: 'SENDING'})});
	return {id: fromTimestamp(T0 + 40), nonce};
}

/** Sends the link: its pending copy, then the gateway's MESSAGE_CREATE. Returns the server's id and nonce. */
function sendDeliveredByGateway(): {id: string; nonce: string} {
	const {id, nonce} = sendPending();
	Messages.handleIncomingMessage({channelId: CHANNEL, message: wire(id, LINK, nonce)});
	return {id, nonce};
}

/** What events/MessageDelete.ts does with the gateway's MESSAGE_DELETE, as far as the messages go. */
function gatewayDelete(id: string): void {
	forkRememberDeletedMessages(CHANNEL, [id]);
	Messages.handleMessageDelete({id, channelId: CHANNEL});
}

describe('late answers (tyne-chat/tyne#1285, #1286, #1287)', () => {
	beforeEach(() => {
		Messages.handleSessionInvalidated();
		forkForgetDeletedMessages();
		knownChannels.clear();
		knownChannels.add(CHANNEL);
		Messages.handleLoadMessagesSuccess({channelId: CHANNEL, messages: [EARLIER]});
	});

	it("keeps a link's embed when the send's answer arrives after the embed update", () => {
		const {id, nonce} = sendDeliveredByGateway();
		Messages.handleMessageUpdate({message: wire(id, LINK, nonce, {embeds: [EMBED]})});
		expect(message(id)?.embeds).toHaveLength(1);

		forkHandleSendAnswer(CHANNEL, wire(id, LINK, nonce));

		expect(message(id)?.embeds).toHaveLength(1);
		expect(message(id)?.isSending).toBe(false);
	});

	it("leaves a message deleted when the send's answer arrives after the deletion", () => {
		const {id, nonce} = sendDeliveredByGateway();
		gatewayDelete(id);
		expect(message(id)).toBeUndefined();

		forkHandleSendAnswer(CHANNEL, wire(id, LINK, nonce));

		expect(message(id)).toBeUndefined();
	});

	it('drops the pending copy too when the answer comes for a message deleted since', () => {
		const {id, nonce} = sendPending();
		gatewayDelete(id);

		forkHandleSendAnswer(CHANNEL, wire(id, LINK, nonce));

		expect(message(id)).toBeUndefined();
		expect(message(nonce)).toBeUndefined();
	});

	it('in the usual order, the answer first, takes the place of the pending copy', () => {
		const {id, nonce} = sendPending();

		forkHandleSendAnswer(CHANNEL, wire(id, LINK, nonce));
		Messages.handleIncomingMessage({channelId: CHANNEL, message: wire(id, LINK, nonce)});
		Messages.handleMessageUpdate({message: wire(id, LINK, nonce, {embeds: [EMBED]})});

		expect(message(nonce)).toBeUndefined();
		expect(message(id)?.isSending).toBe(false);
		expect(message(id)?.embeds).toHaveLength(1);
	});

	it("keeps a link's embed when an edit's answer arrives after the embed update", () => {
		const {id, nonce} = sendDeliveredByGateway();
		Messages.handleMessageUpdate({message: wire(id, LINK, nonce, {edited_timestamp: EDITED_AT})});
		Messages.handleMessageUpdate({
			message: wire(id, LINK, nonce, {edited_timestamp: EDITED_AT, embeds: [EMBED]}),
		});
		expect(message(id)?.embeds).toHaveLength(1);

		forkHandleEditAnswer(wire(id, LINK, nonce, {edited_timestamp: EDITED_AT}));

		expect(message(id)?.content).toBe(LINK);
		expect(message(id)?.embeds).toHaveLength(1);
	});

	it("applies an edit's answer over the gateway's copy of an earlier edit", () => {
		const {id, nonce} = sendDeliveredByGateway();
		Messages.handleMessageUpdate({
			message: wire(id, 'hello again', nonce, {edited_timestamp: '2026-12-19T20:39:59.000Z'}),
		});

		forkHandleEditAnswer(wire(id, LINK, nonce, {edited_timestamp: EDITED_AT}));

		expect(message(id)?.content).toBe(LINK);
		expect(message(id)?.editedTimestamp?.toISOString()).toBe(EDITED_AT);
	});

	it("applies an edit's answer over a copy with the same content from an earlier edit", () => {
		const {id, nonce} = sendDeliveredByGateway();
		Messages.handleMessageUpdate({
			message: wire(id, LINK, nonce, {edited_timestamp: '2026-12-19T20:39:59.999Z', embeds: [EMBED]}),
		});

		forkHandleEditAnswer(wire(id, LINK, nonce, {edited_timestamp: EDITED_AT}));

		expect(message(id)?.editedTimestamp?.toISOString()).toBe(EDITED_AT);
		expect(message(id)?.embeds).toHaveLength(0);
	});

	it("keeps the gateway's copy of a later edit when an earlier edit's answer arrives (tyne-chat/tyne#1402)", () => {
		const {id, nonce} = sendDeliveredByGateway();
		Messages.handleMessageUpdate({
			message: wire(id, 'edited on the phone', nonce, {edited_timestamp: '2026-12-19T20:40:00.124Z'}),
		});

		forkHandleEditAnswer(wire(id, LINK, nonce, {edited_timestamp: EDITED_AT}));

		expect(message(id)?.content).toBe('edited on the phone');
	});

	it('remembers the last thousand deletions', () => {
		const {id, nonce} = sendPending();
		gatewayDelete(id);
		forkRememberDeletedMessages(
			CHANNEL,
			Array.from({length: 1000}, (_, i) => fromTimestamp(T0 - 1_000_000 + i)),
		);

		forkHandleSendAnswer(CHANNEL, wire(id, LINK, nonce));

		expect(message(id)?.isSending).toBe(false);
	});
});
