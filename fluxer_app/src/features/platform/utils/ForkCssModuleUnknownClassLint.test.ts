// SPDX-License-Identifier: AGPL-3.0-or-later

// Fork: tests of `css-module-unknown-class` (scripts/fork-lint/css-module-keys.mjs and the web-safety AST pass,
// tyne-chat/tyne#1215): a CSS module read whose name matches none of the names the build exports.

import fs from 'node:fs';
import path from 'node:path';
import {describe, expect, it} from 'vitest';
import {lintFileWithPipeline} from '../../../../scripts/fork-lint/engine.mjs';

const FIXTURES = path.resolve(__dirname, '../../../../scripts/fork-lint/__fixtures__');
const SCRIPT_FILE = 'src/x/Thing.tsx';
const CSS_REPO_FILE = 'fluxer_app/src/x/Thing.module.css';
const CSS = [
	'.icon { color: red; }',
	'.type_create .icon { color: green; }',
	'.type_update .icon { color: yellow; }',
	'.rowGroupDM { color: blue; }',
	'.menu-item { color: red; }',
	':global(.outside) { color: red; }',
].join('\n');

type LintOptions = {css?: string; file?: string; sources?: Record<string, string>};

function lint(source: string, options: LintOptions = {}): Array<string> {
	const file = options.file ?? SCRIPT_FILE;
	return lintFileWithPipeline(file, source, 'all', {
		linters: ['web-safety'],
		rules: new Set(['css-module-unknown-class']),
		forkLines: null,
		cssModuleSources: {
			[CSS_REPO_FILE]: options.css ?? CSS,
			[`fluxer_app/${file}`]: source,
			...options.sources,
		},
		defaultPackage: 'fluxer_app',
	}).problems;
}

