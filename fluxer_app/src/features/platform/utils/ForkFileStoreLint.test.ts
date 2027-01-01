// SPDX-License-Identifier: AGPL-3.0-or-later

// Fork: tests of `api-file-store` (scripts/fork-lint/passes/api-file-store.mjs, tyne-chat/tyne#322).

import fs from 'node:fs';
import path from 'node:path';
import {describe, expect, it} from 'vitest';
import {lintFileWithPipeline} from '../../../../scripts/fork-lint/engine.mjs';
import {FILE_STORE_METHODS} from '../../../../scripts/fork-lint/passes/api-file-store.mjs';

const repository = path.resolve(__dirname, '../../../../..');
const read = (file: string) => fs.readFileSync(path.join(repository, file), 'utf8');
const fixture = read('fluxer_app/scripts/fork-lint/__fixtures__/tyne322_file_store.ts.fixture');

const lint = (file: string, source: string) =>
	lintFileWithPipeline(file, source, 'all', {
		linters: ['backend-desktop'],
		rules: new Set(['api-file-store']),
		forkLines: 'all',
	}).problems as Array<string>;
const EXAMPLE = 'fluxer_api/src/api/example/Example.ts';

describe('api-file-store', () => {
	it('tyne322_file_store.ts.fixture: reports what puts a file where others can get it', () => {
		const marked = fixture.split('\n').flatMap((line, index) => (line.endsWith('// reported') ? [index + 1] : []));
		expect(marked).toHaveLength(13);
		const problems = lint(EXAMPLE, fixture);
		expect(problems.map((problem) => Number(problem.split(':')[1]))).toEqual(marked);
		expect(problems[0]).toContain('`uploadCapped` writes a file to the public bucket `cdn`');
		expect(problems[4]).toContain('a bucket that is not named here');
	});

	it('takes a reason on the line above', () => {
		const store = 'export const keep = (storage: any, file: any) => storage.uploadObject(file);';
		expect(lint(EXAMPLE, store)).toHaveLength(1);
		expect(lint(EXAMPLE, `// safety-lint-ignore[api-file-store]: text that the server wrote.\n${store}`)).toEqual([]);
	});

	it('leaves tests, their fakes and code outside the API alone', () => {
		expect(lint('fluxer_api/src/api/example/Example.test.ts', fixture)).toEqual([]);
		expect(lint('fluxer_api/src/api/test/TestStorage.ts', fixture)).toEqual([]);
		expect(lint('fluxer_desktop/src/main/Example.ts', fixture)).toEqual([]);
	});

	it('knows every method of the storage service that writes', () => {
		const source = read('fluxer_api/src/api/infrastructure/IStorageService.ts');
		const methods = source
			.slice(source.indexOf('export interface IStorageService {'))
			.split('\n')
			.flatMap((line) => line.match(/^\t([A-Za-z0-9]+)\(/)?.[1] ?? []);
		const others = [
			'deleteObject',
			'getObjectMetadata',
			'computeObjectSha256',
			'readObject',
			'streamObject',
			'writeObjectToDisk',
			'getPresignedDownloadURL',
			// Parts of an upload that `createMultipartUpload` began.
			'getPresignedUploadPartURL',
			'listParts',
			'completeMultipartUpload',
			'abortMultipartUpload',
			'deleteAvatar',
			'listObjects',
			'listPrefixes',
		];
		expect(methods.sort()).toEqual([...FILE_STORE_METHODS, ...others].sort());
	});
});
