// SPDX-License-Identifier: AGPL-3.0-or-later
// @vitest-environment happy-dom

// Messages stand in the order of their ids, whatever the order in which the app hears of them (tyne-chat/tyne#1424),
// and "jump to present" shows the present (tyne-chat/tyne#1426). ForkHistoryRuns.test.ts tries random orders.

import {
	type Call,
	ChannelMessages,
	calls,
	hearCreate,
	ME,
	MessageCommands,
	Messages,
	nextCall,
	startOver,
	wireMessage,
} from '@app/features/messaging/state/__fixtures__/MessageListTestBootstrap';

import {newLocalMessageId} from '@app/features/messaging/utils/ForkLocalMessageId';
import type {MessageId} from '@fluxer/schema/src/branded/WireIds';
import {fromTimestamp} from '@fluxer/snowflake/src/SnowflakeUtils';
import {beforeEach, describe, expect, it} from 'vitest';

const CHANNEL = '1555752678099779601';
const T0 = Date.parse('2026-12-28T20:00:00.000Z');

/** The tests name messages by number: message 1, 2, 3 of the channel. */
const id = (number: number) => fromTimestamp(T0 + number * 1000) as MessageId;
const numbers = new Map(Array.from({length: 400}, (_, number) => [id(number) as string, number]));
const message = (number: number, extra?: Record<string, unknown>) => wireMessage(CHANNEL, id(number), extra);
const fromTo = (from: number, to: number) => Array.from({length: to - from + 1}, (_, index) => from + index);
/** As the server sends a page: the newest first. */
const page = (from: number, to: number) =>
	fromTo(from, to)
		.map((number) => message(number))
		.reverse();

const channel = () => ChannelMessages.getOrCreate(CHANNEL);
/** What the list shows: a message's number, or the text of one that is not sent. */
const shown = () =>
	channel()
		.toArray()
		.map((entry) => numbers.get(entry.id) ?? entry.content);
const hear = (...list: Array<number>) => {
	for (const number of list) hearCreate(message(number));
};

async function open(from: number, to: number): Promise<void> {
	const done = MessageCommands.fetchMessages(CHANNEL, null, null, 50);
	(await nextCall('get')).answer(page(from, to));
	await done;
}

/** Loads this page above what is shown. */
async function loadOlder(from: number, to: number): Promise<void> {
	const done = MessageCommands.fetchMessages(CHANNEL, channel().first()!.id, null, 50);
	(await nextCall('get')).answer(page(from, to));
	await done;
}

/** Scrolls up from message 300 to message 51, so that the newest messages are kept beside the window. */
async function scrollUp(): Promise<void> {
	await open(251, 300);
	for (const from of [201, 151, 101, 51]) await loadOlder(from, from + 49);
	expect(shown()).toEqual(fromTo(51, 150));
	expect(channel().hasNewestMessages()).toBe(true);
}

/** Writes a message, which shows at once, and sends it; the server has not answered yet. */
async function send(
	text: string,
	hasAttachments = false,
): Promise<{nonce: string; answer: (number: number) => Promise<void>}> {
	const nonce = newLocalMessageId();
	const mine = {nonce, content: text, author: {...message(0).author, id: ME}};
	MessageCommands.createOptimistic(CHANNEL, wireMessage(CHANNEL, nonce, {...mine, state: 'SENDING'}) as never);
	const done = MessageCommands.send(CHANNEL, {content: text, nonce, hasAttachments});
	const call: Call = await nextCall('post');
	return {
		nonce,
		answer: async (number: number) => {
			call.answer(message(number, mine));
			await done;
		},
	};
}

beforeEach(() => startOver(CHANNEL));

