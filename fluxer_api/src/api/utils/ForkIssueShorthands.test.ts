// SPDX-License-Identifier: AGPL-3.0-or-later

// Fork: issue shorthands unfurl like the issue's URL: the parser's analysis reports them as links
// (fluxer_common/js/fluxer-markdown-parser/rust/src/fork_issue_links.rs).

import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {extractURLs} from '@app/api/utils/UnfurlerUtils';
import {describe, expect, it} from 'vitest';

const CASES_PATH = path.resolve(
	path.dirname(fileURLToPath(import.meta.url)),
	'../../../../fluxer_common/js/fluxer-markdown-parser/rust/tests/fork_issue_shorthand_cases.json',
);

interface ShorthandCase {
	input: string;
	links: Array<string>;
}

const {cases} = JSON.parse(fs.readFileSync(CASES_PATH, 'utf8')) as {cases: Array<ShorthandCase>};

const issue = (number: number) => `https://github.com/tyne-chat/tyne/issues/${number}`;

const ISSUE_URL_PREFIX = 'https://github.com/tyne-chat/';

describe('extractURLs on the shared shorthand cases', () => {
	it.each(cases)('unfurls the tyne shorthands the parser links in $input', async ({input, links}) => {
		const expected = links
			.filter((link) => link.startsWith('tyne/'))
			.slice(0, 5)
			.map((link) => `${ISSUE_URL_PREFIX}${link.replace('/', '/issues/')}`);
		const unfurled = await extractURLs(input);
		expect(unfurled.filter((url) => url.startsWith(ISSUE_URL_PREFIX))).toEqual([...new Set(expected)]);
	});
});

describe('extractURLs with issue shorthands', () => {
	it('unfurls a shorthand without the punctuation after it', async () => {
		expect(await extractURLs('fixed in tyne/101.')).toEqual([issue(101)]);
		expect(await extractURLs('(tyne/101)')).toEqual([issue(101)]);
	});

	it('does not unfurl tyne-tools shorthands, whose issues are private', async () => {
		expect(await extractURLs('tyne-tools/14')).toEqual([]);
	});

	it('skips shorthands in code and in masked link text', async () => {
		expect(await extractURLs('`tyne/101`')).toEqual([]);
		expect(await extractURLs('```\ntyne/101\n```')).toEqual([]);
		expect(await extractURLs('[tyne/101](https://example.com/a)')).toEqual(['https://example.com/a']);
	});

	it('leaves a shorthand inside a URL alone', async () => {
		expect(await extractURLs('https://example.com/?q=tyne/1')).toEqual(['https://example.com/?q=tyne/1']);
	});

	it('keeps the message order and drops repeats', async () => {
		expect(await extractURLs(`https://example.com/a tyne/101 ${issue(101)} ||tyne/102||`)).toEqual([
			'https://example.com/a',
			issue(101),
			issue(102),
		]);
	});
});
