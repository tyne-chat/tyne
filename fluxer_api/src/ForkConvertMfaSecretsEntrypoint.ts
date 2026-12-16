// SPDX-License-Identifier: AGPL-3.0-or-later

/**
 * One-off conversion of stored two-factor secrets to their protected forms (api/auth/ForkMfaSecretsConversion.ts).
 * Run it once, with every API and worker instance stopped, from the image of the release that reads only the
 * protected forms, with the same environment and key file as the API:
 *
 *   node dist/ForkConvertMfaSecretsEntrypoint.js
 *
 * Exit codes: 0 converted and marked done; 1 failed; 3 refused (the message says whether anything changed).
 * A rerun touches only what is still plain. PostgreSQL only.
 */

export {};

const EXIT = {ok: 0, failed: 1, refused: 3} as const;

async function initialize(): Promise<void> {
	const [{initializeConfig}, {initializeLogger}, {Config}, {Logger}] = await Promise.all([
		import('@app/api/Config'),
		import('@app/api/Logger'),
		import('@app/Config'),
		import('@app/Logger'),
	]);
	initializeConfig(Config);
	initializeLogger(Logger);
}

async function main(): Promise<number> {
	await initialize();
	const [{Config}, {getMfaSecretKeys}, conversion, execution, kv, postgresClient] = await Promise.all([
		import('@app/api/Config'),
		import('@app/api/auth/ForkMfaSecrets'),
		import('@app/api/auth/ForkMfaSecretsConversion'),
		import('@app/api/database/CassandraQueryExecution'),
		import('@app/api/database/PostgresKvQueryExecutor'),
		import('@pkgs/postgres/src/Client'),
	]);
	if (Config.database.backend !== 'postgres') {
		process.stderr.write('The MFA secrets conversion supports only the PostgreSQL backend.\n');
		return EXIT.failed;
	}
	const keys = getMfaSecretKeys();
	await postgresClient.initPostgres({...Config.postgres, synchronousCommit: 'on'});
	try {
		const postgres = postgresClient.getDefaultPostgresClient();
		await kv.ensurePostgresKvSchema(postgres);
		execution.setDatabaseQueryExecutor(new kv.PostgresKvQueryExecutor(postgres));
		const report = await conversion.runMfaSecretsConversion(
			{info: (message) => process.stderr.write(`${message}\n`)},
			keys,
		);
		process.stdout.write(`${JSON.stringify(report)}\n`);
		return report.done ? EXIT.ok : EXIT.refused;
	} catch (error) {
		process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
		return error instanceof conversion.MfaConversionRefusedError ? EXIT.refused : EXIT.failed;
	} finally {
		execution.setDatabaseQueryExecutor(null);
		await postgresClient.shutdownPostgres();
	}
}

process.exitCode = await main().catch((error: unknown) => {
	process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
	return EXIT.failed;
});
