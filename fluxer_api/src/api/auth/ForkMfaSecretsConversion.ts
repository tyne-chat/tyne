// SPDX-License-Identifier: AGPL-3.0-or-later

import {
	BACKUP_CODE_PREFIX,
	getMfaSecretKeys,
	hashBackupCode,
	isBackupCodeShaped,
	isSealedTotpSecret,
	type MfaSecretKeys,
	normalizeBackupCodeForHash,
	sealTotpSecret,
} from '@app/api/auth/ForkMfaSecrets';
import {
	MFA_CONVERSION_DONE,
	MFA_CONVERSION_ENTRY,
	MFA_KEY_CHECK_ENTRY,
	readMfaEntry,
	writeMfaEntryIfAbsent,
} from '@app/api/auth/ForkMfaStartupCheck';
import {createMfaBackupCode, type UserID} from '@app/api/BrandedTypes';
import {BatchBuilder, executeConditional, fetchPage} from '@app/api/database/CassandraQueryExecution';
import {Db} from '@app/api/database/CassandraTypes';
import type {MfaBackupCodeRow} from '@app/api/database/types/AuthTypes';
import type {UserRow} from '@app/api/database/types/UserTypes';
import {MfaBackupCodes, Users} from '@app/api/Tables';

/**
 * The one-off conversion of stored two-factor secrets to their protected forms (`ForkMfaSecrets.ts`), run once
 * with the API and worker stopped, before the release that reads only protected forms starts:
 *
 * 1. It records the key's check value, or refuses if the database was converted with another key.
 * 2. It reads every backup-code row and refuses, before any change, if a plain code does not normalise to a
 *    code's shape, so that no stored code silently stops working.
 * 3. For each user with plain codes, one batch replaces each plain row with its hash, keeping `consumed`.
 * 4. It seals each plain TOTP secret with a write conditioned on the plain value.
 * 5. It reads everything again and, if nothing plain is left, records that the conversion is done.
 *
 * It deletes nothing but the plain rows it replaces, a rerun touches only what is still plain, and it reports
 * counts only.
 */

const SCAN_PAGE = 500;
const ALL_BACKUP_CODES_CQL = MfaBackupCodes.selectCql();
const ALL_TOTP_SECRETS_CQL = Users.selectCql({columns: ['user_id', 'totp_secret']});

export interface MfaConversionReport {
	backupCodeUsers: number;
	backupCodesHashed: number;
	backupCodesAlreadyHashed: number;
	totpSecretsSealed: number;
	totpSecretsAlreadySealed: number;
	done: boolean;
}

export interface MfaConversionOutput {
	info(message: string): void;
}

export class MfaConversionRefusedError extends Error {
	constructor(message: string) {
		super(message);
		this.name = 'MfaConversionRefusedError';
	}
}

async function scanAll<T>(cql: string): Promise<Array<T>> {
	const rows: Array<T> = [];
	let pageState: string | null = null;
	do {
		const page: {rows: Array<T>; pageState: string | null} = await fetchPage<T>(
			cql,
			{},
			{pageSize: SCAN_PAGE, pageState},
		);
		rows.push(...page.rows);
		pageState = page.pageState;
	} while (pageState !== null);
	return rows;
}

interface StoredSecrets {
	plainCodesByUser: Map<string, Array<MfaBackupCodeRow>>;
	hashedCodes: number;
	oddCodes: number;
	plainTotpSecrets: Array<{userId: UserID; secret: string}>;
	sealedTotpSecrets: number;
}

async function readStoredSecrets(): Promise<StoredSecrets> {
	const plainCodesByUser = new Map<string, Array<MfaBackupCodeRow>>();
	let hashedCodes = 0;
	let oddCodes = 0;
	for (const row of await scanAll<MfaBackupCodeRow>(ALL_BACKUP_CODES_CQL)) {
		if (row.code.startsWith(BACKUP_CODE_PREFIX)) {
			hashedCodes++;
			continue;
		}
		if (!isBackupCodeShaped(normalizeBackupCodeForHash(row.code))) {
			oddCodes++;
			continue;
		}
		const key = row.user_id.toString();
		const userRows = plainCodesByUser.get(key) ?? [];
		userRows.push(row);
		plainCodesByUser.set(key, userRows);
	}
	const plainTotpSecrets: Array<{userId: UserID; secret: string}> = [];
	let sealedTotpSecrets = 0;
	for (const row of await scanAll<Pick<UserRow, 'user_id' | 'totp_secret'>>(ALL_TOTP_SECRETS_CQL)) {
		if (row.totp_secret === null || row.totp_secret === undefined) {
			continue;
		}
		if (isSealedTotpSecret(row.totp_secret)) {
			sealedTotpSecrets++;
		} else {
			plainTotpSecrets.push({userId: row.user_id, secret: row.totp_secret});
		}
	}
	return {plainCodesByUser, hashedCodes, oddCodes, plainTotpSecrets, sealedTotpSecrets};
}

