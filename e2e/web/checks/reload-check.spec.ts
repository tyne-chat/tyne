// SPDX-License-Identifier: AGPL-3.0-or-later

// Does the suite notice messages that look different after a reload (tyne-chat/tyne#1518)? The pages are made up, with
// the attributes that the app gives its rows.

import {expect, type Page, test} from '@playwright/test';
import {compareWithReload} from '../support/reload-check.js';

interface Row {
	id: string;
	text?: string;
	author?: string;
	/** Further content of the row. */
	inside?: string;
}

const CHANNEL = '20';
const UNSENT = '<div data-flx="channel.user-message.render-failed-footer">Could not send</div>';
const JUMP_TO_PRESENT = '<div data-flx="channel.messages.jump-to-present-bar"></div>';

const HOVER_BAR =
	'<div data-flx="channel.message-action-bar.message-action-bar-core.action-bar-container"><img alt="thumbsup"></div>';

function draw(rows: ReadonlyArray<Row>, below = ''): string {
	const articles = rows.map(
		({id, text = `message ${id}`, author = 'Ada', inside = ''}) =>
			`<div role="article" data-flx-message-id="${id}" data-flx-channel-id="${CHANNEL}" data-flx-author-name="${author}">` +
			`<span data-flx="channel.user-message.message-timestamp">${Math.random()}</span><p>${text}</p>${inside}</div>`,
	);
	return (
		'<div data-flx="channel.messages.messages-wrapper"><div data-flx="channel.messages.scroller-inner">' +
		`<h1>Start</h1>${articles.join('')}</div>${below}</div>`
	);
}

function reaction(count: number, isMine: boolean): string {
	const name = 'channel.message-reactions.message-reaction-item.reaction-button.click';
	return `<button data-flx="${name}" aria-pressed="${isMine}"><img alt="👍">${count}</button>`;
}

/** Shows one page, and another from the first reload on. */
async function differences(page: Page, before: string, after: string): Promise<Array<string>> {
	let isReloaded = false;
	await page.route('http://watched.test/**', async (route) => {
		const body = `<meta charset="utf-8">${isReloaded ? after : before}`;
		isReloaded = true;
		await route.fulfill({contentType: 'text/html', body});
	});
	await page.goto(`http://watched.test/channels/10/${CHANNEL}`);
	return await compareWithReload(page, () => true);
}

test('the same messages are no difference, whatever the time and the pointer add to them', async ({page}) => {
	const rows = (ago: string, bar: string) => [
		{id: '1', text: `sent <time datetime="2027-01-02T05:55:00Z">${ago}</time>`},
		{id: '2', inside: reaction(1, true) + bar},
	];
	const before = draw(rows('1 second ago', HOVER_BAR));
	expect(await differences(page, before, draw(rows('2 seconds ago', '')))).toEqual([]);
});

test('keeps a thread apart from its channel, which both show the message that it began with', async ({page}) => {
	const begin = '<div role="article" data-flx-message-id="2" data-flx-author-name="Bea">begin</div>';
	const thread = `<div data-flx="threads.thread-side-panel.panel">${draw([{id: '2', inside: begin}, {id: '5'}])}</div>`;
	const channel = draw([{id: '2', author: 'Bea', text: 'begin', inside: 'the thread'}, {id: '3'}]);
	expect(await differences(page, channel + thread, thread + channel)).toEqual([]);
});

test('finds a message that only one of them has', async ({page}) => {
	const found = await differences(page, draw([{id: '1'}, {id: '2'}]), draw([{id: '1'}, {id: '3'}]));
	expect(found).toEqual([
		expect.stringContaining('2 was shown, and is gone after a reload'),
		expect.stringContaining('3 was missing, and is there after a reload'),
	]);
});

test('finds another text, author or reaction', async ({page}) => {
	const found = await differences(
		page,
		draw([
			{id: '1', text: 'old'},
			{id: '2', author: 'Ada'},
			{id: '3', inside: reaction(1, false)},
		]),
		draw([
			{id: '1', text: 'new'},
			{id: '2', author: 'Bea'},
			{id: '3', inside: reaction(1, true)},
		]),
	);
	expect(found).toEqual([
		expect.stringContaining('1, text: "old", and after a reload "new"'),
		expect.stringContaining('2, author: "Ada", and after a reload "Bea"'),
		expect.stringContaining('3, reactions: "👍 1", and after a reload "👍 1 (mine)"'),
	]);
});

test('finds another order', async ({page}) => {
	const found = await differences(
		page,
		draw([{id: '2'}, {id: '1'}, {id: '3'}]),
		draw([{id: '1'}, {id: '2'}, {id: '3'}]),
	);
	expect(found.join()).toContain('order');
});

test('finds messages where there were none', async ({page}) => {
	const found = await differences(page, draw([]), draw([{id: '1'}]));
	expect(found).toEqual([expect.stringContaining('1 was missing')]);
});

test('leaves out what a reload does not load, and what only this window has', async ({page}) => {
	const before = [{id: '1'}, {id: '2'}, {id: '3'}, {id: '4', inside: UNSENT}, {id: 'nonce-5'}];
	expect(await differences(page, draw(before), draw([{id: '2'}, {id: '3'}]))).toEqual([]);
});

test('leaves out what is newer than the end of a list that stops early', async ({page}) => {
	const before = draw([{id: '1'}, {id: '2'}], JUMP_TO_PRESENT);
	expect(await differences(page, before, draw([{id: '1'}, {id: '2'}, {id: '3'}]))).toEqual([]);
});
