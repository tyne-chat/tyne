// SPDX-License-Identifier: AGPL-3.0-or-later

import {createRequire} from 'node:module';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {beforeAll, describe, expect, it} from 'vitest';

// Fork: upstream's `no-message-syntax-scan` (eslint.config.mjs) read an alternation's "or" bar next to
// an escaped `|` as the spoiler marker `||`. The fork's wrapper checks a regex report again with the
// alternation bars masked (tyne-chat/tyne#1197). These run the rule as the root config registers it.

const REPO_ROOT = path.resolve(__dirname, '../../../../..');
const rootRequire = createRequire(path.join(REPO_ROOT, 'package.json'));
const {Linter} = rootRequire('eslint') as typeof import('eslint');

type FlatConfig = Array<{plugins?: Record<string, {rules: Record<string, unknown>}>}>;

let plugin: {rules: Record<string, unknown>};

beforeAll(async () => {
	const config = (await import(pathToFileURL(path.join(REPO_ROOT, 'eslint.config.mjs')).href)) as {
		default: FlatConfig;
	};
	const block = config.default.find((entry) => entry.plugins?.fluxer?.rules['no-message-syntax-scan']);
	plugin = block!.plugins!.fluxer!;
});

function reportedLines(code: string): Array<number> {
	const linter = new Linter();
	const messages = linter.verify(
		code,
		[
			{
				files: ['**/*.js'],
				plugins: {fluxer: plugin as never},
				rules: {'fluxer/no-message-syntax-scan': 'error'},
			},
		],
		'example.js',
	);
	expect(messages.filter((message) => message.ruleId !== 'fluxer/no-message-syntax-scan')).toEqual([]);
	return messages.map((message) => message.line);
}

describe('no-message-syntax-scan with the fork wrapper (tyne-chat/tyne#1197)', () => {
	it('drops a report the alternation bar made: an "or" bar next to an escaped bar', () => {
		expect(reportedLines(String.raw`const picks = /\{%-?\s*random\b|\|\s*one_of\b/;`)).toEqual([]);
		expect(reportedLines(String.raw`const either = /\\|\|/;`)).toEqual([]);
		expect(reportedLines(String.raw`const built = new RegExp('random|\\|\\s*one_of');`)).toEqual([]);
		expect(reportedLines(String.raw`const called = RegExp('a|\\|');`)).toEqual([]);
	});

	it('still reports message syntax inside one alternative', () => {
		expect(reportedLines(String.raw`const spoiler = /\|\|/;`)).toEqual([1]);
		expect(reportedLines(String.raw`const second = /a|\|\|/;`)).toEqual([1]);
		expect(reportedLines(String.raw`const mention = /<@!?(\d+)>/;`)).toEqual([1]);
		expect(reportedLines(String.raw`const either = /<#\d+>|<@\d+>/;`)).toEqual([1]);
		expect(reportedLines(`const built = new RegExp('x|<t:' + n);`)).toEqual([1]);
	});

	it('reads a bar inside a character class as a character, as upstream does', () => {
		expect(reportedLines(String.raw`const bars = /[|]\|/;`)).toEqual([1]);
		expect(reportedLines(String.raw`const classThenOr = /[a|]|\|/;`)).toEqual([]);
		expect(reportedLines(String.raw`const escapedClose = /[\]|]|\|/;`)).toEqual([]);
	});

	it('leaves the string-method and global-flag reports as upstream makes them', () => {
		expect(reportedLines(`const parts = text.split('||');`)).toEqual([1]);
		expect(reportedLines(`const has = text.includes('<@');`)).toEqual([1]);
		expect(reportedLines('const code = /`[^`]*`/g;')).toEqual([1]);
		expect(reportedLines(`const plain = text.split('|');`)).toEqual([]);
	});
});
