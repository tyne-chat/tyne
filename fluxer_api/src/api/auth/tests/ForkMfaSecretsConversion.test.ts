// SPDX-License-Identifier: AGPL-3.0-or-later

import {
	BACKUP_CODE_PREFIX,
	deriveMfaSecretKeys,
	getMfaSecretKeys,
	TOTP_SECRET_PREFIX,
} from '@app/api/auth/ForkMfaSecrets';
import {MfaConversionRefusedError, runMfaSecretsConversion} from '@app/api/auth/ForkMfaSecretsConversion';
import {
	assertMfaSecretsReady,
	MFA_CONVERSION_DONE,
	MFA_CONVERSION_ENTRY,
	MFA_KEY_CHECK_ENTRY,
	readMfaEntry,
	writeMfaEntryIfAbsent,
} from '@app/api/auth/ForkMfaStartupCheck';
import {
	createAuthHarness,
	createTestAccount,
	createTotpSecret,
	type LoginMfaResponse,
	loginUser,
	type TestAccount,
	totpCodeNow,
} from '@app/api/auth/tests/AuthTestUtils';
import {openStoredTotpSecretForTest, readStoredBackupCodes} from '@app/api/auth/tests/ForkMfaTestUtils';
import {createMfaBackupCode, createUserID} from '@app/api/BrandedTypes';
import {BatchBuilder} from '@app/api/database/CassandraQueryExecution';
import {getUserRepository} from '@app/api/middleware/ServiceSingletons';
import {MfaBackupCodes} from '@app/api/Tables';
import type {ApiTestHarness} from '@app/api/test/ApiTestHarness';
import {HTTP_STATUS} from '@app/api/test/TestConstants';
import {createBuilder, createBuilderWithoutAuth} from '@app/api/test/TestRequestBuilder';
import {UserRepository} from '@app/api/user/repositories/UserRepository';
import {afterAll, beforeAll, beforeEach, describe, expect, it} from 'vitest';

const PLAIN_CODES = [
	'abcd-1234',
	'efgh-5678',
	'ijkl-9012',
	'mnop-3456',
	'qrst-7890',
	'uvwx-1234',
	'yzab-5678',
	'cdef-9012',
	'ghij-3456',
	'klmn-7890',
];

const quiet = {info: () => {}};

interface LegacyAccount {
	account: TestAccount;
	secret: string;
}

/** An account as the release before the conversion stored it: plain codes (one used) and a plain TOTP secret. */
async function createLegacyAccount(
	harness: ApiTestHarness,
	codes: Array<string> = PLAIN_CODES,
): Promise<LegacyAccount> {
	const account = await createTestAccount(harness);
	const secret = createTotpSecret();
	await createBuilder(harness, account.token)
		.post('/users/@me/mfa/totp/enable')
		.body({secret, code: totpCodeNow(secret), password: account.password})
		.execute();
	const userId = createUserID(BigInt(account.userId));
	await getUserRepository().clearMfaBackupCodes(userId);
	const batch = new BatchBuilder();
	codes.forEach((code, index) => {
		batch.addPrepared(MfaBackupCodes.insert({user_id: userId, code: createMfaBackupCode(code), consumed: index === 0}));
	});
	await batch.execute();
	const user = await getUserRepository().findUniqueAssert(userId);
	await getUserRepository().patchUpsert(userId, {totp_secret: secret}, user.toRow());
	return {account, secret};
}

async function rawRows(userId: string) {
	return new UserRepository().listMfaBackupCodes(createUserID(BigInt(userId)));
}

async function rawTotpSecret(userId: string): Promise<string | null> {
	return (await getUserRepository().findUniqueAssert(createUserID(BigInt(userId)))).totpSecret;
}

async function mfaLoginStatus(harness: ApiTestHarness, account: TestAccount, code: string): Promise<number> {
	const login = (await loginUser(harness, {email: account.email, password: account.password})) as LoginMfaResponse;
	const {response} = await createBuilderWithoutAuth(harness)
		.post('/auth/login/mfa/totp')
		.body({ticket: login.ticket, code})
		.executeRaw();
	return response.status;
}

