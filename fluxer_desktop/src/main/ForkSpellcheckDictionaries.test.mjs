// SPDX-License-Identifier: AGPL-3.0-or-later

// Fork: Tyne's builds carry the spellcheck dictionaries and never download one
// (scripts/fork-spellcheck-dictionaries.mjs, ForkSpellcheckDictionaries.ts, tyne-chat/tyne#1034).
// The dictionary here is a small one made by the test, with a catalogue of its own: it goes from an
// npm tarball through the build step, then through upstream's Spellcheck.ts with Electron stubbed.

import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import {afterEach, beforeEach, describe, test} from 'node:test';
import {gzipSync} from 'node:zlib';
import {installElectronStub, installTestModuleStub} from './ForkLocalAppTestSupport.test.mjs';

const PACKAGE = 'dictionary-xx';
const VERSION = '1.0.0';
const AFF = Buffer.from('SET UTF-8\nTRY abcdefghijklmnopqrstuvwxyz\n');
const DIC = Buffer.from('3\nhello\nworld\ntyne\n');
const LICENSE = Buffer.from('Test licence\n');
const PACKAGE_JSON = Buffer.from(JSON.stringify({name: PACKAGE, version: VERSION, license: 'MIT'}));
const sha256 = (data) => createHash('sha256').update(data).digest('hex');
const SOURCES = {
	[PACKAGE]: {
		version: VERSION,
		affSha256: sha256(AFF),
		dicSha256: sha256(DIC),
		affBytes: AFF.byteLength,
		dicBytes: DIC.byteLength,
	},
};

installTestModuleStub(
	'@electron/main/SpellcheckDictionaries',
	`export const DICTIONARY_SOURCES = ${JSON.stringify(SOURCES)};
export const BUNDLED_DICTIONARIES = [
	{tag: 'xx', package: ${JSON.stringify(PACKAGE)}, displayName: 'Test', nativeName: 'Test'},
];`,
);

const {
	FORK_SPELLCHECK_DICTIONARY_DIR_NAME: BUILD_DIR_NAME,
	bundleForkSpellcheckDictionaries,
	forkSpellcheckDictionaryTarballUrl,
} = await import('../../scripts/fork-spellcheck-dictionaries.mjs');
const {FORK_SPELLCHECK_DICTIONARY_DIR_NAME: RUNTIME_DIR_NAME} = await import('./ForkSpellcheckDictionaries.ts');

const SPELLCHECK_MODULE_URL = new URL('./Spellcheck.ts', import.meta.url).href;
const BUNDLE_FILES = ['index.aff.gz', 'index.dic.gz', 'license', 'package.json'];
const ORIGINAL_IDENTITY = process.env.FLUXER_FORK_IDENTITY;

function tarEntry(name, data) {
	const header = Buffer.alloc(512);
	header.write(name, 0, 100, 'utf8');
	header.write('0000644\0', 100);
	header.write('0000000\0', 108);
	header.write('0000000\0', 116);
	header.write(`${data.byteLength.toString(8).padStart(11, '0')}\0`, 124);
	header.write('00000000000\0', 136);
	header.write('        ', 148);
	header.write('0', 156);
	header.write('ustar\0', 257);
	header.write('00', 263);
	const checksum = header.reduce((sum, byte) => sum + byte, 0);
	header.write(`${checksum.toString(8).padStart(6, '0')}\0 `, 148);
	return Buffer.concat([header, data, Buffer.alloc((512 - (data.byteLength % 512)) % 512)]);
}

function npmTarball(dic = DIC) {
	return gzipSync(
		Buffer.concat([
			tarEntry('package/package.json', PACKAGE_JSON),
			tarEntry('package/license', LICENSE),
			tarEntry('package/index.aff', AFF),
			tarEntry('package/index.dic', dic),
			tarEntry('package/index.js', Buffer.from('export default {}\n')),
			Buffer.alloc(1024),
		]),
	);
}

function registry(tarball = npmTarball()) {
	const requests = [];
	const fetchImpl = async (url) => {
		requests.push(String(url));
		return String(url) === forkSpellcheckDictionaryTarballUrl(PACKAGE, VERSION)
			? new Response(tarball)
			: new Response(null, {status: 404});
	};
	return {requests, fetchImpl};
}

let scratch;

beforeEach(() => {
	scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'tyne-spellcheck-'));
});

afterEach(() => {
	fs.rmSync(scratch, {force: true, recursive: true});
	if (ORIGINAL_IDENTITY === undefined) {
		delete process.env.FLUXER_FORK_IDENTITY;
	} else {
		process.env.FLUXER_FORK_IDENTITY = ORIGINAL_IDENTITY;
	}
});

function bundle(distDir, options = {}) {
	return bundleForkSpellcheckDictionaries(distDir, {
		cacheDir: path.join(scratch, 'cache'),
		sources: SOURCES,
		fetchImpl: registry().fetchImpl,
		identity: '1',
		log: () => undefined,
		...options,
	});
}

