// SPDX-License-Identifier: AGPL-3.0-or-later

// Fork: the served spec names the instance's own contact, or none (ForkOpenAPIInfo.ts,
// tyne-chat/tyne#1037).

import * as fs from 'node:fs';
import {getConfig} from '@app/api/Config';
import {resolveContactEmails} from '@app/api/instance/ContactEmails';
import {setCachedProductName} from '@app/api/instance/ProductName';
import {forkOpenAPIInfo} from '@app/api/openapi/ForkOpenAPIInfo';
import {type ApiTestHarness, createApiTestHarness} from '@app/api/test/ApiTestHarness';
import {resolveAssetPath} from '@app/api/utils/AssetPaths';
import {afterAll, afterEach, beforeAll, beforeEach, describe, expect, test} from 'vitest';

const GENERATED_INFO = (
	JSON.parse(fs.readFileSync(resolveAssetPath('openapi', 'openapi.json'), 'utf-8')) as {
		info: Record<string, unknown>;
	}
).info;

describe("the served spec's info", () => {
	let harness: ApiTestHarness;
	let saved: {selfHosted: boolean; replyToEmail: string};

	beforeAll(async () => {
		harness = await createApiTestHarness();
	});

	beforeEach(async () => {
		await harness.reset();
		const config = getConfig();
		saved = {selfHosted: config.instance.selfHosted, replyToEmail: config.email.replyToEmail};
	});

	afterEach(() => {
		const config = getConfig();
		config.instance.selfHosted = saved.selfHosted;
		config.email.replyToEmail = saved.replyToEmail;
		setCachedProductName(null);
	});

	afterAll(async () => {
		await harness?.shutdown();
	});

	test("names a self-hosted instance's reply-to address and product name", () => {
		const config = getConfig();
		config.instance.selfHosted = true;
		config.email.replyToEmail = ' operator@example.org ';
		setCachedProductName('Tyne');
		const {contact, ...rest} = forkOpenAPIInfo(GENERATED_INFO);
		expect(contact).toEqual({name: 'Tyne', email: 'operator@example.org'});
		expect({...rest, contact: GENERATED_INFO.contact}).toEqual(GENERATED_INFO);
	});

	test('has no contact when a self-hosted instance has no address', () => {
		const config = getConfig();
		config.instance.selfHosted = true;
		config.email.replyToEmail = '';
		expect(forkOpenAPIInfo(GENERATED_INFO)).not.toHaveProperty('contact');
	});

	test("names a hosted instance's support address", () => {
		const config = getConfig();
		config.instance.selfHosted = false;
		config.email.replyToEmail = 'operator@example.org';
		setCachedProductName('Example Chat');
		expect(forkOpenAPIInfo(GENERATED_INFO).contact).toEqual({
			name: 'Example Chat',
			email: resolveContactEmails().supportEmail,
		});
	});

	test('is what /openapi.json serves, with no contact from the generator', async () => {
		const config = getConfig();
		config.instance.selfHosted = true;
		config.email.replyToEmail = '';
		const response = await harness.requestJson({path: '/openapi.json'});
		expect(response.status).toBe(200);
		const spec = (await response.json()) as {info: Record<string, unknown>; servers: Array<{url: string}>};
		expect(spec.info).not.toHaveProperty('contact');
		expect(spec.info.title).toBe(GENERATED_INFO.title);
		expect(spec.info.license).toEqual(GENERATED_INFO.license);
		expect(spec.servers).toEqual([
			{url: `${config.endpoints.apiClient.replace(/\/+$/u, '')}/v1`, description: 'This deployment'},
		]);
	});
});
