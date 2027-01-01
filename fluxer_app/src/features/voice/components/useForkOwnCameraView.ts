// SPDX-License-Identifier: AGPL-3.0-or-later

// Fork: feeds ForkOwnCameraView from the call's state (tyne-chat/tyne#1398).

import {isTrackReference, type TrackReferenceOrPlaceholder} from '@app/features/voice/call/CallHooks';
import type {Track} from '@app/features/voice/call/CallModel';
import {type ForkOwnCameraView, selectForkOwnCameraView} from '@app/features/voice/components/ForkOwnCameraView';
import OwnCameraHandoff from '@app/features/voice/engine/OwnCameraHandoff';
import type {VoiceStageEntry} from '@app/features/voice/engine/VoiceStageModel';
import LocalVoiceState from '@app/features/voice/state/LocalVoiceState';
import VoiceSettings from '@app/features/voice/state/VoiceSettings';
import {parseVoiceParticipantIdentity} from '@app/features/voice/utils/VoiceParticipantIdentity';
import {observable, runInAction} from 'mobx';
import {useEffect, useId, useMemo} from 'react';

interface UseForkOwnCameraViewArgs {
	readonly cameraTracks: Array<TrackReferenceOrPlaceholder>;
	readonly cameraTracksAll: Array<TrackReferenceOrPlaceholder>;
	readonly screenShareTracks: ReadonlyArray<TrackReferenceOrPlaceholder>;
	readonly stageEntries: ReadonlyArray<VoiceStageEntry> | null;
	readonly localConnectionId: string | null;
	readonly isStage: boolean;
}

/** Whether one's own camera is on, or about to be. While it is off, one's own picture is the profile picture. */
export function isForkOwnCameraOn(): boolean {
	return LocalVoiceState.getSelfVideo() || OwnCameraHandoff.displayTrack !== null;
}

/** The call views on screen in which one's own tile can leave, a pop-out window's included, and the tile's picture. */
const viewsOwnTileCanLeave = observable.map<string, Track | null>({}, {deep: false});

export function canForkOwnCameraLeave(): boolean {
	return viewsOwnTileCanLeave.size > 0;
}

/** One's own picture, for the corner button. Null while the camera is off, and until it has started. */
export function forkOwnCameraTrack(): Track | null {
	for (const track of viewsOwnTileCanLeave.values()) if (track) return track;
	return OwnCameraHandoff.displayTrack;
}

/** Call it from an observer. A stage keeps every speaker's tile, one's own included. */
export function useForkOwnCameraView({
	cameraTracks,
	cameraTracksAll,
	screenShareTracks,
	stageEntries,
	localConnectionId,
	isStage,
}: UseForkOwnCameraViewArgs): ForkOwnCameraView<TrackReferenceOrPlaceholder, VoiceStageEntry> {
	const ownCameraHidden = !isStage && !VoiceSettings.showMyOwnCamera;
	const view = useMemo(
		() =>
			selectForkOwnCameraView({
				ownCameraHidden,
				localConnectionId,
				cameraTracks,
				cameraTracksAll,
				screenShareTracks,
				stageEntries,
			}),
		[ownCameraHidden, localConnectionId, cameraTracks, cameraTracksAll, screenShareTracks, stageEntries],
	);
	const viewId = useId();
	const ownTileCanLeave = !isStage && view.ownTileCanLeave;
	const ownTile = cameraTracks.find(
		(tile) => parseVoiceParticipantIdentity(tile.participant.identity).connectionId === localConnectionId,
	);
	const ownTrack = (isTrackReference(ownTile) && ownTile.publication.track) || null;
	useEffect(() => {
		if (!ownTileCanLeave) return;
		runInAction(() => viewsOwnTileCanLeave.set(viewId, ownTrack));
		return () => runInAction(() => void viewsOwnTileCanLeave.delete(viewId));
	}, [ownTileCanLeave, ownTrack, viewId]);
	return view;
}
