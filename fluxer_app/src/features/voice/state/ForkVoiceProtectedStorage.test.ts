// SPDX-License-Identifier: AGPL-3.0-or-later
// @vitest-environment happy-dom

import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

// tyne-chat/tyne#1394: production builds take localStorage off window at startup, so the voice code has
// to go through getProtectedLocalStorage(). A development build keeps it, which hides the difference.

// Only the two files and the storage they use are under test, not the app they reach through these.
vi.mock('@app/features/platform/utils/MobXPersistence', () => ({makePersistent: async () => undefined}));
vi.mock('@app/features/platform/utils/SafeReaction', () => ({safeReaction: () => () => undefined}));
vi.mock('@app/features/platform/utils/StoreInitialization', () => ({initializeStore: () => undefined}));
vi.mock('@app/features/voice/state/FluxerVoiceSwitch', () => ({isFluxerVoiceSwitchOn: () => false}));
vi.mock('@fluxer/voice_client/support', () => ({fluxerVoiceJoinGate: () => ({ok: false})}));

const CAPTURE_ENGINE_KEY = 'voice.last_call_capture_engine';
const IDENTITY_SAVED_KEY = 'voice.device_identity_saved';

const pageStorage = window.localStorage;
const pageStorageGlobals = (['localStorage', 'sessionStorage', 'indexedDB', 'caches'] as const).map(
	(name) => [name, window[name]] as const,
);

function restorePageStorage(): void {
	for (const [name, value] of pageStorageGlobals) {
		Object.defineProperty(window, name, {value, configurable: true, writable: true});
	}
}

async function startProductionPage() {
	vi.resetModules();
	vi.stubEnv('PROD', true);
	await import('@app/features/platform/state/ProtectedWebStorage');
	expect(window.localStorage).toBeUndefined();
	return {
		capture: await import('@app/features/voice/engine/fluxer_voice/FluxerVoiceCapture'),
		identity: await import('@app/features/voice/state/VoiceSavedIdentity'),
	};
}

describe('voice values kept in localStorage in a production build', () => {
	beforeEach(() => {
		restorePageStorage();
		pageStorage.clear();
	});

	afterEach(() => {
		vi.unstubAllEnvs();
		vi.resetModules();
		restorePageStorage();
		pageStorage.clear();
	});

	it("remembers the last call's engine across a reload", async () => {
		const first = await startProductionPage();
		expect(first.capture.lastCallCaptureEngine()).toBeNull();
		first.capture.noteConnectedCallCaptureEngine('fluxerVoice');
		expect(pageStorage.getItem(CAPTURE_ENGINE_KEY)).toBe('fluxerVoice');

		restorePageStorage();
		const reloaded = await startProductionPage();
		expect(reloaded.capture.lastCallCaptureEngine()).toBe('fluxerVoice');
	});

	it('looks for a saved voice identity only on a device that saved one', async () => {
		const first = await startProductionPage();
		expect(first.identity.mayHoldSavedVoiceIdentity()).toBe(false);
		first.identity.noteDeviceVoiceIdentitySaved();
		expect(pageStorage.getItem(IDENTITY_SAVED_KEY)).toBe('1');

		restorePageStorage();
		const reloaded = await startProductionPage();
		expect(reloaded.identity.mayHoldSavedVoiceIdentity()).toBe(true);
	});

	it('still looks for a saved voice identity when storage cannot be read', async () => {
		const getItem = vi.fn(() => {
			throw new Error('storage is blocked');
		});
		Object.defineProperty(window, 'localStorage', {value: {getItem}, configurable: true, writable: true});
		const {identity} = await startProductionPage();
		getItem.mockClear();
		expect(identity.mayHoldSavedVoiceIdentity()).toBe(true);
		expect(getItem).toHaveBeenCalledWith(IDENTITY_SAVED_KEY);
	});

	it('still looks for a saved voice identity when the page has no storage at all', async () => {
		Object.defineProperty(window, 'localStorage', {value: null, configurable: true, writable: true});
		const {capture, identity} = await startProductionPage();
		expect(identity.mayHoldSavedVoiceIdentity()).toBe(true);
		expect(() => identity.noteDeviceVoiceIdentitySaved()).not.toThrow();
		expect(() => capture.noteConnectedCallCaptureEngine('livekit')).not.toThrow();
		expect(capture.lastCallCaptureEngine()).toBeNull();
	});
});
