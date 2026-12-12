// SPDX-License-Identifier: AGPL-3.0-or-later

// Fork: tests of `css-module-orphan-class` (scripts/fork-lint/css-module-usage.mjs and the web-safety CSS pass,
// tyne-chat/tyne#1213): a class on the fork's lines of a CSS module that nothing reads styles nothing.

import fs from 'node:fs';
import path from 'node:path';
import {describe, expect, it} from 'vitest';
import {
	collectCssModuleReads,
	cssModuleExportName,
	extractCssComposes,
	extractCssModuleClassSelectors,
} from '../../../../scripts/fork-lint/css-module-usage.mjs';
import {lintFileWithPipeline} from '../../../../scripts/fork-lint/engine.mjs';

const FIXTURES = path.resolve(__dirname, '../../../../scripts/fork-lint/__fixtures__');
const CSS_FILE = 'src/x/Thing.module.css';
const RULES = new Set(['css-module-orphan-class']);

type LintOptions = {
	file?: string;
	forkLines?: 'all' | Set<number> | null;
	sources?: Record<string, string>;
	rules?: Set<string>;
};

function lintCss(css: string, importers: Record<string, string>, options: LintOptions = {}): Array<string> {
	const file = options.file ?? CSS_FILE;
	return lintFileWithPipeline(file, css, 'all', {
		linters: ['web-safety'],
		rules: options.rules ?? RULES,
		forkLines: options.forkLines ?? null,
		cssModuleSources: {[`fluxer_app/${file}`]: css, ...importers, ...options.sources},
		defaultPackage: 'fluxer_app',
	}).problems.map((problem: string) => problem.slice(0, problem.indexOf(' styles nothing')));
}

const reader = (body: string, spec = '@app/x/Thing.module.css', name = 'styles'): string =>
	[`import ${name} from '${spec}';`, body].join('\n');

