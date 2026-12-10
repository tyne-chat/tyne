// SPDX-License-Identifier: AGPL-3.0-or-later

import {describe, expect, it} from 'vitest';
import {lintFileWithPipeline} from '../../../../scripts/fork-lint.mjs';
import {ReviewedLintCatalog, ReviewedLintEntry} from '../../../../scripts/fork-lint-reviewed.mjs';

// Fork: a reviewed entry records the hash of the code it was reviewed against, so a later change to
// that code brings the finding back for review (tyne-chat/tyne#990).

const FILE = 'src/Sample.tsx';

function entry(hash?: string, enclosing = 'Sample') {
	return new ReviewedLintEntry({
		linter: 'web-safety',
		rule: 'raw-web-storage',
		file: 'fluxer_app/src/Sample.tsx',
		enclosing,
		symbol: 'localStorage',
		reason: 'reviewed upstream exception',
		hashes: hash === undefined ? undefined : [hash],
	});
}

function lint(source: string, catalog: ReviewedLintCatalog) {
	return lintFileWithPipeline(FILE, source, 'all', {linters: ['web-safety'], reviewed: catalog}).problems;
}

/** The hash `--update-reviewed-hashes` would record for the entry against `source`. */
function recordedHash(source: string, enclosing = 'Sample'): string {
	const catalog = ReviewedLintCatalog.fromEntries([entry(undefined, enclosing)]);
	lint(source, catalog);
	const written = JSON.parse(catalog.withUpdatedHashes().text) as {entries: Array<{hash?: string}>};
	return written.entries[0].hash!;
}

const reviewed = ['export function Sample() {', '\tlocalStorage.setItem("a", "b");', '\treturn <div />;', '}'].join(
	'\n',
);

