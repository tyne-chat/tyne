// SPDX-License-Identifier: AGPL-3.0-or-later

import {normalizeBackupCodeForHash, openTotpSecret, verifyBackupCodeHash} from '@app/api/auth/ForkMfaSecrets';
import {createUserID} from '@app/api/BrandedTypes';
import type {ApiTestHarness} from '@app/api/test/ApiTestHarness';
import {createBuilder} from '@app/api/test/TestRequestBuilder';
import {UserRepository} from '@app/api/user/repositories/UserRepository';

export interface StoredBackupCode {
	code: string;
	consumed: boolean;
}

/**
 * The API shows backup codes only in the response that issues them, and stores only their hashes. Tests that
 * check which codes are stored or used read the rows, naming each by the issued code its hash matches; a row
 * that matches none keeps its stored value.
 */
export async function readStoredBackupCodes(
	userId: string,
	issued: ReadonlyArray<string> = [],
): Promise<Array<StoredBackupCode>> {
	const rows = await new UserRepository().listMfaBackupCodes(createUserID(BigInt(userId)));
	return Promise.all(
		rows.map(async (row) => {
			for (const code of issued) {
				if (await verifyBackupCodeHash(row.code, normalizeBackupCodeForHash(code))) {
					return {code, consumed: row.consumed};
				}
			}
			return {code: row.code, consumed: row.consumed};
		}),
	);
}

/** As readStoredBackupCodes, for a test that holds only the account's token. */
export async function readStoredBackupCodesForToken(
	harness: ApiTestHarness,
	token: string,
	issued: ReadonlyArray<string> = [],
): Promise<Array<StoredBackupCode>> {
	const me = await createBuilder<{id: string}>(harness, token).get('/users/@me').execute();
	return readStoredBackupCodes(me.id, issued);
}

/** The TOTP secret a stored value seals, or null when the value is empty or not sealed for this user. */
export function openStoredTotpSecretForTest(userId: bigint | string, stored: string | null | undefined): string | null {
	return stored == null ? null : openTotpSecret(userId, stored);
}
