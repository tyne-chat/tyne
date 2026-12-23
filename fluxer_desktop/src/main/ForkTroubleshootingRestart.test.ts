// SPDX-License-Identifier: AGPL-3.0-or-later

// Fork: a restart from the Help menu asks about unsaved settings before it changes or wipes anything
// (tyne-chat/tyne#1271). Asked any later, "Keep editing" would leave a running app without its data.

import type {MenuItemConstructorOptions} from 'electron';
import {beforeEach, describe, expect, it, vi} from 'vitest';

const mocks = vi.hoisted(() => ({
	mayLoseUnsavedEdits: vi.fn<() => Promise<boolean>>(),
	clearStorageData: vi.fn(async () => undefined),
	setTroubleshooting: vi.fn(),
	wipeAllBootState: vi.fn(async () => undefined),
	relaunchApp: vi.fn(),
	exit: vi.fn(),
}));

vi.mock('electron', () => ({
	app: {getPath: () => '/tmp/fluxer-test-user-data', exit: mocks.exit},
	BrowserWindow: vi.fn(),
	dialog: {showMessageBox: vi.fn(async () => ({response: 0}))},
	session: {
		defaultSession: {
			clearStorageData: mocks.clearStorageData,
			clearCache: vi.fn(async () => undefined),
			clearCodeCaches: vi.fn(async () => undefined),
			clearAuthCache: vi.fn(async () => undefined),
		},
	},
}));
vi.mock('@electron/common/Logger', () => ({
	createChildLogger: () => ({info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn()}),
}));
vi.mock('@electron/common/DesktopConfig', () => ({setDesktopTroubleshootingSettings: mocks.setTroubleshooting}));
vi.mock('@electron/main/AccountBinding', () => ({
	deletePartitionDirectories: () => [],
	findOrphanPartitions: () => [],
}));
vi.mock('@electron/main/AccountViewRegistry', () => ({getAccountViewRegistry: () => null}));
vi.mock('@electron/main/BootState', () => ({wipeAllBootState: mocks.wipeAllBootState}));
vi.mock('@electron/main/DesktopDebugInfo', () => ({
	getLaunchDesktopTroubleshootingSettings: () => ({disableHardwareAcceleration: false}),
}));
vi.mock('@electron/main/DesktopTray', () => ({destroyDesktopTray: vi.fn()}));
vi.mock('@electron/main/ForkUnsavedEdits', () => ({forkMayLoseUnsavedEdits: mocks.mayLoseUnsavedEdits}));
vi.mock('@electron/main/MainI18n', () => ({t: (key: string) => key}));
vi.mock('@electron/main/ShellSelfUpdate', () => ({relaunchApp: mocks.relaunchApp}));
vi.mock('@electron/main/Window', () => ({
	clearSavedWindowBounds: vi.fn(),
	getMainWindow: () => ({}),
	setQuitting: vi.fn(),
}));

const RESET = 'desktop.troubleshooting.resetAppDataAndRestart';
const HARDWARE_ACCELERATION = 'desktop.troubleshooting.disableHardwareAccelerationAndRestart';

describe('restarting from the Help menu with unsaved settings', () => {
	let choose: (label: string) => void;

	beforeEach(async () => {
		vi.clearAllMocks();
		vi.resetModules();
		const {buildTroubleshootingMenuItems} = await import('@electron/main/Troubleshooting');
		const items: Array<MenuItemConstructorOptions> = buildTroubleshootingMenuItems();
		choose = (label) => {
			const click = items.find((candidate) => candidate.label === label)?.click;
			if (click === undefined) throw new Error(`No menu item ${label}`);
			(click as () => void)();
		};
	});

	it.each([RESET, HARDWARE_ACCELERATION])('changes nothing when the edits are kept: %s', async (label) => {
		let answer: (discard: boolean) => void = () => {};
		mocks.mayLoseUnsavedEdits.mockReturnValue(new Promise((resolve) => (answer = resolve)));
		choose(label);
		await vi.waitFor(() => expect(mocks.mayLoseUnsavedEdits).toHaveBeenCalledOnce());
		answer(false);
		await vi.waitFor(() => expect(mocks.mayLoseUnsavedEdits.mock.settledResults[0]?.type).toBe('fulfilled'));
		await new Promise((resolve) => setImmediate(resolve));
		expect(mocks.clearStorageData).not.toHaveBeenCalled();
		expect(mocks.wipeAllBootState).not.toHaveBeenCalled();
		expect(mocks.setTroubleshooting).not.toHaveBeenCalled();
		expect(mocks.relaunchApp).not.toHaveBeenCalled();
		expect(mocks.exit).not.toHaveBeenCalled();
	});

	it('wipes and restarts once the edits are given up', async () => {
		mocks.mayLoseUnsavedEdits.mockResolvedValue(true);
		choose(RESET);
		await vi.waitFor(() => expect(mocks.exit).toHaveBeenCalledWith(0));
		expect(mocks.clearStorageData).toHaveBeenCalledOnce();
		expect(mocks.wipeAllBootState).toHaveBeenCalledOnce();
		expect(mocks.relaunchApp).toHaveBeenCalledOnce();
	});
});
