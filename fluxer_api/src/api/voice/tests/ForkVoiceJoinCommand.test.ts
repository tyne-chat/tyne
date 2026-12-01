// SPDX-License-Identifier: AGPL-3.0-or-later

// Fork: the admin panel's copyable "command" for a new voice join token is the token alone, with no
// installer piped into a root shell (ForkVoiceJoinCommand.ts, tyne-chat/tyne#1036).

import {createAdminWithAcls} from '@app/api/admin/tests/AdminTestUtils';
import {type ApiTestHarness, createApiTestHarness} from '@app/api/test/ApiTestHarness';
import {HTTP_STATUS} from '@app/api/test/TestConstants';
import {createBuilder} from '@app/api/test/TestRequestBuilder';
import {VOICE_JOIN_TOKEN_PREFIX, voiceJoinCommand} from '@app/api/voice/VoiceNodeService';
import {AdminACLs} from '@fluxer/constants/src/AdminACLs';
import type {CreateVoiceJoinTokenResponse} from '@fluxer/schema/src/domains/admin/AdminVoiceSchemas';
import {afterAll, beforeAll, beforeEach, describe, expect, test} from 'vitest';

describe('the voice join command', () => {
	let harness: ApiTestHarness;

	beforeAll(async () => {
		harness = await createApiTestHarness();
	});

	beforeEach(async () => {
		await harness.reset();
	});

	afterAll(async () => {
		await harness?.shutdown();
	});

	test('is the token alone', () => {
		const token = `${VOICE_JOIN_TOKEN_PREFIX}1_${'a'.repeat(43)}`;
		expect(voiceJoinCommand('https://chat.example.com', 'example.com', token)).toBe(token);
		expect(voiceJoinCommand('', 'example.com', token)).toBe(token);
	});

	test('that a new join token shows in the admin panel runs nothing', async () => {
		const admin = await createAdminWithAcls(harness, [AdminACLs.VOICE_JOIN_TOKEN_CREATE]);
		const created = await createBuilder<CreateVoiceJoinTokenResponse>(harness, admin.token)
			.post('/admin/voice/join-tokens')
			.body({})
			.expect(HTTP_STATUS.OK)
			.execute();
		expect(created.token).toMatch(/^fvj_\d+_[A-Za-z0-9_-]{43}$/u);
		expect(created.command).toBe(created.token);
	});
});
