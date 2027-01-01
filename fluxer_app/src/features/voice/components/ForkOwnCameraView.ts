// SPDX-License-Identifier: AGPL-3.0-or-later

// Fork: with "Show my own camera" off, one's own tile leaves the call view and the others get its space
// (tyne-chat/tyne#1398). Upstream keeps a "Camera hidden" tile of full size there.

import {parseVoiceParticipantIdentity} from '@app/features/voice/utils/VoiceParticipantIdentity';

interface CameraTileRef {
	readonly participant: {readonly identity: string};
}

interface SeatRef {
	readonly isSelf: boolean;
}

export interface ForkOwnCameraViewInput<Tile extends CameraTileRef, Seat extends SeatRef> {
	readonly ownCameraHidden: boolean;
	readonly localConnectionId: string | null;
	readonly cameraTracks: Array<Tile>;
	readonly cameraTracksAll: Array<Tile>;
	readonly screenShareTracks: ReadonlyArray<Tile>;
	readonly stageEntries: ReadonlyArray<Seat> | null;
}

export interface ForkOwnCameraView<Tile extends CameraTileRef, Seat extends SeatRef> {
	readonly cameraTracks: Array<Tile>;
	readonly cameraTracksAll: Array<Tile>;
	readonly stageEntries: ReadonlyArray<Seat> | null;
	/** One's own tile is there and somebody else has one too, so it can leave the view without emptying it. */
	readonly ownTileCanLeave: boolean;
}

/**
 * The tiles and seats a call view draws. Only this connection's camera goes: the same account on a second
 * device is another picture. While nobody else has a tile, one's own stays, as it covers nobody and the
 * view would be empty without it.
 */
export function selectForkOwnCameraView<Tile extends CameraTileRef, Seat extends SeatRef>(
	input: ForkOwnCameraViewInput<Tile, Seat>,
): ForkOwnCameraView<Tile, Seat> {
	const {cameraTracks, cameraTracksAll, stageEntries, localConnectionId} = input;
	const isOthers = (tile: Tile) =>
		parseVoiceParticipantIdentity(tile.participant.identity).connectionId !== localConnectionId;
	const othersCameraTracks = localConnectionId ? cameraTracks.filter(isOthers) : cameraTracks;
	const ownTileCanLeave =
		othersCameraTracks.length < cameraTracks.length &&
		(othersCameraTracks.length > 0 || input.screenShareTracks.length > 0);
	if (!input.ownCameraHidden || !ownTileCanLeave) return {cameraTracks, cameraTracksAll, stageEntries, ownTileCanLeave};
	return {
		cameraTracks: othersCameraTracks,
		// With no camera tile left, the focus view falls back to this list, which would bring back the people
		// without video that "Show non-video participants" hides.
		cameraTracksAll: othersCameraTracks.length > 0 ? cameraTracksAll.filter(isOthers) : othersCameraTracks,
		stageEntries: stageEntries?.filter((entry) => !entry.isSelf) ?? null,
		ownTileCanLeave,
	};
}
