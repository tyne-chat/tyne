// SPDX-License-Identifier: AGPL-3.0-or-later

// Does the suite notice floods and server errors (tyne-chat/tyne#1518)? The pages and answers here are made up.

import {expect, type Page, test} from '@playwright/test';
import {busiestSecond, RequestWatch} from '../support/request-watch.js';

async function openPage(page: Page, statusOf: (path: string) => number): Promise<RequestWatch> {
	await page.context().route('http://watched.test/**', async (route) => {
		const {pathname} = new URL(route.request().url());
		if (pathname === '/') await route.fulfill({contentType: 'text/html', body: '<p>watched</p>'});
		else await route.fulfill({status: statusOf(pathname), json: {}});
	});
	const watch = new RequestWatch(page.context());
	await page.goto('http://watched.test/');
	return watch;
}

async function ask(page: Page, path: string, times: number): Promise<void> {
	await page.evaluate(
		async ([url, count]) => {
			await Promise.all(Array.from({length: count}, () => fetch(url).then((response) => response.text())));
		},
		[path, times] as const,
	);
}

test('reports more requests in a second than the API allows', async ({page}) => {
	const watch = await openPage(page, () => 200);
	await ask(page, '/api/v1/members', 50);
	expect(watch.findFloods()).toEqual([]);
	await ask(page, '/api/v1/members', 10);
	await expect(() => expect(watch.findFloods().join()).toContain('API requests within a second')).toPass();
	expect(watch.findFloods().join()).toContain('× GET /api/v1/members');
});

test('reports a request that is sent again and again although it is refused', async ({page}) => {
	const watch = await openPage(page, (path) => (path === '/api/v1/refused' ? 403 : 200));
	await ask(page, '/api/v1/refused', 5);
	await ask(page, '/api/v1/fine', 20);
	expect(watch.findFloods()).toEqual([]);
	await ask(page, '/api/v1/refused', 1);
	await expect(() =>
		expect(watch.findFloods()).toEqual(['GET /api/v1/refused was refused 6 times (403) and sent again']),
	).toPass();
});

test('reports answers of 5xx, and no others', async ({page}) => {
	const watch = await openPage(page, (path) => (path === '/media/broken' ? 502 : 404));
	await ask(page, '/media/broken', 2);
	await ask(page, '/api/v1/unknown', 1);
	await expect(() => expect(watch.findServerErrors()).toEqual(['502 for GET /media/broken (2 times)'])).toPass();
});

test('counts any second, and not each full one', () => {
	const at = (startedAt: number) => ({text: 'GET /api/v1/x', startedAt});
	expect(busiestSecond([at(1900), at(0), at(900), at(1000), at(1100)]).map(({startedAt}) => startedAt)).toEqual([
		900, 1000, 1100,
	]);
	expect(busiestSecond([])).toEqual([]);
});
