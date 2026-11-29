// SPDX-License-Identifier: AGPL-3.0-or-later

// Fork: tests of scripts/fork-px-lint.mjs, the check that the fork's web code writes sizes in rem as upstream
// does, so the desktop app's zoom reaches them (tyne-chat/tyne#637).

import {describe, expect, it} from 'vitest';
import {lintFileWithPipeline} from '../../../../scripts/fork-lint.mjs';
import {lintSource} from '../../../../scripts/fork-px-lint.mjs';

const css = (source: string, lines: 'all' | Set<number> = 'all'): Array<string> =>
	lintSource('src/Example.module.css', source, lines);
const tsx = (source: string, lines: 'all' | Set<number> = 'all'): Array<string> =>
	lintSource('src/Example.tsx', source, lines);

describe('fork-px-lint', () => {
	it('reports every px size in CSS, borders, shadows, outlines and radii included', () => {
		expect(
			css(
				[
					'.box {',
					'\tmax-height: 490px;',
					'\tpadding: 0.5rem 12px;',
					'\tborder: 1px solid var(--border-color);',
					'\tbox-shadow: 0 8px 16px rgb(0 0 0 / 0.24);',
					'\toutline: 2px solid var(--focus);',
					'\tborder-radius: 9999px;',
					'\tmargin-top: -2px;',
					'\twidth: calc(100% - 20px);',
					'}',
				].join('\n'),
			),
		).toEqual([
			'src/Example.module.css:2: max-height: 490px',
			'src/Example.module.css:3: padding: 12px',
			'src/Example.module.css:4: border: 1px',
			'src/Example.module.css:5: box-shadow: 8px',
			'src/Example.module.css:5: box-shadow: 16px',
			'src/Example.module.css:6: outline: 2px',
			'src/Example.module.css:7: border-radius: 9999px',
			'src/Example.module.css:8: margin-top: 2px',
			'src/Example.module.css:9: width: 20px',
		]);
	});

	it('leaves 0px, @media queries, comments, names and rem alone, but checks @container queries', () => {
		expect(
			css(
				[
					'/* Below a 640px window,',
					'   the 12px gap goes. */',
					'@media (max-width: 520px) {',
					'\t.box {',
					'\t\tpadding: 0px 0.5rem; /* was 8px */',
					'\t\twidth: var(--size-16px, 22.5rem);',
					'\t\tborder-radius: var(--radius-full);',
					'\t}',
					'}',
					'@container (max-width: 640px) {',
					'}',
				].join('\n'),
			),
		).toEqual(['src/Example.module.css:10: 640px']);
	});

	it('reports px literals and bare numbers in style objects, not computed values or a bare lineHeight', () => {
		expect(
			tsx(
				[
					"const a = <div style={{width: 16, height: '12px', border: '1px solid red', lineHeight: 1.2}} />;",
					"const narrow = window.matchMedia('(max-height: 680px)').matches;",
					`const b = <div style={{width: \`\${rect.width}px\`, height: remFromPx(16)}} />;`,
					'const c = <div',
					'\tstyle={{',
					'\t\tmarginTop: 6,',
					'\t\topacity: 0.5,',
					'\t}}',
					'/>;',
				].join('\n'),
			),
		).toEqual([
			'src/Example.tsx:1: width: 16 (px)',
			'src/Example.tsx:1: literal 12px',
			'src/Example.tsx:1: literal 1px',
			'src/Example.tsx:2: literal 680px',
			'src/Example.tsx:6: marginTop: 6 (px)',
		]);
	});

	it('reads style values as expressions: ternaries, negative numbers and logical properties', () => {
		expect(
			tsx(
				[
					'const a = <div style={{marginBottom: tagError ? 2 : 0, marginTop: -2}} />;',
					'const b = <div style={{insetInlineStart: 4, inlineSize: 40, borderTopLeftRadius: 3}} />;',
					'const c = <div style={{gap: remFromPx(8), width: Math.max(4, size), opacity: 0.5, zIndex: 3}} />;',
				].join('\n'),
			),
		).toEqual([
			'src/Example.tsx:1: marginBottom: 2 (px)',
			'src/Example.tsx:1: marginTop: 2 (px)',
			'src/Example.tsx:2: insetInlineStart: 4 (px)',
			'src/Example.tsx:2: inlineSize: 40 (px)',
			'src/Example.tsx:2: borderTopLeftRadius: 3 (px)',
		]);
	});

	it('finds px in every string, and none in comments or regular expressions', () => {
		expect(
			tsx(
				[
					"const a = {href: 'https://example.test', width: '12px', top: '-2px'};",
					"const b = 1; /* was '12px' */ // and '8px'",
					'const c = /\\d+px/.test(value);',
					'const d = `calc(100% -',
					'\t20px)`;',
					`const e = \`\${size}px \${remFromPx(4)}\`;`,
				].join('\n'),
			),
		).toEqual(['src/Example.tsx:1: literal 12px', 'src/Example.tsx:1: literal 2px', 'src/Example.tsx:5: literal 20px']);
	});

	it('leaves numbers outside style objects alone, such as Floating UI options', () => {
		expect(tsx('const middleware = [flip({padding: 16}), shift({padding: 8}), offset(4)];')).toEqual([]);
	});

	it('accepts px-ok on the line or the line above', () => {
		expect(
			css(['.a {', '\t/* px-ok: a reason. */', '\twidth: 15px;', '\theight: 8px; /* px-ok: same */', '}'].join('\n')),
		).toEqual([]);
		expect(tsx("const margin = {rootMargin: '200px'}; // px-ok: rootMargin takes px or %, never rem")).toEqual([]);
	});

	it('lets a px-ok comment above a CSS rule cover the whole rule, and only that rule', () => {
		expect(
			css(
				[
					'/* A seam strip in device pixels.',
					'   px-ok: device pixels. */',
					'.strip::before {',
					'\tinset-block-start: -1px;',
					'\tborder: 2px solid;',
					'}',
					'.next {',
					'\twidth: 4px;',
					'}',
				].join('\n'),
			),
		).toEqual(['src/Example.module.css:8: width: 4px']);
	});

	it("checks only the fork's lines when given them", () => {
		expect(css(['.a {', '\twidth: 40px;', '\theight: 40px;', '}'].join('\n'), new Set([3]))).toEqual([
			'src/Example.module.css:3: height: 40px',
		]);
	});

	it('handles multi-line CSS rules, @media px-ok directives, fake directives in strings, and unused px-ok[px-lint]', () => {
		const multiLine = css(
			['/* px-ok: hairline rule */', '.a,', '.b {', '\tborder-top: 1px solid var(--border);', '}'].join('\n'),
		);
		expect(multiLine).toEqual([]);

		const mediaAndFake = lintFileWithPipeline(
			'src/Example.module.css',
			[
				'/* px-ok: mobile media exception */',
				'@media (max-width: 480px) {',
				'\t.box { content: "/* px-ok: fake */"; padding: 4px; }',
				'}',
				'.other {',
				'\tcontent: "/* px-ok: fake */";',
				'\twidth: 12px;',
				'}',
				'/* px-ok[px-lint]: left over on rem line */',
				'.clean { width: 1rem; }',
			].join('\n'),
			'all',
			{linters: ['px', 'web-safety']},
		);
		expect(mediaAndFake.problems).toEqual([
			'src/Example.module.css:7: width: 12px',
			'src/Example.module.css:9:1: [unused-ignore] unused `px-ok` for rule(s) [px-lint] (no matching violation suppressed)',
		]);

		expect(tsx("const s = '// px-ok: in string';\nconst el = <div style={{width: 12}} />;")).toEqual([
			'src/Example.tsx:2: width: 12 (px)',
		]);
	});

	it('ignores braces and semicolons inside CSS string literals when tracking px-ok rule blocks', () => {
		const problems = css(
			[
				'/* px-ok: hairline badge */',
				'.brace::before {',
				'\tcontent: "}";',
				'\tpadding-left: 4px;',
				'}',
				'.after {',
				'\twidth: 12px;',
				'}',
			].join('\n'),
		);
		expect(problems).toEqual(['src/Example.module.css:7: width: 12px']);
	});

	it('ignores comment-shaped text in unquoted url() tokens (F-023) and escaped quotes in CSS selectors (F-128)', () => {
		const urlProblems = css(
			['.icon {', '\tbackground-image: url(assets/a/*px-ok:icon*/b);', '\twidth: 12px;', '}'].join('\n'),
		);
		expect(urlProblems).toEqual(['src/Example.module.css:3: width: 12px']);

		const escapedProblems = css(
			[
				'/* px-ok: selector with escaped apostrophe */',
				".foo\\'bar {",
				'\twidth: 12px;',
				'}',
				'.next {',
				'\twidth: 8px;',
				'}',
			].join('\n'),
		);
		expect(escapedProblems).toEqual(['src/Example.module.css:6: width: 8px']);
	});

	it('allows typed IntersectionObserver rootMargin and scrollMargin while rejecting untyped objects, wrong units, and type shadowing (tyne-chat/tyne#973)', () => {
		expect(
			tsx(
				[
					"const obs = new IntersectionObserver(cb, {rootMargin: '200px', scrollMargin: '100px\t0px -20% 0px'});",
					"const gObs = new globalThis.IntersectionObserver(cb, {rootMargin: '-40px'});",
					"const declOpts: IntersectionObserverInit = {rootMargin: '16px'};",
					"const castOpts = {rootMargin: '200px', scrollMargin: '200px'} as IntersectionObserverInit;",
					"const satOpts = {rootMargin: '120px'} satisfies IntersectionObserverInit;",
				].join('\n'),
			),
		).toEqual([]);

		expect(
			tsx(
				[
					"const untyped = {rootMargin: '200px'};",
					"const wrongProp = {margin: '200px'} as IntersectionObserverInit;",
					"const badUnit = {rootMargin: 'calc(100% - 20px)'} as IntersectionObserverInit;",
					"const wrongArg = new IntersectionObserver({rootMargin: '200px'} as any);",
					"const doubleCast = ({rootMargin: '200px'} as unknown) as IntersectionObserverInit;",
					"const spreadCtor = new IntersectionObserver(...args, {rootMargin: '200px'});",
					"const getterTrap = {get rootMargin() { return '200px'; }} as IntersectionObserverInit;",
					"const nbspMargin = {rootMargin: '10px\u00a020px'} as IntersectionObserverInit;",
				].join('\n'),
			),
		).toEqual([
			'src/Example.tsx:1: literal 200px',
			'src/Example.tsx:2: literal 200px',
			'src/Example.tsx:3: literal 20px',
			'src/Example.tsx:4: literal 200px',
			'src/Example.tsx:5: literal 200px',
			'src/Example.tsx:6: literal 200px',
			'src/Example.tsx:7: literal 200px',
			'src/Example.tsx:8: literal 10px',
			'src/Example.tsx:8: literal 20px',
		]);

		expect(
			tsx(
				['class IntersectionObserver {}', "const fakeCtor = new IntersectionObserver(cb, {rootMargin: '200px'});"].join(
					'\n',
				),
			),
		).toEqual(['src/Example.tsx:2: literal 200px']);

		expect(
			tsx(
				[
					'type IntersectionObserverInit = {rootMargin: string};',
					"const fakeTyped: IntersectionObserverInit = {rootMargin: '200px'};",
				].join('\n'),
			),
		).toEqual(['src/Example.tsx:2: literal 200px']);

		expect(
			tsx(
				[
					'function makeStyle<IntersectionObserverInit>() {',
					"\treturn {scrollMargin: '16px'} as IntersectionObserverInit;",
					'}',
				].join('\n'),
			),
		).toEqual(['src/Example.tsx:2: literal 16px']);
	});
});