describe('reviewed-catalogue hashes', () => {
	it('suppresses a finding while the code it was reviewed against is unchanged', () => {
		const hash = recordedHash(reviewed);
		expect(hash).toMatch(/^[0-9a-f]{16}$/);
		expect(lint(reviewed, ReviewedLintCatalog.fromEntries([entry(hash)]))).toEqual([]);
	});

	it('keeps suppressing across re-indenting and code outside the function', () => {
		const hash = recordedHash(reviewed);
		const reformatted = [
			'export function Sample() {',
			'    localStorage.setItem("a",   "b");',
			'',
			'    return <div />;',
			'}',
			'export const unrelated = 2;',
		].join('\n');
		expect(lint(reformatted, ReviewedLintCatalog.fromEntries([entry(hash)]))).toEqual([]);
	});

	it('brings the finding back when the reviewed function changes, and says so', () => {
		const hash = recordedHash(reviewed);
		const changed = reviewed.replace('\treturn <div />;', '\tlocalStorage.clear();\n\treturn <div />;');
		const catalog = ReviewedLintCatalog.fromEntries([entry(hash)]);

		expect(lint(changed, catalog).length).toBeGreaterThan(0);
		expect(catalog.staleDescriptions('web-safety').join('\n')).toContain('code changed since review');
	});

	it('hashes the outermost function, so a change beside a nested finding counts', () => {
		const nested = [
			'export function Sample() {',
			'\tconst run = () => {',
			'\t\tlocalStorage.setItem("a", "b");',
			'\t};',
			'\trun();',
			'\treturn <div />;',
			'}',
		].join('\n');
		// The finding's `enclosing` is the inner arrow; its hash covers the whole outer function.
		const hash = recordedHash(nested, 'run');
		const changedBeside = nested.replace('\trun();', '\trun();\n\trun();');

		expect(lint(nested, ReviewedLintCatalog.fromEntries([entry(hash, 'run')]))).toEqual([]);
		expect(lint(changedBeside, ReviewedLintCatalog.fromEntries([entry(hash, 'run')])).length).toBeGreaterThan(0);
	});

	it('reports an entry without a hash as stale when hashes are required, and records one on update', () => {
		const catalog = ReviewedLintCatalog.fromEntries([entry()]);
		catalog.requireHashes = true;
		lint(reviewed, catalog);

		expect(catalog.staleDescriptions('web-safety').join('\n')).toContain('no hash');
		const {updated} = catalog.withUpdatedHashes();
		expect(updated).toBe(1);
	});

	it('records the new hash of a single entry whose code changed', () => {
		const changed = reviewed.replace('\treturn <div />;', '\tlocalStorage.clear();\n\treturn <div />;');
		const catalog = ReviewedLintCatalog.fromEntries([entry(recordedHash(reviewed))]);
		lint(changed, catalog);

		const {text, updated, ambiguous} = catalog.withUpdatedHashes();
		expect({updated, ambiguous}).toEqual({updated: 1, ambiguous: []});
		expect((JSON.parse(text) as {entries: Array<{hash?: string}>}).entries[0].hash).toBe(recordedHash(changed));
	});

	describe('sibling entries told apart only by their hashes (tyne-chat/tyne#1198)', () => {
		// Read from JSON, as the catalogue file is, so the update compares against what the file holds.
		const siblings = (...hashes: Array<string>) =>
			ReviewedLintCatalog.fromJsonString(
				JSON.stringify({
					version: 1,
					entries: hashes.map((hash) => ({
						linter: 'web-safety',
						rule: 'raw-web-storage',
						file: 'fluxer_app/src/Sample.tsx',
						symbol: 'localStorage',
						reason: 'reviewed upstream exception',
						hash,
					})),
				}),
			);
		const first = ['export function First() {', '\tlocalStorage.setItem("a", "b");', '\treturn <div />;', '}'];
		const second = ['export function Second() {', '\tlocalStorage.setItem("c", "d");', '\treturn <div />;', '}'];
		const both = [...first, ...second].join('\n');
		const hashOf = (enclosing: string) => recordedHash(both, enclosing);
		const written = (text: string) =>
			(JSON.parse(text) as {entries: Array<{hash?: unknown}>}).entries.map((e) => e.hash);

		it("keeps each sibling's own hash instead of giving each all of them", () => {
			const catalog = siblings(hashOf('First'), hashOf('Second'));

			expect(lint(both, catalog)).toEqual([]);
			expect(catalog.staleDescriptions('web-safety')).toEqual([]);
			const {text, updated, ambiguous} = catalog.withUpdatedHashes();
			expect({updated, ambiguous}).toEqual({updated: 0, ambiguous: []});
			expect(written(text)).toEqual([hashOf('First'), hashOf('Second')]);
		});

		it('leaves a changed finding either sibling could name for a person to place', () => {
			const catalog = siblings(hashOf('First'), hashOf('Second'));
			const changed = both.replace('localStorage.setItem("c", "d");', 'localStorage.setItem("c", "e");');

			expect(lint(changed, catalog)).toHaveLength(1);
			const stale = catalog.staleDescriptions('web-safety');
			expect(stale).toHaveLength(1);
			expect(stale[0]).toContain('code changed since review');
			expect(stale[0]).toContain(hashOf('Second'));
			const {text, updated, ambiguous} = catalog.withUpdatedHashes();
			expect(updated).toBe(0);
			expect(ambiguous).toHaveLength(2);
			expect(written(text)).toEqual([hashOf('First'), hashOf('Second')]);
		});
	});

	it('rejects a malformed hash in the catalogue file', () => {
		const raw = (hash: unknown) =>
			JSON.stringify({
				version: 1,
				entries: [
					{
						linter: 'web-safety',
						rule: 'raw-web-storage',
						file: 'fluxer_app/src/Sample.tsx',
						symbol: 'localStorage',
						reason: 'r',
						hash,
					},
				],
			});
		expect(() => ReviewedLintCatalog.fromJsonString(raw('not-a-hash'))).toThrow(/hash/);
		expect(() => ReviewedLintCatalog.fromJsonString(raw([]))).toThrow(/hash/);
		expect(ReviewedLintCatalog.fromJsonString(raw('0123456789abcdef')).entries[0].hashes).toEqual(['0123456789abcdef']);
	});
});
