// SPDX-License-Identifier: AGPL-3.0-or-later

// Fork: the server ends a timed status when its time is up (tyne-chat/tyne#1332).

import {createTestAccount, type TestAccount} from '@app/api/auth/tests/AuthTestUtils';
import {createUserID} from '@app/api/BrandedTypes';
import {getUserRepository} from '@app/api/middleware/ServiceSingletons';
import {type ApiTestHarness, createApiTestHarness} from '@app/api/test/ApiTestHarness';
import {NoopGatewayService} from '@app/api/test/NoopGatewayService';
import {
	anyTimedStatusDue,
	endDueTimedStatuses,
	TIMED_STATUS_SCHEDULE_KEY,
	type TimedStatusDeps,
} from '@app/api/user/services/ForkTimedStatus';
import {fetchUserSettings, updateUserSettings} from '@app/api/user/tests/UserTestUtils';
import {afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi} from 'vitest';

const HOUR_MS = 3_600_000;

describe('the end of a timed status', () => {
	let harness: ApiTestHarness;
	let account: TestAccount;
	let start: number;

	beforeAll(async () => {
		harness = await createApiTestHarness();
	});

	beforeEach(async () => {
		await harness.reset();
		account = await createTestAccount(harness);
		start = Date.now();
	});

	afterEach(() => {
		vi.restoreAllMocks();
	});

	afterAll(async () => {
		await harness?.shutdown();
	});

	const inHours = (hours: number) => new Date(start + hours * HOUR_MS).toISOString();

	const setTimedStatus = (status: string, hours: number, resetsTo = 'online') =>
		updateUserSettings(harness, account.token, {
			status,
			status_resets_at: inHours(hours),
			status_resets_to: resetsTo,
		});

	const stored = async () => {
		const {json} = await fetchUserSettings(harness, account.token);
		return [json.status, json.status_resets_at, json.status_resets_to];
	};

	const scheduled = () => harness.kvProvider.zrangebyscore(TIMED_STATUS_SCHEDULE_KEY, '-inf', '+inf');

	const sweepAfter = (hours: number, overrides: Partial<TimedStatusDeps> = {}) =>
		endDueTimedStatuses(
			{
				users: getUserRepository(),
				schedule: harness.kvProvider,
				gateway: new NoopGatewayService(),
				now: () => start + hours * HOUR_MS,
				...overrides,
			},
			100,
		);

	it('ends it once its time is up, and tells the apps', async () => {
		await setTimedStatus('invisible', 8, 'idle');
		const dispatch = vi.spyOn(NoopGatewayService.prototype, 'dispatchPresence');

		expect(await sweepAfter(7)).toBe(0);
		expect(await stored()).toEqual(['invisible', inHours(8), 'idle']);
		expect(dispatch).not.toHaveBeenCalled();

		expect(await sweepAfter(8)).toBe(1);
		expect(await stored()).toEqual(['idle', null, null]);
		expect(dispatch).toHaveBeenCalledTimes(1);
		expect(dispatch).toHaveBeenCalledWith({
			userId: createUserID(BigInt(account.userId)),
			event: 'USER_SETTINGS_UPDATE',
			data: expect.objectContaining({status: 'idle', status_resets_at: null, status_resets_to: null}),
		});
		expect(await scheduled()).toEqual([]);
		expect(await sweepAfter(9)).toBe(0);
	});

	it('keeps a longer status set since, and ends that one at its own time', async () => {
		await setTimedStatus('dnd', 1);
		await setTimedStatus('invisible', 8);
		// As if the older status had been noted last.
		await harness.kvProvider.zadd(TIMED_STATUS_SCHEDULE_KEY, start + HOUR_MS, account.userId);

		expect(await sweepAfter(2)).toBe(0);
		expect(await stored()).toEqual(['invisible', inHours(8), 'online']);
		expect(await sweepAfter(8)).toBe(1);
		expect(await stored()).toEqual(['online', null, null]);
	});

	it('leaves a status chosen without a time alone', async () => {
		await setTimedStatus('dnd', 1);
		await updateUserSettings(harness, account.token, {
			status: 'invisible',
			status_resets_at: null,
			status_resets_to: null,
		});

		expect(await sweepAfter(2)).toBe(0);
		expect(await stored()).toEqual(['invisible', null, null]);
		expect(await scheduled()).toEqual([]);
	});

	it('does not end a status that is set while the sweep looks at the old one', async () => {
		await setTimedStatus('dnd', 1);
		const users = getUserRepository();

		const ended = await sweepAfter(2, {
			users: {
				findSettings: async (userId) => {
					const old = await users.findSettings(userId);
					await setTimedStatus('invisible', 8);
					return old;
				},
			},
		});

		expect(ended).toBe(0);
		expect(await stored()).toEqual(['invisible', inHours(8), 'online']);
		expect(await scheduled()).toEqual([account.userId]);
		expect(await sweepAfter(8)).toBe(1);
	});

	it('tries again a minute later when the settings cannot be read', async () => {
		await setTimedStatus('dnd', 1);
		const findSettings = async () => {
			throw new Error('no database');
		};

		expect(await sweepAfter(1, {users: {findSettings}})).toBe(0);
		expect(await sweepAfter(1)).toBe(0);
		expect(await sweepAfter(1 + 1 / 60)).toBe(1);
		expect(await stored()).toEqual(['online', null, null]);
	});

	it('saves the status even when its end cannot be noted', async () => {
		vi.spyOn(harness.kvProvider, 'zadd').mockRejectedValue(new Error('no KV store'));

		await setTimedStatus('invisible', 8);
		expect(await stored()).toEqual(['invisible', inHours(8), 'online']);
	});

	it('has work only when a status is due', async () => {
		await setTimedStatus('dnd', 1);
		expect(await anyTimedStatusDue(harness.kvProvider)).toBe(false);
		await setTimedStatus('dnd', -1);
		expect(await anyTimedStatusDue(harness.kvProvider)).toBe(true);
	});
});
