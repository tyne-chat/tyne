// SPDX-License-Identifier: AGPL-3.0-or-later

// Fork: the server ends a timed status ("Invisible for 8 hours") when its time is up (tyne-chat/tyne#1332).
//
// Upstream leaves this to the user's apps. Saving a timed status puts the user on a schedule, a sorted set
// in the KV store scored by the end time, and the worker's sweep ends what is due. The settings are what
// counts: an entry only says when to look, and the write is refused when the status changed meanwhile. An
// entry that gets lost, or a status set before this existed, is ended by the apps, which ask the server
// first (ForkStatusExpiry.ts, fork_status_expiry.dart).
//
// Not a job with a `runAt`: the queue keeps jobs for 7 days, and each one that waits takes up one of its
// lane's few places.

import {createUserID, type UserID} from '@app/api/BrandedTypes';
import {executeConditional} from '@app/api/database/CassandraQueryExecution';
import {Db, nextVersion} from '@app/api/database/CassandraTypes';
import type {IGatewayService} from '@app/api/infrastructure/IGatewayService';
import {Logger} from '@app/api/Logger';
import {getKVClient} from '@app/api/middleware/ServiceRegistry';
import type {UserSettings} from '@app/api/models/UserSettings';
import {UserSettings as UserSettingsTable} from '@app/api/Tables';
import {mapUserSettingsToResponse} from '@app/api/user/UserMappers';
import type {IKVProvider} from '@pkgs/kv_client/src/IKVProvider';

export const TIMED_STATUS_SCHEDULE_KEY = 'user:timed_status:ends';
const DEFAULT_STATUS = 'online';
const RETRY_AFTER_MS = 60_000;

export interface TimedStatusDeps {
	users: {findSettings(userId: UserID): Promise<UserSettings | null>};
	schedule: Pick<IKVProvider, 'zadd' | 'zrem' | 'zrangebyscore'>;
	gateway: Pick<IGatewayService, 'dispatchPresence'>;
	now?: () => number;
}

/** Notes when a status that was just saved ends. A failure does not fail the save: the apps end it then. */
export async function scheduleTimedStatusEnd(userId: UserID, settings: UserSettings): Promise<void> {
	if (settings.statusResetsAt === null) return;
	try {
		await getKVClient().zadd(TIMED_STATUS_SCHEDULE_KEY, settings.statusResetsAt.getTime(), userId.toString());
	} catch (error) {
		Logger.error({error, userId: userId.toString()}, 'Failed to schedule the end of a timed status');
	}
}

/** Whether any timed status is due, so that no job is queued when none is. */
export async function anyTimedStatusDue(schedule: Pick<IKVProvider, 'zrangebyscore'>): Promise<boolean> {
	const due = await schedule.zrangebyscore(TIMED_STATUS_SCHEDULE_KEY, '-inf', Date.now(), 'LIMIT', 0, 1);
	return due.length > 0;
}

async function endTimedStatus(deps: TimedStatusDeps, userId: UserID, now: number): Promise<boolean> {
	const settings = await deps.users.findSettings(userId);
	const resetsAt = settings?.statusResetsAt ?? null;
	if (!settings || resetsAt === null) return false;
	if (resetsAt.getTime() > now) {
		await deps.schedule.zadd(TIMED_STATUS_SCHEDULE_KEY, resetsAt.getTime(), userId.toString());
		return false;
	}
	const ended = await executeConditional(
		UserSettingsTable.conditionalPatchByPk(
			{user_id: userId},
			{
				status: Db.set(settings.statusResetsTo ?? DEFAULT_STATUS),
				status_resets_at: Db.clear(),
				status_resets_to: Db.clear(),
				version: Db.set(nextVersion(settings.version)),
			},
			{status_resets_at: resetsAt},
		),
	);
	if (!ended) return false;
	try {
		const updated = await deps.users.findSettings(userId);
		if (updated) {
			await deps.gateway.dispatchPresence({
				userId,
				event: 'USER_SETTINGS_UPDATE',
				data: mapUserSettingsToResponse({settings: updated}),
			});
		}
	} catch (error) {
		Logger.error({error, userId: userId.toString()}, 'Failed to send the settings after a timed status ended');
	}
	return true;
}

export async function endDueTimedStatuses(deps: TimedStatusDeps, limit: number): Promise<number> {
	const now = deps.now?.() ?? Date.now();
	const due = await deps.schedule.zrangebyscore(TIMED_STATUS_SCHEDULE_KEY, '-inf', now, 'LIMIT', 0, limit);
	let ended = 0;
	for (const member of due) {
		// Taken off before the settings are read: a status set from here on puts its own entry back.
		await deps.schedule.zrem(TIMED_STATUS_SCHEDULE_KEY, member);
		try {
			if (await endTimedStatus(deps, createUserID(BigInt(member)), now)) ended++;
		} catch (error) {
			Logger.error({error, userId: member}, 'Failed to end a timed status');
			await deps.schedule.zadd(TIMED_STATUS_SCHEDULE_KEY, now + RETRY_AFTER_MS, member);
		}
	}
	return ended;
}
