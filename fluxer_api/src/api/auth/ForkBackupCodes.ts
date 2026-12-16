// SPDX-License-Identifier: AGPL-3.0-or-later

import type {ApiContext} from '@app/api/ApiContext';
import {
	BackupCodesEmailChallengeRemovedError,
	BackupCodesNotViewableError,
	BackupCodesRequireTwoFactorError,
} from '@app/api/auth/ForkBackupCodeErrors';
import {emailCodeSudoAvailable} from '@app/api/auth/services/SudoMethods';
import type {User} from '@app/api/models/User';
import type {HonoEnv} from '@app/api/types/HonoEnv';
import {createMiddleware} from 'hono/factory';

/**
 * Which backup-code requests the routes accept. Backup codes are stored as hashes (`ForkBackupCodeStore.ts`):
 *
 * - existing codes cannot be shown again, only replaced;
 * - the email-code routes to backup codes are removed;
 * - an account that can only prove itself by email code (passwordless, without usable two-factor) cannot make
 *   codes. For it, codes would only be a second factor for SSO account linking, which a stolen session plus the
 *   mailbox could then mint. A sudo token earned by an email code is indistinguishable from any other, so the
 *   action itself is refused.
 */

/** Refuses, before sudo can spend a code, showing existing codes and making codes on an email-only account. */
export async function assertBackupCodesRequestAllowed(
	apiContext: ApiContext,
	user: User,
	body: {regenerate?: boolean},
): Promise<void> {
	if (body.regenerate !== true) {
		throw new BackupCodesNotViewableError();
	}
	const credentials = await apiContext.services.users.listWebAuthnCredentials(user.id);
	if (emailCodeSudoAvailable(user, credentials.length > 0)) {
		throw new BackupCodesRequireTwoFactorError();
	}
}

/** Answers the removed email-code routes, after the route's own rate limit and guards. */
export const BackupCodesEmailChallengeRemoved = createMiddleware<HonoEnv>(async () => {
	throw new BackupCodesEmailChallengeRemovedError();
});
