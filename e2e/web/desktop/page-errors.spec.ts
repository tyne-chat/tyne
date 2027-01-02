// SPDX-License-Identifier: AGPL-3.0-or-later

// Does the suite notice an error that nothing in the page catches (tyne-chat/tyne#1517)? `test.fail` passes only
// when its test fails, and the tests themselves have nothing else that could.

import {type Page, test} from '../support/watched-test.js';

async function throwLater(page: Page): Promise<void> {
	await page.evaluate(
		() =>
			new Promise<void>((resolve) => {
				setTimeout(() => {
					setTimeout(resolve, 0);
					throw new Error('thrown on purpose');
				}, 0);
			}),
	);
}

test.fail('an error that nothing catches fails the test', async ({page}) => {
	await throwLater(page);
});

test.fail('so does a promise whose failure nobody handles', async ({page}) => {
	await page.evaluate(() => {
		void Promise.reject(new Error('rejected on purpose'));
	});
});

test.fail('so does an error in a window that the test opened itself', async ({browser}) => {
	const context = await browser.newContext();
	await throwLater(await context.newPage());
	await context.close();
});

test('an error that the page catches does not', async ({page}) => {
	await page.evaluate(async () => {
		await Promise.reject(new Error('caught')).catch(() => undefined);
	});
});
