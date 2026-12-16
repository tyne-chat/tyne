// SPDX-License-Identifier: AGPL-3.0-or-later

import {BACKUP_CODE_PREFIX, getMfaSecretKeys, sealTotpSecret, TOTP_SECRET_PREFIX} from '@app/api/auth/ForkMfaSecrets';
import {
	assertMfaSecretsReady,
	MFA_CONVERSION_DONE,
	MFA_CONVERSION_ENTRY,
	MFA_KEY_CHECK_ENTRY,
	readMfaEntry,
	writeMfaEntryIfAbsent,
} from '@app/api/auth/ForkMfaStartupCheck';
import {
	clearTestEmails,
	createAuthHarness,
	createEmailCodeSudoBody,
	createTestAccount,
	createTotpSecret,
	type LoginMfaResponse,
	listTestEmails,
	loginUser,
	type TestAccount,
	totpCodeNow,
} from '@app/api/auth/tests/AuthTestUtils';
import {openStoredTotpSecretForTest, readStoredBackupCodes} from '@app/api/auth/tests/ForkMfaTestUtils';
import {
	createSudoWebAuthnBody,
	createWebAuthnDevice,
	registerWebAuthnCredential,
	setWebAuthnTwoFactor,
} from '@app/api/auth/tests/WebAuthnTestUtils';
import {createUserID} from '@app/api/BrandedTypes';
import {getUserRepository} from '@app/api/middleware/ServiceSingletons';
import type {ApiTestHarness} from '@app/api/test/ApiTestHarness';
import {HTTP_STATUS} from '@app/api/test/TestConstants';
import {createBuilder, createBuilderWithoutAuth} from '@app/api/test/TestRequestBuilder';
import {UserRepository} from '@app/api/user/repositories/UserRepository';
import {afterAll, beforeAll, beforeEach, describe, expect, it} from 'vitest';

interface BackupCodesResponse {
	backup_codes: Array<{code: string; consumed: boolean}>;
}

async function enableTotp(harness: ApiTestHarness, account: TestAccount, secret: string): Promise<Array<string>> {
	const enabled = await createBuilder<BackupCodesResponse>(harness, account.token)
		.post('/users/@me/mfa/totp/enable')
		.body({secret, code: totpCodeNow(secret), password: account.password})
		.execute();
	return enabled.backup_codes.map((entry) => entry.code);
}

async function startMfaLogin(harness: ApiTestHarness, account: TestAccount): Promise<string> {
	const login = (await loginUser(harness, {email: account.email, password: account.password})) as LoginMfaResponse;
	expect(login.mfa).toBe(true);
	return login.ticket;
}

async function mfaLoginStatus(harness: ApiTestHarness, ticket: string, code: string): Promise<number> {
	const {response} = await createBuilderWithoutAuth(harness)
		.post('/auth/login/mfa/totp')
		.body({ticket, code})
		.executeRaw();
	return response.status;
}

async function storedRows(userId: string) {
	return new UserRepository().listMfaBackupCodes(createUserID(BigInt(userId)));
}

async function dropPassword(userId: string): Promise<void> {
	const user = await getUserRepository().findUniqueAssert(createUserID(BigInt(userId)));
	await getUserRepository().patchUpsert(user.id, {password_hash: null}, user.toRow());
}

async function setStoredTotpSecret(userId: string, value: string): Promise<void> {
	const user = await getUserRepository().findUniqueAssert(createUserID(BigInt(userId)));
	await getUserRepository().patchUpsert(user.id, {totp_secret: value}, user.toRow());
}

