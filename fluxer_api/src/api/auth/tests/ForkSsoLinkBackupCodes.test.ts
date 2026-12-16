// SPDX-License-Identifier: AGPL-3.0-or-later

import {
	createAuthHarness,
	createTestAccount,
	disableSso,
	enableSso,
	setUserACLs,
	type TestAccount,
} from '@app/api/auth/tests/AuthTestUtils';
import type {ApiTestHarness} from '@app/api/test/ApiTestHarness';
import {createBuilder, createBuilderWithoutAuth} from '@app/api/test/TestRequestBuilder';
import {afterAll, afterEach, beforeAll, beforeEach, describe, expect, it} from 'vitest';

/**
 * Backup codes are stored as hashes, and none is deleted because an account lacks two-factor flags: linking an
 * SSO identity to an account that holds codes still asks for one, and accepts it.
 */
describe('SSO linking with backup codes stored as hashes', () => {
	let harness: ApiTestHarness;
	let admin: TestAccount;
	beforeAll(async () => {
		harness = await createAuthHarness();
	});
	beforeEach(async () => {
		await harness.reset();
		admin = await setUserACLs(harness, await createTestAccount(harness), [
			'admin:authenticate',
			'instance:config:update',
			'instance:config:view',
		]);
	});
	afterEach(async () => {
		await disableSso(harness, admin.token);
	});
	afterAll(async () => {
		await harness?.shutdown();
	});

	it('asks an account with backup codes but no two-factor for a code, and links with it', async () => {
		const account = await createTestAccount(harness);
		const issued = await createBuilder<{backup_codes: Array<{code: string}>}>(harness, account.token)
			.post('/users/@me/mfa/backup-codes')
			.body({regenerate: true, password: account.password})
			.execute();
		await enableSso(harness, admin.token);
		const start = await createBuilderWithoutAuth<{state: string; client_binding: string}>(harness)
			.post('/auth/sso/start')
			.body({redirect_to: '/channels/@me'})
			.execute();
		const challenge = await createBuilderWithoutAuth<{mfa: boolean; backup_codes: boolean; ticket: string}>(harness)
			.post('/auth/sso/complete')
			.body({code: account.email, state: start.state, client_binding: start.client_binding})
			.execute();
		expect(challenge).toMatchObject({mfa: true, backup_codes: true});
		expect(challenge).not.toHaveProperty('token');
		const linked = await createBuilderWithoutAuth<{user_id: string}>(harness)
			.post('/auth/login/mfa/totp')
			.body({ticket: challenge.ticket, code: issued.backup_codes[0]!.code})
			.execute();
		expect(linked.user_id).toBe(account.userId);
	});
});
