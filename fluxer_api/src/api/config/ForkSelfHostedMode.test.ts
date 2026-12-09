// SPDX-License-Identifier: AGPL-3.0-or-later

import {forkRequireSelfHostedMode} from '@app/api/config/ForkSelfHostedMode';
import {loadConfig, resetConfig} from '@fluxer/config/src/ConfigLoader';
import type {MasterConfig} from '@fluxer/config/src/MasterConfig';
import {afterAll, afterEach, beforeAll, describe, expect, it, vi} from 'vitest';

afterEach(() => {
	vi.unstubAllEnvs();
	resetConfig();
});

afterAll(async () => {
	await loadConfig();
});

function stubEnv(env: Record<string, string>): void {
	for (const [name, value] of Object.entries(env)) {
		vi.stubEnv(name, value);
	}
	resetConfig();
}

// src/Config.ts is what the API, the worker and the migrations load their configuration from. Each test
// imports a copy of its own (the query string), under the environment it stubbed.
function importServiceConfig(copy: string): Promise<typeof import('@app/Config')> {
	return import(/* @vite-ignore */ `../../Config.ts?${copy}`);
}

// Upstream's hosted mode is Fluxer's own service; a Tyne server runs only self-hosted, whoever hosts it
// (tyne-chat/tyne#1186).
describe('the instance mode a Tyne server starts in', () => {
	it("refuses Fluxer's hosted mode", async () => {
		stubEnv({FLUXER_ENV: 'development', FLUXER_SELF_HOSTED: 'false'});
		await expect(importServiceConfig('fork-hosted')).rejects.toThrow(/FLUXER_SELF_HOSTED must be true/);
	});

	it('starts self-hosted', async () => {
		stubEnv({FLUXER_ENV: 'development', FLUXER_SELF_HOSTED: 'true'});
		const {Config} = await importServiceConfig('fork-self-hosted');
		expect(Config.instance.selfHosted).toBe(true);
	});
});

describe('forkRequireSelfHostedMode', () => {
	let master: MasterConfig;

	beforeAll(async () => {
		master = await loadConfig();
	});

	function withMode(env: MasterConfig['env'], selfHosted: boolean): MasterConfig {
		return {...master, env, instance: {...master.instance, self_hosted: selfHosted}};
	}

	it.each(['production', 'development'] as const)('refuses hosted mode under FLUXER_ENV=%s', (env) => {
		expect(() => forkRequireSelfHostedMode(withMode(env, false))).toThrow(/FLUXER_SELF_HOSTED must be true/);
	});

	it.each(['production', 'development'] as const)('accepts self-hosted mode under FLUXER_ENV=%s', (env) => {
		expect(() => forkRequireSelfHostedMode(withMode(env, true))).not.toThrow();
	});

	it("leaves upstream's tests their hosted baseline", () => {
		expect(master.env).toBe('test');
		expect(master.instance.self_hosted).toBe(false);
		expect(() => forkRequireSelfHostedMode(master)).not.toThrow();
	});
});
