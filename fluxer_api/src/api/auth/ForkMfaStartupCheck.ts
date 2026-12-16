// SPDX-License-Identifier: AGPL-3.0-or-later

import {getMfaSecretKeys, type MfaSecretKeys} from '@app/api/auth/ForkMfaSecrets';
import {Config} from '@app/api/Config';
import {executeConditional, fetchMany} from '@app/api/database/CassandraQueryExecution';
import type {InstanceConfigurationRow} from '@app/api/database/types/InstanceConfigTypes';
import {InstanceConfiguration} from '@app/api/Tables';

/**
 * Every two-factor secret depends on the master key and on the conversion having run (ForkMfaSecrets.ts), so in
 * production the API and worker refuse to start without both. The conversion script, run once with the services
 * stopped, is the only writer of these two entries.
 *
 * - `mfa_key_check_v1`: the key's check value, so a process started with a different key refuses to start
 *   instead of failing every factor.
 * - `mfa_conversion_v1`: written once every stored code and secret is in its protected form.
 */

export const MFA_KEY_CHECK_ENTRY = 'mfa_key_check_v1';
export const MFA_CONVERSION_ENTRY = 'mfa_conversion_v1';
export const MFA_CONVERSION_DONE = 'done';

const FETCH_ENTRY_QUERY = InstanceConfiguration.selectCql({
	where: InstanceConfiguration.where.eq('key'),
	limit: 1,
});

export async function readMfaEntry(key: string): Promise<string | null> {
	const [row] = await fetchMany<InstanceConfigurationRow>(FETCH_ENTRY_QUERY, {key}, {consistency: 'serial'});
	return row?.value ?? null;
}

/** Writes an entry if it is absent; returns the value now stored, which may be an earlier writer's. */
export async function writeMfaEntryIfAbsent(key: string, value: string): Promise<string | null> {
	await executeConditional(InstanceConfiguration.insertIfNotExists({key, value, updated_at: new Date()}));
	return readMfaEntry(key);
}

export async function assertMfaSecretsReady(keys: MfaSecretKeys, production: boolean): Promise<void> {
	if (!production) {
		return;
	}
	const [checkValue, conversion] = await Promise.all([
		readMfaEntry(MFA_KEY_CHECK_ENTRY),
		readMfaEntry(MFA_CONVERSION_ENTRY),
	]);
	if (checkValue === null || conversion !== MFA_CONVERSION_DONE) {
		throw new Error(
			'The MFA secrets conversion has not run on this database: stop the API and worker, run node dist/ForkConvertMfaSecretsEntrypoint.js (src/ForkConvertMfaSecretsEntrypoint.ts) with the same key, then start them',
		);
	}
	if (checkValue !== keys.checkValue) {
		throw new Error(
			'The MFA secrets key does not match the key this database was converted with; mount the key from the password-manager copy',
		);
	}
}

/** Called once at start-up by the API and the standalone worker, after the database is ready. */
export async function checkMfaSecretsAtStartup(): Promise<void> {
	const keys = getMfaSecretKeys();
	await assertMfaSecretsReady(keys, Config.nodeEnv === 'production');
}
