// SPDX-License-Identifier: AGPL-3.0-or-later

// Fork: the breached-password check identifies as Tyne's bot, not Fluxer's
// (fluxer_common/js/fluxer-constants/src/ForkUserAgent.ts, tyne-chat/tyne#1038).

import type {ApiContext} from '@app/api/ApiContext';
import {isPasswordPwned, resetPwnedPasswordCacheForTesting} from '@app/api/auth/AuthPassword';
import {getConfig} from '@app/api/Config';
import {createApiContext} from '@app/api/CreateApiContext';
import {type ApiTestHarness, createApiTestHarness} from '@app/api/test/ApiTestHarness';
import {server} from '@app/api/test/msw/server';
import {HttpResponse, http} from 'msw';
import {afterAll, beforeAll, beforeEach, describe, expect, test} from 'vitest';

describe("the server's outgoing user agent", () => {
	let harness: ApiTestHarness;
	let ctx: ApiContext;

	beforeAll(async () => {
		harness = await createApiTestHarness();
		ctx = createApiContext();
	});

	beforeEach(() => {
		resetPwnedPasswordCacheForTesting();
	});

	afterAll(async () => {
		await harness?.shutdown();
	});

	test('is Tynebot on the breached-password check', async () => {
		expect(getConfig().breachedPasswordCheck.enabled).toBe(true);
		const userAgents: Array<string | null> = [];
		server.use(
			http.get('https://api.pwnedpasswords.com/range/:prefix', ({request}) => {
				userAgents.push(request.headers.get('user-agent'));
				return HttpResponse.text('', {status: 200, headers: {'content-type': 'text/plain; charset=utf-8'}});
			}),
		);
		await expect(isPasswordPwned(ctx, 'correct horse battery staple')).resolves.toBe(false);
		expect(userAgents).toEqual(['Mozilla/5.0 (compatible; Tynebot/1.0; +https://tyne.chat)']);
	});
});
