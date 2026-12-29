// SPDX-License-Identifier: AGPL-3.0-or-later

// Fork: the gateway drops a request that waited until the API had given up on it, as newer changes may
// have reached the community since (tyne-chat/tyne#1457). It has to know how long the API waits.

import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {describe, expect, it} from 'vitest';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..');

const COPIES = [
	['the gateway', 'fluxer_gateway/src/fluxer_gateway/fork/guild_moved_on.gleam', /const api_waits_ms = ([\d_]+)/],
	['its test', 'fluxer_gateway/test/fluxer_gateway/fork/handover_scenario_test.gleam', /const api_waits_ms = ([\d_]+)/],
	['its recorded moves', 'fluxer_gateway/formal/trace/gw_trace.erl', /-define\(API_WAITS, ([\d_]+)\)/],
] as const;

function milliseconds(file: string, pattern: RegExp): number {
	const found = pattern.exec(fs.readFileSync(path.join(REPO_ROOT, file), 'utf8'))?.[1];
	return Number(found?.replaceAll('_', ''));
}

describe('how long the API waits for the gateway', () => {
	const waits = milliseconds(
		'fluxer_api/src/api/infrastructure/NatsGatewayRpcTransport.ts',
		/const NATS_REQUEST_TIMEOUT_MS = ([\d_]+)/,
	);

	it.each(COPIES)('is what %s takes it for', (_name, file, pattern) => {
		expect(waits).toBeGreaterThan(0);
		expect(milliseconds(file, pattern)).toBe(waits);
	});
});
