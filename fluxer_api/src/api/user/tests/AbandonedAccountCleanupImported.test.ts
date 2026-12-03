// SPDX-License-Identifier: AGPL-3.0-or-later

// Fork: the Discord import's placeholder accounts (UserFlags.IMPORTED) have no way back in by design,
// so upstream's abandoned-account cleanup took them for abandoned and deleted them with the history
// they hold (tyne-chat/tyne#695). They are protected from system deletion; accounts like them without
// the flag are still swept, which shows the sweep is really on in each test.

import {createUserID} from '@app/api/BrandedTypes';
import {getKVClient} from '@app/api/middleware/ServiceRegistry';
import {getInstanceConfigRepository, getUserRepository} from '@app/api/middleware/ServiceSingletons';
import {type ApiTestHarness, createApiTestHarness} from '@app/api/test/ApiTestHarness';
import {createBuilderWithoutAuth} from '@app/api/test/TestRequestBuilder';
import {UserDeletionEligibilityService} from '@app/api/user/services/UserDeletionEligibilityService';
import {CleanupModes, LastSessionCleanupModes} from '@fluxer/constants/src/AccountConfigConstants';
import {DeletionReasons} from '@fluxer/constants/src/Core';
import {UserFlags} from '@fluxer/constants/src/UserConstants';
import {afterAll, beforeAll, beforeEach, describe, expect, it} from 'vitest';

const DAY_MS = 24 * 60 * 60 * 1000;

describe('Abandoned account cleanup and imported placeholders', () => {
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

	/** An account with no email, password or passkey: what a placeholder looks like to the cleanup. */
	async function registerUnclaimed(body: Record<string, unknown>): Promise<string> {
		const created = await createBuilderWithoutAuth<{user_id: string}>(harness)
			.post('/auth/register')
			.body({username: 'wanderer', consent: true, ...body})
			.execute();
		return created.user_id;
	}

	async function markImported(userId: string): Promise<void> {
		const users = getUserRepository();
		const user = await users.findUniqueAssert(createUserID(BigInt(userId)));
		await users.patchUpsert(user.id, {flags: user.flags | UserFlags.IMPORTED}, user.toRow());
	}

	async function idleFor(userId: string, days: number): Promise<void> {
		await createBuilderWithoutAuth(harness)
			.post(`/test/users/${userId}/set-last-active-at`)
			.body({timestamp: new Date(Date.now() - days * DAY_MS).toISOString()})
			.execute();
	}

	async function sweep(): Promise<void> {
		await createBuilderWithoutAuth(harness).post('/test/worker/process-inactivity-deletions').body({}).execute();
	}

	async function deletionReason(userId: string): Promise<number | null> {
		const user = await getUserRepository().findUniqueAssert(createUserID(BigInt(userId)));
		return user.pendingDeletionAt ? user.deletionReasonCode : null;
	}

	it('never schedules an idle placeholder as an abandoned unclaimed account', async () => {
		await getInstanceConfigRepository().updateAccountsConfig({
			unclaimed_account_cleanup: {
				mode: CleanupModes.AFTER_INACTIVITY,
				inactive_days: 14,
				on_last_session_end: LastSessionCleanupModes.AFTER_GRACE,
			},
		});
		const placeholder = await registerUnclaimed({date_of_birth: '1995-05-05'});
		const lookalike = await registerUnclaimed({date_of_birth: '1995-05-05'});
		await markImported(placeholder);
		await idleFor(placeholder, 400);
		await idleFor(lookalike, 400);
		await sweep();
		expect(await deletionReason(placeholder)).toBeNull();
		expect(await deletionReason(lookalike)).toBe(DeletionReasons.UNCLAIMED_ACCOUNT_ABANDONED);
	});

	it('never schedules a placeholder without a date of birth under the date-of-birth cleanup', async () => {
		await getInstanceConfigRepository().updateAccountsConfig({abandoned_account_cleanup: true});
		const placeholder = await registerUnclaimed({});
		const lookalike = await registerUnclaimed({});
		await markImported(placeholder);
		await idleFor(placeholder, 30);
		await idleFor(lookalike, 30);
		await sweep();
		expect(await deletionReason(placeholder)).toBeNull();
		expect(await deletionReason(lookalike)).toBe(DeletionReasons.INACTIVITY);
	});

	it('leaves a placeholder alone on later sweeps too', async () => {
		await getInstanceConfigRepository().updateAccountsConfig({abandoned_account_cleanup: true});
		const placeholder = await registerUnclaimed({date_of_birth: '1995-05-05'});
		await markImported(placeholder);
		await idleFor(placeholder, 400);
		await sweep();
		await sweep();
		expect(await deletionReason(placeholder)).toBeNull();
	});

	it('counts a placeholder as protected from system deletion, and an account without the flag as not', async () => {
		const placeholder = await registerUnclaimed({date_of_birth: '1995-05-05'});
		const lookalike = await registerUnclaimed({date_of_birth: '1995-05-05'});
		await markImported(placeholder);
		const users = getUserRepository();
		const eligibility = new UserDeletionEligibilityService(getKVClient());
		expect(
			await eligibility.isProtectedFromSystemDeletion(await users.findUniqueAssert(createUserID(BigInt(placeholder)))),
		).toBe(true);
		expect(
			await eligibility.isProtectedFromSystemDeletion(await users.findUniqueAssert(createUserID(BigInt(lookalike)))),
		).toBe(false);
	});
});
