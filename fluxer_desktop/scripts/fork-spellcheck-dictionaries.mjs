// SPDX-License-Identifier: AGPL-3.0-or-later

// Fork: Tyne bundles the Hunspell dictionaries of the spellchecker's catalogue
// (src/main/SpellcheckDictionaries.ts) into the app, so it never downloads them from Fluxer's static
// host at run time, which would show Fluxer the user's address and languages (tyne-chat/tyne#1034).
// build.mjs calls this after the main process is built. Each dictionary comes from its npm package
// (registry.npmjs.org) at the version the catalogue names, and its index.aff and index.dic must match
// the catalogue's size and SHA-256 pins, or the build stops. They are stored gzipped, which brings
// 151 MB of word lists down to about 30, beside the package's package.json and licence, under
// dist/fork-spellcheck-dictionaries/<package>@<version>/, so electron-builder packs them with dist/.
// src/main/ForkSpellcheckDictionaries.ts reads them there and checks the pins again. Verified
// packages are kept in node_modules/.cache, so only the first build downloads them. A build with
// upstream's identity (FLUXER_FORK_IDENTITY=0) bundles none and keeps upstream's downloads.

import {createHash} from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import {pathToFileURL} from 'node:url';
import {gunzipSync, gzipSync} from 'node:zlib';

export const FORK_SPELLCHECK_DICTIONARY_DIR_NAME = 'fork-spellcheck-dictionaries';

const ROOT_DIR = path.resolve(import.meta.dirname, '..');
const CATALOGUE_SOURCE = path.join(ROOT_DIR, 'src', 'main', 'SpellcheckDictionaries.ts');
const DEFAULT_CACHE_DIR = path.join(ROOT_DIR, 'node_modules', '.cache', FORK_SPELLCHECK_DICTIONARY_DIR_NAME);
const NPM_REGISTRY = 'https://registry.npmjs.org';
const DICTIONARY_FILES = Object.freeze(['index.aff', 'index.dic']);
const LICENSE_FILE_PATTERN = /^(?:licen[cs]e|copying)(?:\.(?:md|txt))?$/iu;
const DOWNLOAD_ATTEMPTS = 3;
const DOWNLOAD_TIMEOUT_MS = 60_000;
const TAR_BLOCK_BYTES = 512;

export function forkSpellcheckDictionaryTarballUrl(packageName, version) {
	return `${NPM_REGISTRY}/${packageName}/-/${packageName}-${version}.tgz`;
}

async function loadCatalogueSources() {
	const {DICTIONARY_SOURCES} = await import(pathToFileURL(CATALOGUE_SOURCE).href);
	return DICTIONARY_SOURCES;
}

function sha256(data) {
	return createHash('sha256').update(data).digest('hex');
}

function expectedFile(source, fileName) {
	return fileName === 'index.aff'
		? {bytes: source.affBytes, sha256: source.affSha256}
		: {bytes: source.dicBytes, sha256: source.dicSha256};
}

function assertPinned(packageName, version, source, fileName, data) {
	const expected = expectedFile(source, fileName);
	if (data.byteLength !== expected.bytes || sha256(data) !== expected.sha256) {
		throw new Error(
			`${packageName}@${version}/${fileName} does not match the catalogue's pin (${expected.bytes} bytes, sha256 ${expected.sha256}); got ${data.byteLength} bytes, sha256 ${sha256(data)}`,
		);
	}
}

function tarField(header, start, length) {
	const field = header.subarray(start, start + length);
	const end = field.indexOf(0);
	return field.subarray(0, end === -1 ? field.length : end).toString('utf8');
}

function paxPath(body) {
	for (const record of body.toString('utf8').split('\n')) {
		const match = /^\d+ path=(.*)$/u.exec(record);
		if (match) return match[1];
	}
	return null;
}

// The regular files of a tar archive (ustar, with GNU long names and pax paths), by path.
function readTarFiles(archive) {
	const files = new Map();
	let offset = 0;
	let nextName = null;
	while (offset + TAR_BLOCK_BYTES <= archive.length) {
		const header = archive.subarray(offset, offset + TAR_BLOCK_BYTES);
		if (header.every((byte) => byte === 0)) break;
		const size = Number.parseInt(tarField(header, 124, 12).trim() || '0', 8);
		if (!Number.isSafeInteger(size) || size < 0) {
			throw new Error(`Malformed tar header at byte ${offset}`);
		}
		const bodyStart = offset + TAR_BLOCK_BYTES;
		if (bodyStart + size > archive.length) {
			throw new Error(`Truncated tar entry at byte ${offset}`);
		}
		const body = archive.subarray(bodyStart, bodyStart + size);
		const type = tarField(header, 156, 1) || '0';
		const prefix = tarField(header, 345, 155);
		const name = nextName ?? (prefix ? `${prefix}/${tarField(header, 0, 100)}` : tarField(header, 0, 100));
		nextName = null;
		if (type === 'L') {
			nextName = tarField(body, 0, body.length);
		} else if (type === 'x') {
			nextName = paxPath(body);
		} else if (type === '0' || type === '7') {
			files.set(name, Buffer.from(body));
		}
		offset = bodyStart + Math.ceil(size / TAR_BLOCK_BYTES) * TAR_BLOCK_BYTES;
	}
	return files;
}

