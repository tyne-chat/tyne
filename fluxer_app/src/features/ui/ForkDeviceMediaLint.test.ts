// SPDX-License-Identifier: AGPL-3.0-or-later

// Fork: tests of the `device-media` lint (scripts/fork-lint/passes/device-media.mjs, tyne-chat/tyne#1143):
// phone or desktop design follows the device, so every size media query and breakpoint is classified.

import fs from 'node:fs';
import path from 'node:path';
import {describe, expect, it} from 'vitest';
import {
	deviceMediaCatalogueFromJson,
	FORK_DEVICE_MEDIA_APP_ROOT,
	loadDeviceMediaCatalogue,
} from '../../../scripts/build/postcss/fork-device-media.mjs';
import {lintFileWithPipeline} from '../../../scripts/fork-lint/engine.mjs';
import {deviceMediaRuleHash, runDeviceMediaCssPass} from '../../../scripts/fork-lint/passes/device-media.mjs';
import {createSourceUnit} from '../../../scripts/fork-lint/source-unit.mjs';

const lintCode = (source: string, file = 'src/Example.ts'): Array<string> =>
	lintFileWithPipeline(file, source, 'all', {linters: ['device-media'], defaultPackage: 'fluxer_app'}).problems.map(
		(problem: string) => problem.replace(/ (decides by|compares the window).*/, ''),
	);

type Entry = {media: string; selector: string; kind: string; on?: string; hash?: string};

function lintCss(css: string, entries: Array<Entry>, file = 'src/x/Thing.module.css'): Array<string> {
	const sourceUnit = createSourceUnit({repoFile: `fluxer_app/${file}`, displayFile: file, source: css});
	const found: Array<string> = [];
	runDeviceMediaCssPass({
		sourceUnit,
		catalogue: deviceMediaCatalogueFromJson({files: {[file]: entries}}),
		emit: (diag: {line: number; message: string}) => found.push(`${diag.line}: ${diag.message}`),
	});
	return found;
}

const H2_RULE = '.markup h2 {\n\t\tfont-size: 1.125em;\n\t}';
const MARKUP_CSS = `.markup h2 { font-size: 1.25em; }\n@media (max-width: 768px) {\n\t${H2_RULE}\n}\n`;

describe('device-media-css', () => {
	it('accepts a rule the catalogue classifies with its current hash', () => {
		const hash = deviceMediaRuleHash(`\n\t${H2_RULE}`);
		expect(
			lintCss(MARKUP_CSS, [{media: '(max-width: 768px)', selector: '.markup h2', kind: 'device', on: 'mobile', hash}]),
		).toEqual([]);
	});

	it('reports a size query rule the catalogue does not list', () => {
		const found = lintCss(MARKUP_CSS, []);
		expect(found).toHaveLength(1);
		expect(found[0]).toMatch(/^3: @media \(max-width: 768px\) \{ \.markup h2 \}: a window size query rule/);
	});

	it('reports a rule that changed since it was classified, and an entry that matches nothing', () => {
		const found = lintCss(MARKUP_CSS, [
			{media: '(max-width: 768px)', selector: '.markup h2', kind: 'device', on: 'mobile', hash: '0000000000000000'},
			{media: '(max-width: 640px)', selector: '.gone', kind: 'window', hash: '0000000000000000'},
		]);
		expect(found).toHaveLength(2);
		expect(found[0]).toMatch(
			/changed since .* classified it as "device"; check the classification, then set its hash to [0-9a-f]{16}/,
		);
		expect(found[1]).toMatch(/lists @media \(max-width: 640px\) \{ \.gone \}, which this file no longer has/);
	});

	it('covers height, orientation, range syntax, queries nested in a rule and at-rules inside a query', () => {
		const css = [
			'@media (max-height: 600px) { .a { color: red; } }',
			'@media (orientation: portrait) { .b { color: red; } }',
			'@media (width < 40rem) { .c { color: red; } }',
			'.d { @media (min-width: 640px) { color: red; } }',
			'@media (min-width: 600px) { @supports (height: 1svh) { .e { height: 1svh; } } }',
			'@container app-viewport (max-width: 32.5rem) { .f { color: red; } }',
			'.g { @container app-viewport (min-height: 30rem) { color: red; } }',
		].join('\n');
		expect(lintCss(css, []).map((line) => line.replace(/: a window size query rule.*/, ''))).toEqual([
			'1: @media (max-height: 600px) { .a }',
			'2: @media (orientation: portrait) { .b }',
			'3: @media (width < 40rem) { .c }',
			'4: @media (min-width: 640px) { .d }',
			'5: @media (min-width: 600px) { @supports (height: 1svh) }',
			'6: @container app-viewport (max-width: 32.5rem) { .f }',
			'7: @container app-viewport (min-height: 30rem) { .g }',
		]);
	});

	it('spells a container entry as the stylesheet does (app-viewport, fluxerapp/fluxer#4835)', () => {
		const css = '@container app-viewport (max-width: 48rem) {\n\t.a { color: red; }\n}\n';
		const hash = deviceMediaRuleHash('\n\t.a { color: red; }');
		expect(
			lintCss(css, [
				{media: 'app-viewport (max-width: 48rem)', selector: '.a', kind: 'window', hash},
				{media: 'app-viewport (max-width: 40rem)', selector: '.gone', kind: 'window', hash},
			]),
		).toEqual([
			'1: scripts/build/postcss/fork-device-media.json lists @container app-viewport (max-width: 40rem) { .gone }, which this file no longer has; remove or update the entry',
		]);
	});

	it('leaves queries that do not depend on the window size alone', () => {
		const css = [
			'@media (prefers-color-scheme: dark) { .a { color: red; } }',
			'@media (hover: none) and (pointer: coarse) { .b { color: red; } }',
			'@media print { .c { color: red; } }',
			'@container (min-width: 30rem) { .d { color: red; } }',
			'@container sidebar (max-width: 20rem) { .e { color: red; } }',
		].join('\n');
		expect(lintCss(css, [])).toEqual([]);
	});

	it("keeps the real catalogue's files in the tree", () => {
		const catalogue = loadDeviceMediaCatalogue();
		const missing = [...catalogue.keys()].filter((file) => !fs.existsSync(path.join(FORK_DEVICE_MEDIA_APP_ROOT, file)));
		expect(missing).toEqual([]);
	});
});

