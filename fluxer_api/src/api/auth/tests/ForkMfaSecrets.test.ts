// SPDX-License-Identifier: AGPL-3.0-or-later

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
	BACKUP_CODE_PREFIX,
	deriveMfaSecretKeys,
	FORK_DEV_MFA_SECRETS_KEY,
	getMfaSecretKeys,
	hashBackupCode,
	hashBackupCodeWithSaltForTesting,
	isBackupCodeShaped,
	loadMfaSecretKeys,
	normalizeBackupCodeForHash,
	openStoredTotpSecret,
	openTotpSecret,
	sealTotpSecret,
	sealTotpSecretWithNonceForTesting,
	TOTP_SECRET_PREFIX,
	verifyBackupCodeHash,
} from '@app/api/auth/ForkMfaSecrets';
import {afterAll, describe, expect, it} from 'vitest';

/** 32 bytes 0x00..0x1f, base64url without padding. */
const SEQ_KEY = 'AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8';

/**
 * Computed with Python's `cryptography` (HKDF-SHA-256 with an empty salt, HMAC-SHA-256, AES-256-GCM), not with
 * this module, so a change to an info string, the AAD or the layout fails here. The scripts are kept with the
 * design notes.
 */
const VECTORS = {
	dev: {
		master: FORK_DEV_MFA_SECRETS_KEY,
		pepper: '828c72323b89ddcf4d8125791a6aaba229b4ff92175e64921c1ba4508ca5e528',
		totpKey: 'ca9622dca8a0f7c3ad132f4dae8f652021bb000bdde0eb6445edaa265666e9a8',
		checkValue: '671805c0c3b774fff98bc06815120070339b76b44c45fe2be506d0f9e803a756',
		sealed: 'ts1:AAECAwQFBgcICQoLR0jdhgbFIepi5mpTVzZ0vywoD4fxY4ycyPMtis_QLBo',
	},
	seq: {
		master: SEQ_KEY,
		pepper: 'c7b31c662495f05b3ecc55f74be1b9b328cb47ef128284a1af1d571ee16aef02',
		totpKey: '08c2b2ae691e28a8f484c7dfee8dc846453fd6ef20ff2cea35d854789fc28287',
		checkValue: '4e12af00ed0046c68f3841e40af1b61a35b3635945bcc71aa53ecf18e053ad08',
		sealed: 'ts1:AAECAwQFBgcICQoLzlnTrBAbi3Cv9zROB7L_r_aYkYGMrnXh_oMc2HCjzpk',
	},
} as const;

const VECTOR_USER_ID = '1234567890123456789';
const VECTOR_TOTP_SECRET = 'JBSWY3DPEHPK3PXP';
const VECTOR_NONCE = Buffer.from([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]);

/**
 * Pins the stored backup-code format (prefix, argon2id parameters, pepper as the argon2 secret). Computed with
 * node-argon2 directly; no independent argon2 implementation with a secret was available.
 */
const SEQ_BACKUP_CODE_VECTOR =
	'bc1:$argon2id$v=19$m=19456,t=2,p=1$AAECAwQFBgcICQoLDA0ODw$T3CqRCDTxfE1x7saonhx/DCyzhRSmIlBSsIs/Q5BmTo';
const SEQ_BACKUP_CODE_WITHOUT_PEPPER =
	'bc1:$argon2id$v=19$m=19456,t=2,p=1$AAECAwQFBgcICQoLDA0ODw$HzJN4AGY50yBu9FULcyyBx/DCqNMI49SMQ7t2mY25bc';

function keysFor(master: string) {
	return deriveMfaSecretKeys(Buffer.from(master, 'base64url'));
}

const tempDirs: Array<string> = [];

function keyFile(contents: string): string {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fork-mfa-key-'));
	tempDirs.push(dir);
	const file = path.join(dir, 'mfa.key');
	fs.writeFileSync(file, contents);
	return file;
}

afterAll(() => {
	for (const dir of tempDirs) {
		fs.rmSync(dir, {recursive: true, force: true});
	}
});

