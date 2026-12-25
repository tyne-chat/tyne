// SPDX-License-Identifier: AGPL-3.0-or-later

import fs from 'node:fs';
import path from 'node:path';
import {describe, expect, it} from 'vitest';
import {lintFileWithPipeline} from '../../../../scripts/fork-lint/engine.mjs';

// Fork: `api-json-row-copy` reports a copy through `JSON.parse(JSON.stringify(...))` in the API, which stored a
// forward's date as text and broke the history around it (tyne-chat/tyne#1358).

const fixture = fs.readFileSync(
	path.resolve(__dirname, '../../../../scripts/fork-lint/__fixtures__/tyne1358_json_row_copy.ts.fixture'),
	'utf8',
);
const marked = fixture
	.split('\n')
	.flatMap((line, index) => (line.trimEnd().endsWith('// reported') ? [index + 1] : []));

const lint = (file: string, source = fixture) =>
	lintFileWithPipeline(file, source, 'all', {
		linters: ['backend-desktop'],
		rules: new Set(['api-json-row-copy']),
		forkLines: 'all',
	}).problems as Array<string>;

describe('copies through JSON lint (tyne-chat/tyne#1358)', () => {
	it('tyne1358_json_row_copy.ts.fixture: reports each copy, and nothing that only reads or writes JSON', () => {
		expect(marked).toHaveLength(5);
		const problems = lint('fluxer_api/src/api/discord_import/ImportMove.ts');
		expect(problems.map((problem) => Number(problem.split(':')[1]))).toEqual(marked);
		expect(problems[0]).toContain('structuredClone');
	});

	it('takes a reason on the line above for a value that is plain JSON', () => {
		const file = 'fluxer_api/src/api/limits/Example.ts';
		const copy = 'export const copy = (limits: any) => JSON.parse(JSON.stringify(limits));';
		expect(lint(file, copy)).toHaveLength(1);
		expect(lint(file, `// safety-lint-ignore[api-json-row-copy]: plain JSON already.\n${copy}`)).toEqual([]);
	});

	it('leaves tests and code outside the API alone', () => {
		expect(lint('fluxer_api/src/api/discord_import/ImportMerge.test.ts')).toEqual([]);
		expect(lint('fluxer_desktop/src/main/Example.ts')).toEqual([]);
	});
});