describe('device-media-code', () => {
	it('fires on the unfixed MobileLayout and ShellHint (tyne-chat/tyne#1143 fixture)', () => {
		const fixture = fs.readFileSync(
			path.join(FORK_DEVICE_MEDIA_APP_ROOT, 'scripts/fork-lint/__fixtures__/tyne1143_device_breakpoints.ts.fixture'),
			'utf8',
		);
		const expected = fixture
			.split('\n')
			.flatMap((line, i) => (line.includes('// finding') ? [i + 1] : []))
			.map((line) => `src/Example.ts:${line}`);
		expect(
			lintCode(fixture).map((problem) => problem.slice(0, problem.indexOf(':', 'src/Example.ts:'.length))),
		).toEqual(expected);
	});

	it('flags every way of reading the window size against a breakpoint', () => {
		const source = [
			'const PHONE = 640;',
			'const getWidth = () => window.innerWidth;',
			'function getHeight() {',
			'\treturn window.innerHeight;',
			'}',
			'export function f(Window: any) {',
			'\tif (innerWidth < 640) return 1;',
			'\tif (screen.width >= 1024) return 2;',
			'\tif (window.visualViewport.width <= PHONE) return 3;',
			'\tif (document.documentElement.clientWidth < PHONE * 2) return 4;',
			'\tif (getWidth() > 900) return 5;',
			'\tif (getHeight() < 500) return 6;',
			'\tconst w = window.outerWidth;',
			'\tif (-1 < w) return 7;',
			'\tif (Window.windowSize.height < (true ? 400 : 600)) return 8;',
			'\treturn 0;',
			'}',
		].join('\n');
		expect(lintCode(source).map((problem) => problem.split(': ')[0])).toEqual([
			'src/Example.ts:7',
			'src/Example.ts:8',
			'src/Example.ts:9',
			'src/Example.ts:10',
			'src/Example.ts:11',
			'src/Example.ts:12',
			'src/Example.ts:14',
			'src/Example.ts:15',
		]);
	});

	it('flags the window size at the app zoom: Window.designSize and the zoom helpers (fluxerapp/fluxer#4835)', () => {
		const source = [
			"import {getAppZoomDesignViewportSize, getAppZoomViewportSize} from '@app/features/ui/utils/AppZoomUtils';",
			"import * as AppZoom from '@app/features/ui/utils/AppZoomUtils';",
			'export function f(Window: any) {',
			'\tif (Window.designSize.width >= 1024) return 1;',
			'\tconst width = Window.designSize.width;',
			'\tif (width < 640) return 2;',
			'\tif (getAppZoomDesignViewportSize().width >= 880) return 3;',
			'\tif (getAppZoomViewportSize(document).height < 500) return 4;',
			'\tif (AppZoom.getAppZoomDesignViewportSize().width > 900) return 5;',
			'\tconst viewport = getAppZoomViewportSize();',
			'\tif (viewport.width < 640) return 6;',
			'\tconst {width: taken} = getAppZoomViewportSize();',
			'\tif (taken < 640) return 7;',
			'\tif (Window.designSize.width - viewport.width > 0) return 8;',
			'\tif (getAppZoomDesignViewportSize().width < viewport.width) return 9;',
			'\treturn Window.designSize.width / 2;',
			'}',
		].join('\n');
		// Line 13 is the known gap (a size taken apart); lines 14 to 16 fit, compare no breakpoint.
		expect(lintCode(source).map((problem) => problem.split(': ')[0])).toEqual([
			'src/Example.ts:4',
			'src/Example.ts:6',
			'src/Example.ts:7',
			'src/Example.ts:8',
			'src/Example.ts:9',
			'src/Example.ts:11',
		]);
	});

	it('flags matchMedia with a size query, written out, in a template or in a const', () => {
		const source = [
			"const SPLIT = '(min-width: 55rem)';",
			'export function f(width: number) {',
			"\tconst a = window.matchMedia('(max-width: 640px)').matches;",
			// biome-ignore lint/suspicious/noTemplateCurlyInString: source text of a template literal under test
			'\tconst b = matchMedia(`(max-height: ${width}px)`).matches;',
			'\tconst c = window.matchMedia(SPLIT).matches;',
			"\tconst d = window.matchMedia('(prefers-color-scheme: dark)').matches;",
			'\treturn a || b || c || d;',
			'}',
		].join('\n');
		expect(lintCode(source)).toEqual([
			'src/Example.ts:3: [device-media-code] matchMedia("(max-width: 640px)")',
			'src/Example.ts:4: [device-media-code] matchMedia("(max-height: <expr>px)")',
			'src/Example.ts:5: [device-media-code] matchMedia("(min-width: 55rem)")',
		]);
	});

	it('also fires inside try, loops and deferred callbacks', () => {
		const source = [
			'export function f(items: Array<number>) {',
			'\ttry {',
			'\t\tif (window.innerWidth < 768) return;',
			'\t} catch {}',
			'\tfor (const _ of items) {',
			'\t\tif (window.innerHeight > 900) break;',
			'\t}',
			"\twindow.addEventListener('resize', () => {",
			'\t\tsetMobile(window.innerWidth < 640);',
			'\t});',
			'}',
		].join('\n');
		expect(lintCode(source).map((problem) => problem.split(': ')[0])).toEqual([
			'src/Example.ts:3',
			'src/Example.ts:6',
			'src/Example.ts:9',
		]);
	});

	it('leaves fitting arithmetic, run-time thresholds and other objects alone', () => {
		const source = [
			'export function f(menu: {width: number; left: number}, el: HTMLElement, innerWidth: number) {',
			'\tconst left = Math.min(menu.left, window.innerWidth - menu.width);',
			'\tif (menu.left + menu.width > window.innerWidth) return left;',
			'\tif (window.innerWidth < menu.width * 2) return 1;',
			'\tif (el.clientWidth < 640) return 2;',
			'\tif (innerWidth < 640) return 3;',
			'\tlet threshold = 640;',
			'\tthreshold += 1;',
			'\tif (window.innerWidth < threshold) return 4;',
			'\treturn left;',
			'}',
		].join('\n');
		expect(lintCode(source)).toEqual([]);
	});

	it('takes a rule-scoped ignore with a reason on fork lines', () => {
		const source = [
			'export function f() {',
			'\t// device-media-ignore[device-media-code]: fits the dialog to a short window (tyne-chat/tyne#1143).',
			"\treturn window.matchMedia('(max-height: 500px)').matches;",
			'}',
		].join('\n');
		expect(lintCode(source)).toEqual([]);
	});
});
