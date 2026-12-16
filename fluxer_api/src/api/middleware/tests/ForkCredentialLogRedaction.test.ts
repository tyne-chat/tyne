// SPDX-License-Identifier: AGPL-3.0-or-later

import {
	isCredentialRoute,
	OMITTED_CREDENTIAL_BODY,
	responseBodyForValidationLog,
} from '@app/api/middleware/ForkCredentialLogRedaction';
import {describe, expect, it} from 'vitest';

describe('response-validation log on credential routes', () => {
	const body = {backup_codes: [{code: 'abcd-2345', consumed: false}]};

	it('leaves the body out on credential routes, with and without a version prefix', () => {
		for (const path of [
			'/users/@me/mfa/backup-codes',
			'/v1/users/@me/mfa/backup-codes',
			'/api/v1/users/@me/mfa/totp/enable',
			'/users/@me/mfa/webauthn/two-factor/',
			'/auth/login/mfa/totp',
			'/v1/auth/login',
			'/auth',
			'/users/@me/recovery-kit',
			'/v1/users/@me/recovery-kit',
		]) {
			expect(isCredentialRoute(path), path).toBe(true);
			expect(responseBodyForValidationLog(path, body), path).toBe(OMITTED_CREDENTIAL_BODY);
		}
	});

	it('keeps the body on other routes', () => {
		for (const path of [
			'/users/@me',
			'/v1/users/@me/settings',
			'/authors',
			'/users/@me/mfa-settings',
			'/channels/1/messages',
		]) {
			expect(isCredentialRoute(path), path).toBe(false);
			expect(responseBodyForValidationLog(path, body), path).toBe(body);
		}
	});
});
