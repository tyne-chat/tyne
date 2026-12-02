// SPDX-License-Identifier: AGPL-3.0-or-later

// The macOS updater's feed (tyne-chat/tyne#1068): scripts/fork-release-assets.mjs writes it next
// to the latest-release document (the app's URL for it is in ForkReleaseFeed.test.mjs).

import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {describe, test} from 'node:test';
import {fileURLToPath} from 'node:url';

const DESKTOP_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const REPOSITORY = 'tyne-chat/tyne';

function releaseAssets(platform, arch, version, installers) {
	const work = fs.mkdtempSync(path.join(os.tmpdir(), 'fork-electron-feed-'));
	const input = path.join(work, 'dist');
	const output = path.join(work, 'assets');
	fs.mkdirSync(input);
	for (const name of installers) fs.writeFileSync(path.join(input, name), `${name} contents`);
	execFileSync(
		process.execPath,
		[
			'scripts/fork-release-assets.mjs',
			...['--platform', platform, '--arch', arch, '--version', version],
			...['--input', input, '--output', output, '--repository', REPOSITORY],
		],
		{cwd: DESKTOP_DIR, stdio: 'pipe'},
	);
	const files = Object.fromEntries(fs.readdirSync(output).map((name) => [name, path.join(output, name)]));
	return {files, cleanup: () => fs.rmSync(work, {recursive: true, force: true})};
}

describe('the macOS update feed', () => {
	test('a macOS release carries a Squirrel feed naming its version and its .zip', () => {
		const {files, cleanup} = releaseAssets('darwin', 'arm64', '2.2.0', ['Tyne.dmg', 'Tyne.zip']);
		try {
			const feed = JSON.parse(fs.readFileSync(files['tyne-squirrel-darwin-arm64.json'], 'utf8'));
			const latest = JSON.parse(fs.readFileSync(files['tyne-latest-darwin-arm64.json'], 'utf8'));
			assert.equal(feed.currentRelease, '2.2.0');
			assert.equal(feed.releases.length, 1);
			const [release] = feed.releases;
			assert.equal(release.version, '2.2.0');
			assert.equal(release.updateTo.version, '2.2.0');
			assert.equal(release.updateTo.name, '2.2.0');
			assert.equal(release.updateTo.pub_date, latest.pub_date);
			assert.equal(
				release.updateTo.url,
				'https://github.com/tyne-chat/tyne/releases/download/desktop-v2.2.0/Tyne-2.2.0-mac-arm64.zip',
			);
			assert.equal(release.updateTo.url, latest.files.zip.url);
			assert.ok(files['Tyne-2.2.0-mac-arm64.zip'], 'the .zip the feed names is published under that name');
		} finally {
			cleanup();
		}
	});

	test('other platforms carry no Squirrel feed', () => {
		const {files, cleanup} = releaseAssets('linux', 'x64', '2.2.0', [
			'Tyne.AppImage',
			'Tyne.deb',
			'Tyne.rpm',
			'Tyne.tar.gz',
		]);
		try {
			assert.deepEqual(
				Object.keys(files).filter((name) => name.startsWith('tyne-squirrel')),
				[],
			);
		} finally {
			cleanup();
		}
	});
});
