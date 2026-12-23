// SPDX-License-Identifier: AGPL-3.0-or-later

// Fork: whether this device may end the account's timed status, whose time has run out here.
//
// Every device ends a timed status from its own copy of the settings. A device that slept through one
// still holds it when it wakes, before the gateway has brought the current settings, and would end the
// status another device has set since. So the server is asked first, and only a status that it still
// holds, and whose time is over by its clock, is ended.
//
// Upstream sends the reset again as soon as it fails, hundreds of times a second (tyne-chat/tyne#1331):
// the pause here grows with each attempt for the same status, whether the question or the reset failed.

import {Endpoints} from '@app/features/app/constants/Endpoints';
import Accounts from '@app/features/auth/state/Accounts';
import {http} from '@app/features/platform/transport/RestTransport';
import {Logger} from '@app/features/platform/utils/AppLogger';
import UserSettings from '@app/features/user/state/UserSettings';

const logger = new Logger('ForkStatusExpiry');

const FIRST_PAUSE_MS = 2000;
const LONGEST_PAUSE_MS = 5 * 60_000;
// The server's `Date` header counts whole seconds.
const SERVER_CLOCK_SLACK_MS = 2000;

let attemptedStatus: string | null = null;
let attempts = 0;
let asking = false;

// The timed status this device holds, if its time is over here.
function endedStatus(): {key: string; resetsAt: number} | null {
	const resetsAt = Date.parse(UserSettings.statusResetsAt ?? '');
	if (Number.isNaN(resetsAt) || resetsAt > Date.now()) return null;
	return {key: `${Accounts.currentUserId}:${resetsAt}`, resetsAt};
}

async function askServer(resetsAt: number): Promise<'over' | 'not-yet' | 'changed' | 'unknown'> {
	try {
		const {body, headers} = await http.get<{status_resets_at?: string | null}>(Endpoints.USER_SETTINGS);
		if (Date.parse(body?.status_resets_at ?? '') !== resetsAt) return 'changed';
		// Unreadable where the API is on another origin; then this device's clock has to do.
		const serverNow = Date.parse(headers['date'] ?? '');
		return serverNow + SERVER_CLOCK_SLACK_MS < resetsAt ? 'not-yet' : 'over';
	} catch (error) {
		logger.debug('Could not ask whether the timed status is over:', error);
		return 'unknown';
	}
}

/**
 * Resolves true when the timed status is to be ended now. One question at a time: it follows the
 * settings, so a status that replaces the one asked about is looked at in its place.
 */
export async function forkMayEndTimedStatus(): Promise<boolean> {
	if (asking) return false;
	asking = true;
	try {
		for (;;) {
			const ended = endedStatus();
			if (ended === null) return false;
			if (ended.key !== attemptedStatus) {
				attemptedStatus = ended.key;
				attempts = 0;
			}
			if (attempts > 0) {
				const pauseMs = Math.min(FIRST_PAUSE_MS * 2 ** (attempts - 1), LONGEST_PAUSE_MS);
				await new Promise((resolve) => setTimeout(resolve, pauseMs));
				if (endedStatus()?.key !== ended.key) continue;
			}
			attempts += 1;
			const answer = await askServer(ended.resetsAt);
			if (endedStatus()?.key !== ended.key) continue;
			if (answer === 'over') return true;
			// Its own settings event, or the next READY, brings the status the server has now.
			if (answer === 'changed') return false;
		}
	} finally {
		asking = false;
	}
}
