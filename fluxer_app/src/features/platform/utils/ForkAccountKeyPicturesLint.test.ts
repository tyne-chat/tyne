// SPDX-License-Identifier: AGPL-3.0-or-later

import fs from 'node:fs';
import path from 'node:path';
import {describe, expect, it} from 'vitest';
import {lintFileWithPipeline} from '../../../../scripts/fork-lint/engine.mjs';

// Fork: `api-persona-and-message-hygiene` reports fork code that stores a picture under the account's own
// keys without the asset deletion queue's persona check knowing of it (tyne-chat/tyne#377).

const fixture = fs.readFileSync(
	path.resolve(__dirname, '../../../../scripts/fork-lint/__fixtures__/tyne377_account_key_pictures.ts.fixture'),
	'utf8',
);
const marked = fixture
	.split('\n')
	.flatMap((line, index) => (line.trimEnd().endsWith('// reported') ? [index + 1] : []));

const lines = (problems: Array<string>) => problems.map((problem) => Number(problem.split(':')[1]));

function lint(file: string, source: string, forkLines: 'all' | Set<number> = 'all') {
	return lintFileWithPipeline(file, source, 'all', {
		linters: ['backend-desktop'],
		rules: new Set(['api-persona-and-message-hygiene']),
		forkLines,
	}).problems as Array<string>;
}

const ROUTE = [
	'export function ForkUserAccountRoutes(app: any): void {',
	'\tconst handlePersonaAvatarUpload = async (ctx: any) => {',
	"\t\tconst prepared = await ctx.get('entityAssetService').prepareAssetUpload({assetType: 'avatar', entityType: 'user'});",
	'\t\treturn ctx.json({avatar_hash: prepared.newHash});',
	'\t};',
	'\tapp.register(handlePersonaAvatarUpload);',
	'}',
].join('\n');

describe('pictures under the account keys lint (tyne-chat/tyne#377)', () => {
	it('tyne377_account_key_pictures.ts.fixture: reports each store the deletion check does not know of', () => {
		expect(marked).toHaveLength(5);
		const problems = lint('fluxer_api/src/api/persona/ForkGalleryRoutes.ts', fixture);
		expect(lines(problems)).toEqual(marked);
		expect(problems[0]).toContain('in `handleGalleryUpload`');
		expect(problems[0]).toContain('persona/PersonaAssetReferences.ts');
	});

	it('accepts a listed store only in its own file and function', () => {
		const listedFile = 'fluxer_api/src/api/user/controllers/ForkUserAccountRoutes.ts';
		expect(lint(listedFile, ROUTE)).toEqual([]);
		// The same function name in another file, and another function in the listed file.
		expect(lines(lint('fluxer_api/src/api/user/controllers/ForkOtherRoutes.ts', ROUTE))).toEqual([3]);
		expect(lines(lint(listedFile, ROUTE.replace(/handlePersonaAvatarUpload/g, 'handleGalleryUpload')))).toEqual([3]);
	});

	it("leaves upstream's lines, tests and code outside the API alone", () => {
		expect(lint('fluxer_api/src/api/user/services/UserAccountProfileService.ts', fixture, new Set())).toEqual([]);
		expect(lint('fluxer_api/src/api/persona/tests/ForkGalleryRoutes.test.ts', fixture)).toEqual([]);
		expect(lint('fluxer_desktop/src/main/ForkGalleryRoutes.ts', fixture)).toEqual([]);
	});
});
