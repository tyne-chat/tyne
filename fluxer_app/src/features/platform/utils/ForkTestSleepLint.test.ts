// SPDX-License-Identifier: AGPL-3.0-or-later

import fs from 'node:fs';
import path from 'node:path';
import {describe, expect, it} from 'vitest';
import {lintFileWithPipeline} from '../../../../scripts/fork-lint/engine.mjs';

// Fork: `fork-test-sleep` reports real-time sleeps in the monorepo's test code, as the mobile app's
// rule of the same name and `gleam-fork-test-sleep` do for Dart and Gleam (tyne-chat/tyne#1019).

const fixture = fs.readFileSync(
	path.resolve(__dirname, '../../../../scripts/fork-lint/__fixtures__/tyne1019_fork_test_sleep.test.ts.fixture'),
	'utf8',
);
const marked = fixture
	.split('\n')
	.flatMap((line, index) => (line.trimEnd().endsWith('// reported') ? [index + 1] : []));

const sleepLines = (problems: Array<string>) =>
	problems.filter((problem) => problem.includes('[fork-test-sleep]')).map((problem) => Number(problem.split(':')[1]));

function lint(file: string, source = fixture) {
	return lintFileWithPipeline(file, source, 'all', {linters: ['backend-desktop']}).problems as Array<string>;
}

describe('fork-test-sleep (tyne-chat/tyne#1019)', () => {
	it('tyne1019_fork_test_sleep.test.ts.fixture: reports timers that resolve a promise and timers/promises sleeps', () => {
		expect(marked).toHaveLength(9);
		const problems = lint('fluxer_desktop/src/main/Example.test.ts');
		expect(sleepLines(problems)).toEqual(marked);
		expect(problems.find((p) => p.includes(':9:'))).toContain('`setTimeout(resolve, ms)` sleeps in real time');
		expect(problems.find((p) => p.includes(':16:'))).toContain('`delay(25)`');
	});

	it('runs on test code in the web app, the API, the desktop app and packages, and on nothing else there', () => {
		for (const file of [
			'fluxer_app/src/features/messaging/state/Example.test.tsx',
			'fluxer_app/src/test/ExampleHelpers.ts',
			'fluxer_api/src/api/Example.test.ts',
			'fluxer_api/src/api/test/ExampleHelpers.ts',
			'fluxer_common/js/fluxer-constants/src/__tests__/Example.ts',
		]) {
			expect(sleepLines(lint(file)), file).toEqual(marked);
		}
		for (const file of [
			'fluxer_app/src/features/messaging/state/Example.ts',
			'fluxer_desktop/src/main/Example.ts',
			'scripts/fork-lint/__fixtures__/Example.test.ts',
			'e2e/tests/Example.spec.ts',
		]) {
			expect(sleepLines(lint(file)), file).toEqual([]);
		}
	});

	it('runs no other rule on test code outside the API, and none of the web app`s linters', () => {
		for (const file of [
			'fluxer_desktop/src/main/Example.test.ts',
			'fluxer_common/js/fluxer-constants/src/Example.test.ts',
		]) {
			expect(
				lint(file).every((p) => p.includes('[fork-test-sleep]')),
				file,
			).toBe(true);
		}
		const app = lintFileWithPipeline(
			'src/features/messaging/state/Example.test.tsx',
			`${fixture}\nexport const Box = () => <div style={{width: '12px'}}>Untranslated words here</div>;\n`,
			'all',
		).problems as Array<string>;
		expect(app.length).toBeGreaterThan(0);
		expect(app.every((p) => p.includes('[fork-test-sleep]'))).toBe(true);
	});

	it('leaves a file on fake timers alone, and honours a scoped ignore', () => {
		const fake = fixture.replace("it('sleeps in real time'", "vi.useFakeTimers();\n\nit('sleeps in real time'");
		expect(sleepLines(lint('fluxer_desktop/src/main/Example.test.ts', fake))).toEqual([]);

		const ignored = fixture.replace(
			'\tawait delay(25); // reported',
			'\t// safety-lint-ignore[fork-test-sleep]: a fixture for the ignore\n\tawait delay(25);',
		);
		const lines = sleepLines(lint('fluxer_desktop/src/main/Example.test.ts', ignored));
		expect(lines).toHaveLength(marked.length - 1);
	});
});
