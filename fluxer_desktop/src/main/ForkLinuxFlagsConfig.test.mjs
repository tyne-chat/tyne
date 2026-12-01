// SPDX-License-Identifier: AGPL-3.0-or-later

// Fork: Tyne on Linux reads its own Chromium flags files, not Fluxer's (tyne-chat/tyne#1013).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {after, describe, test} from 'node:test';
import {installElectronStub} from './ForkLocalAppTestSupport.test.mjs';

const appended = [];
installElectronStub({
	app: {
		isPackaged: false,
		getVersion: () => '1.0.0',
		getPath: () => '/tmp/fluxer-desktop-test',
		commandLine: {
			appendSwitch: (name, value) => appended.push(value === undefined ? name : `${name}=${value}`),
			getSwitchValue: () => '',
			hasSwitch: () => false,
		},
	},
});
process.env.FLUXER_FORK_IDENTITY = '1';
const {appendLinuxChromiumFlagsConfig} = await import('./ChromiumRuntime.ts');

describe('Linux Chromium flags files', {skip: process.platform !== 'linux'}, () => {
	const configHome = fs.mkdtempSync(path.join(os.tmpdir(), 'tyne-flags-'));
	const previousConfigHome = process.env.XDG_CONFIG_HOME;

	after(() => {
		if (previousConfigHome === undefined) delete process.env.XDG_CONFIG_HOME;
		else process.env.XDG_CONFIG_HOME = previousConfigHome;
		fs.rmSync(configHome, {recursive: true, force: true});
	});

	test("the stable build reads Tyne's files and leaves Fluxer's alone", () => {
		fs.writeFileSync(path.join(configHome, 'fluxer-flags.conf'), '--fluxer-only\n');
		fs.writeFileSync(path.join(configHome, 'fluxer_desktop-flags.conf'), '--fluxer-desktop-only\n');
		fs.writeFileSync(path.join(configHome, 'tyne-flags.conf'), '--tyne-only\n');
		fs.writeFileSync(path.join(configHome, 'tyne_desktop-flags.conf'), '--tyne-desktop-only\n');
		process.env.XDG_CONFIG_HOME = configHome;
		appended.length = 0;

		appendLinuxChromiumFlagsConfig('stable');

		assert.deepEqual(appended.sort(), ['tyne-desktop-only', 'tyne-only']);
	});
});
