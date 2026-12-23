// SPDX-License-Identifier: AGPL-3.0-or-later

// Fork: tests of the `middle-click-scrolls` rule of the `web-safety` lint (tyne-chat/tyne#1311,
// scripts/fork-lint/passes/web-safety-middle-click.mjs).

import fs from 'node:fs';
import path from 'node:path';
import {describe, expect, it} from 'vitest';
import {lintWebSafetySource} from '../../../../scripts/fork-web-safety-lint.mjs';

const FIXTURE = path.resolve(
	import.meta.dirname,
	'../../../../scripts/fork-lint/__fixtures__/tyne1311_middle_click_channel_row.tsx.fixture',
);

/** The lines with a finding. */
const lint = (source: string): Array<number> =>
	lintWebSafetySource('src/Example.tsx', source, 'all', {rules: new Set(['middle-click-scrolls'])}).map(
		(problem: string) => Number(/^src\/Example\.tsx:(\d+):\d+: \[middle-click-scrolls\]/.exec(problem)?.[1]),
	);

const element = (jsx: string) => lint(`export const Example = ({on, props}: P) => (\n${jsx}\n);`);

describe('middle-click-scrolls', () => {
	it('fires on the unfixed channel row and link pill (tyne-chat/tyne#1311 fixture)', () => {
		const source = fs.readFileSync(FIXTURE, 'utf8');
		const marked = source.split('\n').flatMap((line, i) => (line.includes('// finding') ? [i + 1] : []));
		expect(marked).toHaveLength(2);
		expect(lint(source)).toEqual(marked);
	});

	it.each([
		['a handler in a written-out spread', '<div {...(on ? {onAuxClick: open} : {})} />'],
		['the capture form', '<button onAuxClickCapture={open} />'],
		['a spread that is written out and has no onMouseDown', '<div onAuxClick={open} {...(on && {role: "button"})} />'],
	])('sees %s', (_name, jsx) => {
		expect(element(jsx)).toEqual([2]);
	});

	it.each([
		['a link', '<a href="/x" onAuxClick={open} />'],
		['onMouseDown beside it', '<div onAuxClick={open} onMouseDown={preventMiddleScroll} />'],
		['onMouseDown in a written-out spread', '<div onAuxClick={open} {...(on ? {onMouseDown: stop} : {})} />'],
		['a spread from elsewhere', '<div onAuxClick={open} {...locationTabLinkProps(on)} />'],
		['onMouseDown on an element around it', '<ul onMouseDown={stop}>{on.map((x) => <li onAuxClick={x} />)}</ul>'],
		['a component, which is checked where it renders the element', '<ChannelItem onAuxClick={open} />'],
		['an element without a middle click', '<div onClick={open} {...props} />'],
	])('leaves %s alone', (_name, jsx) => {
		expect(element(jsx)).toEqual([]);
	});

	it('does not take a mouse press beside the element for one around it', () => {
		expect(element('<ul><li onMouseDown={stop} /><li onAuxClick={open} /></ul>')).toEqual([2]);
	});

	it('leaves a name alone that may stand for a link or a component', () => {
		const withName = (value: string) =>
			lint(
				`export function Example({on}: P) {\n\tconst Tag = ${value};\n\treturn (\n\t\t<Tag onAuxClick={open} />\n\t);\n}`,
			);
		expect(withName("on ? 'a' : 'a'")).toEqual([]);
		expect(withName('on ? Link : Button')).toEqual([]);
		expect(withName("on ? 'a' : 'button'")).toEqual([4]);
	});
});
