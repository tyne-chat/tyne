// SPDX-License-Identifier: AGPL-3.0-or-later

import {createHash} from 'node:crypto';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import {promisify} from 'node:util';
import {gunzip} from 'node:zlib';
import {getDesktopDistributionPath} from '@electron/main/DesktopDistributionPath';
import {DICTIONARY_SOURCES, type SpellcheckDictionaryCatalogEntry} from '@electron/main/SpellcheckDictionaries';
import log from 'electron-log';

// Fork: Tyne's builds carry the Hunspell dictionaries of the catalogue (SpellcheckDictionaries.ts),
// gzipped under dist/fork-spellcheck-dictionaries/<package>@<version>/ by
// scripts/fork-spellcheck-dictionaries.mjs, and never download one: upstream fetches a dictionary it
// lacks from Fluxer's static host, which shows Fluxer the user's address and languages
// (tyne-chat/tyne#1034). Spellcheck.ts asks here first, then tries its own cache of earlier
// downloads and an installed npm package; a download is refused, so a dictionary missing from the
// build falls back as after a failed download: to the system's Hunspell dictionary where upstream
// allows that, or to none on Linux, and to the system spellchecker on Windows and macOS. Builds
// with upstream's identity (FLUXER_FORK_IDENTITY=0) keep upstream's downloads.
export const FORK_SPELLCHECK_DICTIONARY_DIR_NAME = 'fork-spellcheck-dictionaries';

const gunzipAsync = promisify(gunzip);

interface ForkBundledDictionaryData {
	aff: Buffer;
	dic: Buffer;
}

const isForkIdentity = (): boolean => process.env.FLUXER_FORK_IDENTITY === '1';

async function readPinnedFile(directory: string, fileName: string, bytes: number, sha256: string): Promise<Buffer> {
	const data = await gunzipAsync(await fs.readFile(path.join(directory, `${fileName}.gz`)));
	if (data.byteLength !== bytes || createHash('sha256').update(data).digest('hex') !== sha256) {
		throw new Error(`${fileName} does not match the catalogue's pin`);
	}
	return data;
}

export async function loadForkBundledDictionary(
	dict: SpellcheckDictionaryCatalogEntry,
): Promise<ForkBundledDictionaryData | null> {
	if (!isForkIdentity()) {
		return null;
	}
	const source = DICTIONARY_SOURCES[dict.package];
	const key = `${dict.package}@${source.version}`;
	const directory = getDesktopDistributionPath(FORK_SPELLCHECK_DICTIONARY_DIR_NAME, key);
	try {
		const [aff, dic] = await Promise.all([
			readPinnedFile(directory, 'index.aff', source.affBytes, source.affSha256),
			readPinnedFile(directory, 'index.dic', source.dicBytes, source.dicSha256),
		]);
		return {aff, dic};
	} catch (error) {
		log.warn(`[Spellcheck] The build carries no usable dictionary ${key}`, error);
		return null;
	}
}

export function refuseForkDictionaryDownload(dict: SpellcheckDictionaryCatalogEntry): void {
	if (isForkIdentity()) {
		throw new Error(`Tyne does not download spellcheck dictionaries, and ${dict.package} is not in the build`);
	}
}
