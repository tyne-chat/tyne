// SPDX-License-Identifier: AGPL-3.0-or-later

// tyne-chat/tyne#1405: which copy of a message is newer, and what is remembered of the gateway's news.

import {
	forkCanCompareCopies,
	forkForgetDeletedMessages,
	forkForgetMessageNews,
	forkHearCreate,
	forkHearUpdate,
	forkIsOlderCopy,
	forkNewsMark,
	forkNewsSince,
	forkRememberDeletedMessages,
	forkWasDeleted,
	forkWithoutVersion,
} from '@app/features/messaging/state/ForkMessageNews';
import type {Message as WireMessage} from '@fluxer/schema/src/domains/message/MessageResponseSchemas';
import {beforeEach, describe, expect, it} from 'vitest';

const copy = (id: string, version: number | null | undefined, extra: Record<string, unknown> = {}): WireMessage =>
	({id, channel_id: 'c', author: {id: 'me'}, content: `v${version}`, version, ...extra}) as WireMessage;
const since = (mark: number, channelId = 'c') => forkNewsSince(channelId, mark).map(({message}) => message.content);

describe('which copy is newer', () => {
	it('is known only when both name their version', () => {
		expect(forkIsOlderCopy({version: 1}, {version: 2})).toBe(true);
		expect(forkIsOlderCopy({version: 2}, {version: 2})).toBe(false);
		expect(forkIsOlderCopy({version: 3}, {version: 2})).toBe(false);
		for (const unknown of [undefined, null, 0]) {
			expect(forkIsOlderCopy({version: unknown}, {version: 2})).toBe(false);
			expect(forkIsOlderCopy({version: 1}, {version: unknown})).toBe(false);
			expect(forkCanCompareCopies({version: unknown}, {version: 2})).toBe(false);
		}
		expect(forkIsOlderCopy({version: 1}, undefined)).toBe(false);
		expect(forkCanCompareCopies({version: 1}, {version: 2})).toBe(true);
	});

	it('is not stored on disk, for the message or the one it answers', () => {
		const stored = forkWithoutVersion(copy('1', 3, {referenced_message: copy('0', 7)}));
		expect('version' in stored).toBe(false);
		expect('version' in (stored.referenced_message ?? {})).toBe(false);
		expect(stored.content).toBe('v3');
		expect(forkWithoutVersion(copy('1', 3, {referenced_message: null})).referenced_message).toBeNull();
	});
});

describe('the news of the gateway', () => {
	beforeEach(() => {
		forkForgetMessageNews();
		forkForgetDeletedMessages();
	});

	it("keeps each message's newest copy since a mark, in one channel, in the order it came", () => {
		forkHearCreate(copy('1', 1));
		const mark = forkNewsMark();
		forkHearCreate(copy('2', 1));
		forkHearCreate(copy('3', 1, {channel_id: 'other'}));
		expect(forkHearUpdate(copy('1', 2))).toBe(true);
		expect(forkHearUpdate(copy('2', 4))).toBe(true);
		expect(since(mark)).toEqual(['v2', 'v4']);
		expect(forkNewsSince('c', mark).map(({createdAt}) => createdAt !== null && createdAt > mark)).toEqual([
			false,
			true,
		]);
		expect(since(forkNewsMark())).toEqual([]);
	});

	it('refuses an update announced after a newer one, and keeps the newer one', () => {
		const mark = forkNewsMark();
		expect(forkHearUpdate(copy('1', 3))).toBe(true);
		expect(forkHearUpdate(copy('1', 2))).toBe(false);
		expect(forkHearUpdate(copy('1', 3, {content: 'renamed'}))).toBe(true);
		forkHearCreate(copy('1', 1));
		expect(since(mark)).toEqual(['renamed']);
	});

	it('takes updates in the order they come when they name no version', () => {
		const mark = forkNewsMark();
		expect(forkHearUpdate(copy('1', undefined, {content: 'first'}))).toBe(true);
		expect(forkHearUpdate(copy('1', undefined, {content: 'second'}))).toBe(true);
		expect(since(mark)).toEqual(['second']);
	});

	it('carries the nonce over to a later copy, and nothing else that it leaves out', () => {
		const mark = forkNewsMark();
		forkHearCreate(copy('1', 1, {nonce: 'n', subprofile: {id: 'p'}}));
		forkHearUpdate(copy('1', 2));
		const [entry] = forkNewsSince('c', mark);
		expect(entry?.message.nonce).toBe('n');
		expect(entry?.message.subprofile).toBeUndefined();
	});

	it('forgets a deleted message and remembers its deletion', () => {
		const mark = forkNewsMark();
		forkHearCreate(copy('1', 1));
		forkRememberDeletedMessages('c', ['1']);
		expect(since(mark)).toEqual([]);
		expect(forkWasDeleted('c', '1')).toBe(true);
		expect(forkWasDeleted('other', '1')).toBe(false);
	});

	it('keeps the news of the last 500 messages', () => {
		const mark = forkNewsMark();
		for (let i = 0; i < 600; i++) forkHearCreate(copy(String(i), 1, {content: String(i)}));
		const kept = since(mark);
		expect(kept).toHaveLength(500);
		expect(kept[0]).toBe('100');
	});
});
