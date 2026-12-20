// SPDX-License-Identifier: AGPL-3.0-or-later

// Fork: the asset deletion queue keeps a picture of the account's that a persona or the display tag
// icon still uses (tyne-chat/tyne#377). Each case changes the account's picture through the real
// routes, which queue the old one, then runs the worker task over that queue.

import {createTestAccount, type TestAccount} from '@app/api/auth/tests/AuthTestUtils';
import {Config} from '@app/api/Config';
import {getPngDataUrl, VALID_PNG_BASE64} from '@app/api/emoji/tests/EmojiTestUtils';
import {GuildRepository} from '@app/api/guild/repositories/GuildRepository';
import {AssetDeletionQueue} from '@app/api/infrastructure/AssetDeletionQueue';
import {stripAnimationPrefix} from '@app/api/infrastructure/AssetEntitlementUtils';
import {NoopPurgeQueue} from '@app/api/infrastructure/CachePurgeQueue';
import {ensureSessionStarted} from '@app/api/message/tests/MessageTestUtils';
import {type ApiTestHarness, createApiTestHarness} from '@app/api/test/ApiTestHarness';
import {createTestWorkerHelpers} from '@app/api/test/SyncTaskWorkerService';
import {HTTP_STATUS} from '@app/api/test/TestConstants';
import {createBuilder} from '@app/api/test/TestRequestBuilder';
import {UserRepository} from '@app/api/user/repositories/UserRepository';
import {grantPremium, updateAvatar, updateBanner} from '@app/api/user/tests/UserTestUtils';
import processAssetDeletionQueue from '@app/api/worker/tasks/ProcessAssetDeletionQueue';
import {clearWorkerDependencies, setWorkerDependenciesForTest} from '@app/api/worker/WorkerContext';
import {afterAll, afterEach, beforeAll, beforeEach, describe, expect, it} from 'vitest';

const FIRST_PNG = getPngDataUrl(VALID_PNG_BASE64);
const SECOND_PNG = getPngDataUrl(
	'iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAEElEQVR4nGM4IScHRAwQCgAfJgQRoo8irwAAAABJRU5ErkJggg==',
);
const PREMIUM_TYPE_SUBSCRIPTION = 2;

interface PersonaResponse {
	id: string;
	avatar_hash: string | null;
	banner_hash: string | null;
}