describe('css-module-orphan-class', () => {
	it('fires on the unfixed Members page module and clears once a reader names the class (tyne-chat/tyne#1213)', () => {
		const css = fs.readFileSync(path.join(FIXTURES, 'tyne1213_guild_members_page.module.css.fixture'), 'utf8');
		const view = fs.readFileSync(path.join(FIXTURES, 'tyne1213_members_table_view.tsx.fixture'), 'utf8');
		const lines = css.split('\n');
		const forkStart = lines.findIndex((line) => line.startsWith('/* Fork:')) + 1;
		const forkLines = new Set(lines.flatMap((_, i) => (i + 1 >= forkStart ? [i + 1] : [])));
		const expected = lines.flatMap((line, i) => (line.includes('/* finding */') ? [i + 1] : []));
		const file = 'src/features/channel/components/GuildMembersPage.module.css';
		const viewFile = 'fluxer_app/src/features/channel/components/guild_members_page/MembersTableView.tsx';

		expect(lintCss(css, {[viewFile]: view}, {file, forkLines})).toEqual(
			expected.map((line) => `${file}:${line}:1: [css-module-orphan-class] \`.headerLabel\``),
		);
		// Before upstream's change, the page itself read the title's classes from this module.
		const before = [
			"import styles from '@app/features/channel/components/GuildMembersPage.module.css';",
			'export const Title = () => <span className={styles.headerLabel}>Members</span>;',
		].join('\n');
		expect(
			lintCss(
				css,
				{[viewFile]: view, 'fluxer_app/src/features/channel/components/GuildMembersPage.tsx': before},
				{file, forkLines},
			),
		).toEqual([]);
	});

	it("checks only the fork's lines: some lines of an upstream module, every line of a module the fork added", () => {
		const css = ['.read { color: red; }', '.firstUnread { color: red; }', '.secondUnread { color: red; }'].join('\n');
		const importers = {'fluxer_app/src/x/Thing.tsx': reader('export const a = styles.read;')};
		expect(lintCss(css, importers, {forkLines: new Set([3])})).toEqual([
			`${CSS_FILE}:3:1: [css-module-orphan-class] \`.secondUnread\``,
		]);
		expect(lintCss(css, importers, {forkLines: new Set()})).toEqual([]);
		const everyUnread = [
			`${CSS_FILE}:2:1: [css-module-orphan-class] \`.firstUnread\``,
			`${CSS_FILE}:3:1: [css-module-orphan-class] \`.secondUnread\``,
		];
		// A module the fork added (tyne-chat/tyne#1214).
		expect(lintCss(css, importers, {forkLines: 'all'})).toEqual(everyUnread);
		// Unknown provenance (the single-file API with no fork lines given) checks every class.
		expect(lintCss(css, importers)).toEqual(everyUnread);
	});

	it('counts every way a script names a class, and only from app files importing that module', () => {
		const css = [
			'.dot { color: red; }',
			'.bracket { color: red; }',
			'.template { color: red; }',
			'.kebab-case-name { color: red; }',
			'.snake_name { color: red; }',
			'.relative { color: red; }',
			'.namespaced { color: red; }',
			'.renamedDefault { color: red; }',
			'.otherModuleOnly { color: red; }',
			'.testOnly { color: red; }',
			'.typeOnly { color: red; }',
			'.commentOnly { color: red; }',
			'.stringOnly { color: red; }',
		].join('\n');
		const importers = {
			'fluxer_app/src/x/A.tsx': reader(
				[
					'export const a = <div className={styles.dot} data-x={styles["bracket"]} />;',
					'export const b = styles[`template`];',
					'export const c = [styles.kebabCaseName, styles.snakeName];',
					'type T = typeof styles.typeOnly;',
					'// styles.commentOnly',
					"export const d = 'styles.stringOnly';",
				].join('\n'),
			),
			'fluxer_app/src/x/B.tsx': reader('export const r = s.relative;', './Thing.module.css', 's'),
			'fluxer_app/src/x/C.ts': "import * as ns from '../x/Thing.module.css';\nexport const n = ns.namespaced;",
			'fluxer_app/src/x/D.ts':
				"import {default as d} from '@app/x/Thing.module.css';\nexport const v = d.renamedDefault;",
			'fluxer_app/src/x/E.tsx': reader('export const o = styles.otherModuleOnly;', '@app/x/Other.module.css'),
			'fluxer_app/src/x/Thing.test.tsx': reader('export const t = styles.testOnly;'),
		};
		expect(lintCss(css, importers)).toEqual([
			`${CSS_FILE}:9:1: [css-module-orphan-class] \`.otherModuleOnly\``,
			`${CSS_FILE}:10:1: [css-module-orphan-class] \`.testOnly\``,
			`${CSS_FILE}:11:1: [css-module-orphan-class] \`.typeOnly\``,
			`${CSS_FILE}:12:1: [css-module-orphan-class] \`.commentOnly\``,
			`${CSS_FILE}:13:1: [css-module-orphan-class] \`.stringOnly\``,
		]);
	});

	it('skips a module read through an index it cannot name or passed on whole', () => {
		const css = '.small { color: red; }\n.large { color: red; }';
		for (const body of [
			'export const f = (size: string) => styles[size];',
			// biome-ignore lint/suspicious/noTemplateCurlyInString: source code for the lint under test, a template literal on purpose
			'export const g = (kind: string) => styles[`type_${kind}`];',
			'export const h = clsx(styles);',
			'export const i = {...styles};',
			'export const j = <Child styles={styles} />;',
			'const alias = styles;\nexport const k = alias.small;',
		]) {
			expect(lintCss(css, {'fluxer_app/src/x/A.tsx': reader(body)}), body).toEqual([]);
		}
		// A parse failure counts as a read of every class, never as a finding.
		expect(lintCss(css, {'fluxer_app/src/x/A.tsx': reader('export const = ;')})).toEqual([]);
	});

	it('reports every class of a module nothing imports, saying so', () => {
		const problems = lintFileWithPipeline(CSS_FILE, '.alone { color: red; }', 'all', {
			linters: ['web-safety'],
			rules: RULES,
			cssModuleSources: {
				[`fluxer_app/${CSS_FILE}`]: '.alone { color: red; }',
				'fluxer_app/src/x/Unrelated.tsx': 'export const x = 1;',
			},
			defaultPackage: 'fluxer_app',
		}).problems;
		expect(problems).toEqual([
			`${CSS_FILE}:1:1: [css-module-orphan-class] \`.alone\` styles nothing: no app file imports this CSS module (if upstream moved the element, move the fork's rule to the module that styles it now; otherwise remove it; tyne-chat/tyne#1213)`,
		]);
	});

	it('skips a module that is not among the workspace files, whose importers it cannot count', () => {
		const problems = lintFileWithPipeline(CSS_FILE, '.madeUp { color: red; }', 'all', {
			linters: ['web-safety'],
			rules: RULES,
			cssModuleSources: {'fluxer_app/src/x/Unrelated.tsx': 'export const x = 1;'},
			defaultPackage: 'fluxer_app',
		}).problems;
		expect(problems).toEqual([]);
	});

	it('reads selectors, not comments, strings, at-rules, keyframes or :global classes', () => {
		const css = [
			'/* .inComment { } */',
			'@media (min-width: 37.5rem) {',
			'\t.inMedia:not(.negated), .second > .child { color: red; }',
			'}',
			"[data-flx^='a.attr'] .afterAttr { color: red; }",
			':global(.theme-light) .localAfterGlobal { color: red; }',
			':global .allGlobal .stillGlobal, .localAgain { color: red; }',
			'@keyframes pulse { 0% { opacity: 0; } 50.5% { opacity: 1; } }',
			'.parent {',
			'\tcolor: red;',
			'\t&.nested { color: blue; }',
			'}',
			'.url { background: url(./a.b.png); }',
		].join('\n');
		expect(
			extractCssModuleClassSelectors(css).map((sel: {name: string; line: number}) => `${sel.line}:${sel.name}`),
		).toEqual([
			'3:inMedia',
			'3:negated',
			'3:second',
			'3:child',
			'5:afterAttr',
			'6:localAfterGlobal',
			'7:localAgain',
			'9:parent',
			'11:nested',
			'13:url',
		]);
	});

	it('counts classes pulled in by composes, locally and from other modules', () => {
		expect(
			extractCssComposes(
				[
					'.a { composes: base extra; }',
					".b { composes: shared from '@app/x/Thing.module.css'; }",
					'.c { composes: globalOne from global; }',
				].join('\n'),
			),
		).toEqual([
			{names: ['base', 'extra'], from: null},
			{names: ['shared'], from: '@app/x/Thing.module.css'},
		]);
		const css = ['.used { composes: base; }', '.base { color: red; }', '.shared { color: red; }'].join('\n');
		const importers = {'fluxer_app/src/x/A.tsx': reader('export const a = styles.used;')};
		expect(lintCss(css, importers)).toEqual([`${CSS_FILE}:3:1: [css-module-orphan-class] \`.shared\``]);
		expect(
			lintCss(css, importers, {
				sources: {'fluxer_app/src/y/Other.module.css': ".x { composes: shared from '@app/x/Thing.module.css'; }"},
			}),
		).toEqual([]);
	});

	it('honours a rule-scoped ignore on the fork line', () => {
		const css = [
			'/* web-safety-ignore[css-module-orphan-class]: read by the desktop shell through a data attribute */',
			'.shellOnly { color: red; }',
			'.unread { color: red; }',
		].join('\n');
		expect(lintCss(css, {'fluxer_app/src/x/A.tsx': reader('export const a = 1;')})).toEqual([
			`${CSS_FILE}:3:1: [css-module-orphan-class] \`.unread\``,
		]);
	});

	it('names classes as rspack 2.3.6 exports them with camel-case-only', () => {
		const probed: Record<string, string> = {
			headerLabel: 'headerLabel',
			'foo-bar': 'fooBar',
			type_update: 'typeUpdate',
			fooBAR: 'fooBar',
			a1b: 'a1b',
			'--x-y': 'xY',
			'Foo-Bar_baz': 'fooBarBaz',
			'col-2': 'col2',
			'h1-title': 'h1Title',
			'x2y-z': 'x2yZ',
			ABC: 'abc',
			myURLThing: 'myUrlThing',
			'foo--bar': 'fooBar',
			foo__bar: 'fooBar',
			'trailing-': 'trailing',
			'é-ü': 'éÜ',
			'a-1': 'a1',
		};
		for (const [className, exported] of Object.entries(probed)) {
			expect(cssModuleExportName(className), className).toBe(exported);
		}
	});

	it('maps reads to the module each import resolves to', () => {
		const reads = collectCssModuleReads(
			'fluxer_app/src/x/y/A.tsx',
			[
				"import a from '../Thing.module.css';",
				"import b from '@app/x/y/Other.module.css';",
				"import type c from '@app/x/Typed.module.css';",
				'export const v = [a.one, b["two"], b[key]];',
			].join('\n'),
		);
		expect([...reads.keys()]).toEqual(['fluxer_app/src/x/Thing.module.css', 'fluxer_app/src/x/y/Other.module.css']);
		expect([...(reads.get('fluxer_app/src/x/Thing.module.css')?.reads ?? [])]).toEqual(['one']);
		expect([...(reads.get('fluxer_app/src/x/y/Other.module.css')?.reads ?? [])]).toEqual(['two']);
		expect(reads.get('fluxer_app/src/x/y/Other.module.css')?.open).toHaveLength(1);
	});
});