describe('MFA secrets conversion', () => {
	let harness: ApiTestHarness;
	beforeAll(async () => {
		harness = await createAuthHarness();
	});
	beforeEach(async () => {
		await harness.reset();
	});
	afterAll(async () => {
		await harness?.shutdown();
	});

	it('hashes plain codes keeping their state, seals TOTP secrets, and marks the database done', async () => {
		const legacy = await createLegacyAccount(harness);
		const report = await runMfaSecretsConversion(quiet);
		expect(report).toEqual({
			backupCodeUsers: 1,
			backupCodesHashed: 10,
			backupCodesAlreadyHashed: 0,
			totpSecretsSealed: 1,
			totpSecretsAlreadySealed: 0,
			done: true,
		});
		const rows = await rawRows(legacy.account.userId);
		expect(rows).toHaveLength(10);
		for (const row of rows) {
			expect(row.code.startsWith(BACKUP_CODE_PREFIX)).toBe(true);
		}
		const named = await readStoredBackupCodes(legacy.account.userId, PLAIN_CODES);
		expect(named.map((entry) => entry.code).sort()).toEqual([...PLAIN_CODES].sort());
		expect(named.filter((entry) => entry.consumed).map((entry) => entry.code)).toEqual([PLAIN_CODES[0]]);
		const sealed = await rawTotpSecret(legacy.account.userId);
		expect(sealed!.startsWith(TOTP_SECRET_PREFIX)).toBe(true);
		expect(openStoredTotpSecretForTest(legacy.account.userId, sealed)).toBe(legacy.secret);
		expect(await readMfaEntry(MFA_KEY_CHECK_ENTRY)).toBe(getMfaSecretKeys().checkValue);
		expect(await readMfaEntry(MFA_CONVERSION_ENTRY)).toBe(MFA_CONVERSION_DONE);
		await expect(assertMfaSecretsReady(getMfaSecretKeys(), true)).resolves.toBeUndefined();
	});

	it('leaves converted codes and secrets working as before', async () => {
		const legacy = await createLegacyAccount(harness);
		await runMfaSecretsConversion(quiet);
		expect(await mfaLoginStatus(harness, legacy.account, PLAIN_CODES[0]!)).toBe(HTTP_STATUS.BAD_REQUEST);
		expect(await mfaLoginStatus(harness, legacy.account, PLAIN_CODES[1]!.toUpperCase().replace('-', ''))).toBe(
			HTTP_STATUS.OK,
		);
		expect(await mfaLoginStatus(harness, legacy.account, PLAIN_CODES[1]!)).toBe(HTTP_STATUS.BAD_REQUEST);
		expect(await mfaLoginStatus(harness, legacy.account, totpCodeNow(legacy.secret))).toBe(HTTP_STATUS.OK);
	});

	it('changes nothing on a rerun', async () => {
		const legacy = await createLegacyAccount(harness);
		await runMfaSecretsConversion(quiet);
		const rows = (await rawRows(legacy.account.userId)).map((row) => row.code).sort();
		const sealed = await rawTotpSecret(legacy.account.userId);
		const report = await runMfaSecretsConversion(quiet);
		expect(report).toEqual({
			backupCodeUsers: 0,
			backupCodesHashed: 0,
			backupCodesAlreadyHashed: 10,
			totpSecretsSealed: 0,
			totpSecretsAlreadySealed: 1,
			done: true,
		});
		expect((await rawRows(legacy.account.userId)).map((row) => row.code).sort()).toEqual(rows);
		expect(await rawTotpSecret(legacy.account.userId)).toBe(sealed);
	});

	it('marks an empty database done', async () => {
		const report = await runMfaSecretsConversion(quiet);
		expect(report.done).toBe(true);
		expect(report.backupCodesHashed + report.totpSecretsSealed).toBe(0);
	});

	it('refuses, changing nothing, when a plain code is not shaped like a code', async () => {
		const legacy = await createLegacyAccount(harness, [...PLAIN_CODES.slice(0, 9), 'abc-123']);
		const other = await createLegacyAccount(harness);
		await expect(runMfaSecretsConversion(quiet)).rejects.toThrow(MfaConversionRefusedError);
		for (const {account, secret} of [legacy, other]) {
			for (const row of await rawRows(account.userId)) {
				expect(row.code.startsWith(BACKUP_CODE_PREFIX)).toBe(false);
			}
			expect(await rawTotpSecret(account.userId)).toBe(secret);
		}
		expect(await readMfaEntry(MFA_KEY_CHECK_ENTRY)).toBeNull();
		expect(await readMfaEntry(MFA_CONVERSION_ENTRY)).toBeNull();
	});

	it('refuses, changing nothing, when the database was converted with another key', async () => {
		const legacy = await createLegacyAccount(harness);
		const otherKey = deriveMfaSecretKeys(Buffer.alloc(32, 7));
		await writeMfaEntryIfAbsent(MFA_KEY_CHECK_ENTRY, otherKey.checkValue);
		await expect(runMfaSecretsConversion(quiet)).rejects.toThrow(/different MFA secrets key/);
		for (const row of await rawRows(legacy.account.userId)) {
			expect(row.code.startsWith(BACKUP_CODE_PREFIX)).toBe(false);
		}
		expect(await rawTotpSecret(legacy.account.userId)).toBe(legacy.secret);
		expect(await readMfaEntry(MFA_CONVERSION_ENTRY)).toBeNull();
	});
});
