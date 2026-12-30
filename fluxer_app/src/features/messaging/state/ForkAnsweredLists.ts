// SPDX-License-Identifier: AGPL-3.0-or-later

// Fork: the lists of messages with requests of their own (tyne-chat/tyne#1412): a channel's pins, my mentions, and the first
// messages of a forum's posts.
//
// The answer to such a request is a picture of the past, as a page of a channel is (`ForkLateAnswers.ts`). It took the list's
// place as it came, and so brought back a deleted message or an old text, or took away a mention that had come meanwhile. The
// rules here are those of the model `formal/tla/Lists.tla`, and the phone app has the same:
//  - A list shows the newest copy that the app has heard of, and nothing that the server has deleted.
//  - Only the last request counts, and none from before a new session.
//  - A mention that the gateway has told of stays, also when it came before the question: the server files a mention some time
//    after it has announced the message. What has left the feed since the question does not come back.
//
// Saved messages are left alone: the server keeps a copy of its own for them, which does not change with the message. Search
// results follow no live events either.

import type {Message} from '@app/features/messaging/models/MessagingMessage';
import {
	forkCanCompareCopies,
	forkIsOlderCopy,
	forkNewsMark,
	forkNewsOf,
	forkWasDeleted,
} from '@app/features/messaging/state/ForkMessageNews';
import {MAX_MESSAGES_PER_CHANNEL} from '@fluxer/constants/src/LimitConstants';
import type {Message as WireMessage} from '@fluxer/schema/src/domains/message/MessageResponseSchemas';
import {compare as compareSnowflakes} from '@fluxer/snowflake/src/SnowflakeUtils';

/**
 * The newest copy of an answered message that the app has heard of, or null when the server has deleted it. `asked` is the
 * `forkNewsMark` of the moment it was asked for. Reactions stay the answer's: they do not raise a message's version, and what
 * the gateway tells of them is not remembered.
 */
export function forkNewestCopy(answered: WireMessage, asked: number): WireMessage | null {
	if (forkWasDeleted(answered.channel_id, answered.id)) return null;
	const told = forkNewsOf(answered.id);
	if (told === undefined) return answered;
	const isNewer = forkCanCompareCopies(answered, told.message)
		? forkIsOlderCopy(answered, told.message)
		: told.heardAt > asked;
	if (!isNewer) return answered;
	const {reactions: _reactions, ...newest} = told.message;
	return {
		// An update of a message that was not known can say only what has changed.
		...(newest.author === undefined ? answered : {}),
		...newest,
		...('reactions' in answered ? {reactions: answered.reactions} : {}),
	};
}

/** An answer with posts of a forum, with the newest copies of their first messages. */
export function forkCaughtUpPosts<T extends {first_messages?: Array<WireMessage>}>(body: T, asked: number): T {
	return {...body, first_messages: body.first_messages?.flatMap((message) => forkNewestCopy(message, asked) ?? [])};
}

interface PinsPage {
	items: Array<{message: WireMessage; pinned_at: string}>;
}

/** By channel, the last request for its pins. */
const pinsAsked = new Map<string, symbol>();

/**
 * Asks for a page of a channel's pins with `request`. Gives null, also when it fails, once the list no longer waits for it:
 * every change of the pins and every new session empties the list and ends its `isLoading`, and it can be asked for again.
 */
export async function forkAskPins<T extends PinsPage>(
	channelId: string,
	isLoading: () => boolean,
	request: () => Promise<T>,
): Promise<T | null> {
	const question = Symbol(channelId);
	pinsAsked.set(channelId, question);
	const asked = forkNewsMark();
	const isOvertaken = () => pinsAsked.get(channelId) !== question || !isLoading();
	try {
		const page = await request();
		if (isOvertaken()) return null;
		return {
			...page,
			items: page.items.flatMap((item) => {
				const message = forkNewestCopy(item.message, asked);
				return message === null ? [] : [{...item, message}];
			}),
		};
	} catch (error) {
		if (isOvertaken()) return null;
		throw error;
	}
}

/** When my mentions were asked for, and which the feed had then. */
export interface ForkMentionsAsked {
	readonly at: number;
	readonly had: ReadonlySet<string>;
}

export function forkAskMentions(feed: ReadonlyArray<Message>): ForkMentionsAsked {
	return {at: forkNewsMark(), had: idsOf(feed)};
}

/** The answer to `asked`, without what has left the feed since. `feed` is what is on it now. */
export function forkAnsweredMentions(
	answered: ReadonlyArray<WireMessage>,
	asked: ForkMentionsAsked,
	feed: ReadonlyArray<Message>,
): Array<WireMessage> {
	const now = idsOf(feed);
	return answered.flatMap((message) => {
		const wasOn = asked.had.has(message.id) || (forkNewsOf(message.id)?.createdAt ?? 0) > asked.at;
		return wasOn && !now.has(message.id) ? [] : (forkNewestCopy(message, asked.at) ?? []);
	});
}

/**
 * The mentions on the feed that stay beside an answer with the newest ones, though it lacks them: the gateway has told of them
 * in this session. One that is older than a full page is left to the next page.
 */
export function forkToldMentions(feed: ReadonlyArray<Message>, answered: ReadonlyArray<WireMessage>): Array<Message> {
	const ids = idsOf(answered);
	const oldest = answered.length === MAX_MESSAGES_PER_CHANNEL ? answered.at(-1)?.id : undefined;
	return feed.filter(
		({id}) =>
			!ids.has(id) &&
			typeof forkNewsOf(id)?.createdAt === 'number' &&
			(oldest === undefined || compareSnowflakes(id, oldest) > 0),
	);
}

export function forkNewestFirst(messages: ReadonlyArray<Message>): Array<Message> {
	return [...messages].sort((a, b) => compareSnowflakes(b.id, a.id));
}

function idsOf(messages: ReadonlyArray<{readonly id: string}>): ReadonlySet<string> {
	return new Set(messages.map((message) => message.id));
}
