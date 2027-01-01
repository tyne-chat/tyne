// SPDX-License-Identifier: AGPL-3.0-or-later

// Fork: tests for the unified monorepo 4-stage compiler-pipeline linter (`scripts/fork-lint.mjs`
// and `scripts/fork-lint/*`, tyne-chat/tyne#953).

import {execFileSync, spawnSync} from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {describe, expect, it} from 'vitest';
import {
	ALL_BACKEND_DESKTOP_RULES,
	loadForkGuardedDesktopIpcChannels,
} from '../../../../scripts/fork-backend-desktop-lint.mjs';
import {discoverMonorepoTargets, readGitFilesAtRef} from '../../../../scripts/fork-lint/discovery.mjs';
import {lintSourceUnitWithPipeline} from '../../../../scripts/fork-lint/engine.mjs';
import {parseAndBuildTsModuleIR} from '../../../../scripts/fork-lint/ir-ts.mjs';
import {createSourceUnit} from '../../../../scripts/fork-lint/source-unit.mjs';
import {ALL_MONOREPO_LINTERS, lintFileWithPipeline, runForkLintCli} from '../../../../scripts/fork-lint.mjs';
import {
	enclosingAstSymbol,
	evaluateReviewedForLinters,
	ReviewedLintCatalog,
	ReviewedLintEntry,
	reviewedCatalogExists,
} from '../../../../scripts/fork-lint-reviewed.mjs';
import {ALL_WEB_SAFETY_RULES, discoverMobxStateModules} from '../../../../scripts/fork-web-safety-lint.mjs';

const TEST_STORES = new Set(['@app/features/user/state/Users']);
const SCRIPT_PATH = path.resolve(import.meta.dirname, '../../../../scripts/fork-lint.mjs');

