// SPDX-License-Identifier: AGPL-3.0-or-later

// Fork: tests of the zoom rules of the `web-safety` lint (tyne-chat/tyne#1298): sizes that ignore the desktop
// app's zoom, which is the root font size (scripts/fork-lint/passes/web-safety-zoom.mjs, and `zoom-blind-viewport`
// in rem in scripts/fork-lint/passes/web-safety.mjs).

import fs from 'node:fs';
import path from 'node:path';
import {describe, expect, it} from 'vitest';
import {lintWebSafetySource} from '../../../../scripts/fork-web-safety-lint.mjs';

const FIXTURES = path.resolve(import.meta.dirname, '../../../../scripts/fork-lint/__fixtures__');
const ZOOM_RULES = new Set(['zoom-blind-viewport', 'zoom-blind-popover-offset', 'zoom-blind-canvas']);

const lint = (source: string, file = 'src/Example.tsx'): Array<string> =>
	lintWebSafetySource(file, source, 'all', {rules: ZOOM_RULES});

/** `file:line [rule]` of each finding, the rest of the message dropped. */
const where = (problems: Array<string>): Array<string> =>
	problems.map((problem) => problem.replace(/^([^:]+:\d+):\d+: (\[[a-z-]+\]).*$/, '$1 $2'));

/** The lines a fixture marks `finding` (`finding x2`: twice). */
function markedLines(fixture: string, file: string, rule: string): Array<string> {
	return fixture.split('\n').flatMap((line, i) => {
		const match = /finding(?: x(\d+))?/.exec(line);
		return match ? Array.from({length: Number(match[1] ?? 1)}, () => `${file}:${i + 1} [${rule}]`) : [];
	});
}

const fixture = (name: string) => fs.readFileSync(path.join(FIXTURES, name), 'utf8');

describe('zoom-blind-popover-offset', () => {
	it('fires on the unfixed time zone picker (tyne-chat/tyne#1298 fixture)', () => {
		const source = fixture('tyne1298_zoom_blind_time_zone_picker.tsx.fixture');
		expect(where(lint(source))).toEqual(markedLines(source, 'src/Example.tsx', 'zoom-blind-popover-offset'));
	});

	it('reads options returned by a function argument, consts, negatives and per-side padding', () => {
		const source = [
			"import {arrow, autoPlacement, flip as flipMiddleware, offset, shift} from '@floating-ui/react-dom';",
			'const GAP = 6;',
			'export const middleware = (arrowEl: HTMLElement) => [',
			'\toffset(() => GAP),',
			'\toffset({mainAxis: -4, crossAxis: 0}),',
			'\tflipMiddleware(() => ({padding: {top: 8, bottom: 0}})),',
			'\tshift(() => {',
			'\t\treturn {padding: 12};',
			'\t}),',
			'\tautoPlacement({padding: GAP}),',
			'\tarrow({element: arrowEl, padding: 4}),',
			'];',
		].join('\n');
		expect(where(lint(source, 'src/Example.ts'))).toEqual([
			'src/Example.ts:4 [zoom-blind-popover-offset]',
			'src/Example.ts:5 [zoom-blind-popover-offset]',
			'src/Example.ts:6 [zoom-blind-popover-offset]',
			'src/Example.ts:8 [zoom-blind-popover-offset]',
			'src/Example.ts:10 [zoom-blind-popover-offset]',
			'src/Example.ts:11 [zoom-blind-popover-offset]',
		]);
	});

	it('leaves zoomed values, zeros, run-time values and functions of the same name alone', () => {
		const source = [
			"import {flip, offset, shift, size} from '@floating-ui/react';",
			"import {appZoomPx} from '@app/features/ui/utils/AppZoomUtils';",
			"import {offset as offsetOf} from '@app/features/ui/utils/Geometry';",
			'export const middleware = (gap: number) => [',
			'\toffset(({elements}) => appZoomPx(8, elements.floating.ownerDocument)),',
			'\toffset(0),',
			'\toffset(gap),',
			'\tflip(),',
			'\tshift(({elements}) => ({padding: appZoomPx(8, elements.floating.ownerDocument)})),',
			'\tsize((state) => ({',
			'\t\tapply({rects, availableHeight}) {',
			'\t\t\tconst ownerDocument = state.elements.floating.ownerDocument;',
			'\t\t\tconst width = Math.max(rects.reference.width, appZoomPx(280, ownerDocument));',
			'\t\t\treturn Math.min(availableHeight, width * 2) + 1;',
			'\t\t},',
			'\t\tpadding: appZoomPx(16, state.elements.floating.ownerDocument),',
			'\t})),',
			'\toffsetOf(4),',
			'];',
			'function local() {',
			'\tconst offset = (n: number) => n;',
			'\treturn offset(4);',
			'}',
		].join('\n');
		expect(lint(source, 'src/Example.ts')).toEqual([]);
	});

	it('also fires inside a try, a loop and a deferred callback, and takes a rule-scoped ignore', () => {
		const source = [
			"import {offset, shift} from '@floating-ui/react';",
			'export function build(list: Array<number>) {',
			'\tconst out = [];',
			'\ttry {',
			'\t\tout.push(offset(4));',
			'\t} catch {}',
			'\tfor (const _ of list) out.push(shift({padding: 8}));',
			'\tqueueMicrotask(() => out.push(offset(2)));',
			'\t// web-safety-ignore[zoom-blind-popover-offset]: a hairline gap that should stay one screen pixel.',
			'\tout.push(offset(1));',
			'\treturn out;',
			'}',
		].join('\n');
		expect(where(lint(source, 'src/Example.ts'))).toEqual([
			'src/Example.ts:5 [zoom-blind-popover-offset]',
			'src/Example.ts:7 [zoom-blind-popover-offset]',
			'src/Example.ts:8 [zoom-blind-popover-offset]',
		]);
	});
});

