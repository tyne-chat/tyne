// SPDX-License-Identifier: AGPL-3.0-or-later

import {Config} from '@app/api/Config';
import {getChannelRepository, getUserRepository} from '@app/api/middleware/ServiceSingletons';
import {type ApiTestHarness, createApiTestHarness} from '@app/api/test/ApiTestHarness';
import {createTestWorkerHelpers} from '@app/api/test/SyncTaskWorkerService';
import sweepOrphanAttachments, {queueOrphanAttachmentSweep} from '@app/api/worker/tasks/SweepOrphanAttachments';
import {clearWorkerDependencies, setWorkerDependenciesForTest} from '@app/api/worker/WorkerContext';
import {afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi} from 'vitest';

/** A file in the folder of a channel that no longer exists. */
const LEFT_BEHIND = 'attachments/1234567890123456789/1234567890123456790/photo.png';

describe('The automatic sweep of files without a channel (tyne-chat/tyne#1468)', () => {
	let harness: ApiTestHarness;

	beforeAll(async () => {
		harness = await createApiTestHarness();
	});
	afterAll(async () => {
		await harness?.shutdown();
	});
	beforeEach(async () => {
		await harness.reset();
		await harness.storageService.uploadObject({
			bucket: Config.s3.buckets.cdn,
			key: LEFT_BEHIND,
			body: Buffer.from('a file'),
		});
	});
	afterEach(() => {
		clearWorkerDependencies();
	});

	const isStored = () => harness.storageService.hasObject(Config.s3.buckets.cdn, LEFT_BEHIND);

	/** Runs the sweep as the worker does and returns the counts it logs at the end. */
	async function run(payload: Record<string, unknown>): Promise<unknown> {
		setWorkerDependenciesForTest({
			storageService: harness.storageService,
			kvClient: harness.kvProvider,
			channelRepository: getChannelRepository(),
			userRepository: getUserRepository(),
			purgeQueue: {addUrls: vi.fn()} as never,
			workerService: {addJob: vi.fn()} as never,
		});
		const helpers = createTestWorkerHelpers();
		const info = vi.spyOn(helpers.logger, 'info');
		await sweepOrphanAttachments(payload as never, helpers);
		return info.mock.calls.find((call) => call[1] === 'Orphan attachment sweep finished')?.[0];
	}

	it('counts such a file and leaves it where it is', async () => {
		const addJob = vi.fn().mockResolvedValue(1n);
		await queueOrphanAttachmentSweep(harness.kvProvider, {addJob});
		expect(addJob).toHaveBeenCalledTimes(1);

		expect(await run(addJob.mock.calls[0]![1])).toMatchObject({dryRun: true, orphans: 1, objects: 1});
		expect(isStored()).toBe(true);
	});

	it('deletes it when a maintainer starts a sweep that is not a dry run', async () => {
		expect(await run({dry_run: false, run_id: 'by-hand'})).toMatchObject({dryRun: false, orphans: 1, objects: 1});
		expect(isStored()).toBe(false);
	});
});
