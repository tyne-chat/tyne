// SPDX-License-Identifier: AGPL-3.0-or-later

import fs from 'node:fs';
import path from 'node:path';
import {describe, expect, it} from 'vitest';
import {lintFileWithPipeline} from '../../../../scripts/fork-lint/engine.mjs';

// Fork: `web-upstream-branding` and `upstream-branding` report literals naming an upstream (Fluxer) host or app
// ID, so upstream code cannot quietly send Tyne users to Fluxer (tyne-chat/tyne#1018).

const fixture = fs.readFileSync(
	path.resolve(__dirname, '../../../../scripts/fork-lint/__fixtures__/tyne1018_upstream_branding.tsx.fixture'),
	'utf8',
);
const marked = fixture
	.split('\n')
	.flatMap((line, index) => (line.trimEnd().endsWith('// reported') ? [index + 1] : []));

const lines = (problems: Array<string>) => problems.map((problem) => Number(problem.split(':')[1]));

describe('upstream branding lint (tyne-chat/tyne#1018)', () => {
	it('tyne1018_upstream_branding.tsx.fixture: reports literals naming Fluxer, not identifiers, comments or imports', () => {
		expect(marked).toHaveLength(11);
		const {problems} = lintFileWithPipeline('src/features/app/config/BrandingFixture.tsx', fixture, 'all', {
			linters: ['web-safety'],
			rules: new Set(['web-upstream-branding']),
		});
		expect([...new Set(lines(problems))]).toEqual(marked);
		expect(problems.find((p: string) => p.includes(':12:'))).toContain('`com.fluxer`');
	});

	it('reports the same in desktop code and in packages, where it is the only backend rule that runs', () => {
		for (const file of [
			'fluxer_desktop/src/main/BrandingFixture.tsx',
			'fluxer_common/js/fluxer-constants/src/BrandingFixture.tsx',
		]) {
			const {problems} = lintFileWithPipeline(file, fixture, 'all', {linters: ['backend-desktop']});
			expect([...new Set(lines(problems))], file).toEqual(marked);
			expect(
				problems.every((p: string) => p.includes('[upstream-branding]')),
				file,
			).toBe(true);
		}
	});

	it('leaves tests and API test helpers alone', () => {
		for (const file of ['fluxer_api/src/api/test/BrandingFixture.tsx', 'fluxer_api/src/api/BrandingFixture.test.tsx']) {
			const {problems} = lintFileWithPipeline(file, fixture, 'all', {
				linters: ['backend-desktop'],
				rules: new Set(['upstream-branding']),
			});
			expect(problems, file).toEqual([]);
		}
	});
});
