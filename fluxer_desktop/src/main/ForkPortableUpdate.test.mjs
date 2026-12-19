// SPDX-License-Identifier: AGPL-3.0-or-later

// Fork: upstream lets a portable copy replace itself (fluxerapp/fluxer#4818) with an archive whose checksum comes
// from the unsigned latest-version document. Tyne's own updaters refuse what the signed list of a release does not
// name (ForkReleaseSignature.ts), so a Tyne build must never reach the portable one.

import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import path from 'node:path';
import {describe, test} from 'node:test';
import {fileURLToPath} from 'node:url';
import vm from 'node:vm';

const esbuild = createRequire(import.meta.url)('esbuild');
const sourcePath = fileURLToPath(new URL('./ShellUpdateCapability.ts', import.meta.url));
const {code} = esbuild.transformSync(readFileSync(sourcePath, 'utf8'), {
	loader: 'ts',
	format: 'cjs',
	platform: 'node',
	target: 'node20',
});

const APP_IMAGE = {path: '/home/user/Tyne.AppImage'};

function updatePlan({repository, platform, portable = true, appImage = null}) {
	const stubs = {
		'node:fs': {accessSync: () => {}, constants: {W_OK: 2}},
		'node:path': path.posix,
		'@electron/common/BuildChannel': {BUILD_CHANNEL: 'stable'},
		'@electron/common/UserDataPath': {isPortableMode: () => portable},
		'@electron/main/AppImageUpdate': {
			isRunningFromAppImage: () => appImage !== null,
			resolveAppImageTarget: () => ({ok: true, target: appImage}),
		},
		'@electron/main/LaunchOptions': {isUpdateCheckDisabledForLaunch: () => false},
		'@electron/main/LinuxSandbox': {isFlatpakRuntime: () => false},
		'@electron/main/PortableUpdate': {
			resolvePortableTarget: () => ({
				directory: '/opt/tyne',
				executableName: 'tyne',
				format: platform === 'win32' ? 'portable' : 'tar_gz',
			}),
		},
		'@electron/main/ShellDownloadFormats': {forkReleaseRepository: () => repository},
		electron: {app: {isPackaged: true}},
	};
	const module = {exports: {}};
	const context = vm.createContext({
		require: (specifier) => {
			if (specifier in stubs) return stubs[specifier];
			throw new Error(`Unexpected import: ${specifier}`);
		},
		module,
		exports: module.exports,
		process: {platform, env: {}, execPath: '/opt/tyne/tyne'},
	});
	vm.runInContext(code, context, {filename: sourcePath});
	const {capability, updater = null} = module.exports.resolveShellUpdatePlan();
	return {capability, updater};
}

describe('updating a portable copy', () => {
	for (const platform of ['linux', 'win32']) {
		test(`a Tyne build is updated by hand (${platform})`, () => {
			assert.deepEqual(updatePlan({repository: 'tyne-chat/tyne', platform}), {
				capability: 'manual-download',
				updater: null,
			});
		});

		test(`a build without Tyne's releases keeps upstream's updater (${platform})`, () => {
			assert.deepEqual(updatePlan({repository: null, platform}), {capability: 'self-update', updater: 'portable'});
		});
	}

	test('a portable AppImage updates itself, as that path checks the signature', () => {
		assert.deepEqual(updatePlan({repository: 'tyne-chat/tyne', platform: 'linux', appImage: APP_IMAGE}), {
			capability: 'self-update',
			updater: 'appimage',
		});
	});

	test('an installed copy keeps its own updater', () => {
		assert.deepEqual(updatePlan({repository: 'tyne-chat/tyne', platform: 'win32', portable: false}), {
			capability: 'self-update',
			updater: 'velopack',
		});
	});
});