/** `line: key` for each finding. */
function findings(source: string, options: LintOptions = {}): Array<string> {
	return lint(source, options).map((problem: string) => {
		const match = problem.match(/:(\d+):\d+: \[css-module-unknown-class\] `([^`]+)`/);
		return match ? `${match[1]}: ${match[2]}` : problem;
	});
}

const reader = (...body: Array<string>): string =>
	["import styles from '@app/x/Thing.module.css';", ...body].join('\n');

describe('css-module-unknown-class', () => {
	it('fires on the unfixed activity log row and clears once the key is the exported name (tyne-chat/tyne#1215)', () => {
		const tsx = fs.readFileSync(path.join(FIXTURES, 'tyne1215_guild_audit_log_tab.tsx.fixture'), 'utf8');
		const css = fs.readFileSync(path.join(FIXTURES, 'tyne1215_guild_audit_log_tab.module.css.fixture'), 'utf8');
		const file = 'src/features/guild/components/modals/guild_tabs/GuildAuditLogTab.tsx';
		const cssFile = 'fluxer_app/src/features/guild/components/modals/guild_tabs/GuildAuditLogTab.module.css';
		const line = tsx.split('\n').findIndex((text) => text.includes('// finding')) + 1;
		const options = {file, sources: {[cssFile]: css}};

		expect(findings(tsx, options)).toEqual([`${line}: target_\${…}`, `${line}: type_\${…}`]);
		const fixed = tsx.replace(
			// biome-ignore lint/suspicious/noTemplateCurlyInString: source code for the lint under test, a template literal on purpose
			'`type_${actionKind}` as keyof typeof styles',
			"actionKind === 'create' ? 'typeCreate' : actionKind === 'update' ? 'typeUpdate' : 'typeDelete'",
		);
		expect(findings(fixed, options)).toEqual([`${line}: target_\${…}`]);
	});

	it('names the exported spelling of a raw class name, as for the group DM skeleton (tyne-chat/tyne#1232)', () => {
		const problems = lint(reader('export const a = styles.rowGroupDM;', "export const b = styles['menu-item'];"));
		expect(problems).toHaveLength(2);
		expect(problems[0]).toContain('`rowGroupDM` can never name a class of src/x/Thing.module.css');
		expect(problems[0]).toContain('the build exports it as `rowGroupDm`');
		expect(problems[1]).toContain('the build exports it as `menuItem`');
	});

	it('accepts the names the build exports', () => {
		const source = reader(
			'export const a = [styles.icon, styles.typeCreate, styles.rowGroupDm, styles.menuItem];',
			"export const b = styles['typeUpdate'];",
			// biome-ignore lint/suspicious/noTemplateCurlyInString: source code for the lint under test, a template literal on purpose
			'export const c = (kind: string) => styles[`type${kind}` as keyof typeof styles];',
		);
		expect(findings(source)).toEqual([]);
	});

	it('follows literals, templates, concatenation, conditionals, fallbacks and constants', () => {
		const source = reader(
			"export const a = styles['type_update'];",
			// biome-ignore lint/suspicious/noTemplateCurlyInString: source code for the lint under test, a template literal on purpose
			'export const b = (kind: string) => styles[`type_${kind}` as keyof typeof styles];',
			"export const c = (kind: string) => styles[('type_' + kind) as keyof typeof styles];",
			"export const d = (on: boolean) => styles[on ? 'typeCreate' : 'type_delete'];",
			"export const e = (key?: 'typeCreate') => styles[key ?? 'missing'];",
			'const PREFIX = `type_`;',
			// biome-ignore lint/suspicious/noTemplateCurlyInString: source code for the lint under test, a template literal on purpose
			'const KEY = `${PREFIX}create`;',
			'export const f = styles[KEY as keyof typeof styles];',
		);
		expect(findings(source)).toEqual([
			'2: type_update',
			// biome-ignore lint/suspicious/noTemplateCurlyInString: a finding as the lint names the key, with ${…} for its run-time part
			'3: type_${…}',
			// biome-ignore lint/suspicious/noTemplateCurlyInString: a finding as the lint names the key, with ${…} for its run-time part
			'4: type_${…}',
			'5: type_delete',
			'6: missing',
			'9: type_create',
		]);
	});

	it('leaves keys known only at run time alone', () => {
		const source = reader(
			'export const a = (size: string) => styles[size as keyof typeof styles];',
			// biome-ignore lint/suspicious/noTemplateCurlyInString: source code for the lint under test, a template literal on purpose
			'export const b = (size: string) => styles[`${size}` as keyof typeof styles];',
			"let key = 'type_update';",
			"key = 'typeUpdate';",
			'export const c = styles[key as keyof typeof styles];',
			'const map = {create: styles.typeCreate} as const;',
			'export const d = (kind: keyof typeof map) => map[kind];',
		);
		expect(findings(source)).toEqual([]);
	});

	it('counts more alternatives than it follows as a part known only at run time', () => {
		const pick = (depth: number): string =>
			depth === 0 ? "'missing'" : `(c${depth} ? ${pick(depth - 1)} : ${pick(depth - 1)})`;
		const params = Array.from({length: 6}, (_, i) => `c${i + 1}: boolean`).join(', ');
		const read = (key: string): string =>
			reader(`export const a = (${params}) => styles[${key} as keyof typeof styles];`);
		// 16 alternatives are followed; 64 are not, and then the text around them still counts.
		expect(findings(read(pick(4)))).toEqual(['2: missing']);
		expect(findings(read(pick(6)))).toEqual([]);
		// biome-ignore lint/suspicious/noTemplateCurlyInString: a finding as the lint names the key, with ${…} for its run-time part
		expect(findings(read(`\`x_\${${pick(6)}}\``))).toEqual(['2: x_${…}']);
	});

	it('finds reads in closures, loops, try blocks and through a const alias, not through a shadowing local', () => {
		const source = reader(
			'export function rows(kinds: Array<string>) {',
			'	const out: Array<string | undefined> = [];',
			'	for (const kind of kinds) {',
			'		try {',
			// biome-ignore lint/suspicious/noTemplateCurlyInString: source code for the lint under test, a template literal on purpose
			'			out.push(styles[`type_${kind}` as keyof typeof styles]);',
			'		} catch {',
			'			out.push(kinds.map(() => styles.rowGroupDM)[0]);',
			'		}',
			'	}',
			'	const alias = styles;',
			'	out.push(alias.type_update as string | undefined);',
			'	return out;',
			'}',
			'export function shadowed(styles: Record<string, string>) {',
			'	return styles.type_update;',
			'}',
		);
		// biome-ignore lint/suspicious/noTemplateCurlyInString: a finding as the lint names the key, with ${…} for its run-time part
		expect(findings(source)).toEqual(['6: type_${…}', '8: rowGroupDM', '12: type_update']);
	});

	it('skips a module that is not among the workspace files and classes outside the module scope', () => {
		const elsewhere = "import other from '@app/y/Other.module.css';\nexport const a = other.type_update;";
		expect(findings(elsewhere)).toEqual([]);
		expect(findings(reader('export const a = styles.outside;'))).toEqual(['2: outside']);
	});
});
