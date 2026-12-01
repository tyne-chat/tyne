// SPDX-License-Identifier: AGPL-3.0-or-later

import fs from 'node:fs';
import path from 'node:path';
import {describe, expect, it} from 'vitest';
import {lintFileWithPipeline} from '../../../../scripts/fork-lint/engine.mjs';

// Fork: `effect-missing-cleanup` sees a resource built in a branch of a conditional, and a timer cleared by a
// callback the effect returns by name, while a callback that may be an earlier render's still counts only for
// a `useRef` (tyne-chat/tyne#1016).

describe('effect-missing-cleanup cleanup shapes (tyne-chat/tyne#1016)', () => {
	it('tyne1016_effect_cleanup_shapes.tsx.fixture: reports only the resources that are not released', () => {
		const fixture = fs.readFileSync(
			path.resolve(__dirname, '../../../../scripts/fork-lint/__fixtures__/tyne1016_effect_cleanup_shapes.tsx.fixture'),
			'utf8',
		);
		const expected = fixture
			.split('\n')
			.flatMap((line, index) => (line.trimEnd().endsWith('// reported') ? [index + 1] : []));
		expect(expected).toHaveLength(5);

		const {problems} = lintFileWithPipeline('src/features/app/hooks/EffectCleanupShapes.tsx', fixture, 'all', {
			linters: ['web-safety'],
			rules: new Set(['effect-missing-cleanup']),
		});
		expect(problems.map((problem: string) => Number(problem.split(':')[1]))).toEqual(expected);
	});
});