// npm packs a package under one top folder (package/); this reads the files at its top level.
function packageTopLevelFiles(files) {
	const topLevel = new Map();
	for (const [name, data] of files) {
		const parts = name.split('/');
		if (parts.length === 2 && parts[1].length > 0) {
			topLevel.set(parts[1], data);
		}
	}
	return topLevel;
}

async function download(url, fetchImpl) {
	let lastError = null;
	for (let attempt = 1; attempt <= DOWNLOAD_ATTEMPTS; attempt++) {
		try {
			const response = await fetchImpl(url, {signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS)});
			if (!response.ok) {
				throw new Error(`HTTP ${response.status}`);
			}
			return Buffer.from(await response.arrayBuffer());
		} catch (error) {
			lastError = error;
		}
	}
	throw new Error(`Could not download ${url}: ${lastError?.message ?? lastError}`);
}

function bundleEntriesFromTarball(packageName, version, source, tarball) {
	const files = packageTopLevelFiles(readTarFiles(gunzipSync(tarball)));
	const entries = new Map();
	for (const fileName of DICTIONARY_FILES) {
		const data = files.get(fileName);
		if (data == null) {
			throw new Error(`${packageName}@${version} has no ${fileName}`);
		}
		assertPinned(packageName, version, source, fileName, data);
		entries.set(`${fileName}.gz`, gzipSync(data, {level: 9}));
	}
	for (const [fileName, data] of files) {
		if (fileName === 'package.json' || LICENSE_FILE_PATTERN.test(fileName)) {
			entries.set(fileName, data);
		}
	}
	return entries;
}

function readVerifiedBundle(directory, packageName, version, source) {
	if (!fs.existsSync(directory)) return null;
	try {
		const entries = new Map();
		for (const fileName of fs.readdirSync(directory)) {
			entries.set(fileName, fs.readFileSync(path.join(directory, fileName)));
		}
		for (const fileName of DICTIONARY_FILES) {
			const compressed = entries.get(`${fileName}.gz`);
			if (compressed == null) return null;
			assertPinned(packageName, version, source, fileName, gunzipSync(compressed));
		}
		return entries;
	} catch {
		return null;
	}
}

function writeBundle(directory, entries) {
	fs.rmSync(directory, {force: true, recursive: true});
	fs.mkdirSync(directory, {recursive: true});
	for (const [fileName, data] of entries) {
		fs.writeFileSync(path.join(directory, fileName), data);
	}
}

export async function bundleForkSpellcheckDictionaries(
	distDir,
	{
		cacheDir = DEFAULT_CACHE_DIR,
		sources = null,
		fetchImpl = globalThis.fetch,
		identity = process.env.FLUXER_FORK_IDENTITY,
		log = console.log,
	} = {},
) {
	if (identity === '0') {
		log('  Spellcheck dictionaries not bundled: built with upstream identity (FLUXER_FORK_IDENTITY=0)');
		return null;
	}
	const startedAt = Date.now();
	const catalogue = sources ?? (await loadCatalogueSources());
	const outputDir = path.join(distDir, FORK_SPELLCHECK_DICTIONARY_DIR_NAME);
	fs.rmSync(outputDir, {force: true, recursive: true});
	let bytes = 0;
	let downloaded = 0;
	for (const [packageName, source] of Object.entries(catalogue)) {
		const key = `${packageName}@${source.version}`;
		const cached = path.join(cacheDir, key);
		let entries = readVerifiedBundle(cached, packageName, source.version, source);
		if (entries == null) {
			const tarball = await download(forkSpellcheckDictionaryTarballUrl(packageName, source.version), fetchImpl);
			entries = bundleEntriesFromTarball(packageName, source.version, source, tarball);
			writeBundle(cached, entries);
			downloaded++;
		}
		writeBundle(path.join(outputDir, key), entries);
		for (const data of entries.values()) {
			bytes += data.byteLength;
		}
	}
	const packages = Object.keys(catalogue).length;
	log(
		`  Spellcheck dictionaries bundled in ${path.relative(ROOT_DIR, outputDir)}: ${packages} packages (${downloaded} downloaded), ${(bytes / 1e6).toFixed(1)} MB, in ${Date.now() - startedAt}ms`,
	);
	return {packages, downloaded, bytes};
}
