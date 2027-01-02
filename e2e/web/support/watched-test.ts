// SPDX-License-Identifier: AGPL-3.0-or-later

import {type BrowserContext, test as base, type WebError} from '@playwright/test';
import {compareWithReload} from './reload-check.js';
import {RequestWatch} from './request-watch.js';

export * from '@playwright/test';

type Check = 'uncaught error' | 'server error' | 'too many requests' | 'different after a reload' | 'not compared';

interface Finding {
	check: Check;
	text: string;
}

/** A window that a slow machine did not get ready in time says nothing about the app, so it is only reported. */
const ONLY_REPORTED: Check = 'not compared';

/** What the reload at the end may take beyond the time that the test has. */
const RELOAD_TIME = 30_000;

function describePageError(webError: WebError): string {
	// What was thrown need not be an Error.
	const thrown: unknown = webError.error();
	const text = thrown instanceof Error ? thrown.stack || `${thrown.name}: ${thrown.message}` : String(thrown);
	return `${text}\n  on ${webError.page()?.url() ?? 'a closed page'}`;
}

function hasFailed(): boolean {
	const info = base.info();
	return info.errors.length > 0 || info.status !== 'passed';
}

/** Watches a context from its first page on, and asks the last questions before it closes. */
function watch(context: BrowserContext, findings: Array<Finding>): void {
	const requests = new RequestWatch(context);
	context.on('weberror', (webError) => findings.push({check: 'uncaught error', text: describePageError(webError)}));

	// Specs close the contexts that they opened, and Playwright the test's own, both through this method.
	const close = context.close.bind(context);
	context.close = async (options) => {
		const add = (check: Check, texts: ReadonlyArray<string>) => findings.push(...texts.map((text) => ({check, text})));
		// What the test did, without the reload below.
		add('server error', requests.findServerErrors());
		add('too many requests', requests.findFloods());
		if (!hasFailed()) {
			base.setTimeout(base.info().timeout + RELOAD_TIME);
			for (const page of context.pages()) {
				await compareWithReload(page, () => requests.isIdle).then(
					(found) => add('different after a reload', found),
					(error: unknown) => add('not compared', [String(error)]),
				);
			}
		}
		await close(options);
	};
}

function describeFindings(findings: ReadonlyArray<Finding>): string {
	return findings.map(({check, text}) => `[${check}] ${text}`).join('\n\n');
}

/**
 * Playwright's `test`, with checks that every test gets without asking, in every window that it opens, also with
 * `browser.newContext()` (tyne-chat/tyne#1517, #1518):
 *
 * - an error that nothing in the page caught, or a promise that failed with nobody handling it. Errors that the app
 *   catches and logs do not count;
 * - an answer of 5xx;
 * - more requests in a second than the API allows, or one sent again and again although it is refused;
 * - messages that look different after a reload.
 *
 * Playwright itself lets a test pass with any of these.
 */
export const test = base.extend<{reportFindings: undefined}, {findings: Array<Finding>}>({
	findings: [
		// biome-ignore lint/correctness/noEmptyPattern: Playwright reads from this pattern that the fixture needs no other.
		async ({}, use) => {
			await use([]);
		},
		{scope: 'worker'},
	],
	browser: [
		async ({browser, findings}, use) => {
			browser.on('context', (context) => watch(context, findings));
			await use(browser);
		},
		{scope: 'worker'},
	],
	// Automatic fixtures start before the others and end after them, so this also sees what a page throws as it closes.
	reportFindings: [
		async ({findings}, use, testInfo) => {
			findings.length = 0;
			await use(undefined);
			const reported = findings.filter(({check}) => check === ONLY_REPORTED);
			for (const {check, text} of reported) testInfo.annotations.push({type: check, description: text});
			if (reported.length > 0) console.warn(`⚠️ ${testInfo.title}\n${describeFindings(reported)}`);
			const failing = findings.filter(({check}) => check !== ONLY_REPORTED);
			if (failing.length > 0)
				throw new Error(
					`Problems that the test itself did not look for: ${failing.length}\n\n${describeFindings(failing)}`,
				);
		},
		{auto: true},
	],
});
