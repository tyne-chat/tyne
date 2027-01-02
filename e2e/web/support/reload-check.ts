// SPDX-License-Identifier: AGPL-3.0-or-later

// Does a window show the messages that a fresh start would show (tyne-chat/tyne#1518)? What a window learnt live, from
// answers and events in whatever order they came, has to equal what the server tells a window that knows nothing.
// fluxer_app/formal/ has the same rule as a model; this asks it of the real app and the real server.

import {expect, type Page} from '@playwright/test';

/** How long the list may take to come to rest, and a reloaded one to show the same. */
const REST_TIMEOUT = 10_000;

export interface MessageRow {
	id: string;
	/** What is compared, by name: author, text, reactions and marks. */
	shown: Record<string, string>;
	/** A row that only this window has: not sent yet, refused, a note of the app's own, or open for editing. */
	isLocal: boolean;
}

export interface MessageList {
	/** Which list on the page: the channel's own, or the thread open beside it, which repeats the message it began with. */
	place: 'channel' | 'thread';
	rows: Array<MessageRow>;
	/** Whether the list ends with the channel's newest message, as far as the window knows. */
	isAtPresent: boolean;
}

/** The message lists on screen: the channel's, and that of a thread open beside it. */
export async function readMessageLists(page: Page): Promise<Array<MessageList>> {
	return await page.evaluate(() => {
		const scrollers = '[data-flx="channel.messages.scroller-inner"]';
		const notCompared = [
			// Depends on the row before, which a reload may not have loaded; the author is compared by attribute.
			'[data-flx^="channel.user-message.message-author-info"]',
			// Drawn while the pointer is over the row.
			'[data-flx^="channel.message-action-bar."]',
			'[data-flx^="channel.user-message.message-avatar"]',
			'[data-flx^="channel.user-message.message-timestamp"]',
		].join(',');
		const local = [
			'[data-flx^="channel.user-message.render-failed-footer"]',
			'[data-flx^="channel.user-message.system-message-dismiss-button"]',
			'[data-flx^="channel.editing-message-input"]',
			'textarea',
		].join(',');
		const reactions = '[data-flx="channel.message-reactions.message-reaction-item.reaction-button.click"]';

		const textOf = (root: Element): string => {
			const copy = root.cloneNode(true) as Element;
			for (const element of copy.querySelectorAll(notCompared)) element.remove();
			// "2 seconds ago" goes on counting.
			for (const time of copy.querySelectorAll('time')) time.textContent = time.dateTime;
			// Emoji and pictures are images: their names stand for them.
			for (const image of copy.querySelectorAll('img')) image.replaceWith(` ${image.alt} `);
			return (copy.textContent ?? '').replace(/\s+/g, ' ').trim();
		};

		return [...document.querySelectorAll(scrollers)].map((scroller): MessageList => {
			const wrapper = scroller.closest('[data-flx="channel.messages.messages-wrapper"]') ?? scroller;
			const articles = [...scroller.querySelectorAll<HTMLElement>('[role="article"][data-flx-message-id]')];
			// A thread's first row holds the message that the thread began with, as a row of its own with the same id.
			const rows = articles.filter((row) => row.parentElement?.closest('[role="article"]') == null);
			return {
				place: scroller.closest('[data-flx="threads.thread-side-panel.panel"]') === null ? 'channel' : 'thread',
				isAtPresent: wrapper.querySelector('[data-flx="channel.messages.jump-to-present-bar"]') === null,
				rows: rows.map((row) => {
					const marks = row.dataset;
					const buttons = [...row.querySelectorAll(reactions)];
					const reactionTexts = buttons.map(
						(button) => `${textOf(button)}${button.ariaPressed === 'true' ? ' (mine)' : ''}`,
					);
					return {
						id: marks.flxMessageId ?? '',
						isLocal: row.querySelector(local) !== null || !/^\d+$/.test(marks.flxMessageId ?? ''),
						shown: {
							author: marks.flxAuthorName ?? '',
							text: textOf(row),
							reactions: reactionTexts.join(', '),
							edited: marks.flxEdited ?? '',
							pinned: marks.flxPinned ?? '',
							reply: marks.flxReply ?? '',
							mentioned: marks.flxMentioned ?? '',
						},
					};
				}),
			};
		});
	});
}

