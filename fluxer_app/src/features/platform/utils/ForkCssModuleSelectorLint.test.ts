// SPDX-License-Identifier: AGPL-3.0-or-later

// Fork: tests of the `css-module-unescaped-selector` rule of the `web-safety` lint (tyne-chat/tyne#1372,
// scripts/fork-lint/passes/web-safety-css-selector.mjs).
// biome-ignore-all lint/suspicious/noTemplateCurlyInString: source code for the lint under test, templates on purpose

import fs from 'node:fs';
import path from 'node:path';
import {describe, expect, it} from 'vitest';
import {lintWebSafetySource} from '../../../../scripts/fork-web-safety-lint.mjs';

const FIXTURE = path.resolve(
	import.meta.dirname,
	'../../../../scripts/fork-lint/__fixtures__/tyne1372_unescaped_selector.tsx.fixture',
);

/** `line: class` for each finding. */
const lint = (source: string): Array<string> =>
	lintWebSafetySource('src/x/Example.tsx', source, 'all', {rules: new Set(['css-module-unescaped-selector'])}).map(
		(problem: string) => {
			const match = /:(\d+):\d+: \[css-module-unescaped-selector\] `([^`]+)`/.exec(problem);
			return match ? `${match[1]}: ${match[2]}` : problem;
		},
	);

const code = (...body: Array<string>) => lint(["import styles from '@app/x/Example.module.css';", ...body].join('\n'));

describe('css-module-unescaped-selector', () => {
	it('fires on the unfixed phone header and audio player, and clears once the class is escaped', () => {
		const source = fs.readFileSync(FIXTURE, 'utf8');
		const marked = source.split('\n').flatMap((line, i) => (line.includes('// finding') ? [i + 1] : []));
		expect(marked).toHaveLength(4);
		expect(lint(source).map((finding) => Number(finding.split(':')[0]))).toEqual(marked);
		expect(lint(source.replace(/\.\$\{(\w+Styles\.\w+)\}/g, '.${CSS.escape($1)}'))).toEqual([]);
	});

	it.each([
		['a selector after another part', 'x.querySelector(`:scope > .${styles.name}`);'],
		['a class in a pseudo-class', 'x.matches(`div:not(.${styles.name})`);'],
		['a class added with +', "x.closest('.' + styles.name);"],
		['a class added after more text', "x.closest(tag + '.' + styles.name + ' > div');"],
		['a selector built for a helper', 'findAll(root, `.${styles.name}`);'],
		['a style sheet’s text', 'sheet.replaceSync(`.${styles.name} {color: red}`);'],
		['a read by a key', "x.closest(`.${styles['name']}`);", "styles['name']"],
		['a cast and an assertion', 'x.closest(`.${styles.name! as string}`);'],
		['a fallback', "x.closest(`.${styles.name ?? 'none'}`);"],
		['the dot in a nested template', 'x.closest(`${`.`}${styles.name}`);'],
		['the class in a nested template', 'x.closest(`.${`${styles.name} > div`}`);'],
	])('sees %s', (_name, line, name = 'styles.name') => {
		expect(code(line)).toEqual([`2: ${name}`]);
	});

	it('sees both classes of a conditional and of a compound selector', () => {
		expect(code('x.closest(`.${on ? styles.a : styles.b}`);')).toEqual(['2: styles.a', '2: styles.b']);
		expect(code('x.closest(`.${styles.a}.${styles.b}`);')).toEqual(['2: styles.a', '2: styles.b']);
	});

	it('follows constants, in closures, loops and try blocks', () => {
		expect(
			code(
				'const s = styles;',
				'const cls = s.name;',
				"const DOT = '.';",
				'export function f(rows: Array<Element>) {',
				'\tfor (const row of rows) {',
				'\t\ttry {',
				'\t\t\tsetTimeout(() => row.querySelector(`.${cls}`), 0);',
				'\t\t} catch {}',
				'\t}',
				'\treturn rows[0].closest(DOT + cls);',
				'}',
			),
		).toEqual(['8: s.name', '11: s.name']);
	});

	it.each([
		['an escaped class', 'x.closest(`.${CSS.escape(styles.name)}`);'],
		['an escaped class held in a constant', 'const c = CSS.escape(styles.name);\nx.closest(`.${c}`);'],
		[
			'classList and getElementsByClassName',
			'x.classList.contains(styles.name) || x.getElementsByClassName(styles.name);',
		],
		['class names joined by a space', 'x.className = `${styles.a} ${styles.b}`;'],
		['an attribute selector', 'x.closest(`[class~="${styles.name}"]`);'],
		['a class that is not a module’s', 'x.closest(`.${other.name}`);'],
		['a dot further back', 'x.title = `Done. ${styles.name}`;'],
		['a local that shadows the import', 'const f = (styles: S) => x.closest(`.${styles.name}`);'],
		['a class that may have been changed', 'let c = styles.name;\nc = CSS.escape(c);\nx.closest(`.${c}`);'],
	])('leaves %s alone', (_name, line) => {
		expect(code(line)).toEqual([]);
	});

	it('leaves a file alone that imports no CSS module', () => {
		expect(lint('export const f = (styles: S) => x.closest(`.${styles.name}`);')).toEqual([]);
	});
});
