// @vitest-environment happy-dom
// SPDX-License-Identifier: AGPL-3.0-or-later

// Fork: choosing to stay when the browser asks about unsaved settings must not have ended the call
// (tyne-chat/tyne#1271). `beforeunload` comes before the answer, `pagehide` only once the page goes.

import * as UnsavedChangesCommands from '@app/features/ui/commands/UnsavedChangesCommands';
import MediaEngine from '@app/features/voice/engine/MediaEngineFacade';
import voiceEngineV2AppConnectionHostAdapter from '@app/features/voice/engine/v2/VoiceEngineV2AppConnectionHostAdapter';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

// Creating the engine starts loading the rest of the voice code, interface and texts included. Nothing here needs
// it, and since fluxerapp/fluxer#4960 it reaches a text macro, which only a real build can import.
vi.mock('@app/features/voice/engine/VoiceRuntimeModule', () => ({}));

describe('a call while the page may go', () => {
	const endTransports = vi.fn();

	beforeEach(() => {
		endTransports.mockReset();
		vi.spyOn(voiceEngineV2AppConnectionHostAdapter, 'hasTerminalUnloadTransports').mockReturnValue(true);
		vi.spyOn(voiceEngineV2AppConnectionHostAdapter, 'disconnectTransportsForTerminalUnload').mockImplementation(
			endTransports,
		);
	});

	afterEach(() => {
		UnsavedChangesCommands.clearUnsavedChanges('my_profile');
		vi.restoreAllMocks();
	});

	it('goes on until the page really leaves while settings are unsaved', () => {
		UnsavedChangesCommands.setUnsavedChanges('my_profile', true);
		MediaEngine.disconnectVoiceForTerminalUnload('beforeunload');
		expect(endTransports).not.toHaveBeenCalled();
		MediaEngine.disconnectVoiceForTerminalUnload('pagehide');
		expect(endTransports).toHaveBeenCalledTimes(1);
	});
});
