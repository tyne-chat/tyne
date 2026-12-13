// SPDX-License-Identifier: AGPL-3.0-or-later
// @vitest-environment happy-dom

import {PollResultsVisibility} from '@fluxer/constants/src/PollConstants';
import type {Message as WireMessage} from '@fluxer/schema/src/domains/message/MessageResponseSchemas';
import type {MessagePollResponse} from '@fluxer/schema/src/domains/message/PollSchemas';
import {describe, expect, it, vi} from 'vitest';

vi.mock('@lingui/core/macro', () => {
	const descriptor = (value: unknown): unknown => (typeof value === 'string' ? {message: value} : value);
	return {msg: descriptor, t: descriptor, plural: () => '', select: () => '', selectOrdinal: () => ''};
});
vi.mock('@lingui/react/macro', () => ({
	Trans: () => null,
	useLingui: () => ({i18n: {_: (descriptor: {message?: string}) => descriptor.message ?? '', locale: 'en'}}),
}));
vi.mock('@app/features/app/state/RuntimeConfig', () => ({
	default: {
		localInstanceDomain: 'local',
		isSelfHosted: () => false,
		inviteUrlBase: 'https://invite.test',
		getSnapshotOrNull: () => null,
	},
}));
vi.mock('@app/features/auth/state/Authentication', () => ({
	default: {currentUserId: 'me'},
}));
vi.mock('@app/features/relationship/state/Relationships', () => ({
	default: {isBlocked: () => false},
}));
vi.mock('@app/features/user/state/Users', () => ({
	default: {
		cacheUsers: () => {},
		getUser: () => null,
	},
}));

const {Message} = await import('@app/features/messaging/models/MessagingMessage');
const {ChannelMessages} = await import('@app/features/messaging/state/ChannelMessages');
const {default: MessagePollVotes} = await import('@app/features/messaging/state/MessagePollVotes');

// The fork skips reaction hydration where it clones a message or takes one into a channel, so a reaction's
// tombstones do not count twice. Upstream's poll results hydrate in the same place, and must still arrive
// there: an ended poll's final counts come in a MESSAGE_UPDATE (tyne-chat/tyne#1204).
const CHANNEL_ID = '1546500000000000002';

function pollWire(answerCounts: Array<{id: number; count: number}>, isFinalized: boolean): MessagePollResponse {
	return {
		question: {text: 'Lunch?'},
		answers: [
			{answer_id: 1, poll_media: {text: 'Soup'}},
			{answer_id: 2, poll_media: {text: 'Salad'}},
		],
		expiry: '2026-01-02T00:00:00.000Z',
		allow_multiselect: false,
		anonymous_voting: false,
		moderators_see_votes: false,
		results_visibility: PollResultsVisibility.ALWAYS,
		layout_type: 1,
		results: {
			is_finalized: isFinalized,
			total_votes: answerCounts.reduce((sum, answer) => sum + answer.count, 0),
			answer_counts: answerCounts,
		},
	};
}

function wireMessage(id: string, poll: MessagePollResponse): WireMessage {
	return {
		id,
		channel_id: CHANNEL_ID,
		author: {
			id: '1546500000000000004',
			username: 'root_user',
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
		timestamp: '2026-01-01T00:00:00.000Z',
		mentions: [],
		mention_roles: [],
		poll,
	};
}

const counts = (message: InstanceType<typeof Message>) =>
	message.pollAnswerCounts.map((answer) => ({id: answer.id, count: answer.count}));

describe('poll results on cloned messages', () => {
	it('withUpdates hydrates the poll results it is given', () => {
		const message = new Message(wireMessage('1546500000000000101', pollWire([{id: 1, count: 1}], false)), {
			skipUserCache: true,
		});
		const ended = message.withUpdates({
			poll: pollWire(
				[
					{id: 1, count: 2},
					{id: 2, count: 3},
				],
				true,
			),
		});
		expect(MessagePollVotes.getStatus(ended.id)?.finalized).toBe(true);
		expect(counts(ended)).toEqual([
			{id: 1, count: 2},
			{id: 2, count: 3},
		]);
	});

	it('a message taken into a channel hydrates its poll results', () => {
		const channel = new ChannelMessages(CHANNEL_ID).applyIncomingMessage(
			wireMessage('1546500000000000102', pollWire([{id: 2, count: 4}], false)),
		);
		const message = channel.get('1546500000000000102');
		expect(message && counts(message)).toEqual([{id: 2, count: 4}]);
	});
});
