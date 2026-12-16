// SPDX-License-Identifier: AGPL-3.0-or-later

import crypto from 'node:crypto';
import {Config} from '@app/api/Config';
import {Logger} from '@app/api/Logger';
import {readEnvValue} from '@fluxer/config/src/config_loader/EnvironmentOverrides';
import argon2 from 'argon2';

/**
 * Protected storage of two-factor secrets: backup codes as argon2id hashes with a pepper, and TOTP secrets
 * encrypted with AES-256-GCM. Both keys come from one master key that is kept outside the database.
 *
 * The master key is 32 random bytes, written as base64url without padding. In production it is read only from
 * the file named by `FLUXER_MFA_SECRETS_KEY_FILE`: an inline `FLUXER_MFA_SECRETS_KEY` would sit in `.env`, which
 * backups copy. Outside production a missing key falls back to the committed development key below, which
 * production refuses.
 *
 * The formats are permanent once written: changing a prefix, an info string or a parameter makes the stored
 * values unreadable. Test vectors in `ForkMfaSecrets.test.ts` pin them.
 */

export const BACKUP_CODE_PREFIX = 'bc1:';
export const TOTP_SECRET_PREFIX = 'ts1:';

const KEY_ENV = 'FLUXER_MFA_SECRETS_KEY';
const KEY_BYTES = 32;
const PEPPER_INFO = 'tyne mfa backup-code pepper v1';
const TOTP_KEY_INFO = 'tyne mfa totp-secret aes-gcm v1';
const CHECK_KEY_INFO = 'tyne mfa key check v1';
const CHECK_MESSAGE = 'tyne mfa key check v1';
const TOTP_AAD_PREFIX = 'tyne:users.totp_secret:1:';
const NONCE_BYTES = 12;
const TAG_BYTES = 16;

/** Development and test key. Public on purpose; production refuses it. */
export const FORK_DEV_MFA_SECRETS_KEY = '5qzb8qyxz3VOuvl4BGglh1giV4ZTUEDt4DqOxa_ZGFA';

const BACKUP_CODE_ARGON2_OPTIONS = {
	type: argon2.argon2id,
	memoryCost: 19456,
	timeCost: 2,
	parallelism: 1,
	hashLength: 32,
} as const;

const TEST_BACKUP_CODE_ARGON2_OPTIONS = {
	type: argon2.argon2id,
	memoryCost: 1024,
	timeCost: 1,
	parallelism: 1,
	hashLength: 32,
} as const;

export interface MfaSecretKeys {
	readonly pepper: Buffer;
	readonly totpKey: Buffer;
	readonly checkValue: string;
}

export interface MfaSecretsKeySource {
	readonly env: NodeJS.ProcessEnv;
	readonly production: boolean;
}

let cachedKeys: MfaSecretKeys | null = null;

function deriveKey(masterKey: Buffer, info: string): Buffer {
	return Buffer.from(crypto.hkdfSync('sha256', masterKey, Buffer.alloc(0), Buffer.from(info, 'utf8'), KEY_BYTES));
}

export function deriveMfaSecretKeys(masterKey: Buffer): MfaSecretKeys {
	if (masterKey.length !== KEY_BYTES) {
		throw new Error(`The MFA secrets key must be ${KEY_BYTES} bytes`);
	}
	const checkKey = deriveKey(masterKey, CHECK_KEY_INFO);
	return {
		pepper: deriveKey(masterKey, PEPPER_INFO),
		totpKey: deriveKey(masterKey, TOTP_KEY_INFO),
		checkValue: crypto.createHmac('sha256', checkKey).update(CHECK_MESSAGE, 'utf8').digest('hex'),
	};
}

function decodeMasterKey(text: string): Buffer {
	const trimmed = text.trim();
	if (!/^[A-Za-z0-9_-]+$/.test(trimmed)) {
		throw new Error(`${KEY_ENV} must be base64url without padding`);
	}
	const bytes = Buffer.from(trimmed, 'base64url');
	if (bytes.length !== KEY_BYTES || bytes.toString('base64url') !== trimmed) {
		throw new Error(`${KEY_ENV} must hold exactly ${KEY_BYTES} bytes, written as base64url without padding`);
	}
	return bytes;
}

/**
 * Reads and checks the master key. Throws, so that the process refuses to start, when production gets the key
 * inline, no key, a malformed key, or the development key.
 */
export function loadMfaSecretKeys(source: MfaSecretsKeySource): MfaSecretKeys {
	const inline = source.env[KEY_ENV];
	if (source.production && inline !== undefined && inline.trim() !== '') {
		throw new Error(
			`${KEY_ENV} must not be set inline in production: put the key in a file outside .env and the backups, and name it with ${KEY_ENV}_FILE`,
		);
	}
	if (source.production && (source.env[`${KEY_ENV}_FILE`] ?? '').trim() === '') {
		throw new Error(`${KEY_ENV}_FILE must name the MFA secrets key file in production`);
	}
	const value = readEnvValue(source.env, KEY_ENV);
	const text = value ?? (source.production ? undefined : FORK_DEV_MFA_SECRETS_KEY);
	if (text === undefined) {
		throw new Error(`${KEY_ENV}_FILE must name the MFA secrets key file in production`);
	}
	const masterKey = decodeMasterKey(text);
	if (source.production && masterKey.equals(decodeMasterKey(FORK_DEV_MFA_SECRETS_KEY))) {
		throw new Error(`${KEY_ENV} is the committed development key, which production refuses`);
	}
	return deriveMfaSecretKeys(masterKey);
}

