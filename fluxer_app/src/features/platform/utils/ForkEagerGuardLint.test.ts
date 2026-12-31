// SPDX-License-Identifier: AGPL-3.0-or-later

// Fork: tests of `rust-eager-guard` (scripts/fork-lint/passes/rust-eager-guard.mjs, tyne-chat/tyne#885).

import fs from 'node:fs';
import {describe, expect, it} from 'vitest';
import {lintBackendDesktopFile} from '../../../../scripts/fork-backend-desktop-lint.mjs';

const RULES = new Set(['rust-eager-guard']);
const lint = (lines: Array<string>) =>
	lintBackendDesktopFile('fluxer_media_proxy/src/example.rs', lines.join('\n'), 'all', {rules: RULES}).map((problem) =>
		problem.replace(/`then_some`.*$/, '').trim(),
	);
const GUARD = ['struct Guard { bytes: u64 }', 'impl Drop for Guard { fn drop(&mut self) { release(self.bytes); } }'];

describe('rust-eager-guard', () => {
	it('reports the reservation that gave back what it never took', () => {
		const fixture = new URL(
			'../../../../scripts/fork-lint/__fixtures__/tyne885_spool_reservation.rs.fixture',
			import.meta.url,
		);
		const source = fs.readFileSync(fixture, 'utf8');
		const line = source.split('\n').findIndex((text) => text.includes('then_some')) + 1;
		const file = 'fluxer_media_proxy/src/upload_relay/mod.rs';
		expect(lintBackendDesktopFile(file, source, 'all', {rules: RULES})).toEqual([
			expect.stringContaining(`${file}:${line}:60: [rust-eager-guard] \`then_some\` makes the \`SpoolReservation\``),
		]);
		const fixed = source.replace('.then_some(Self { bytes })', '.then(|| Self { bytes })');
		expect(lintBackendDesktopFile(file, fixed, 'all', {rules: RULES})).toEqual([]);
	});

	it('knows the guard by its name, as Self, and however it is made', () => {
		const at = (line: number) => [expect.stringMatching(new RegExp(`:${line}:\\d+: \\[rust-eager-guard\\]$`))];
		expect(lint([...GUARD, 'fn f(ok: bool) -> Option<Guard> { ok.then_some(Guard { bytes: 1 }) }'])).toEqual(at(3));
		expect(lint([...GUARD, 'fn f(ok: bool) -> Option<Guard> { ok.then_some(Guard::new(1)) }'])).toEqual(at(3));
		expect(
			lint([
				'impl<T: Send> Drop for Lease<T> { fn drop(&mut self) {} }',
				'impl<T: Send> Lease<T> {',
				'    fn new(ok: bool, value: T) -> Option<Self> {',
				'        ok',
				'            .then_some(Self(value))',
				'    }',
				'}',
			]),
		).toEqual(at(4 + 1));
	});

	it('leaves other types and comments alone', () => {
		expect(
			lint([
				...GUARD,
				'impl Plain { fn new(ok: bool) -> Option<Self> { ok.then_some(Self { bytes: 1 }) } }',
				'impl Guard { fn new(ok: bool) -> Option<Self> { ok.then(|| Self { bytes: 1 }) } }',
				'// ok.then_some(Guard { bytes: 1 })',
				'fn g(ok: bool, guard: Guard) -> Option<Guard> { ok.then_some(guard) }',
				'fn n(ok: bool) -> Option<u8> { ok.then_some(1) }',
			]),
		).toEqual([]);
	});
});