describe('ForkMfaSecrets', () => {
	describe('key derivation', () => {
		for (const [name, vector] of Object.entries(VECTORS)) {
			it(`derives the pepper, TOTP key and check value of the ${name} key`, () => {
				const keys = keysFor(vector.master);
				expect(keys.pepper.toString('hex')).toBe(vector.pepper);
				expect(keys.totpKey.toString('hex')).toBe(vector.totpKey);
				expect(keys.checkValue).toBe(vector.checkValue);
			});
		}

		it('refuses a master key that is not 32 bytes', () => {
			expect(() => deriveMfaSecretKeys(Buffer.alloc(31))).toThrow(/32 bytes/);
			expect(() => deriveMfaSecretKeys(Buffer.alloc(33))).toThrow(/32 bytes/);
		});
	});

	describe('loading the key', () => {
		it('falls back to the development key outside production', () => {
			const keys = loadMfaSecretKeys({env: {}, production: false});
			expect(keys.checkValue).toBe(VECTORS.dev.checkValue);
		});

		it('takes an inline key outside production', () => {
			const keys = loadMfaSecretKeys({env: {FLUXER_MFA_SECRETS_KEY: SEQ_KEY}, production: false});
			expect(keys.checkValue).toBe(VECTORS.seq.checkValue);
		});

		it('reads the key file in production, ignoring a trailing newline', () => {
			const keys = loadMfaSecretKeys({
				env: {FLUXER_MFA_SECRETS_KEY_FILE: keyFile(`${SEQ_KEY}\n`)},
				production: true,
			});
			expect(keys.checkValue).toBe(VECTORS.seq.checkValue);
		});

		it('refuses an inline key in production', () => {
			expect(() => loadMfaSecretKeys({env: {FLUXER_MFA_SECRETS_KEY: SEQ_KEY}, production: true})).toThrow(
				/must not be set inline/,
			);
			expect(() =>
				loadMfaSecretKeys({
					env: {FLUXER_MFA_SECRETS_KEY: SEQ_KEY, FLUXER_MFA_SECRETS_KEY_FILE: keyFile(SEQ_KEY)},
					production: true,
				}),
			).toThrow(/must not be set inline/);
		});

		it('refuses to start production without a key file', () => {
			expect(() => loadMfaSecretKeys({env: {}, production: true})).toThrow(/_FILE must name/);
			expect(() => loadMfaSecretKeys({env: {FLUXER_MFA_SECRETS_KEY_FILE: '  '}, production: true})).toThrow(
				/_FILE must name/,
			);
		});

		it('refuses an unreadable or empty key file in production', () => {
			expect(() =>
				loadMfaSecretKeys({
					env: {FLUXER_MFA_SECRETS_KEY_FILE: path.join(os.tmpdir(), 'fork-mfa-key-missing', 'mfa.key')},
					production: true,
				}),
			).toThrow(/could not read/);
			expect(() => loadMfaSecretKeys({env: {FLUXER_MFA_SECRETS_KEY_FILE: keyFile('\n')}, production: true})).toThrow(
				/_FILE must name/,
			);
		});

		it('refuses the development key in production', () => {
			expect(() =>
				loadMfaSecretKeys({
					env: {FLUXER_MFA_SECRETS_KEY_FILE: keyFile(FORK_DEV_MFA_SECRETS_KEY)},
					production: true,
				}),
			).toThrow(/development key/);
		});

		it('refuses malformed keys', () => {
			for (const bad of [`${SEQ_KEY}=`, SEQ_KEY.slice(0, -1), `${SEQ_KEY}A`, 'not a key!', SEQ_KEY.replace('A', '+')]) {
				expect(() => loadMfaSecretKeys({env: {FLUXER_MFA_SECRETS_KEY: bad}, production: false}), bad).toThrow(
					/FLUXER_MFA_SECRETS_KEY must/,
				);
			}
		});

		it('uses the development key in tests', () => {
			expect(getMfaSecretKeys().checkValue).toBe(VECTORS.dev.checkValue);
		});
	});

	describe('backup codes', () => {
		it('normalises to lower-case letters and digits, and accepts only eight of them', () => {
			expect(normalizeBackupCodeForHash('  ABcd-23 45 ')).toBe('abcd2345');
			expect(isBackupCodeShaped('abcd2345')).toBe(true);
			for (const bad of ['', 'abcd234', 'abcd23456', 'abcd-234', 'ABCD2345', 'abcd234é']) {
				expect(isBackupCodeShaped(bad), bad).toBe(false);
			}
		});

		it('stores the pinned format', async () => {
			const salt = Buffer.from([...Array(16).keys()]);
			const stored = await hashBackupCodeWithSaltForTesting('abcd2345', salt, keysFor(SEQ_KEY));
			expect(stored).toBe(SEQ_BACKUP_CODE_VECTOR);
			expect(stored).not.toBe(SEQ_BACKUP_CODE_WITHOUT_PEPPER);
			expect(await verifyBackupCodeHash(SEQ_BACKUP_CODE_VECTOR, 'abcd2345', keysFor(SEQ_KEY))).toBe(true);
		});

		it('verifies only the right code with the right pepper', async () => {
			const keys = keysFor(SEQ_KEY);
			const stored = await hashBackupCode('abcd2345', keys);
			expect(stored.startsWith(`${BACKUP_CODE_PREFIX}$argon2id$`)).toBe(true);
			expect(stored).not.toContain('abcd2345');
			expect(await verifyBackupCodeHash(stored, 'abcd2345', keys)).toBe(true);
			expect(await verifyBackupCodeHash(stored, 'abcd2346', keys)).toBe(false);
			expect(await verifyBackupCodeHash(stored, 'abcd2345', keysFor(FORK_DEV_MFA_SECRETS_KEY))).toBe(false);
			expect(await verifyBackupCodeHash(SEQ_BACKUP_CODE_WITHOUT_PEPPER, 'abcd2345', keys)).toBe(false);
		});

		it('salts each hash', async () => {
			const keys = keysFor(SEQ_KEY);
			expect(await hashBackupCode('abcd2345', keys)).not.toBe(await hashBackupCode('abcd2345', keys));
		});

		it('never matches a stored value that is not a hash', async () => {
			const keys = keysFor(SEQ_KEY);
			expect(await verifyBackupCodeHash('abcd2345', 'abcd2345', keys)).toBe(false);
			expect(await verifyBackupCodeHash('abcd-2345', 'abcd2345', keys)).toBe(false);
			expect(await verifyBackupCodeHash(`${BACKUP_CODE_PREFIX}garbage`, 'abcd2345', keys)).toBe(false);
		});
	});

	describe('TOTP secrets', () => {
		for (const [name, vector] of Object.entries(VECTORS)) {
			it(`seals in the pinned format with the ${name} key`, () => {
				const keys = keysFor(vector.master);
				expect(sealTotpSecretWithNonceForTesting(VECTOR_USER_ID, VECTOR_TOTP_SECRET, VECTOR_NONCE, keys)).toBe(
					vector.sealed,
				);
				expect(openTotpSecret(VECTOR_USER_ID, vector.sealed, keys)).toBe(VECTOR_TOTP_SECRET);
			});
		}

		it('uses a fresh nonce for every seal', () => {
			const keys = keysFor(SEQ_KEY);
			const first = sealTotpSecret(VECTOR_USER_ID, VECTOR_TOTP_SECRET, keys);
			const second = sealTotpSecret(VECTOR_USER_ID, VECTOR_TOTP_SECRET, keys);
			expect(first.startsWith(TOTP_SECRET_PREFIX)).toBe(true);
			expect(first).not.toBe(second);
			expect(first).not.toContain(VECTOR_TOTP_SECRET);
			expect(openTotpSecret(VECTOR_USER_ID, first, keys)).toBe(VECTOR_TOTP_SECRET);
			expect(openTotpSecret(BigInt(VECTOR_USER_ID), second, keys)).toBe(VECTOR_TOTP_SECRET);
		});

		it('opens a secret only for the user it was sealed for, with the key it was sealed with', () => {
			const keys = keysFor(SEQ_KEY);
			expect(openTotpSecret('1234567890123456788', VECTORS.seq.sealed, keys)).toBeNull();
			expect(openTotpSecret(VECTOR_USER_ID, VECTORS.seq.sealed, keysFor(FORK_DEV_MFA_SECRETS_KEY))).toBeNull();
		});

		it('refuses a changed, cut or unsealed value', () => {
			const keys = keysFor(SEQ_KEY);
			const raw = Buffer.from(VECTORS.seq.sealed.slice(TOTP_SECRET_PREFIX.length), 'base64url');
			for (let index = 0; index < raw.length; index++) {
				const changed = Buffer.from(raw);
				changed.writeUInt8(changed.readUInt8(index) ^ 0x01, index);
				expect(
					openTotpSecret(VECTOR_USER_ID, `${TOTP_SECRET_PREFIX}${changed.toString('base64url')}`, keys),
				).toBeNull();
			}
			expect(
				openTotpSecret(VECTOR_USER_ID, `${TOTP_SECRET_PREFIX}${raw.subarray(0, 28).toString('base64url')}`, keys),
			).toBeNull();
			expect(openTotpSecret(VECTOR_USER_ID, VECTOR_TOTP_SECRET, keys)).toBeNull();
			expect(openTotpSecret(VECTOR_USER_ID, TOTP_SECRET_PREFIX, keys)).toBeNull();
		});

		it('opens the stored secret only for a six-digit code', () => {
			const sealed = sealTotpSecret(VECTOR_USER_ID, VECTOR_TOTP_SECRET);
			expect(openStoredTotpSecret(VECTOR_USER_ID, sealed, '123456')).toBe(VECTOR_TOTP_SECRET);
			for (const code of ['abcd-2345', 'abcd2345', '12345', '1234567', ' 123456', '']) {
				expect(openStoredTotpSecret(VECTOR_USER_ID, sealed, code), code).toBeNull();
			}
			expect(openStoredTotpSecret(VECTOR_USER_ID, null, '123456')).toBeNull();
		});

		it('fails closed for a stored secret that is not sealed', () => {
			expect(openStoredTotpSecret(VECTOR_USER_ID, VECTOR_TOTP_SECRET, '123456')).toBeNull();
		});
	});
});
