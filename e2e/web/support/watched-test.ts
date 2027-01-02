// SPDX-License-Identifier: AGPL-3.0-or-later

import {test as base, type WebError} from '@playwright/test';

export * from '@playwright/test';

function describePageError(webError: WebError): string {
	// What was thrown need not be an Error.
	const thrown: unknown = webError.error();
	const text = thrown instanceof Error ? thrown.stack || `${thrown.name}: ${thrown.message}` : String(thrown);
	return `${text}\n  on ${webError.page()?.url() ?? 'a closed page'}`;
}

/**
 * Playwright's `test`, which also fails when a page threw an error that nothing caught, or left a promise's
 * failure to nobody (tyne-chat/tyne#1517). Playwright itself lets such a test pass.
 *
 * It watches the browser and not one page, so windows that a test opens with `browser.newContext()` count too.
 * Errors that the app catches and logs do not.
 */
export const test = base.extend<{failOnPageErrors: undefined}, {pageErrors: Array<string>}>({
	pageErrors: [
		// biome-ignore lint/correctness/noEmptyPattern: Playwright reads from this pattern that the fixture needs no other.
		async ({}, use) => {
			await use([]);
		},
		{scope: 'worker'},
	],
	browser: [
		async ({browser, pageErrors}, use) => {
			browser.on('context', (context) => {
				context.on('weberror', (webError) => pageErrors.push(describePageError(webError)));
			});
			await use(browser);
		},
		{scope: 'worker'},
	],
	// Automatic fixtures start before the others and end after them, so this also sees what a page throws as it closes.
	failOnPageErrors: [
		async ({pageErrors}, use) => {
			pageErrors.length = 0;
			await use(undefined);
			if (pageErrors.length > 0) {
				throw new Error(`Errors that nothing in the page caught: ${pageErrors.length}\n\n${pageErrors.join('\n\n')}`);
			}
		},
		{auto: true},
	],
});
