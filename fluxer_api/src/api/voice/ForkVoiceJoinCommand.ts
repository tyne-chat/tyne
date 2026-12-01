// SPDX-License-Identifier: AGPL-3.0-or-later

// Fork: what the admin panel shows to copy when an operator creates a voice join token. Upstream
// shows a command that pipes its installer from its own website into a root shell on the voice
// machine, with the instance's host and the token; the installer sets up upstream's rexctl release.
// Tyne runs LiveKit from its compose stack and publishes no installer, so the panel shows the
// token alone, for whatever registers the voice server (tyne-chat/tyne#1036). voiceJoinCommand
// (VoiceNodeService.ts) still works out the instance's host and hands it over unused.
export function forkVoiceJoinCommand(_instance: string, token: string): string {
	return token;
}
