// SPDX-License-Identifier: AGPL-3.0-or-later

// Fork: Tyne's API answers /dl/* with 404 instead of upstream's redirects to its package host
// (ForkDownloadController.ts, tyne-chat/tyne#1037). Through the whole app, since the fork's route
// answers only because it is registered before upstream's.

import {type ApiTestHarness, createApiTestHarness} from '@app/api/test/ApiTestHarness';
import {afterAll, beforeAll, beforeEach, describe, expect, test} from 'vitest';

describe('the download routes', () => {
	let harness: ApiTestHarness;

	beforeAll(async () => {
		harness = await createApiTestHarness();
	});

	beforeEach(async () => {
		await harness.reset();
	});

	afterAll(async () => {
		await harness?.shutdown();
	});

	test.each([
		['GET', '/dl/desktop/stable/linux/x64/latest'],
		['GET', '/dl/desktop/stable/win32/x64/latest/setup'],
		['HEAD', '/dl/desktop/stable/darwin/arm64/1.4.2/dmg'],
		['GET', '/dl/desktop/stable/linux/x64/latest/appimage.sha256'],
		['GET', '/dl/desktop/canary/linux/x64/1.4.2/appimage.zsync'],
	])('answer %s %s with 404 and no redirect', async (method, path) => {
		const response = await harness.requestJson({path, method});
		expect(response.status).toBe(404);
		expect(response.headers.get('location')).toBeNull();
	});
});