describe('zoom-blind-canvas', () => {
	it("fires on upstream's unfixed QR code canvas (tyne-chat/tyne#1298 fixture)", () => {
		const source = fixture('tyne1298_zoom_blind_qr_canvas.tsx.fixture');
		expect(where(lint(source))).toEqual(markedLines(source, 'src/Example.tsx', 'zoom-blind-canvas'));
	});

	it('leaves a canvas sized in CSS, hidden, or given its props by a spread', () => {
		const source = [
			"import styles from './Example.module.css';",
			"import {remFromPx} from '@app/features/theme/layout/RemFromPx';",
			'export const A = () => <canvas className={styles.canvas} />;',
			'export const B = () => <canvas style={{width: remFromPx(120), height: remFromPx(120)}} />;',
			"export const C = () => <canvas style={{display: 'none'}} />;",
			'export const D = () => <canvas hidden />;',
			'export const E = (props: object) => <canvas {...props} />;',
			'export const F = (style: object) => <canvas style={style} />;',
			'export const G = () => <img alt="" style={{borderRadius: 4}} />;',
		].join('\n');
		expect(lint(source)).toEqual([]);
	});

	it('fires on a canvas with only a size attribute or an inline style without a size', () => {
		const source = [
			'export const A = () => <canvas width={100} height={100} />;',
			"export const B = () => <canvas style={{backgroundColor: 'white', minWidth: '1rem'}} />;",
		].join('\n');
		expect(where(lint(source))).toEqual([
			'src/Example.tsx:1 [zoom-blind-canvas]',
			'src/Example.tsx:2 [zoom-blind-canvas]',
		]);
	});
});

describe('zoom-blind-viewport in rem', () => {
	it('fires on the unfixed Get-app panel and timestamp inputs (tyne-chat/tyne#1298 fixture)', () => {
		const source = fixture('tyne1298_zoom_blind_media_rem.module.css.fixture');
		const file = 'src/Example.module.css';
		expect(where(lint(source, file))).toEqual(markedLines(source, file, 'zoom-blind-viewport'));
	});

	it('reads em, range syntax and matchMedia in rem, and leaves container queries and other media', () => {
		const css = [
			'@media (min-width: 40em) { .a { color: red; } }',
			'@media (width < 640px) { .b { color: red; } }',
			'@container app-viewport (max-width: 40rem) { .c { color: red; } }',
			'@media (prefers-reduced-motion: reduce) { .d { color: red; } }',
			'@media (min-resolution: 2dppx) { .e { color: red; } }',
			'@media (max-width: 840px) and (pointer: coarse) { .f { color: red; } }',
		].join('\n');
		const found = lint(css, 'src/Example.module.css');
		expect(where(found)).toEqual([
			'src/Example.module.css:1 [zoom-blind-viewport]',
			'src/Example.module.css:2 [zoom-blind-viewport]',
			'src/Example.module.css:6 [zoom-blind-viewport]',
		]);
		expect(found[0]).toContain("a media query's rem is the browser's 16px");
		expect(found[2]).toContain('CSS @media pixel query');
		const ts = [
			'export function wide() {',
			"\treturn window.matchMedia('(min-width: 55rem)').matches;",
			'}',
			'export function dark() {',
			"\treturn window.matchMedia('(prefers-color-scheme: dark)').matches;",
			'}',
		].join('\n');
		expect(where(lint(ts, 'src/Example.ts'))).toEqual(['src/Example.ts:2 [zoom-blind-viewport]']);
	});
});
