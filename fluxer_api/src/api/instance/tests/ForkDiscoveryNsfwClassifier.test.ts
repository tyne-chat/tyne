// SPDX-License-Identifier: AGPL-3.0-or-later

// The discovery document says whether the instance checks uploads for explicit content, so the apps
// can hide a community's content filter where nothing is ever flagged (tyne-chat/tyne#1049).

import {createAuthHarness} from '@app/api/auth/tests/AuthTestUtils';
import type {ApiTestHarness} from '@app/api/test/ApiTestHarness';
import {createBuilderWithoutAuth} from '@app/api/test/TestRequestBuilder';
import {parseInstanceDiscoveryDocument} from '@fluxer/instance_bootstrap/src/Discovery';
import type {WellKnownFluxerResponse} from '@fluxer/schema/src/domains/instance/InstanceSchemas';
import {afterAll, afterEach, beforeAll, beforeEach, describe, expect, it} from 'vitest';

const VARIABLE = 'FLUXER_NSFW_SERVICE_ENDPOINT';
const original = process.env[VARIABLE];

function setVariable(value: string | undefined): void {
	if (value === undefined) {
		delete process.env[VARIABLE];
	} else {
		process.env[VARIABLE] = value;
	}
}

describe('features.nsfw_classifier_enabled in the discovery document', () => {
	let harness: ApiTestHarness;

	beforeAll(async () => {
		harness = await createAuthHarness();
	});
	beforeEach(async () => {
		await harness.reset();
	});
	afterEach(() => {
		setVariable(original);
	});
	afterAll(async () => {
		await harness?.shutdown();
	});

	async function discoveredFlag(): Promise<boolean | undefined> {
		const discovery = await createBuilderWithoutAuth<WellKnownFluxerResponse>(harness)
			.get('/.well-known/fluxer')
			.execute();
		return discovery.features.nsfw_classifier_enabled;
	}

	it('is false when the API is given an empty classifier endpoint', async () => {
		setVariable('');
		expect(await discoveredFlag()).toBe(false);
	});

	it('is true when a classifier endpoint is set', async () => {
		setVariable('http://nsfw-classifier:8080');
		expect(await discoveredFlag()).toBe(true);
	});

	it('is true when the API is not given the setting, as upstream assumes', async () => {
		setVariable(undefined);
		expect(await discoveredFlag()).toBe(true);
	});

	it('survives parsing on the client', () => {
		const document = parseInstanceDiscoveryDocument({
			api_code_version: 1,
			endpoints: {api: 'https://chat.example.com/api', gateway: 'wss://chat.example.com/gateway'},
			features: {nsfw_classifier_enabled: false},
		});
		expect(document.features.nsfw_classifier_enabled).toBe(false);
	});
});