/** By id and not by place, since the order may be what is wrong. */
function idsInOrder(rows: ReadonlyArray<MessageRow>): Array<bigint> {
	return rows.map(({id}) => BigInt(id)).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

/**
 * What differs between a list before a reload and after it. A reload loads one page, so only the stretch that both
 * lists cover counts; it reaches to the channel's end when both do.
 */
export function compareMessageLists(before: MessageList, after: MessageList): Array<string> {
	const local = new Set([...before.rows, ...after.rows].filter((row) => row.isLocal).map((row) => row.id));
	const sentBefore = before.rows.filter((row) => !local.has(row.id));
	const sentAfter = after.rows.filter((row) => !local.has(row.id));
	const idsBefore = idsInOrder(sentBefore);
	const idsAfter = idsInOrder(sentAfter);
	const starts = [idsBefore[0], idsAfter[0]];
	const ends = [before.isAtPresent ? undefined : idsBefore.at(-1), after.isAtPresent ? undefined : idsAfter.at(-1)];
	const isCovered = ({id}: MessageRow) =>
		starts.every((start) => start === undefined || BigInt(id) >= start) &&
		ends.every((end) => end === undefined || BigInt(id) <= end);

	const rowsBefore = sentBefore.filter(isCovered);
	const rowsAfter = sentAfter.filter(isCovered);
	const byIdBefore = new Map(rowsBefore.map((row) => [row.id, row]));
	const byIdAfter = new Map(rowsAfter.map((row) => [row.id, row]));
	const found: Array<string> = [];
	for (const row of rowsBefore) {
		if (!byIdAfter.has(row.id)) found.push(`${row.id} was shown, and is gone after a reload: "${row.shown.text}"`);
	}
	for (const row of rowsAfter) {
		const earlier = byIdBefore.get(row.id);
		if (earlier === undefined) {
			found.push(`${row.id} was missing, and is there after a reload: "${row.shown.text}"`);
			continue;
		}
		for (const [name, now] of Object.entries(row.shown)) {
			if (earlier.shown[name] !== now) {
				found.push(`${row.id}, ${name}: "${earlier.shown[name]}", and after a reload "${now}"`);
			}
		}
	}
	const order = (rows: ReadonlyArray<MessageRow>, other: ReadonlyMap<string, MessageRow>) =>
		rows.filter((row) => other.has(row.id)).map((row) => row.id);
	const orderBefore = order(rowsBefore, byIdAfter).join(', ');
	const orderAfter = order(rowsAfter, byIdBefore).join(', ');
	if (orderBefore !== orderAfter) found.push(`order ${orderBefore}, and after a reload ${orderAfter}`);
	return found.map((text) => `in the ${before.place}: ${text}`);
}

/** The lists once they stopped changing, with no request on its way; null when that never came. */
async function readListsAtRest(page: Page, isIdle: () => boolean): Promise<Array<MessageList> | null> {
	let last = '';
	let lists: Array<MessageList> = [];
	return await expect(async () => {
		lists = await readMessageLists(page);
		const now = JSON.stringify(lists);
		const isSame = now === last;
		last = now;
		expect(isSame && isIdle()).toBe(true);
	})
		.toPass({timeout: REST_TIMEOUT, intervals: [500]})
		.then(
			() => lists,
			() => null,
		);
}

function addressOfChannel(page: Page): string | undefined {
	return /^\/channels\/[^/]+\/(\d+)/.exec(new URL(page.url()).pathname)?.[1];
}

/** Reloads a window that shows a channel, and says what it showed wrongly before. Throws when it could not compare. */
export async function compareWithReload(page: Page, isIdle: () => boolean): Promise<Array<string>> {
	const channelId = addressOfChannel(page);
	const messages = page.locator('[data-flx="channel.messages.scroller-inner"]').first();
	// A forum, a voice channel, a loading screen that never went away: nothing to compare.
	if (channelId === undefined || !(await messages.isVisible())) return [];
	const before = await readListsAtRest(page, isIdle);
	if (before === null) throw new Error(`channel ${channelId}: the messages never came to rest`);

	await page.reload();
	const isBack = await messages.waitFor({state: 'visible', timeout: REST_TIMEOUT}).then(
		() => true,
		() => false,
	);
	if (!isBack || addressOfChannel(page) !== channelId) throw new Error(`channel ${channelId}: not open after a reload`);
	// At rest, and not as soon as it is equal: the app may first draw what it kept from before the reload.
	const after = await readListsAtRest(page, isIdle);
	if (after === null) throw new Error(`channel ${channelId}: the messages never came to rest after a reload`);
	return before.flatMap((list) => {
		const same = after.find((candidate) => candidate.place === list.place);
		// A thread that was open beside the channel may stay closed after a reload.
		return same === undefined ? [] : compareMessageLists(list, same);
	});
}