describe('news in another order than the ids (tyne-chat/tyne#1424)', () => {
	it('puts a message at its place that was announced late', async () => {
		await open(1, 50);
		hear(52, 51, 54, 53);
		expect(shown()).toEqual(fromTo(1, 54));
	});

	it('leaves out messages older than the loaded page, which come with the next page', async () => {
		await open(51, 100);
		hear(...fromTo(1, 100));
		expect(shown()).toEqual(fromTo(51, 100));
		expect(channel().hasMoreBefore).toBe(true);
	});

	it('does the same for those that came while the page was on its way', async () => {
		const done = MessageCommands.fetchMessages(CHANNEL, null, null, 50);
		const call = await nextCall('get');
		hear(...fromTo(1, 100), 102, 101);
		call.answer(page(51, 100));
		await done;
		expect(shown()).toEqual(fromTo(51, 102));
	});

	it('puts it in the middle of a window that ends before the newest message', async () => {
		const done = MessageCommands.fetchMessages(CHANNEL, null, null, 50, {messageId: id(29)});
		(await nextCall('get')).answer(page(5, 55).filter((entry) => entry.id !== id(40)));
		await done;
		expect(channel().hasMoreAfter).toBe(true);
		hear(40, 60);
		expect(shown()).toEqual(fromTo(5, 55));
	});

	it('forgets the newest messages that it kept if one of them turns out to be missing', async () => {
		await open(251, 300);
		await loadOlder(201, 250);
		// Message 200 was still being stored when this page was read.
		await loadOlder(150, 199);
		for (const from of [100, 50]) await loadOlder(from, from + 49);
		expect(shown()).toEqual(fromTo(50, 149));
		expect(channel().hasNewestMessages()).toBe(true);
		hear(200);
		expect(shown()).toEqual(fromTo(50, 149));
		expect(channel().hasNewestMessages()).toBe(false);
		// So the way down leads to the server.
		const done = MessageCommands.fetchMessages(CHANNEL, null, id(149), 50);
		(await nextCall('get')).answer(page(150, 199));
		await done;
		expect(shown()).toEqual(fromTo(50, 199));
	});

	it('asks again for a channel whose messages on the screen were all deleted', async () => {
		await open(51, 100);
		Messages.handleMessageDeleteBulk({ids: fromTo(51, 100).map(id), channelId: CHANNEL});
		expect(channel().ready).toBe(true);
		hear(101);
		// Whether 1 to 50 are still there is not known, so 101 alone would have a hole above it.
		expect(channel().ready).toBe(false);
		await open(1, 50);
		expect(shown()).toEqual(fromTo(1, 50));
	});

	it('shows the first message of an empty channel', async () => {
		await open(1, 0);
		hear(2, 1);
		expect(shown()).toEqual([1, 2]);
	});
});

describe.each([
	['with a file', true],
	['without files', false],
])("one's own message, %s, when somebody else's was stored first or later (tyne-chat/tyne#1424)", (_name, hasFile) => {
	beforeEach(() => open(1, 10));

	it('moves above a message that is newer', async () => {
		const mine = await send('mine', hasFile);
		// Theirs was stored after mine, but it is announced first.
		hear(12);
		expect(shown().slice(-2)).toEqual(['mine', 12]);
		await mine.answer(11);
		expect(shown()).toEqual(fromTo(1, 12));
	});

	it('moves below a message that is older', async () => {
		const mine = await send('mine', hasFile);
		hear(11);
		expect(shown().slice(-2)).toEqual(['mine', 11]);
		await mine.answer(12);
		expect(shown()).toEqual(fromTo(1, 12));
	});

	it('stays above those that were written after it', async () => {
		const first = await send('first', hasFile);
		hear(11);
		const later = wireMessage(CHANNEL, newLocalMessageId(), {content: 'second', state: 'SENDING'});
		MessageCommands.createOptimistic(CHANNEL, {...later, nonce: later.id} as never);
		await first.answer(12);
		expect(shown().slice(-3)).toEqual([11, 12, 'second']);
	});

	it('is there once when the gateway tells of it before the answer', async () => {
		const mine = await send('mine', hasFile);
		hear(11);
		hearCreate(message(12, {nonce: mine.nonce, author: {...message(0).author, id: ME}}));
		expect(shown()).toEqual(fromTo(1, 12));
		await mine.answer(12);
		expect(shown()).toEqual(fromTo(1, 12));
	});
});

describe('jump to present (tyne-chat/tyne#1426)', () => {
	it('uses the newest messages when it has them', async () => {
		await scrollUp();
		MessageCommands.jumpToLiveEdge(CHANNEL);
		expect(shown()).toEqual(fromTo(251, 300));
		expect(calls).toHaveLength(0);
	});

	it('knows that there is more above, also when all that was on the screen is deleted', async () => {
		await scrollUp();
		Messages.handleMessageDeleteBulk({ids: fromTo(51, 150).map(id), channelId: CHANNEL});
		Messages.handleMessageDeleteBulk({ids: fromTo(151, 250).map(id), channelId: CHANNEL});
		MessageCommands.jumpToLiveEdge(CHANNEL);
		expect(shown()).toEqual(fromTo(251, 300));
		expect(channel().hasMoreBefore).toBe(true);
	});

	it('asks the server, once, while the window waits for another place', async () => {
		await scrollUp();
		void MessageCommands.jumpToMessage({channelId: CHANNEL, messageId: id(5)});
		await nextCall('get');
		// Nobody puts this one anywhere: the window is being loaded.
		hear(301);
		MessageCommands.jumpToLiveEdge(CHANNEL);
		const call = await nextCall('get');
		expect(calls).toHaveLength(0);
		call.answer(page(252, 301));
		await expect.poll(() => channel().ready).toBe(true);
		hear(302);
		expect(shown()).toEqual(fromTo(252, 302));
	});
});