describe('Protected two-factor secrets', () => {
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

	describe('backup codes', () => {
		it('stores only hashes of the codes it shows once', async () => {
			const account = await createTestAccount(harness);
			const codes = await enableTotp(harness, account, createTotpSecret());
			expect(codes).toHaveLength(10);
			expect(new Set(codes.map((code) => code.replace('-', ''))).size).toBe(10);
			const rows = await storedRows(account.userId);
			expect(rows).toHaveLength(10);
			for (const row of rows) {
				expect(row.code.startsWith(`${BACKUP_CODE_PREFIX}$argon2id$`)).toBe(true);
				for (const code of codes) {
					expect(row.code).not.toContain(code);
					expect(row.code).not.toContain(code.replace('-', ''));
				}
			}
			const named = await readStoredBackupCodes(account.userId, codes);
			expect(named.map((entry) => entry.code).sort()).toEqual([...codes].sort());
		});

		it('accepts each code once', async () => {
			const account = await createTestAccount(harness);
			const codes = await enableTotp(harness, account, createTotpSecret());
			expect(await mfaLoginStatus(harness, await startMfaLogin(harness, account), codes[3]!)).toBe(HTTP_STATUS.OK);
			expect(await mfaLoginStatus(harness, await startMfaLogin(harness, account), codes[3]!)).toBe(
				HTTP_STATUS.BAD_REQUEST,
			);
			const named = await readStoredBackupCodes(account.userId, codes);
			expect(named.filter((entry) => entry.consumed).map((entry) => entry.code)).toEqual([codes[3]!]);
		});

		it('refuses to show existing codes, before sudo can spend a code', async () => {
			const account = await createTestAccount(harness);
			const codes = await enableTotp(harness, account, createTotpSecret());
			for (const body of [{regenerate: false}, {regenerate: false, mfa_method: 'totp', mfa_code: codes[0]!}]) {
				await createBuilder(harness, account.token)
					.post('/users/@me/mfa/backup-codes')
					.body(body)
					.expect(HTTP_STATUS.BAD_REQUEST, 'BACKUP_CODES_NOT_VIEWABLE')
					.execute();
			}
			const named = await readStoredBackupCodes(account.userId, codes);
			expect(named.every((entry) => !entry.consumed)).toBe(true);
			expect(named).toHaveLength(10);
		});

		it('replaces the whole set when it regenerates', async () => {
			const account = await createTestAccount(harness);
			const secret = createTotpSecret();
			const first = await enableTotp(harness, account, secret);
			const regenerated = await createBuilder<BackupCodesResponse>(harness, account.token)
				.post('/users/@me/mfa/backup-codes')
				.body({regenerate: true, mfa_method: 'totp', mfa_code: totpCodeNow(secret)})
				.execute();
			const second = regenerated.backup_codes.map((entry) => entry.code);
			expect(second).toHaveLength(10);
			const named = await readStoredBackupCodes(account.userId, [...first, ...second]);
			expect(named.map((entry) => entry.code).sort()).toEqual([...second].sort());
			expect(await mfaLoginStatus(harness, await startMfaLogin(harness, account), first[0]!)).toBe(
				HTTP_STATUS.BAD_REQUEST,
			);
			expect(await mfaLoginStatus(harness, await startMfaLogin(harness, account), second[0]!)).toBe(HTTP_STATUS.OK);
		});

		it('issues a fresh sheet when TOTP is turned on after passkey two-factor', async () => {
			const account = await createTestAccount(harness);
			const device = createWebAuthnDevice();
			await registerWebAuthnCredential(harness, account.token, device, () => ({password: account.password}));
			const enabled = await setWebAuthnTwoFactor(
				harness,
				account.token,
				true,
				await createSudoWebAuthnBody(harness, account.token, device),
			);
			const passkeySheet = enabled.backup_codes!.map((entry) => entry.code);
			const secret = createTotpSecret();
			const totpSheet = await createBuilder<BackupCodesResponse>(harness, account.token)
				.post('/users/@me/mfa/totp/enable')
				.body({
					secret,
					code: totpCodeNow(secret),
					...(await createSudoWebAuthnBody(harness, account.token, device)),
				})
				.execute();
			const fresh = totpSheet.backup_codes.map((entry) => entry.code);
			expect(fresh).toHaveLength(10);
			const named = await readStoredBackupCodes(account.userId, [...passkeySheet, ...fresh]);
			expect(named.map((entry) => entry.code).sort()).toEqual([...fresh].sort());
		});

		it('issues a fresh sheet when passkey two-factor is turned on after TOTP', async () => {
			const account = await createTestAccount(harness);
			const device = createWebAuthnDevice();
			const secret = createTotpSecret();
			const totpSheet = await createBuilder<BackupCodesResponse>(harness, account.token)
				.post('/users/@me/mfa/totp/enable')
				.body({secret, code: totpCodeNow(secret), password: account.password})
				.execute();
			await registerWebAuthnCredential(harness, account.token, device, () => ({
				mfa_method: 'totp',
				mfa_code: totpCodeNow(secret),
			}));
			const enabled = await setWebAuthnTwoFactor(
				harness,
				account.token,
				true,
				await createSudoWebAuthnBody(harness, account.token, device),
			);
			const fresh = enabled.backup_codes!.map((entry) => entry.code);
			expect(fresh).toHaveLength(10);
			const named = await readStoredBackupCodes(account.userId, [
				...totpSheet.backup_codes.map((entry) => entry.code),
				...fresh,
			]);
			expect(named.map((entry) => entry.code).sort()).toEqual([...fresh].sort());
		});

		it('refuses codes to an account that can prove itself only by email code, before sudo', async () => {
			const account = await createTestAccount(harness);
			await dropPassword(account.userId);
			await createBuilder(harness, account.token)
				.post('/users/@me/mfa/backup-codes')
				.body({regenerate: true})
				.expect(HTTP_STATUS.FORBIDDEN, 'BACKUP_CODES_REQUIRE_TWO_FACTOR')
				.execute();
			const sudo = await createEmailCodeSudoBody(harness, account);
			await createBuilder(harness, account.token)
				.post('/users/@me/mfa/backup-codes')
				.body({regenerate: true, ...sudo})
				.expect(HTTP_STATUS.FORBIDDEN, 'BACKUP_CODES_REQUIRE_TWO_FACTOR')
				.execute();
			expect(await storedRows(account.userId)).toHaveLength(0);
		});

		it('still lets an account with a password regenerate after proving sudo', async () => {
			const account = await createTestAccount(harness);
			const regenerated = await createBuilder<BackupCodesResponse>(harness, account.token)
				.post('/users/@me/mfa/backup-codes')
				.body({regenerate: true, password: account.password})
				.execute();
			expect(regenerated.backup_codes).toHaveLength(10);
		});

		it('answers every email challenge route with not found, and sends nothing', async () => {
			const account = await createTestAccount(harness);
			await enableTotp(harness, account, createTotpSecret());
			await clearTestEmails(harness);
			const routes: Array<[string, Record<string, unknown>]> = [
				['/users/@me/mfa/backup-codes/challenge', {}],
				['/users/@me/mfa/backup-codes/challenge/resend', {ticket: 'ticket'}],
				['/users/@me/mfa/backup-codes/challenge/verify', {ticket: 'ticket', code: 'ABCD-EFGH'}],
				['/users/@me/mfa/backup-codes/challenge/regenerate', {ticket: 'ticket', proof: 'proof'}],
			];
			for (const [path, body] of routes) {
				for (const prefix of ['', '/v1']) {
					await createBuilder(harness, account.token)
						.post(`${prefix}${path}`)
						.body(body)
						.expect(HTTP_STATUS.NOT_FOUND, 'BACKUP_CODES_EMAIL_CHALLENGE_REMOVED')
						.execute();
				}
			}
			expect(await listTestEmails(harness, {recipient: account.email})).toHaveLength(0);
		});
	});

	describe('TOTP secrets', () => {
		it('stores the secret sealed and still signs in, proves sudo and turns off with it', async () => {
			const account = await createTestAccount(harness);
			const secret = createTotpSecret();
			await enableTotp(harness, account, secret);
			const user = await getUserRepository().findUniqueAssert(createUserID(BigInt(account.userId)));
			expect(user.totpSecret!.startsWith(TOTP_SECRET_PREFIX)).toBe(true);
			expect(user.totpSecret).not.toContain(secret);
			expect(openStoredTotpSecretForTest(user.id, user.totpSecret)).toBe(secret);
			expect(await mfaLoginStatus(harness, await startMfaLogin(harness, account), totpCodeNow(secret))).toBe(
				HTTP_STATUS.OK,
			);
			await createBuilder(harness, account.token)
				.post('/users/@me/mfa/backup-codes')
				.body({regenerate: true, mfa_method: 'totp', mfa_code: totpCodeNow(secret)})
				.execute();
			await createBuilder(harness, account.token)
				.post('/users/@me/mfa/totp/disable')
				.body({code: totpCodeNow(secret), mfa_method: 'totp', mfa_code: totpCodeNow(secret)})
				.expect(HTTP_STATUS.NO_CONTENT)
				.execute();
			const disabled = await getUserRepository().findUniqueAssert(createUserID(BigInt(account.userId)));
			expect(disabled.totpSecret).toBeNull();
		});

		it('refuses TOTP codes, and keeps backup codes working, when the stored secret cannot be opened', async () => {
			const account = await createTestAccount(harness);
			const secret = createTotpSecret();
			const codes = await enableTotp(harness, account, secret);
			const otherUserSeal = sealTotpSecret('1', secret);
			for (const stored of [secret, otherUserSeal, `${TOTP_SECRET_PREFIX}AAAA`]) {
				await setStoredTotpSecret(account.userId, stored);
				expect(await mfaLoginStatus(harness, await startMfaLogin(harness, account), totpCodeNow(secret))).toBe(
					HTTP_STATUS.BAD_REQUEST,
				);
			}
			expect(await mfaLoginStatus(harness, await startMfaLogin(harness, account), codes[0]!)).toBe(HTTP_STATUS.OK);
		});
	});

	describe('start-up check', () => {
		it('lets a process outside production start without the conversion', async () => {
			await expect(assertMfaSecretsReady(getMfaSecretKeys(), false)).resolves.toBeUndefined();
		});

		it('refuses production until the conversion has recorded the key and finished', async () => {
			const keys = getMfaSecretKeys();
			await expect(assertMfaSecretsReady(keys, true)).rejects.toThrow(/conversion has not run/);
			expect(await writeMfaEntryIfAbsent(MFA_KEY_CHECK_ENTRY, keys.checkValue)).toBe(keys.checkValue);
			await expect(assertMfaSecretsReady(keys, true)).rejects.toThrow(/conversion has not run/);
			expect(await writeMfaEntryIfAbsent(MFA_CONVERSION_ENTRY, MFA_CONVERSION_DONE)).toBe(MFA_CONVERSION_DONE);
			await expect(assertMfaSecretsReady(keys, true)).resolves.toBeUndefined();
		});

		it('refuses production with a key other than the one the database was converted with', async () => {
			const keys = getMfaSecretKeys();
			await writeMfaEntryIfAbsent(MFA_KEY_CHECK_ENTRY, 'f'.repeat(64));
			await writeMfaEntryIfAbsent(MFA_CONVERSION_ENTRY, MFA_CONVERSION_DONE);
			await expect(assertMfaSecretsReady(keys, true)).rejects.toThrow(/does not match/);
		});

		it('keeps the first value written', async () => {
			expect(await writeMfaEntryIfAbsent(MFA_KEY_CHECK_ENTRY, 'a'.repeat(64))).toBe('a'.repeat(64));
			expect(await writeMfaEntryIfAbsent(MFA_KEY_CHECK_ENTRY, 'b'.repeat(64))).toBe('a'.repeat(64));
			expect(await readMfaEntry(MFA_KEY_CHECK_ENTRY)).toBe('a'.repeat(64));
		});
	});
});
