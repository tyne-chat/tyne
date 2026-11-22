// SPDX-License-Identifier: AGPL-3.0-or-later

import {forkNeedsSnapshotPath} from '@app/api/channel/services/message/ForkSnapshotPath';
import {describe, expect, it} from 'vitest';

describe('forkNeedsSnapshotPath (tyne-chat/tyne#1073)', () => {
	it('sends AVIF uploads through the snapshot path, where the animated AVIF conversion runs', () => {
		expect(forkNeedsSnapshotPath('image/avif')).toBe(true);
		expect(forkNeedsSnapshotPath('IMAGE/AVIF')).toBe(true);
		expect(forkNeedsSnapshotPath('image/avif; charset=binary')).toBe(true);
	});

	it("sends audio through the snapshot path, where the audio player's cover and waveform are read", () => {
		expect(forkNeedsSnapshotPath('audio/mpeg')).toBe(true);
		expect(forkNeedsSnapshotPath('audio/ogg; codecs=opus')).toBe(true);
		expect(forkNeedsSnapshotPath('Audio/FLAC')).toBe(true);
	});

	it("leaves other uploads on upstream's direct path", () => {
		expect(forkNeedsSnapshotPath('image/png')).toBe(false);
		expect(forkNeedsSnapshotPath('image/webp')).toBe(false);
		expect(forkNeedsSnapshotPath('video/mp4')).toBe(false);
		expect(forkNeedsSnapshotPath('application/audio')).toBe(false);
		expect(forkNeedsSnapshotPath('')).toBe(false);
		expect(forkNeedsSnapshotPath(null)).toBe(false);
		expect(forkNeedsSnapshotPath(undefined)).toBe(false);
	});
});