function currentKeySource(): MfaSecretsKeySource {
	return {env: process.env, production: Config.nodeEnv === 'production'};
}

export function getMfaSecretKeys(): MfaSecretKeys {
	if (cachedKeys === null) {
		cachedKeys = loadMfaSecretKeys(currentKeySource());
	}
	return cachedKeys;
}

/** The form every backup code is hashed and checked in: lower-case letters and digits only. */
export function normalizeBackupCodeForHash(code: string): string {
	return code.toLowerCase().replace(/[^a-z0-9]/g, '');
}

/** Generated codes normalise to exactly eight characters; only input of that shape reaches argon2. */
export function isBackupCodeShaped(normalizedCode: string): boolean {
	return /^[a-z0-9]{8}$/.test(normalizedCode);
}

function backupCodeArgon2Options() {
	return Config.dev.testModeEnabled ? TEST_BACKUP_CODE_ARGON2_OPTIONS : BACKUP_CODE_ARGON2_OPTIONS;
}

export async function hashBackupCode(
	normalizedCode: string,
	keys: MfaSecretKeys = getMfaSecretKeys(),
): Promise<string> {
	const phc = await argon2.hash(normalizedCode, {...backupCodeArgon2Options(), secret: keys.pepper});
	return `${BACKUP_CODE_PREFIX}${phc}`;
}

/** Fixed-salt variant, used only to pin the format with a test vector. */
export async function hashBackupCodeWithSaltForTesting(
	normalizedCode: string,
	salt: Buffer,
	keys: MfaSecretKeys,
): Promise<string> {
	const phc = await argon2.hash(normalizedCode, {...BACKUP_CODE_ARGON2_OPTIONS, salt, secret: keys.pepper});
	return `${BACKUP_CODE_PREFIX}${phc}`;
}

export async function verifyBackupCodeHash(
	stored: string,
	normalizedCode: string,
	keys: MfaSecretKeys = getMfaSecretKeys(),
): Promise<boolean> {
	if (!stored.startsWith(BACKUP_CODE_PREFIX)) {
		return false;
	}
	try {
		return await argon2.verify(stored.slice(BACKUP_CODE_PREFIX.length), normalizedCode, {secret: keys.pepper});
	} catch {
		return false;
	}
}

function totpAad(userId: bigint | string): Buffer {
	return Buffer.from(`${TOTP_AAD_PREFIX}${userId.toString()}`, 'utf8');
}

export function sealTotpSecretWithNonceForTesting(
	userId: bigint | string,
	secret: string,
	nonce: Buffer,
	keys: MfaSecretKeys,
): string {
	const cipher = crypto.createCipheriv('aes-256-gcm', keys.totpKey, nonce, {authTagLength: TAG_BYTES});
	cipher.setAAD(totpAad(userId));
	const ciphertext = Buffer.concat([cipher.update(secret, 'utf8'), cipher.final()]);
	return `${TOTP_SECRET_PREFIX}${Buffer.concat([nonce, ciphertext, cipher.getAuthTag()]).toString('base64url')}`;
}

export function sealTotpSecret(
	userId: bigint | string,
	secret: string,
	keys: MfaSecretKeys = getMfaSecretKeys(),
): string {
	return sealTotpSecretWithNonceForTesting(userId, secret, crypto.randomBytes(NONCE_BYTES), keys);
}

export function isSealedTotpSecret(stored: string): boolean {
	return stored.startsWith(TOTP_SECRET_PREFIX);
}

/** Decrypts a sealed TOTP secret, or returns null when it is not sealed or does not decrypt. */
export function openTotpSecret(
	userId: bigint | string,
	stored: string,
	keys: MfaSecretKeys = getMfaSecretKeys(),
): string | null {
	if (!isSealedTotpSecret(stored)) {
		return null;
	}
	const raw = Buffer.from(stored.slice(TOTP_SECRET_PREFIX.length), 'base64url');
	if (raw.length < NONCE_BYTES + TAG_BYTES + 1) {
		return null;
	}
	try {
		const decipher = crypto.createDecipheriv('aes-256-gcm', keys.totpKey, raw.subarray(0, NONCE_BYTES), {
			authTagLength: TAG_BYTES,
		});
		decipher.setAAD(totpAad(userId));
		decipher.setAuthTag(raw.subarray(raw.length - TAG_BYTES));
		return Buffer.concat([
			decipher.update(raw.subarray(NONCE_BYTES, raw.length - TAG_BYTES)),
			decipher.final(),
		]).toString('utf8');
	} catch {
		return null;
	}
}

/**
 * The TOTP secret to check a code against, for a value read from the database. It is opened only for six-digit
 * input, so a backup code never decrypts it. A value that cannot be opened (a plain secret the conversion has
 * not reached, or a broken one) fails closed with an error in the log, and backup codes keep working.
 */
export function openStoredTotpSecret(userId: bigint | string, stored: string | null, code: string): string | null {
	if (stored === null || !/^\d{6}$/.test(code)) {
		return null;
	}
	const secret = openTotpSecret(userId, stored);
	if (secret === null) {
		Logger.error(
			{userId: userId.toString(), sealed: isSealedTotpSecret(stored)},
			'Stored TOTP secret could not be opened; run the MFA secrets conversion or check the key',
		);
	}
	return secret;
}