function countPlainCodes(secrets: StoredSecrets): number {
	let count = 0;
	for (const rows of secrets.plainCodesByUser.values()) {
		count += rows.length;
	}
	return count;
}

async function recordKey(keys: MfaSecretKeys): Promise<void> {
	const recorded = await writeMfaEntryIfAbsent(MFA_KEY_CHECK_ENTRY, keys.checkValue);
	if (recorded !== keys.checkValue) {
		throw new MfaConversionRefusedError(
			'This database was converted with a different MFA secrets key; nothing was changed. Mount the key it was converted with.',
		);
	}
}

async function hashUserCodes(rows: Array<MfaBackupCodeRow>, keys: MfaSecretKeys): Promise<void> {
	const batch = new BatchBuilder();
	for (const row of rows) {
		const hash = await hashBackupCode(normalizeBackupCodeForHash(row.code), keys);
		batch.addPrepared(MfaBackupCodes.deleteByPk({user_id: row.user_id, code: row.code}));
		batch.addPrepared(
			MfaBackupCodes.insert({user_id: row.user_id, code: createMfaBackupCode(hash), consumed: row.consumed}),
		);
	}
	await batch.execute();
}

async function sealUserTotpSecret(userId: UserID, secret: string, keys: MfaSecretKeys): Promise<void> {
	const applied = await executeConditional(
		Users.conditionalPatchByPk(
			{user_id: userId},
			{totp_secret: Db.set(sealTotpSecret(userId, secret, keys))},
			{totp_secret: secret},
		),
	);
	if (!applied) {
		throw new MfaConversionRefusedError(
			'A TOTP secret changed while the conversion ran; stop the API and worker, then run it again.',
		);
	}
}

export async function runMfaSecretsConversion(
	output: MfaConversionOutput,
	keys: MfaSecretKeys = getMfaSecretKeys(),
): Promise<MfaConversionReport> {
	const existingKeyCheck = await readMfaEntry(MFA_KEY_CHECK_ENTRY);
	if (existingKeyCheck !== null && existingKeyCheck !== keys.checkValue) {
		throw new MfaConversionRefusedError(
			'This database was converted with a different MFA secrets key; nothing was changed. Mount the key it was converted with.',
		);
	}
	const before = await readStoredSecrets();
	output.info(
		`Found ${countPlainCodes(before)} plain backup codes for ${before.plainCodesByUser.size} users, ` +
			`${before.hashedCodes} already hashed; ${before.plainTotpSecrets.length} plain TOTP secrets, ` +
			`${before.sealedTotpSecrets} already sealed.`,
	);
	if (before.oddCodes > 0) {
		throw new MfaConversionRefusedError(
			`${before.oddCodes} stored backup codes are not shaped like a code; nothing was changed.`,
		);
	}
	await recordKey(keys);
	for (const rows of before.plainCodesByUser.values()) {
		await hashUserCodes(rows, keys);
	}
	for (const {userId, secret} of before.plainTotpSecrets) {
		await sealUserTotpSecret(userId, secret, keys);
	}
	const after = await readStoredSecrets();
	const remaining = countPlainCodes(after) + after.oddCodes + after.plainTotpSecrets.length;
	if (remaining > 0) {
		throw new MfaConversionRefusedError(
			`${remaining} plain values remain after the conversion; it is not marked done. Stop the API and worker, then run it again.`,
		);
	}
	const marker = await writeMfaEntryIfAbsent(MFA_CONVERSION_ENTRY, MFA_CONVERSION_DONE);
	const report: MfaConversionReport = {
		backupCodeUsers: before.plainCodesByUser.size,
		backupCodesHashed: countPlainCodes(before),
		backupCodesAlreadyHashed: before.hashedCodes,
		totpSecretsSealed: before.plainTotpSecrets.length,
		totpSecretsAlreadySealed: before.sealedTotpSecrets,
		done: marker === MFA_CONVERSION_DONE,
	};
	output.info(
		`Hashed ${report.backupCodesHashed} backup codes and sealed ${report.totpSecretsSealed} TOTP secrets; ` +
			`the conversion is ${report.done ? 'marked done' : 'NOT marked done'}.`,
	);
	return report;
}
