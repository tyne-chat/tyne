// SPDX-License-Identifier: AGPL-3.0-or-later

// Fork: with the fork's extra windows two documents can each have voice hosts. The sound of a shared
// screen belongs in a host of the window that shares, not in the one attached last
// (tyne-chat/tyne#1493).

import {EventEmitter} from 'node:events';
import {DESKTOP_APP_ORIGIN} from '@electron/common/Constants';
import {
	fluxerVoiceScreenAudioTarget,
	registerFluxerVoiceHost,
	stopFluxerVoiceHost,
} from '@electron/main/FluxerVoiceHostIpc';
import {FLUXER_VOICE_CHANNELS, type FluxerVoicePortResult} from '@fluxer/desktop_ipc/src/FluxerVoiceContract';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

type Handler = (event: unknown) => Promise<unknown>;

const mocks = vi.hoisted(() => {
	(globalThis as {__FLUXER_BUILD_CHANNEL__?: string}).__FLUXER_BUILD_CHANNEL__ ??= 'stable';
	return {
		handlers: new Map<string, (event: unknown) => Promise<unknown>>(),
		hosts: [] as Array<{messages: Array<{type: string}>}>,
		appWindows: new Set<unknown>(),
	};
});

vi.mock('electron', () => ({
	app: {isPackaged: true, commandLine: {getSwitchValue: () => ''}},
	ipcMain: {
		handle: (channel: string, handler: Handler) => mocks.handlers.set(channel, handler),
		removeHandler: (channel: string) => mocks.handlers.delete(channel),
	},
	MessageChannelMain: class {
		port1 = {close: () => undefined};
		port2 = {close: () => undefined};
	},
	sharedTexture: {},
	webContents: {
		fromFrame: (frame: unknown) =>
			[...mocks.appWindows].find((contents) => (contents as {mainFrame: unknown}).mainFrame === frame),
	},
	utilityProcess: {
		fork: () => {
			const child = new EventEmitter();
			const messages: Array<{type: string}> = [];
			mocks.hosts.push({messages});
			return Object.assign(child, {
				pid: undefined,
				stdout: null,
				stderr: null,
				postMessage: (message: {type: string}) => {
					messages.push(message);
					if (message.type === 'shutdown') child.emit('exit', 0);
				},
				kill: () => child.emit('exit', 0),
			});
		},
	},
}));

vi.mock('electron-log', () => ({
	default: {info: vi.fn(), warn: vi.fn(), error: vi.fn(), transports: {file: {}, console: {}}},
}));

vi.mock('node:module', () => ({
	createRequire: () => Object.assign(() => ({}), {resolve: () => '/voice/index.js'}),
}));

vi.mock('node:fs', async (importOriginal) => ({
	...(await importOriginal<typeof import('node:fs')>()),
	existsSync: () => true,
}));

// A binary that passed its check before, so the voice engine is there without starting it.
vi.mock('@electron/main/NativeProbeCache', () => ({
	nativeBinaryIdentity: () => ({}),
	readNativeProbePass: () => ({
		capabilities: {
			engine: 'native',
			native: true,
			daveProtocolVersion: 1,
			daveReady: true,
			enhancedNoise: 'unavailable',
			screenEncoders: [],
		},
	}),
	recordNativeProbePass: () => undefined,
}));

vi.mock('@electron/main/Window', () => ({
	getMainWindow: () => null,
	isAppDocumentWindowContents: (contents: unknown) => mocks.appWindows.has(contents),
	isTrustedOrigin: (url: string) => url.startsWith(DESKTOP_APP_ORIGIN),
}));

vi.mock('@electron/main/DesktopDistributionPath', () => ({getDesktopDistributionPath: () => '/voice/host.js'}));

vi.mock('@electron/main/StreamingPriority', () => ({setStreamingPriorityVoiceHosts: () => undefined}));

function openWindow() {
	const url = `${DESKTOP_APP_ORIGIN}/channels/@me`;
	const frame = {
		url,
		origin: DESKTOP_APP_ORIGIN,
		parent: null,
		detached: false,
		postMessage: vi.fn(),
		get top() {
			return frame;
		},
	};
	const contents = Object.assign(new EventEmitter(), {
		mainFrame: frame,
		isDestroyed: () => false,
		isLoadingMainFrame: () => false,
		getURL: () => url,
	});
	mocks.appWindows.add(contents);
	return contents;
}

type AppWindow = ReturnType<typeof openWindow>;

async function joinCall(window: AppWindow): Promise<Array<{type: string}>> {
	const requestPort = mocks.handlers.get(FLUXER_VOICE_CHANNELS.requestPort);
	const result = (await requestPort?.({sender: window, senderFrame: window.mainFrame})) as FluxerVoicePortResult;
	expect(result).toMatchObject({ok: true});
	const host = mocks.hosts.at(-1);
	if (host === undefined) throw new Error('No voice host was started');
	return host.messages;
}

function shareSound(window: AppWindow): boolean {
	const target = fluxerVoiceScreenAudioTarget(window as unknown as Electron.WebContents);
	return target?.postScreenAudio({sampleRate: 48_000, channels: 2, samples: new Float32Array(2)}) ?? false;
}

function heardSound(host: ReadonlyArray<{type: string}>): boolean {
	return host.some((message) => message.type === 'screenAudioPcm');
}

describe('where the sound of a shared screen goes', () => {
	beforeEach(() => {
		mocks.hosts.length = 0;
		mocks.appWindows.clear();
		registerFluxerVoiceHost();
	});

	afterEach(async () => {
		await stopFluxerVoiceHost();
	});

	it("goes to the sharing window's call when another window joined a call later", async () => {
		const first = openWindow();
		const second = openWindow();
		const firstCall = await joinCall(first);
		const secondCall = await joinCall(second);

		expect(shareSound(first)).toBe(true);

		expect({first: heardSound(firstCall), second: heardSound(secondCall)}).toEqual({first: true, second: false});
	});

	it('goes nowhere when only another window is in a call', async () => {
		const sharing = openWindow();
		const otherCall = await joinCall(openWindow());

		expect(shareSound(sharing)).toBe(false);

		expect(heardSound(otherCall)).toBe(false);
	});

	it('goes to the newest voice host of the sharing window, as upstream has it', async () => {
		const window = openWindow();
		const older = await joinCall(window);
		const newer = await joinCall(window);
		await joinCall(openWindow());

		expect(shareSound(window)).toBe(true);

		expect({older: heardSound(older), newer: heardSound(newer)}).toEqual({older: false, newer: true});
	});
});
