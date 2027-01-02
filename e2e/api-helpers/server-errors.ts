// SPDX-License-Identifier: AGPL-3.0-or-later

// Finds the error lines in `docker compose logs --no-color`, given on standard input, and prints each once
// (tyne-chat/tyne#1518). Ends with 1 when there are any. scripts/run-all.sh runs it before it removes the stack.

import {readFileSync} from 'node:fs';
import {pathToFileURL} from 'node:url';

const ERROR_LEVELS = new Set(['error', 'fatal', 'critical', 'panic']);
/** PostgreSQL, our services in plain text, NATS ([ERR]), SeaweedFS (E0102 05:00:00), and the gateway (<time> error). */
const PLAIN_ERROR =
	/(?:^|[\s[])(?:ERROR|FATAL|PANIC|CRITICAL|ERR\]|FTL\]|error\]|level=error\b)|^[EF]\d{4} |^\S+ (?:error|critical|alert|emergency) /;
/** Error lines that say nothing is wrong. */
const EXPECTED: ReadonlyArray<RegExp> = [
	// persona-assets.spec.ts asks for pictures at addresses inside the network, which the media proxy has to refuse.
	/"url":"http:\/\/(?:127\.0\.0\.1|169\.254\.169\.254)[:/].*"msg":"Media proxy request failed"/,
	// SeaweedFS as it starts: the stack uses its access keys, and not its sign-in service.
	/Failed to load IAM configuration: no signing key found for STS service/,
];
const MAX_SHOWN = 400;

export interface ServerError {
	service: string;
	text: string;
	count: number;
}

function isErrorLine(line: string): boolean {
	if (EXPECTED.some((expected) => expected.test(line))) return false;
	if (line.startsWith('{')) {
		try {
			const {level} = JSON.parse(line) as {level?: unknown};
			// pino's numbers: 50 is an error, 60 fatal.
			if (typeof level === 'number') return level >= 50;
			if (typeof level === 'string') return ERROR_LEVELS.has(level.toLowerCase());
		} catch {
			// Not JSON after all, or cut off.
		}
	}
	return PLAIN_ERROR.test(line.slice(0, 200));
}

/** The error lines, those that differ only in ids, times and numbers counted as one. */
export function findServerErrors(logs: string): Array<ServerError> {
	const found = new Map<string, ServerError>();
	// biome-ignore lint/suspicious/noControlCharactersInRegex: the colours that some services write anyway.
	for (const raw of logs.replace(/\u001b\[[\d;]*m/g, '').split('\n')) {
		const [, service, line] = /^(\S+?)(?:-\d+)?\s+\| (.*)$/.exec(raw) ?? [];
		if (service === undefined || !isErrorLine(line)) continue;
		const key = `${service} ${line.replace(/[0-9a-f]{8}-[0-9a-f-]{27}|\b[0-9a-f]{16,}\b|\d+/g, '#')}`;
		const error = found.get(key) ?? {service, text: line, count: 0};
		error.count += 1;
		found.set(key, error);
	}
	return [...found.values()].sort((a, b) => b.count - a.count);
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
	const errors = findServerErrors(readFileSync(0, 'utf-8'));
	for (const {service, text, count} of errors) {
		console.log(`[${service}] ${count} × ${text.slice(0, MAX_SHOWN)}`);
	}
	process.exit(errors.length > 0 ? 1 : 0);
}