describe('processAssetDeletionQueue: pictures personas still use (tyne-chat/tyne#377)', () => {
	let harness: ApiTestHarness;

	beforeAll(async () => {
		harness = await createApiTestHarness();
	});

	beforeEach(async () => {
		await harness.reset();
	});

	afterEach(() => {
		clearWorkerDependencies();
	});

	afterAll(async () => {
		await harness?.shutdown();
	});

	async function newAccount(): Promise<TestAccount> {
		const account = await createTestAccount(harness);
		await ensureSessionStarted(harness, account.token);
		return account;
	}

	function stored(prefix: 'avatars' | 'banners', account: TestAccount, hash: string): boolean {
		return harness.storageService.hasObject(
			Config.s3.buckets.cdn,
			`${prefix}/${account.userId}/${stripAnimationPrefix(hash)}`,
		);
	}

	async function setAccountAvatar(account: TestAccount, image: string): Promise<string> {
		const result = await updateAvatar(harness, account.token, image);
		expect(result.avatar).toBeTruthy();
		return result.avatar as string;
	}

	async function uploadPersonaImage(account: TestAccount, kind: 'avatar' | 'banner', image: string): Promise<string> {
		const result = await createBuilder<Record<string, string>>(harness, account.token)
			.post(`/users/@me/personas/${kind}`)
			.body({[kind]: image})
			.expect(HTTP_STATUS.OK)
			.execute();
		return result[`${kind}_hash`];
	}

	async function createPersona(account: TestAccount, body: Record<string, unknown>): Promise<PersonaResponse> {
		return createBuilder<PersonaResponse>(harness, account.token)
			.post('/users/@me/personas')
			.body({name: 'Main', ...body})
			.expect(HTTP_STATUS.CREATED)
			.execute();
	}

	/** Runs the worker task over what the routes queued, and expects every item handled. */
	async function runDeletionQueue(): Promise<void> {
		const assetDeletionQueue = new AssetDeletionQueue(harness.kvProvider);
		expect(await assetDeletionQueue.getQueueSize()).toBeGreaterThan(0);
		setWorkerDependenciesForTest({
			assetDeletionQueue,
			purgeQueue: new NoopPurgeQueue(),
			storageService: harness.storageService,
			userRepository: new UserRepository(harness.kvProvider),
			guildRepository: new GuildRepository(),
		});
		await processAssetDeletionQueue({}, createTestWorkerHelpers());
		expect(await assetDeletionQueue.getQueueSize()).toBe(0);
	}

	it('keeps the old account avatar while a persona shows it', async () => {
		const account = await newAccount();
		const oldAvatar = await setAccountAvatar(account, FIRST_PNG);
		const personaAvatar = await uploadPersonaImage(account, 'avatar', FIRST_PNG);
		expect(personaAvatar).toBe(oldAvatar);
		await createPersona(account, {avatar_hash: personaAvatar});

		const newAvatar = await setAccountAvatar(account, SECOND_PNG);
		expect(newAvatar).not.toBe(oldAvatar);
		await runDeletionQueue();

		expect(stored('avatars', account, oldAvatar)).toBe(true);
		expect(stored('avatars', account, newAvatar)).toBe(true);
	});

	it('keeps the old account avatar while a deleted persona has it, so a restored persona keeps its picture', async () => {
		const account = await newAccount();
		const oldAvatar = await setAccountAvatar(account, FIRST_PNG);
		const persona = await createPersona(account, {avatar_hash: oldAvatar});
		await createBuilder(harness, account.token)
			.delete(`/users/@me/personas/${persona.id}`)
			.expect(HTTP_STATUS.NO_CONTENT)
			.execute();

		await setAccountAvatar(account, SECOND_PNG);
		await runDeletionQueue();

		expect(stored('avatars', account, oldAvatar)).toBe(true);
	});

	it('keeps the old account avatar while it is the display tag icon', async () => {
		const account = await newAccount();
		const oldAvatar = await setAccountAvatar(account, FIRST_PNG);
		await createBuilder(harness, account.token)
			.patch('/users/@me/personas/settings')
			.body({display_tag_icon: oldAvatar})
			.expect(HTTP_STATUS.OK)
			.execute();

		await setAccountAvatar(account, SECOND_PNG);
		await runDeletionQueue();

		expect(stored('avatars', account, oldAvatar)).toBe(true);
	});

	it('keeps the old account banner while a persona shows it', async () => {
		const account = await newAccount();
		await grantPremium(harness, account.userId, PREMIUM_TYPE_SUBSCRIPTION);
		const first = await updateBanner(harness, account.token, FIRST_PNG);
		const oldBanner = first.banner as string;
		expect(oldBanner).toBeTruthy();
		const personaBanner = await uploadPersonaImage(account, 'banner', FIRST_PNG);
		expect(personaBanner).toBe(oldBanner);
		await createPersona(account, {banner_hash: personaBanner});

		const second = await updateBanner(harness, account.token, SECOND_PNG);
		expect(second.banner).not.toBe(oldBanner);
		await runDeletionQueue();

		expect(stored('banners', account, oldBanner)).toBe(true);
	});

	it('still deletes the old account avatar when no persona of the account uses it', async () => {
		const account = await newAccount();
		const other = await newAccount();
		const oldAvatar = await setAccountAvatar(account, FIRST_PNG);
		// Personas that do not count: one of this account with another picture, and one of another
		// account with the same picture, stored under that account's own key.
		await createPersona(account, {avatar_hash: await uploadPersonaImage(account, 'avatar', SECOND_PNG)});
		const othersAvatar = await uploadPersonaImage(other, 'avatar', FIRST_PNG);
		expect(othersAvatar).toBe(oldAvatar);
		await createPersona(other, {avatar_hash: othersAvatar});

		await setAccountAvatar(account, SECOND_PNG);
		await runDeletionQueue();

		expect(stored('avatars', account, oldAvatar)).toBe(false);
		expect(stored('avatars', other, othersAvatar)).toBe(true);
	});
});
