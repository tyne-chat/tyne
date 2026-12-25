// SPDX-License-Identifier: AGPL-3.0-or-later
// Fork: the parts of a move (tyne-chat/tyne#984) that need no database: links and mentions pointed at the new place,
// a row under its new channel, and a stored file's key there.
import type {ChannelID, GuildID, MessageID, UserID} from '@app/api/BrandedTypes';
import type {MessageRow} from '@app/api/database/types/MessageTypes';
import {movedKey, movedRow, rewriteLinks} from '@app/api/discord_import/ImportMove';
import {describe, expect, it} from 'vitest';

const ORIGIN = 'https://temple.example';
const OLD = {channelId: '700', path: '50/700'};
const NEW = {channelId: '900', path: '60/900'};
const DM = {channelId: '901', path: '@me/901'};

describe('rewriteLinks', () => {
	it('points links to the channel and its messages at the new place', () => {
		expect(rewriteLinks(`see ${ORIGIN}/channels/50/700 and ${ORIGIN}/channels/50/700/123`, OLD, NEW, [ORIGIN])).toBe(
			`see ${ORIGIN}/channels/60/900 and ${ORIGIN}/channels/60/900/123`,
		);
	});

	it('leaves a channel whose id starts with the same digits alone', () => {
		const other = `${ORIGIN}/channels/50/7001/5`;
		expect(rewriteLinks(other, OLD, NEW, [ORIGIN])).toBe(other);
	});

	it('points a mention at the new channel, and a mention of a DM becomes a link', () => {
		expect(rewriteLinks('in <#700> now', OLD, NEW, [ORIGIN])).toBe('in <#900> now');
		expect(rewriteLinks('in <#700> now', OLD, DM, [ORIGIN])).toBe(`in ${ORIGIN}/channels/@me/901 now`);
		expect(rewriteLinks('in <#7001>', OLD, NEW, [ORIGIN])).toBe('in <#7001>');
	});

	it('takes every host the instance answers on', () => {
		expect(
			rewriteLinks('https://a.example/channels/50/700 https://b.example/channels/50/700/', OLD, NEW, [
				'https://a.example',
				'https://b.example/',
			]),
		).toBe('https://a.example/channels/60/900 https://b.example/channels/60/900/');
	});

	it('moves a thread link to its new parent', () => {
		const from = {channelId: '800', path: '50/700/threads/800'};
		const to = {channelId: '800', path: '60/900/threads/800'};
		expect(rewriteLinks(`${ORIGIN}/channels/50/700/threads/800/5`, from, to, [ORIGIN])).toBe(
			`${ORIGIN}/channels/60/900/threads/800/5`,
		);
	});
});

describe('movedRow', () => {
	const row = {
		channel_id: 700n as ChannelID,
		bucket: 1,
		message_id: 5n as MessageID,
		author_id: 1n as UserID,
		content: 'hello',
		message_reference: {channel_id: 700n as ChannelID, message_id: 4n as MessageID, guild_id: 50n as GuildID, type: 0},
		embeds: [{type: 'rich', image: {url: 'https://media.example/attachments/700/9/cat.png', width: 1}}],
		message_snapshots: null,
	} as unknown as MessageRow;

	it('puts the row, a same-channel reply and the files Tyne hosts for it under the new channel', () => {
		const next = movedRow(row, 700n as ChannelID, 900n as ChannelID, 60n as GuildID);
		expect(next.channel_id).toBe(900n);
		expect(next.message_reference).toEqual({channel_id: 900n, message_id: 4n, guild_id: 60n, type: 0});
		expect(JSON.stringify(next.embeds)).toContain('/attachments/900/9/cat.png');
		expect(next.content).toBe('hello');
	});

	it('leaves a forward of a message elsewhere pointing where it was', () => {
		const forward = {...row, message_reference: {...row.message_reference!, channel_id: 333n as ChannelID, type: 1}};
		expect(movedRow(forward, 700n as ChannelID, 900n as ChannelID, null).message_reference?.channel_id).toBe(333n);
	});

	it('keeps bigints in what it rewrites', () => {
		const snap = {
			...row,
			message_snapshots: [{attachments: [{attachment_id: 9n, filename: 'a.png'}]}],
		} as unknown as MessageRow;
		const next = movedRow(snap, 700n as ChannelID, 900n as ChannelID, null);
		const [first] = (next.message_snapshots ?? []) as unknown as Array<{attachments: Array<{attachment_id: bigint}>}>;
		expect(typeof first!.attachments[0]!.attachment_id).toBe('bigint');
	});

	it('keeps the dates and mentions of a forward and of its previews', () => {
		const sent = new Date('2025-01-02T03:04:05.678Z');
		const snapshots = [
			{
				content: 'https://media.example/attachments/700/9/cat.png',
				timestamp: sent,
				edited_timestamp: sent,
				mention_users: new Set([1n]),
				mention_roles: new Set([2n]),
				mention_channels: new Set([3n]),
				embeds: [{type: 'rich', timestamp: sent}],
			},
		];
		const embeds = [{type: 'rich', timestamp: sent, children: [{type: 'rich', timestamp: sent}]}];
		const next = movedRow(
			{...row, embeds, message_snapshots: snapshots} as unknown as MessageRow,
			700n as ChannelID,
			900n as ChannelID,
			null,
		);
		expect(next.embeds).toStrictEqual(embeds);
		expect(next.message_snapshots).toStrictEqual([
			{...snapshots[0], content: 'https://media.example/attachments/900/9/cat.png'},
		]);
	});
});

describe('movedKey', () => {
	it('names the new channel in a stored file key', () => {
		expect(movedKey('attachments/700/9/cat.png', 700n as ChannelID, 900n as ChannelID)).toBe(
			'attachments/900/9/cat.png',
		);
		expect(movedKey('attachment-covers/700/9', 700n as ChannelID, 900n as ChannelID)).toBe('attachment-covers/900/9');
	});
});

describe('rewriteLinks for a channel people made', () => {
	it('moves only links to the moved messages; the channel and the rest of its messages stay', () => {
		const text = `${ORIGIN}/channels/50/700 ${ORIGIN}/channels/50/700/5 ${ORIGIN}/channels/50/700/6 <#700>`;
		expect(rewriteLinks(text, OLD, NEW, [ORIGIN], new Set(['5']))).toBe(
			`${ORIGIN}/channels/50/700 ${ORIGIN}/channels/60/900/5 ${ORIGIN}/channels/50/700/6 <#700>`,
		);
	});
});
