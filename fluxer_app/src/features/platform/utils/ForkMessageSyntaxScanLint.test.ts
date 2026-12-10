// SPDX-License-Identifier: AGPL-3.0-or-later

import {createRequire} from 'node:module';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {beforeAll, describe, expect, it} from 'vitest';

// Fork: upstream's `no-message-syntax-scan` (eslint.config.mjs) read an alternation's "or" bar next to
// an escaped `|` as the spoiler marker `||`, and missed syntax a group's brackets split, as in
// /<(a?):\w+:(\d+)>/. The fork's wrapper decides regex reports on a reading with the bars masked and the
// groups opened (tyne-chat/tyne#1197). These run the rule as the root config registers it.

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

	it("reports syntax a group's brackets split", () => {
		expect(reportedLines(String.raw`const emoji = /<(a?):([^:<>\s]+):(\d+)>/g;`)).toEqual([1]);
		expect(reportedLines(String.raw`const plain = /<(?:a)?:\w+:\d+>/;`)).toEqual([1]);
		expect(reportedLines(String.raw`const named = /<(?<anim>a)?:\w+>/;`)).toEqual([1]);
		expect(reportedLines(String.raw`const either = /<(@|#)\d+>/;`)).toEqual([1]);
		expect(reportedLines(String.raw`const nested = /<((?:@)!?)\d+>/;`)).toEqual([1]);
		expect(reportedLines(`const built = new RegExp('<(a?):' + name);`)).toEqual([1]);
	});

	it('reads lookarounds as the text beside the match, and a negative one as no text', () => {
		expect(reportedLines(String.raw`const after = /(?<=<)@\d+/;`)).toEqual([1]);
		expect(reportedLines(`const before = /<(?=@)/;`)).toEqual([1]);
		expect(reportedLines(String.raw`const notMention = /<(?!@)\w+>/;`)).toEqual([]);
		expect(reportedLines(String.raw`const notAfter = /(?<!<)@\w+/;`)).toEqual([]);
	});

	it('leaves escaped brackets and brackets in a class as characters', () => {
		expect(reportedLines(String.raw`const literal = /\(<\)@/;`)).toEqual([]);
		expect(reportedLines(`const inClass = /<[(]@/;`)).toEqual([]);
		expect(reportedLines(`const split = /(<)|(@)/;`)).toEqual([]);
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
