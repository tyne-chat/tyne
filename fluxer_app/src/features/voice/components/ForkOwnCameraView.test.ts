// SPDX-License-Identifier: AGPL-3.0-or-later

// Fork: what a call view draws while one's own camera is hidden (tyne-chat/tyne#1398).

import {selectForkOwnCameraView} from '@app/features/voice/components/ForkOwnCameraView';
import {buildVoiceStageGridEntries} from '@app/features/voice/components/stage/VoiceStageGridEntries';
import type {VoiceGridTrackEntry} from '@app/features/voice/components/VoiceParticipantConsolidation';
import type {VoiceStageEntry} from '@app/features/voice/engine/VoiceStageModel';
import {buildVoiceParticipantIdentity} from '@app/features/voice/utils/VoiceParticipantIdentity';
import {describe, expect, it} from 'vitest';

const ME = '1500000000000000001';
const FRIEND = '1500000000000000002';
const QUIET = '1500000000000000003';
const MY_CONNECTION = 'connection-me';

interface Tile {
	readonly name: string;
	readonly participant: {readonly identity: string};
}

function tile(name: string, userId: string, connectionId: string): Tile {
	return {name, participant: {identity: buildVoiceParticipantIdentity(userId, connectionId)}};
}

const mine = tile('mine', ME, MY_CONNECTION);
const myPhone = tile('my phone', ME, 'connection-my-phone');
const friend = tile('friend', FRIEND, 'connection-friend');
const quiet = tile('quiet', QUIET, 'connection-quiet');
const share = tile('share', FRIEND, 'connection-friend');

const mySeat = {isSelf: true, name: 'mine'};
const friendSeat = {isSelf: false, name: 'friend'};

function view(overrides: Partial<Parameters<typeof selectForkOwnCameraView<Tile, typeof mySeat>>[0]> = {}) {
	return selectForkOwnCameraView<Tile, typeof mySeat>({
		ownCameraHidden: true,
		localConnectionId: MY_CONNECTION,
		cameraTracks: [mine, friend],
		cameraTracksAll: [mine, friend, quiet],
		screenShareTracks: [],
		stageEntries: [mySeat, friendSeat],
		...overrides,
	});
}

const names = (tiles: ReadonlyArray<{readonly name: string}> | null) => tiles?.map((entry) => entry.name) ?? null;

describe('selectForkOwnCameraView (tyne-chat/tyne#1398)', () => {
	it('takes a hidden own camera out of the tiles and the seats', () => {
		const shown = view();
		expect(names(shown.cameraTracks)).toEqual(['friend']);
		expect(names(shown.cameraTracksAll)).toEqual(['friend', 'quiet']);
		expect(names(shown.stageEntries)).toEqual(['friend']);
	});

	it('hands back the same lists while the own camera is shown', () => {
		const cameraTracks = [mine, friend];
		const cameraTracksAll = [mine, friend, quiet];
		const stageEntries = [mySeat, friendSeat];
		const shown = view({ownCameraHidden: false, cameraTracks, cameraTracksAll, stageEntries});
		expect(shown.cameraTracks).toBe(cameraTracks);
		expect(shown.cameraTracksAll).toBe(cameraTracksAll);
		expect(shown.stageEntries).toBe(stageEntries);
	});

	it('keeps the own tile while nobody else has one, so that the view is never empty', () => {
		const shown = view({cameraTracks: [mine], cameraTracksAll: [mine, quiet]});
		expect(names(shown.cameraTracks)).toEqual(['mine']);
		expect(names(shown.stageEntries)).toEqual(['mine', 'friend']);
	});

	it('hides next to a screen share alone, without bringing back people who have no video', () => {
		const shown = view({cameraTracks: [mine], cameraTracksAll: [mine, quiet], screenShareTracks: [share]});
		expect(names(shown.cameraTracks)).toEqual([]);
		expect(names(shown.cameraTracksAll)).toEqual([]);
	});

	it("keeps the same account's camera on another device", () => {
		const shown = view({cameraTracks: [mine, myPhone], cameraTracksAll: [mine, myPhone]});
		expect(names(shown.cameraTracks)).toEqual(['my phone']);
	});

	it('changes nothing before the connection is known, or without seats', () => {
		expect(names(view({localConnectionId: null}).cameraTracks)).toEqual(['mine', 'friend']);
		expect(view({stageEntries: null}).stageEntries).toBeNull();
	});
});

describe('the grid of a live call with a hidden own camera (tyne-chat/tyne#1398)', () => {
	const seat = (userId: string, connectionId: string, isSelf: boolean) =>
		({
			key: isSelf ? 'self' : connectionId,
			userId,
			connectionId,
			isSelf,
			awaiting: false,
			leftAt: null,
			voiceState: {self_video: true},
		}) as unknown as VoiceStageEntry;
	const seats = [seat(ME, MY_CONNECTION, true), seat(FRIEND, 'connection-friend', false)];

	function gridUserIds(ownCameraHidden: boolean): Array<string | null> {
		const shown = selectForkOwnCameraView<Tile, VoiceStageEntry>({
			ownCameraHidden,
			localConnectionId: MY_CONNECTION,
			cameraTracks: [mine, friend],
			cameraTracksAll: [mine, friend],
			screenShareTracks: [],
			stageEntries: seats,
		});
		const trackEntries = shown.cameraTracks.map((trackRef) => ({
			kind: 'track',
			key: trackRef.name,
			trackRef: {...trackRef, source: 'camera'},
			userId: trackRef === mine ? ME : FRIEND,
		})) as unknown as Array<VoiceGridTrackEntry>;
		return buildVoiceStageGridEntries({
			mode: 'live',
			stageEntries: shown.stageEntries ?? [],
			trackEntries,
			hiddenStageKeys: new Set(),
			currentUserId: ME,
			localConnectionId: MY_CONNECTION,
			showNonVideoParticipants: true,
			speakerOrder: false,
		}).map((entry) => entry.userId);
	}

	it('has no cell for oneself, not even an avatar', () => {
		expect(gridUserIds(true)).toEqual([FRIEND]);
	});

	it('has both people while the own camera is shown', () => {
		expect([...gridUserIds(false)].sort()).toEqual([ME, FRIEND]);
	});
});