describe('fork-lint compiler pipeline (monorepo)', () => {
	it('parses a multi-issue TSX file once and dispatches web-safety, render-fetch, string, and px over shared IR', () => {
		const source = [
			"import Users from '@app/features/user/state/Users';",
			'export function BrokenBanner() {',
			'\tconst name = Users.currentUser?.username;',
			"\tvoid http.get('/api/users/@me');",
			'\treturn <div style={{width: 24}}>Unsaved Banner {name}</div>;',
			'}',
		].join('\n');

		const parsedFiles: Array<string> = [];
		const result = lintFileWithPipeline('src/BrokenBanner.tsx', source, 'all', {
			mobxStateModules: TEST_STORES,
			onParse: (file) => parsedFiles.push(file),
		});

		expect(parsedFiles).toEqual(['src/BrokenBanner.tsx']);
		expect(result.parseCount).toBe(1);
		expect(result.problemsByLinter.get('web-safety')).toEqual([
			'src/BrokenBanner.tsx:3:15: [missing-observer] component `BrokenBanner` reads `Users.currentUser` during render without `observer()` (never re-renders on store changes)',
		]);
		expect(result.problemsByLinter.get('render-fetch')).toEqual([
			'src/BrokenBanner.tsx:4:7: [render-fetch] network call `http.get()` inside React render/hook body (move into useEffect with deps or an event handler; tyne-chat/tyne#114)',
		]);
		expect(result.problemsByLinter.get('px')).toEqual(['src/BrokenBanner.tsx:5: width: 24 (px)']);
		expect(result.problemsByLinter.get('string')).toEqual(['src/BrokenBanner.tsx:5:34: JSX text: "Unsaved Banner"']);
	});

	it('reuses shared SourceUnit & TsModuleIR fields (enclosingSymbol, scope shadowing, runsInRender, directAwaitStmtIndices)', () => {
		const unit = createSourceUnit({
			repoFile: 'fluxer_desktop/src/main/WindowHelper.ts',
			displayFile: 'src/WindowHelper.ts',
			source: [
				'export async function refresh(win: any, localStorage: Storage) {',
				'\tvoid localStorage.getItem("k");',
				'\tawait Promise.resolve();',
				'\twin.focus();',
				'}',
			].join('\n'),
		});
		const ir = parseAndBuildTsModuleIR(unit);
		expect(ir.parseError).toBeNull();
		if (
			ir.parseError ||
			!('ast' in ir) ||
			!ir.ast ||
			!ir.functionList ||
			!ir.enclosingSymbol ||
			!ir.isLexicallyShadowed
		) {
			throw new Error('Expected TsModuleIR to be populated');
		}
		expect(ir.functionList).toHaveLength(1);
		expect(ir.functionList[0].directAwaitStmtIndices.has(1)).toBe(true);

		const firstStmt = ir.ast.body[0];
		if (firstStmt.type !== 'ExportNamedDeclaration' || firstStmt.declaration?.type !== 'FunctionDeclaration') {
			throw new Error('Expected exported function declaration');
		}
		const firstBodyStmt = firstStmt.declaration.body.body[0];
		if (firstBodyStmt.type !== 'ExpressionStatement') {
			throw new Error('Expected expression statement');
		}
		const expr =
			firstBodyStmt.expression.type === 'UnaryExpression'
				? firstBodyStmt.expression.argument
				: firstBodyStmt.expression;
		if (expr.type !== 'CallExpression' || expr.callee.type !== 'MemberExpression') {
			throw new Error('Expected call expression');
		}
		const idNode = expr.callee.object;
		expect(ir.enclosingSymbol(idNode)).toBe('refresh');
		expect(enclosingAstSymbol([firstStmt.declaration])).toBe('refresh');
		expect(ir.isLexicallyShadowed(idNode, 'localStorage')).toBe(true);
	});

	it('preserves legacy wrapper constants and workspace discovery helpers', () => {
		// 14 and 16 with web-upstream-branding and upstream-branding (tyne-chat/tyne#1018); 17 backend-desktop
		// rules with fork-test-sleep (tyne-chat/tyne#1019); 15 web-safety with css-module-orphan-class (tyne-chat/tyne#1213),
		// 16 with css-module-unknown-class (tyne-chat/tyne#1215); 18 with zoom-blind-popover-offset and
		// zoom-blind-canvas (tyne-chat/tyne#1298); 19 with middle-click-scrolls (tyne-chat/tyne#1311);
		// 20 with css-module-unescaped-selector (tyne-chat/tyne#1372); 21 with upstream-app-name (tyne-chat/tyne#1401);
		// 18 backend-desktop with api-json-row-copy (tyne-chat/tyne#1358), 19 with rust-eager-guard (tyne-chat/tyne#885),
		// 20 with api-file-store (tyne-chat/tyne#322), 22 with the two of native-job-memory.mjs (tyne-chat/tyne#885).
		expect(ALL_WEB_SAFETY_RULES.size).toBe(21);
		// rust-items-after-test-module was dropped for Clippy's own check (tyne-chat/tyne#990).
		expect(ALL_BACKEND_DESKTOP_RULES.size).toBe(22);
		expect(typeof discoverMobxStateModules).toBe('function');
		expect(typeof loadForkGuardedDesktopIpcChannels).toBe('function');
	});

	it('treats rem/percentage template expressions in JSX styles as non-px under AST analysis', () => {
		const source = [
			'export function Progress({depth, pct}: {depth: number; pct: number}) {',
			`\treturn <div style={{paddingInlineStart: \`$\{'0.5 + depth * 0.75'}rem\`, width: \`$\{'pct'}%\`}} />;`,
			'}',
		].join('\n');
		const result = lintFileWithPipeline('src/Progress.tsx', source, 'all', {linters: ['px']});
		expect(result.problems).toEqual([]);
	});

	it('evaluates multi-linter reviewed catalog staleness and suppression metrics in one pass', () => {
		const catalog = ReviewedLintCatalog.fromEntries([
			new ReviewedLintEntry({
				linter: 'web-safety',
				rule: 'raw-web-storage',
				file: 'fluxer_app/src/Sample.tsx',
				enclosing: 'Sample',
				symbol: 'localStorage',
				reason: 'reviewed upstream exception',
			}),
			new ReviewedLintEntry({
				linter: 'string',
				rule: 'string-lint',
				file: 'fluxer_app/src/Sample.tsx',
				enclosing: 'Other',
				target: 'JSX text',
				reason: 'stale entry that no longer matches',
			}),
		]);

		lintFileWithPipeline(
			'src/Sample.tsx',
			['export function Sample() {', '\tlocalStorage.setItem("a", "b");', '\treturn <div />;', '}'].join('\n'),
			'all',
			{linters: ALL_MONOREPO_LINTERS, reviewed: catalog},
		);

		const summary = evaluateReviewedForLinters(catalog, ['web-safety', 'string']);
		expect(summary.totalSuppressed).toBe(1);
		expect(summary.byLinter.get('web-safety')?.suppressed).toBe(1);
		expect(summary.byLinter.get('web-safety')?.staleEntries).toEqual([]);
		expect(summary.allStaleEntries).toHaveLength(1);
		expect(summary.allStaleEntries[0].linter).toBe('string');
		expect(typeof runForkLintCli).toBe('function');
		expect(reviewedCatalogExists()).toBe(true);
	});

	it('produces per-linter violations and staleReviewed entries in a single --audit-json pass', () => {
		const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fork-lint-audit-'));
		try {
			const catalogPath = path.join(tmpDir, 'reviewed.json');
			fs.writeFileSync(
				catalogPath,
				JSON.stringify({
					version: 1,
					entries: [
						{
							linter: 'web-safety',
							rule: 'raw-web-storage',
							file: 'fluxer_app/src/Missing.tsx',
							enclosing: 'Missing',
							symbol: 'localStorage',
							reason: 'deliberately stale for test',
						},
					],
				}),
			);

			const stdout = execFileSync(
				'node',
				[
					SCRIPT_PATH,
					'--linter',
					'render-fetch,web-safety',
					'--upstream',
					'HEAD',
					'--reviewed',
					catalogPath,
					'--audit-json',
					'src/features/ui/action_menu/items/ChannelMenuData.tsx',
				],
				{
					cwd: path.resolve(import.meta.dirname, '../../../..'),
					encoding: 'utf8',
				},
			);
			const payload = JSON.parse(stdout);
			expect(payload.linters['render-fetch'].violations).toEqual([]);
			expect(payload.linters['web-safety'].violations).toHaveLength(1);
			expect(payload.linters['web-safety'].violations[0]).toContain('[mobx-stale-memo]');
			expect(payload.linters['web-safety'].staleReviewed).toHaveLength(1);
			expect(payload.linters['web-safety'].staleReviewed[0]).toContain('Stale reviewed entry:');
		} finally {
			fs.rmSync(tmpDir, {recursive: true, force: true});
		}
	});

	it('restricts CSS passes to fluxer_app/src stylesheets', () => {
		const desktopCss = lintFileWithPipeline('fluxer_desktop/src/splash/index.css', '.splash { width: 92px; }', 'all', {
			linters: ['px', 'web-safety'],
		});
		expect(desktopCss.problems).toEqual([]);

		const appCss = lintFileWithPipeline('src/Example.module.css', '.box { width: 24px; }', 'all', {
			linters: ['px'],
		});
		expect(appCss.problems).toEqual(['src/Example.module.css:1: 24px']);
	});

	it('rejects unscoped ignores, reports unused ignores, enforces catalogue count & fork-line non-suppression, and catches merge-base regressions', () => {
		// Rule-scoped ignore validation & unused ignore reporting.
		const unscoped = lintFileWithPipeline(
			'src/Example.tsx',
			[
				'export function Comp() {',
				'\t// web-safety-ignore: missing rule scope',
				'\tlocalStorage.setItem("a", "b");',
				'}',
			].join('\n'),
			'all',
			{linters: ['web-safety']},
		);
		expect(unscoped.problems.some((p) => p.includes('[unscoped-ignore]'))).toBe(true);
		expect(unscoped.problems.some((p) => p.includes('[raw-web-storage]'))).toBe(true);

		const unused = lintFileWithPipeline(
			'src/Example.tsx',
			['// web-safety-ignore[raw-web-storage]: leftover comment', 'export const clean = 1;'].join('\n'),
			'all',
			{linters: ['web-safety']},
		);
		expect(unused.problems).toEqual([
			'src/Example.tsx:1:1: [unused-ignore] unused `web-safety-ignore` for rule(s) [raw-web-storage] (no matching violation suppressed)',
		]);

		// Catalogue count matching & fork-line non-suppression.
		const catalog = ReviewedLintCatalog.fromEntries([
			new ReviewedLintEntry({
				linter: 'web-safety',
				rule: 'raw-web-storage',
				file: 'fluxer_app/src/CatalogTest.tsx',
				enclosing: 'UpstreamFn',
				symbol: 'localStorage',
				count: 1,
				reason: 'reviewed single occurrence',
			}),
		]);
		const forkEdited = lintFileWithPipeline(
			'src/CatalogTest.tsx',
			['export function UpstreamFn() {', '\tlocalStorage.getItem("k");', '\tlocalStorage.getItem("fork");', '}'].join(
				'\n',
			),
			'all',
			{
				linters: ['web-safety'],
				forkLines: new Set([3]),
				reviewed: catalog,
			},
		);
		expect(forkEdited.problems).toEqual([
			'src/CatalogTest.tsx:3:2: [raw-web-storage] direct `localStorage` usage fails in production builds where storage is stripped (use AppStorage / makePersistent; tyne-chat/tyne#140)',
		]);
		expect(catalog.unmatchedEntries('web-safety')).toEqual([]);

		// Mismatched expected count fails stale check & leaves surplus finding un-suppressed.
		const twoHits = lintFileWithPipeline(
			'src/CatalogTest.tsx',
			['export function UpstreamFn() {', '\tlocalStorage.getItem("a");', '\tlocalStorage.getItem("b");', '}'].join(
				'\n',
			),
			'all',
			{
				linters: ['web-safety'],
				reviewed: ReviewedLintCatalog.fromEntries([
					new ReviewedLintEntry({
						linter: 'web-safety',
						rule: 'raw-web-storage',
						file: 'fluxer_app/src/CatalogTest.tsx',
						enclosing: 'UpstreamFn',
						symbol: 'localStorage',
						count: 1,
						reason: 'only expected 1',
					}),
				]),
			},
		);
		expect(twoHits.problems).toHaveLength(1);
		expect(twoHits.problems[0]).toContain(':3:2:');

		// mergeBase diffing catches fork edits that break unmodified upstream lines (e.g. removing observer()).
		const baseSrc = [
			"import {observer} from 'mobx-react-lite';",
			"import Users from '@app/features/user/state/Users';",
			'export const UpstreamRow = observer(function UpstreamRow() {',
			'\tconst u = Users.currentUser;',
			'\treturn <span>{u?.username}</span>;',
			'});',
		].join('\n');
		const headSrc = [
			"import Users from '@app/features/user/state/Users';",
			'export function UpstreamRow() {',
			'\tconst u = Users.currentUser;',
			'\treturn <span>{u?.username}</span>;',
			'}',
		].join('\n');
		const regression = lintFileWithPipeline('src/UpstreamRow.tsx', headSrc, 'all', {
			linters: ['web-safety'],
			mobxStateModules: TEST_STORES,
			forkLines: new Set([2]),
			mergeBaseSource: baseSrc,
		});
		expect(regression.problems).toHaveLength(1);
		expect(regression.problems[0]).toContain('[missing-observer]');

		// Adding a 2nd store read on a fork line in an unobserved upstream component must not be hidden by base dedupe.
		const twoReadBase = [
			"import Users from '@app/features/user/state/Users';",
			"import PersonaStore from '@app/features/persona/state/PersonaStore';",
			'export function TwoReadComp() {',
			'\tconst u = Users.currentUser;',
			'\treturn <span>{u?.username}</span>;',
			'}',
		].join('\n');
		const twoReadHead = [
			"import Users from '@app/features/user/state/Users';",
			"import PersonaStore from '@app/features/persona/state/PersonaStore';",
			'export function TwoReadComp() {',
			'\tconst u = Users.currentUser;',
			'\tconst count = PersonaStore.personas.length;',
			'\treturn <span>{u?.username}{count}</span>;',
			'}',
		].join('\n');
		const twoReadResult = lintFileWithPipeline('src/TwoReadComp.tsx', twoReadHead, 'all', {
			linters: ['web-safety'],
			mobxStateModules: new Set([...TEST_STORES, '@app/features/persona/state/PersonaStore']),
			forkLines: new Set([5]),
			mergeBaseSource: twoReadBase,
		});
		expect(twoReadResult.problems).toEqual([
			'src/TwoReadComp.tsx:5:16: [missing-observer] component `TwoReadComp` reads `PersonaStore.personas` during render without `observer()` (never re-renders on store changes)',
		]);
	});

	it('fails closed on bad --upstream in diff mode, discovers untracked/C-quoted files, blocks unknownProvenance suppression, and runs CSS --linter px --all', () => {
		const appCwd = path.resolve(import.meta.dirname, '../../../..');
		const badUpstreamRun = spawnSync('node', [SCRIPT_PATH, '--upstream', 'refs/heads/does-not-exist-955'], {
			cwd: appCwd,
			encoding: 'utf8',
		});
		expect(badUpstreamRun.status).toBe(2);
		expect(badUpstreamRun.stderr).toContain('Unable to resolve git diff against upstream ref');

		// Explicit `--linter px --all` enables full CSS px-lint sweep.
		const pxSweepUnit = createSourceUnit({
			repoFile: 'fluxer_app/src/Sample.module.css',
			displayFile: 'src/Sample.module.css',
			source: '.card { width: 24px; }\n',
			lines: 'all',
			forkLines: null,
		});
		const pxSweepRes = lintSourceUnitWithPipeline(pxSweepUnit, {
			activeLinters: new Set(['px']),
			isAllUnfiltered: true,
			explicitLinters: true,
		});
		expect(pxSweepRes.problemsByLinter.get('px')).toEqual(['src/Sample.module.css:1: 24px']);

		// Temp git repo checks: untracked files in `--all`, C-quoted spaced paths, and unknownProvenance catalogue block.
		const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'fork-lint-git-'));
		try {
			const appDir = path.join(tmpRoot, 'fluxer_app');
			fs.mkdirSync(path.join(appDir, 'src'), {recursive: true});
			execFileSync('git', ['init', '-q'], {cwd: tmpRoot});
			execFileSync('git', ['config', 'user.email', 'test@example.com'], {cwd: tmpRoot});
			execFileSync('git', ['config', 'user.name', 'Test'], {cwd: tmpRoot});

			const baseFile = path.join(appDir, 'src', 'UpstreamClean.tsx');
			fs.writeFileSync(baseFile, 'export const a = 1;\n');
			execFileSync('git', ['add', '.'], {cwd: tmpRoot});
			execFileSync('git', ['commit', '-qm', 'base'], {cwd: tmpRoot});
			execFileSync('git', ['branch', '-f', 'upstream-ref', 'HEAD'], {cwd: tmpRoot});

			fs.writeFileSync(path.join(appDir, 'src', 'UntrackedFork.tsx'), 'export const x = <div>Hi</div>;\n');
			const spacedFile = path.join(appDir, 'src', 'Spaced Name.tsx');
			fs.writeFileSync(spacedFile, 'export const y = <span style={{width: 12}} />;\n');
			execFileSync('git', ['add', 'fluxer_app/src/Spaced Name.tsx'], {cwd: tmpRoot});
			execFileSync('git', ['commit', '-qm', 'fork'], {cwd: tmpRoot});

			const allTargets = discoverMonorepoTargets({
				repoRoot: tmpRoot,
				appDir,
				upstream: 'upstream-ref',
				all: true,
				activeLinters: new Set(['px', 'string']),
			});
			expect(allTargets.some((t) => t.appFile === 'src/UntrackedFork.tsx' && t.changeKind === 'added')).toBe(true);
			expect(allTargets.some((t) => t.appFile === 'src/Spaced Name.tsx' && t.changeKind === 'added')).toBe(true);

			const unknownTargets = discoverMonorepoTargets({
				repoRoot: tmpRoot,
				appDir,
				upstream: 'refs/heads/missing-upstream-ref',
				all: true,
				activeLinters: new Set(['web-safety']),
			});
			const untrackedTarget = unknownTargets.find((t) => t.appFile === 'src/UntrackedFork.tsx');
			expect(untrackedTarget?.unknownProvenance).toBe(true);

			const unknownCatalog = ReviewedLintCatalog.fromEntries([
				new ReviewedLintEntry({
					linter: 'web-safety',
					rule: 'raw-web-storage',
					file: 'fluxer_app/src/UnknownProv.tsx',
					enclosing: 'f',
					symbol: 'localStorage',
					reason: 'must not suppress when provenance is unknown',
				}),
			]);
			const unknownUnit = createSourceUnit({
				repoFile: 'fluxer_app/src/UnknownProv.tsx',
				displayFile: 'src/UnknownProv.tsx',
				source: 'export function f() { return localStorage.getItem("k"); }\n',
				lines: 'all',
				forkLines: new Set([99]),
				unknownProvenance: true,
			});
			const unknownRes = lintSourceUnitWithPipeline(unknownUnit, {
				activeLinters: new Set(['web-safety']),
				reviewed: unknownCatalog,
				mergeBaseSource: '',
			});
			expect(unknownRes.problemsByLinter.get('web-safety')).toHaveLength(1);
			expect(unknownCatalog.unmatchedEntries('web-safety')).toHaveLength(1);

			// Explicit-arg `!all` diff mode fails closed on missing upstream ref (parity with Dart discovery).
			expect(() =>
				discoverMonorepoTargets({
					repoRoot: tmpRoot,
					appDir,
					upstream: 'refs/heads/missing-upstream-ref',
					all: false,
					activeLinters: new Set(['web-safety']),
					givenArgs: ['src/UntrackedFork.tsx'],
				}),
			).toThrow(/Unable to resolve git diff against upstream ref/);

			// Pre-existing non-fork `[unused-ignore]` is subtracted via mergeBase while fork-line `[unused-ignore]` still fires.
			const dirBase = ['// web-safety-ignore[raw-web-storage]: legacy upstream', 'export const a = 1;'].join('\n');
			const dirHead = [
				'// web-safety-ignore[raw-web-storage]: legacy upstream',
				'// web-safety-ignore[raw-web-storage]: new fork unused ignore',
				'export const a = 2;',
			].join('\n');
			const dirUnit = createSourceUnit({
				repoFile: 'fluxer_app/src/DirectiveDiff.tsx',
				displayFile: 'src/DirectiveDiff.tsx',
				source: dirHead,
				lines: new Set([2, 3]),
				forkLines: new Set([2, 3]),
			});
			const dirRes = lintSourceUnitWithPipeline(dirUnit, {
				activeLinters: new Set(['web-safety']),
				mergeBaseSource: dirBase,
			});
			expect(dirRes.problemsByLinter.get('web-safety')).toEqual([
				'src/DirectiveDiff.tsx:2:1: [unused-ignore] unused `web-safety-ignore` for rule(s) [raw-web-storage] (no matching violation suppressed)',
			]);

			// Under unknownProvenance `--all`, CSS rules including zoom-blind-viewport still run for [unused-ignore] checks.
			const cssUnknownUnit = createSourceUnit({
				repoFile: 'fluxer_app/src/UnknownCss.module.css',
				displayFile: 'src/UnknownCss.module.css',
				source: '/* web-safety-ignore[zoom-blind-viewport]: leftover */\n.box { width: 1rem; }\n',
				lines: 'all',
				forkLines: null,
				unknownProvenance: true,
			});
			const cssUnknownRes = lintSourceUnitWithPipeline(cssUnknownUnit, {
				activeLinters: new Set(['web-safety']),
				isAllUnfiltered: true,
			});
			expect(cssUnknownRes.problemsByLinter.get('web-safety')).toEqual([
				'src/UnknownCss.module.css:1:1: [unused-ignore] unused `web-safety-ignore` for rule(s) [zoom-blind-viewport] (no matching violation suppressed)',
			]);

			// F-082: diff.mnemonicPrefix=true / diff.noprefix=true must not break fork-line discovery.
			const prefixedFile = path.join(appDir, 'src', 'UpstreamClean.tsx');
			fs.writeFileSync(prefixedFile, 'export const a = 1;\nexport const b = <div style={{width: 14}} />;\n');
			execFileSync('git', ['config', 'diff.mnemonicPrefix', 'true'], {cwd: tmpRoot});
			execFileSync('git', ['config', 'diff.noprefix', 'true'], {cwd: tmpRoot});
			const prefixTargets = discoverMonorepoTargets({
				repoRoot: tmpRoot,
				appDir,
				upstream: 'upstream-ref',
				all: false,
				activeLinters: new Set(['px']),
			});
			const prefixedTarget = prefixTargets.find((t) => t.appFile === 'src/UpstreamClean.tsx');
			expect(prefixedTarget?.changeKind).toBe('modified');
			expect(prefixedTarget?.forkLines instanceof Set && prefixedTarget.forkLines.has(2)).toBe(true);
		} finally {
			fs.rmSync(tmpRoot, {recursive: true, force: true});
		}
	});

	it('fails closed on --audit-json / focused --check-reviewed with bad --upstream (F-005) and matches baseline findings & reviewed allowances by mapped location (F-006/F-127)', () => {
		const appCwd = path.resolve(import.meta.dirname, '../../../..');
		for (const extraArgs of [
			['--linter', 'web-safety', '--audit-json', '--upstream', 'refs/heads/does-not-exist-955'],
			[
				'--linter',
				'web-safety',
				'--check-reviewed',
				'--upstream',
				'refs/heads/does-not-exist-955',
				'src/Example.module.css',
			],
		]) {
			const res = spawnSync('node', [SCRIPT_PATH, ...extraArgs], {
				cwd: appCwd,
				encoding: 'utf8',
			});
			expect(res.status).toBe(2);
			expect(res.stderr).toContain('Cannot verify reviewed lint catalog without resolving upstream ref');
		}

		// Location-aware base subtraction (F-006): swapping which identical statement sits post-await catches the newly unsafe line.
		const swapBase = [
			'export async function check(win: BrowserWindow) {',
			'\twin.focus();',
			'\tawait work();',
			'\twin.focus();',
			'}',
		].join('\n');
		const swapHead = [
			'export async function check(win: BrowserWindow) {',
			'\tawait work();',
			'\twin.focus();',
			'\tif (win.isDestroyed()) return;',
			'\twin.focus();',
			'}',
		].join('\n');
		const swapUnit = createSourceUnit({
			repoFile: 'fluxer_desktop/src/main/SwapCheck.ts',
			displayFile: 'fluxer_desktop/src/main/SwapCheck.ts',
			source: swapHead,
			lines: 'all',
			forkLines: new Set([2, 4]),
		});
		const swapRes = lintSourceUnitWithPipeline(swapUnit, {
			activeLinters: new Set(['backend-desktop']),
			mergeBaseSource: swapBase,
		});
		expect(swapRes.problemsByLinter.get('backend-desktop')).toEqual([
			'fluxer_desktop/src/main/SwapCheck.ts:3:2: [desktop-window-safety] post-await `win.focus()` without `isDestroyed()` / `isAliveWindow()` guard',
		]);

		// Post-subtraction reviewed allowance cannot transfer from a subtracted base line to a new finding on an unchanged line (F-127).
		const strictTransferBase = [
			'export function sample() {',
			"\tlocalStorage.getItem('reviewed');",
			'\tconst fn = () => {',
			'\t\tconst localStorage = mockStorage;',
			"\t\treturn localStorage.getItem('unchanged');",
			'\t};',
			'\treturn fn();',
			'}',
		].join('\n');
		const strictTransferHead = [
			'export function sample() {',
			"\tlocalStorage.getItem('reviewed');",
			'\tconst fn = () => {',
			'\t\t// Removed shadow here.',
			"\t\treturn localStorage.getItem('unchanged');",
			'\t};',
			'\treturn fn();',
			'}',
		].join('\n');
		const strictTransferCatalog = ReviewedLintCatalog.fromEntries([
			new ReviewedLintEntry({
				linter: 'web-safety',
				rule: 'raw-web-storage',
				file: 'fluxer_app/src/StrictTransfer.tsx',
				symbol: 'localStorage',
				reason: 'single reviewed upstream storage',
			}),
		]);
		const strictTransferUnit = createSourceUnit({
			repoFile: 'fluxer_app/src/StrictTransfer.tsx',
			displayFile: 'src/StrictTransfer.tsx',
			source: strictTransferHead,
			lines: 'all',
			forkLines: new Set([4]),
		});
		const strictTransferRes = lintSourceUnitWithPipeline(strictTransferUnit, {
			activeLinters: new Set(['web-safety']),
			reviewed: strictTransferCatalog,
			mergeBaseSource: strictTransferBase,
		});
		expect(strictTransferRes.problemsByLinter.get('web-safety')).toEqual([
			'src/StrictTransfer.tsx:5:10: [raw-web-storage] direct `localStorage` usage fails in production builds where storage is stripped (use AppStorage / makePersistent; tyne-chat/tyne#140)',
		]);
		expect(strictTransferCatalog.unmatchedEntries('web-safety')).toHaveLength(1);
	});

	it('covers Round-4 fixes: scoped px-ok routing (F-093), unquoted CSS url brace masking (F-153), inner cfg(test) module scoping (F-115/F-152), site-keyed budget (F-127), and fail-closed cat-file -Z baseline reads (F-142)', () => {
		// F-093: unused px-ok[zoom-blind-viewport] reports under web-safety even when px is not active.
		const scopedZoomUnused = lintFileWithPipeline(
			'src/ZoomCheck.tsx',
			['/* px-ok[zoom-blind-viewport]: unused check */', 'const ok = true;'].join('\n'),
			'all',
			{linters: ['web-safety']},
		);
		expect(scopedZoomUnused.problems).toEqual([
			'src/ZoomCheck.tsx:1:1: [unused-ignore] unused `px-ok` for rule(s) [zoom-blind-viewport] (no matching violation suppressed)',
		]);

		// F-153: unquoted url(...) (including CSS escapes like u\72l / \75rl) with closing brace must keep px-ok active.
		const urlBraceCss = lintFileWithPipeline(
			'src/UrlBrace.module.css',
			[
				'/* px-ok: test rule with brace in url */',
				'.icon {',
				'  background: url(data:text/plain,});',
				'  mask-image: u\\72l(data:text/plain,});',
				'  background-image: \\75\\72\\6c(data:text/plain,});',
				'  border-width: 2px;',
				'}',
			].join('\n'),
			'all',
			{linters: ['px']},
		);
		expect(urlBraceCss.problems).toEqual([]);

		// F-165: missing-reason px-ok[zoom-blind-viewport] reports invalid-ignore under a web-safety-only run.
		const emptyReasonZoom = lintFileWithPipeline(
			'src/EmptyZoomReason.tsx',
			['/* px-ok[zoom-blind-viewport]: */', 'const ok = true;'].join('\n'),
			'all',
			{linters: ['web-safety']},
		);
		expect(emptyReasonZoom.problems).toEqual([
			'src/EmptyZoomReason.tsx:1:1: [invalid-ignore] `px-ok` directive must include a non-empty reason after `:`',
		]);

		// F-115/F-152: #![cfg(test)] inside an inline module masks only that module, not subsequent production async fns.
		const rustRes = lintFileWithPipeline(
			'fluxer_messages/src/inline_prod.rs',
			[
				'mod tests {',
				'    #![cfg(test)]',
				'    async fn helper() { std::fs::read("x"); }',
				'}',
				'pub async fn prod_fn() {',
				'    std::fs::read("prod");',
				'}',
			].join('\n'),
			'all',
			{linters: ['backend-desktop'], defaultPackage: ''},
		);
		expect(rustRes.problems).toEqual([
			'fluxer_messages/src/inline_prod.rs:6:5: [rust-async-blocking-fs] blocking `std::fs::read` inside `async fn prod_fn` (use `tokio::fs` or `spawn_blocking`)',
		]);

		// F-127: two findings on distinct columns/symbols on one unchanged line cannot share reviewed budget.
		const twoSiteCatalog = ReviewedLintCatalog.fromEntries([
			new ReviewedLintEntry({
				linter: 'web-safety',
				rule: 'raw-web-storage',
				file: 'fluxer_app/src/TwoSite.tsx',
				enclosing: 'twoSite',
				reason: 'only the right-hand sessionStorage branch was reviewed',
			}),
		]);
		const twoSiteBase = [
			'export function twoSite(cond: boolean) {',
			'\tconst localStorage = {getItem: () => null};',
			'\tconst ok = true;',
			"\treturn cond ? localStorage.getItem('a') : sessionStorage.getItem('b');",
			'}',
		].join('\n');
		const twoSiteHead = [
			'export function twoSite(cond: boolean) {',
			'\tconst sessionStorage = {getItem: () => null};',
			'\tconst ok = true;',
			"\treturn cond ? localStorage.getItem('a') : sessionStorage.getItem('b');",
			'}',
		].join('\n');
		const twoSiteUnit = createSourceUnit({
			repoFile: 'fluxer_app/src/TwoSite.tsx',
			displayFile: 'src/TwoSite.tsx',
			source: twoSiteHead,
			lines: 'all',
			forkLines: new Set([2]),
		});
		const twoSiteRes = lintSourceUnitWithPipeline(twoSiteUnit, {
			activeLinters: new Set(['web-safety']),
			reviewed: twoSiteCatalog,
			mergeBaseSource: twoSiteBase,
		});
		expect(twoSiteRes.problemsByLinter.get('web-safety')).toEqual([
			'src/TwoSite.tsx:4:16: [raw-web-storage] direct `localStorage` usage fails in production builds where storage is stripped (use AppStorage / makePersistent; tyne-chat/tyne#140)',
		]);
		expect(twoSiteCatalog.unmatchedEntries('web-safety')).toHaveLength(1);

		// F-162, F-181: primary subtraction keys on column on an unchanged mapped line so swapping bindings on other lines surfaces the newly broken column.
		const colSwapBase = [
			"import PersonaStore from '@app/features/persona/state/PersonaStore';",
			"import Users from '@app/features/user/state/Users';",
			"import {observer} from 'mobx-react-lite';",
			"import {useMemo} from 'react';",
			'export const ColSwap = observer(() => {',
			'\tconst versionA = PersonaStore.settings.version;',
			'\tconst versionB = Users.settings.version;',
			'\tconst x = useMemo(() => PersonaStore.personas.length, [versionA]); const y = useMemo(() => PersonaStore.personas.length, [versionB]);',
			'\treturn <div>{x + y}</div>;',
			'});',
		].join('\n');
		const colSwapHead = [
			"import PersonaStore from '@app/features/persona/state/PersonaStore';",
			"import Users from '@app/features/user/state/Users';",
			"import {observer} from 'mobx-react-lite';",
			"import {useMemo} from 'react';",
			'export const ColSwap = observer(() => {',
			'\tconst versionA = Users.settings.version;',
			'\tconst versionB = PersonaStore.settings.version;',
			'\tconst x = useMemo(() => PersonaStore.personas.length, [versionA]); const y = useMemo(() => PersonaStore.personas.length, [versionB]);',
			'\treturn <div>{x + y}</div>;',
			'});',
		].join('\n');
		const colSwapUnit = createSourceUnit({
			repoFile: 'fluxer_app/src/ColSwap.tsx',
			displayFile: 'src/ColSwap.tsx',
			source: colSwapHead,
			lines: 'all',
			forkLines: new Set([6, 7]),
		});
		const colSwapRes = lintSourceUnitWithPipeline(colSwapUnit, {
			activeLinters: new Set(['web-safety']),
			mergeBaseSource: colSwapBase,
		});
		expect(colSwapRes.problemsByLinter.get('web-safety')).toEqual([
			'src/ColSwap.tsx:8:26: [mobx-stale-memo] `useMemo` reads `PersonaStore.personas` without `useMobxMemo` or a reactive property on `PersonaStore` in its dependency array (breaks MobX updates once memoized; tyne-chat/tyne#937)',
		]);

		// F-153: hex escapes with trailing CSS whitespace inside unquoted url(...) preserve px-ok rule range.
		const cssHexUrlUnit = createSourceUnit({
			repoFile: 'fluxer_app/src/EscapedUrl.css',
			displayFile: 'src/EscapedUrl.css',
			source: [
				'/* px-ok: data URI brace inside hex-escaped unquoted url */',
				'.card {',
				'\tbackground: url(data:text/plain,\\61 });',
				'\tborder-width: 2px;',
				'}',
			].join('\n'),
			lines: 'all',
			forkLines: new Set([1]),
		});
		const cssHexUrlRes = lintSourceUnitWithPipeline(cssHexUrlUnit, {
			activeLinters: new Set(['px']),
		});
		expect(cssHexUrlRes.problemsByLinter.get('px')).toEqual([]);

		// F-142, F-166, F-167/F-172: missing baseline blob fails closed; git object index avoids OS filename restrictions;
		// `readGitFilesAtRef` works via both `--batch -Z` and older-Git `--batch` fallback.
		const missingBlobUnit = createSourceUnit({
			repoFile: 'fluxer_app/src/MissingBlob.tsx',
			displayFile: 'src/MissingBlob.tsx',
			source: ['export function f() {', "\treturn localStorage.getItem('x');", '}'].join('\n'),
			lines: 'all',
			forkLines: new Set([1]),
		});
		expect(() =>
			lintSourceUnitWithPipeline(missingBlobUnit, {
				activeLinters: new Set(['web-safety']),
				getMergeBaseSource: () => null,
			}),
		).toThrow('Unable to read baseline blob');

		const batchTmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fork-lint-batch-'));
		try {
			const git = (args: Array<string>, input?: string) =>
				execFileSync('git', args, {cwd: batchTmp, encoding: 'utf8', input});
			git(['init']);
			git(['config', 'user.email', 'test@example.com']);
			git(['config', 'user.name', 'Test']);
			const nlBlob = git(['hash-object', '-w', '--stdin'], 'export const x = 1;\n').trim();
			const normalBlob = git(['hash-object', '-w', '--stdin'], 'export const y = 2;\n').trim();
			execFileSync('git', ['update-index', '-z', '--index-info'], {
				cwd: batchTmp,
				input: Buffer.from(
					`100644 blob ${nlBlob}\tline1\nline2.ts\x00100644 blob ${normalBlob}\tnormal.ts\x00`,
					'utf8',
				),
			});
			git(['commit', '-m', 'base']);

			for (const preferBatchZ of [true, false]) {
				const blobs = readGitFilesAtRef(batchTmp, 'HEAD', ['line1\nline2.ts', 'normal.ts', 'absent.ts'], {
					preferBatchZ,
				});
				expect(blobs.get('line1\nline2.ts')).toBe('export const x = 1;\n');
				expect(blobs.get('normal.ts')).toBe('export const y = 2;\n');
				expect(blobs.get('absent.ts')).toBeNull();
				expect(
					readGitFilesAtRef(batchTmp, 'refs/heads/nonexistent-955', ['line1\nline2.ts'], {preferBatchZ}).get(
						'line1\nline2.ts',
					),
				).toBeNull();
			}
			expect(() => readGitFilesAtRef(os.tmpdir(), 'HEAD', ['x.ts'])).toThrow(/git cat-file --batch/);
		} finally {
			fs.rmSync(batchTmp, {recursive: true, force: true});
		}
	});

	it('schedules affected makeSyncedField web stores on proto-only and codec-only diffs (F-003, F-035)', () => {
		const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'fork-lint-proto-diff-'));
		try {
			const appDir = path.join(tmpRoot, 'fluxer_app');
			fs.mkdirSync(path.join(appDir, 'src', 'features', 'acc', 'state'), {recursive: true});
			fs.mkdirSync(path.join(tmpRoot, 'fluxer_common', 'js', 'fluxer-schema', 'proto', 'v1'), {recursive: true});
			fs.writeFileSync(
				path.join(tmpRoot, 'fluxer_common', 'js', 'fluxer-schema', 'proto', 'v1', 'acc.proto'),
				'syntax = "proto3";\nmessage AccSettings { bool keep_me = 1; }\n',
			);
			fs.writeFileSync(
				path.join(appDir, 'src', 'features', 'acc', 'state', 'AccCodec.ts'),
				'export const encodeAcc = (s: {keepMe: boolean}) => ({keepMe: s.keepMe});\n',
			);
			fs.writeFileSync(
				path.join(appDir, 'src', 'features', 'acc', 'state', 'AccStore.ts'),
				[
					"import {encodeAcc} from '@app/features/acc/state/AccCodec';",
					'export function init(s: any, makeSyncedField: any, AccSettingsSchema: any) {',
					'\treturn makeSyncedField(s, {',
					'\t\tschema: AccSettingsSchema,',
					'\t\ttoMessage: (st: any) => encodeAcc(st),',
					'\t\tapplyMessage: (st: any, m: any) => { st.keepMe = m.keepMe; },',
					'\t});',
					'}',
				].join('\n'),
			);
			execFileSync('git', ['init'], {cwd: tmpRoot});
			execFileSync('git', ['config', 'user.email', 'test@example.com'], {cwd: tmpRoot});
			execFileSync('git', ['config', 'user.name', 'Test'], {cwd: tmpRoot});
			execFileSync('git', ['add', '.'], {cwd: tmpRoot});
			execFileSync('git', ['commit', '-m', 'upstream'], {cwd: tmpRoot});
			execFileSync('git', ['branch', 'upstream-ref'], {cwd: tmpRoot});

			// Modify ONLY the .proto file; AccStore.ts must still be discovered in web-safety diff mode.
			fs.writeFileSync(
				path.join(tmpRoot, 'fluxer_common', 'js', 'fluxer-schema', 'proto', 'v1', 'acc.proto'),
				'syntax = "proto3";\nmessage AccSettings { bool keep_me = 1; bool new_opt = 2; }\n',
			);
			const protoOnlyTargets = discoverMonorepoTargets({
				repoRoot: tmpRoot,
				appDir,
				upstream: 'upstream-ref',
				all: false,
				activeLinters: new Set(['web-safety']),
			});
			const scheduledStore = protoOnlyTargets.find((t) => t.appFile === 'src/features/acc/state/AccStore.ts');
			expect(scheduledStore?.changeKind).toBe('modified');
			expect(scheduledStore?.forkLines?.size).toBe(0);
		} finally {
			fs.rmSync(tmpRoot, {recursive: true, force: true});
		}
	});
});
