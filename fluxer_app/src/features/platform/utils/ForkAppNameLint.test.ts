// SPDX-License-Identifier: AGPL-3.0-or-later

// Fork: tests of the `upstream-app-name` rule of the `web-safety` lint (tyne-chat/tyne#1401,
// scripts/fork-lint/passes/web-safety-app-name.mjs).

import fs from 'node:fs';
import path from 'node:path';
import {describe, expect, it} from 'vitest';
import {lintWebSafetySource} from '../../../../scripts/fork-web-safety-lint.mjs';

const FIXTURE = path.resolve(
	import.meta.dirname,
	'../../../../scripts/fork-lint/__fixtures__/tyne1401_upstream_app_name.tsx.fixture',
);

/** The lines with a finding. */
const lint = (source: string): Array<number> =>
	lintWebSafetySource('src/Example.tsx', source, 'all', {rules: new Set(['upstream-app-name'])}).map(
		(problem: string) => Number(/^src\/Example\.tsx:(\d+):\d+: \[upstream-app-name\]/.exec(problem)?.[1]),
	);

const expression = (code: string) => lint(`export const example = (i18n: I18n, on: boolean, n: number) =>\n${code};`);

describe('upstream-app-name', () => {
	it("fires on upstream's texts as they were (tyne-chat/tyne#1401 fixture)", () => {
		const source = fs.readFileSync(FIXTURE, 'utf8');
		const marked = source.split('\n').flatMap((line, i) => (line.includes('// finding') ? [i + 1] : []));
		expect(marked).toHaveLength(4);
		expect(lint(source)).toEqual(marked);
	});

	it.each([
		['a template message', 'msg({message: `Restart Fluxer?`})'],
		['a message put together from parts', "msg({message: 'Restart ' + 'Fluxer?'})"],
		['a message with two versions', "i18n._({message: on ? 'Restart Fluxer?' : 'Restart?'})"],
		['defineMessage', "defineMessage({message: 'Restart Fluxer?'})"],
		['a tagged template', `t\`Restart Fluxer to update $\{n} files\``],
		['a tagged template on i18n', 'i18n.t`Restart Fluxer?`'],
		['a plural branch', "plural(n, {one: 'Fluxer blocked # file', other: '# files are blocked'})"],
		['text inside an element of a <Trans>', '<Trans>Restart <strong>Fluxer</strong> now</Trans>'],
		['a string in braces in a <Trans>', "<Trans>Restart {'Fluxer'}</Trans>"],
		['a <Plural> branch', '<Plural value={n} one="Fluxer blocked # file" other="# files are blocked" />'],
		['a <Plural> branch in braces', '<Plural value={n} one={\'Fluxer blocked # file\'} other="# files" />'],
	])('sees %s', (_name, code) => {
		expect(expression(code)).toEqual([2]);
	});

	it.each([
		['Tyne', "msg({message: 'Restart Tyne?'})"],
		[
			'the name in a translator comment or context',
			"msg({message: 'Restart?', comment: 'Restarts Fluxer.', context: 'Fluxer'})",
		],
		['the name in a <Trans> comment', '<Trans comment="Restarts Fluxer.">Restart?</Trans>'],
		['an attribute of an element in a <Trans>', '<Trans>Read <a title="Fluxer" href="/fluxer">more</a></Trans>'],
		['a product name filled in at run time', "msg({message: 'Restart {productName}?'})"],
		['an address or a name in code', "msg({message: '{domain} serves no /.well-known/fluxer or FluxerVoice'})"],
		['a string nobody translates', "logger.warn('Fluxer could not restart', {message: 'Fluxer'})"],
		['a select value', '<Select value="Fluxer" other="Restart?" />'],
	])('leaves %s alone', (_name, code) => {
		expect(expression(code)).toEqual([]);
	});
});
