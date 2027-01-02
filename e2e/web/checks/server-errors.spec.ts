// SPDX-License-Identifier: AGPL-3.0-or-later

// Which log lines of the stack's services count as errors (tyne-chat/tyne#1518).

import {expect, test} from '@playwright/test';
import {findServerErrors} from '../../api-helpers/server-errors.js';

test('finds the error lines of every format that the services write', () => {
	const errors = findServerErrors(
		[
			'api-1       | {"level":"error","msg":"pino, by name"}',
			'worker-1    | {"level":50,"msg":"pino, by number"}',
			'messages-1  | {"level":"ERROR","fields":{"message":"a Rust service"}}',
			'postgres-1  | 2027-01-02 04:37:18.918 UTC [27] ERROR:  relation "x" does not exist',
			'gateway-1   | 2027-01-02T05:53:09.224157+00:00 error <0.702.0> a process crashed',
			'nats-1      | [1] 2027/01/02 17:36:59.961361 [ERR] no route',
			'seaweedfs-1 | E0102 05:00:00.000000 filer.go:1] no volume',
			'meilisearch-1 | \u001b[2m2027-01-02T05:09:54Z\u001b[0m \u001b[31mERROR\u001b[0m disk',
		].join('\n'),
	);
	expect(errors.map(({service}) => service)).toEqual([
		'api',
		'worker',
		'messages',
		'postgres',
		'gateway',
		'nats',
		'seaweedfs',
		'meilisearch',
	]);
});

test('leaves out what is no error', () => {
	const errors = findServerErrors(
		[
			'api-1       | {"level":"warn","msg":"an ERROR in the text only"}',
			'api-1       | {"level":40,"msg":"pino, a warning"}',
			'postgres-1  | 2027-01-02 04:57:18.311 UTC [27] LOG:  checkpoint starting: time',
			'gateway-1   | 2027-01-02T05:53:09.224157+00:00 warning <0.702.0> an error that it expects',
			'nats-1      | [1] 2027/01/02 17:36:59.961466 [INF] Server is ready',
			'a line without a service: ERROR',
			'seaweedfs-1 | E0102 05:53:09.644144 s3api_server.go:388 Failed to load IAM configuration: no signing key found for STS service; please',
		].join('\n'),
	);
	expect(errors).toEqual([]);
});

test('counts lines that differ only in ids and numbers as one', () => {
	const errors = findServerErrors(
		[
			'api-1 | {"level":"error","time":1767330000001,"msg":"no channel 1456789012345678901"}',
			'api-1 | {"level":"error","time":1767330000902,"msg":"no channel 1456789012345678999"}',
			'api-1 | {"level":"error","time":1767330000903,"msg":"something else"}',
		].join('\n'),
	);
	expect(errors.map(({count}) => count)).toEqual([2, 1]);
});
