// SPDX-License-Identifier: AGPL-3.0-or-later

import {endDueTimedStatuses} from '@app/api/user/services/ForkTimedStatus';
import {getWorkerDependencies} from '@app/api/worker/WorkerContext';
import type {WorkerTaskHandler} from '@pkgs/worker/src/contracts/WorkerTask';

const BATCH_SIZE = 100;

const endDueTimedStatusesTask: WorkerTaskHandler = async (_payload, helpers) => {
	const {userRepository, kvClient, gatewayService} = getWorkerDependencies();
	const ended = await endDueTimedStatuses(
		{users: userRepository, schedule: kvClient, gateway: gatewayService},
		BATCH_SIZE,
	);
	if (ended > 0) helpers.logger.debug({ended}, 'Ended timed statuses');
};

export default endDueTimedStatusesTask;
