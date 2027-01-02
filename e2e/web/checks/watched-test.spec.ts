// SPDX-License-Identifier: AGPL-3.0-or-later

// Does a test fail for what its windows did (tyne-chat/tyne#1518)? `test.fail` passes only when its test fails, and the
// tests themselves have nothing else that could. page-errors.spec.ts asks the same of errors in the page.

import {type Page, test} from '../support/watched-test.js';

const ROW = '<div role="article" data-flx-message-id="1" data-flx-author-name="Ada">';

/** A page that looks like a channel, and says something else each time it loads when `isStable` is false. */
async function openChannel(page: Page, isStable: boolean, status = 200): Promise<void> {
	let loads = 0;
	await page.route('http://watched.test/**', async (route) => {
		if (new URL(route.request().url()).pathname.startsWith('/api/')) {
			await route.fulfill({status, json: {}});
			return;
		}
		loads += 1;
		const body = `<div data-flx="channel.messages.scroller-inner">${ROW}load ${isStable ? 1 : loads}</div></div>`;
		await route.fulfill({contentType: 'text/html', body});
	});
	await page.goto('http://watched.test/channels/10/20');
}

async function ask(page: Page, times: number): Promise<void> {
	await page.evaluate(async (count) => {
		await Promise.all(Array.from({length: count}, () => fetch('/api/v1/x').then((response) => response.text())));
	}, times);
}

test('a window that stays the same and asks little passes', async ({page}) => {
	await openChannel(page, true);
	await ask(page, 10);
});

test.fail('messages that a reload changes fail the test', async ({page}) => {
	await openChannel(page, false);
});

test.fail('so does an answer of 5xx', async ({page}) => {
	await openChannel(page, true, 503);
	await ask(page, 1);
});

test.fail('so does a flood of requests', async ({page}) => {
	await openChannel(page, true);
	await ask(page, 60);
});