function bundleDirectory(distDir) {
	return path.join(distDir, BUILD_DIR_NAME, `${PACKAGE}@${VERSION}`);
}

describe('the build step', () => {
	test('stores the pinned files of the npm package gzipped, with its licence, and caches them', async () => {
		const {requests, fetchImpl} = registry();
		const distDir = path.join(scratch, 'dist');
		const summary = await bundle(distDir, {fetchImpl});
		assert.deepEqual(requests, ['https://registry.npmjs.org/dictionary-xx/-/dictionary-xx-1.0.0.tgz']);
		assert.deepEqual(fs.readdirSync(bundleDirectory(distDir)).sort(), BUNDLE_FILES);
		const bytes = BUNDLE_FILES.reduce(
			(sum, name) => sum + fs.statSync(path.join(bundleDirectory(distDir), name)).size,
			0,
		);
		assert.deepEqual(summary, {packages: 1, downloaded: 1, bytes});
		assert.equal(BUILD_DIR_NAME, RUNTIME_DIR_NAME);

		const again = registry();
		assert.equal((await bundle(path.join(scratch, 'dist-2'), {fetchImpl: again.fetchImpl})).downloaded, 0);
		assert.deepEqual(again.requests, []);
	});

	test('stops the build when a file does not match its pin', async () => {
		const {fetchImpl} = registry(npmTarball(Buffer.from('3\nhello\nworld\nother\n')));
		await assert.rejects(
			bundle(path.join(scratch, 'dist'), {fetchImpl}),
			/index\.dic does not match the catalogue's pin/u,
		);
	});

	test('bundles nothing with upstream identity', async () => {
		const {requests, fetchImpl} = registry();
		const distDir = path.join(scratch, 'dist');
		assert.equal(await bundle(distDir, {fetchImpl, identity: '0'}), null);
		assert.deepEqual(requests, []);
		assert.equal(fs.existsSync(path.join(distDir, BUILD_DIR_NAME)), false);
	});
});

let spellcheckCase = 0;

async function checkSpelling({bundled}) {
	const appDir = path.join(scratch, 'app');
	fs.mkdirSync(path.join(appDir, 'dist'), {recursive: true});
	if (bundled) {
		await bundle(path.join(appDir, 'dist'));
	}
	const downloads = [];
	const handlers = new Map();
	const resolved = [];
	installElectronStub({
		app: {
			getAppPath: () => appDir,
			getPath: () => path.join(scratch, 'user-data'),
			getLocale: () => 'en-US',
			getPreferredSystemLanguages: () => [],
		},
		ipcMain: {on: () => undefined, handle: (channel, handler) => handlers.set(channel, handler)},
		net: {
			fetch: async (url) => {
				downloads.push(String(url));
				return new Response(null, {status: 404});
			},
		},
	});
	spellcheckCase += 1;
	const {registerSpellcheck} = await import(`${SPELLCHECK_MODULE_URL}?case=${spellcheckCase}`);
	const webContents = {
		session: {availableSpellCheckerLanguages: [], setSpellCheckerEnabled: () => undefined},
		on: () => undefined,
		send: (channel, payload) => channel === 'spellcheck-engine-resolved' && resolved.push(payload),
		isDestroyed: () => false,
	};
	registerSpellcheck(webContents);
	await webContents.__fluxerSpellcheckSetState({
		enabled: true,
		engine: 'hunspell',
		autoDetect: false,
		languages: ['xx'],
	});
	const misspelled = handlers.get('spellcheck:check-words')({sender: webContents}, ['hello', 'helo', 'tyne']);
	return {misspelled, downloads, engine: resolved.at(-1)};
}

describe('where the spellchecker gets a dictionary', () => {
	test('from the build under the fork identity, with no download', async () => {
		process.env.FLUXER_FORK_IDENTITY = '1';
		const {misspelled, downloads, engine} = await checkSpelling({bundled: true});
		assert.deepEqual(downloads, []);
		assert.deepEqual(engine, {mode: 'hunspell', hunspellLangs: ['xx'], systemLangs: []});
		assert.deepEqual(misspelled, ['helo']);
	});

	test('from nowhere when the build lacks it under the fork identity: no download', async () => {
		process.env.FLUXER_FORK_IDENTITY = '1';
		const {misspelled, downloads, engine} = await checkSpelling({bundled: false});
		assert.deepEqual(downloads, []);
		assert.notEqual(engine.mode, 'hunspell');
		assert.deepEqual(misspelled, []);
	});

	test("from upstream's download with upstream identity, which ignores the build's", async () => {
		delete process.env.FLUXER_FORK_IDENTITY;
		const {downloads} = await checkSpelling({bundled: true});
		assert.ok(downloads.length > 0);
		assert.ok(downloads.every((url) => url.endsWith(`/${PACKAGE}@${VERSION}/index.aff`) || url.endsWith('/index.dic')));
	});
});
