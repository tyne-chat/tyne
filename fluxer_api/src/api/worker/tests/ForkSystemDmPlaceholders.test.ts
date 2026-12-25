// SPDX-License-Identifier: AGPL-3.0-or-later

// Fork: a system message to all users leaves out the placeholder accounts of a Discord import, whose DMs nobody reads
// (tyne-chat/tyne#1357).

import type {UserID} from '@app/api/BrandedTypes';
import {EMPTY_USER_ROW} from '@app/api/database/types/UserTypes';
import {User} from '@app/api/models/User';
import {createTestWorkerHelpers} from '@app/api/test/SyncTaskWorkerService';
import {UserChannelService} from '@app/api/user/services/UserChannelService';
import {sendSystemDm} from '@app/api/worker/tasks/SendSystemDm';
import {clearWorkerDependencies, setWorkerDependenciesForTest} from '@app/api/worker/WorkerContext';
import type {WorkerDependencies} from '@app/api/worker/WorkerDependencies';
import {UserFlags} from '@fluxer/constants/src/UserConstants';
import {afterEach, beforeEach, expect, it, vi} from 'vitest';

const [PERSON, PLACEHOLDER, OTHER] = [11n, 12n, 13n] as Array<UserID>;
const user = (id: UserID, flags = 0n) => new User({...EMPTY_USER_ROW, user_id: id, username: `u${id}`, flags});

let asked: Array<UserID>;

beforeEach(() => {
	asked = [];
	const users = [user(PERSON!), user(PLACEHOLDER!, UserFlags.IMPORTED), user(OTHER!)];
	setWorkerDependenciesForTest({
		userRepository: {
			findUniqueAssert: async (id: UserID) => user(id),
			scanAllUsersPage: async () => ({users, pageState: null}),
		},
		kvClient: {get: async () => null, del: async () => 1},
		channelService: {messages: {send: {sendMessage: async () => {}}}},
	} as unknown as Partial<WorkerDependencies>);
	vi.spyOn(UserChannelService.prototype, 'ensureDmOpenForBothUsers').mockImplementation(async ({recipientId}) => {
		asked.push(recipientId);
		return {id: recipientId} as unknown as Awaited<ReturnType<UserChannelService['ensureDmOpenForBothUsers']>>;
	});
});

afterEach(() => {
	vi.restoreAllMocks();
	clearWorkerDependencies();
});

it('goes to everyone but the placeholders', async () => {
	const result = await sendSystemDm({content: 'to everyone', all_users: true}, createTestWorkerHelpers());
	expect(asked).toEqual([PERSON, OTHER]);
	expect(result).toMatchObject({sent_count: 2, failed_count: 0});
});
