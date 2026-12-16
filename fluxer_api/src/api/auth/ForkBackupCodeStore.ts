// SPDX-License-Identifier: AGPL-3.0-or-later

import type {ApiContext} from '@app/api/ApiContext';
import {
	hashBackupCode,
	isBackupCodeShaped,
	normalizeBackupCodeForHash,
	verifyBackupCodeHash,
} from '@app/api/auth/ForkMfaSecrets';
import {createMfaBackupCode, type UserID} from '@app/api/BrandedTypes';
import {BatchBuilder, executeConditional} from '@app/api/database/CassandraQueryExecution';
import {Db} from '@app/api/database/CassandraTypes';
import type {MfaBackupCodeRow} from '@app/api/database/types/AuthTypes';
import {MfaBackupCode} from '@app/api/models/MfaBackupCode';
import {MfaBackupCodes} from '@app/api/Tables';
import * as RandomUtils from '@app/api/utils/RandomUtils';

/**
 * Storage of backup codes as hashes (`ForkMfaSecrets.ts`). Kept free of service imports, because the code
 * repository and `AuthMfa` load it.
 *
 * - Issuing replaces the user's whole set in one transaction, so a set never grows past ten and a failed
 *   attempt costs at most one argon2 verify per unused code.
 * - Checking verifies the input against each unused hash and consumes the match with a conditional write, which
 *   only one of two concurrent uses can win.
 */

const SHEET_SIZE = 10;

interface BackupCodeLister {
	listMfaBackupCodes(userId: UserID): Promise<Array<MfaBackupCode>>;
}

/** Upstream's format (`AuthUtility.generateBackupCodes`): two groups of four, lower case. */
function drawBackupCodes(): Array<string> {
	return Array.from(
		{length: SHEET_SIZE},
		() => `${RandomUtils.randomString(4).toLowerCase()}-${RandomUtils.randomString(4).toLowerCase()}`,
	);
}

/** Ten codes whose normalised forms all differ: with a salt per row, two equal codes would be two usable rows. */
export function distinctBackupCodes(
	initial: Array<string>,
	draw: () => Array<string> = drawBackupCodes,
): Array<string> {
	const codes: Array<string> = [];
	const seen = new Set<string>();
	let pool = [...initial];
	while (codes.length < SHEET_SIZE) {
		if (pool.length === 0) {
			pool = draw();
		}
		const code = pool.shift() as string;
		const normalized = normalizeBackupCodeForHash(code);
		if (!isBackupCodeShaped(normalized) || seen.has(normalized)) {
			continue;
		}
		seen.add(normalized);
		codes.push(code);
	}
	return codes;
}

/**
 * Replaces the user's codes with new ones and returns them in plain text, for the one response that shows them.
 * Only their hashes are stored.
 */
export async function replaceMfaBackupCodes(
	lister: BackupCodeLister,
	userId: UserID,
	codes: Array<string>,
): Promise<Array<MfaBackupCode>> {
	const sheet = distinctBackupCodes(codes);
	const hashes = await Promise.all(sheet.map((code) => hashBackupCode(normalizeBackupCodeForHash(code))));
	const existing = await lister.listMfaBackupCodes(userId);
	const batch = new BatchBuilder();
	for (const row of existing) {
		batch.addPrepared(MfaBackupCodes.deleteByPk({user_id: userId, code: createMfaBackupCode(row.code)}));
	}
	for (const hash of hashes) {
		const row: MfaBackupCodeRow = {user_id: userId, code: createMfaBackupCode(hash), consumed: false};
		batch.addPrepared(MfaBackupCodes.insert(row));
	}
	await batch.execute();
	return sheet.map((code) => new MfaBackupCode({user_id: userId, code: createMfaBackupCode(code), consumed: false}));
}

/** Marks a stored code used. Only one concurrent caller can succeed, so a code works once. */
export async function consumeStoredBackupCode(userId: UserID, storedCode: string): Promise<boolean> {
	return executeConditional(
		MfaBackupCodes.conditionalPatchByPk(
			{user_id: userId, code: createMfaBackupCode(storedCode)},
			{consumed: Db.set(true)},
			{consumed: false},
		),
	);
}

/** Checks a backup code and consumes it. Only input shaped like a code reaches argon2. */
export async function verifyAndConsumeBackupCode(ctx: ApiContext, userId: UserID, code: string): Promise<boolean> {
	const normalized = normalizeBackupCodeForHash(code);
	if (!isBackupCodeShaped(normalized)) {
		return false;
	}
	const stored = await ctx.services.users.listMfaBackupCodes(userId);
	for (const backupCode of stored) {
		if (backupCode.consumed) {
			continue;
		}
		if (await verifyBackupCodeHash(backupCode.code, normalized)) {
			return ctx.services.users.consumeMfaBackupCode(userId, backupCode.code);
		}
	}
	return false;
}
