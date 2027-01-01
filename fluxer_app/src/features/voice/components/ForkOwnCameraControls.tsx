// SPDX-License-Identifier: AGPL-3.0-or-later

// Fork: one's own picture in a call can be minimized from the picture itself. It shrinks into the corner, and the
// button it leaves there brings it back (tyne-chat/tyne#1398).

import {Avatar} from '@app/features/ui/components/Avatar';
import FocusRing from '@app/features/ui/focus_ring/FocusRing';
import {TooltipWithKeybind} from '@app/features/ui/keybind_hint/KeybindHint';
import {Tooltip} from '@app/features/ui/tooltip/Tooltip';
import Users from '@app/features/user/state/Users';
import styles from '@app/features/voice/components/ForkOwnCameraControls.module.css';
import {
	FORK_OWN_CAMERA_MINIMIZE_ATTRIBUTE,
	FORK_OWN_CAMERA_RESTORE_ATTRIBUTE,
	minimizeForkOwnCamera,
	restoreForkOwnCamera,
} from '@app/features/voice/components/ForkOwnCameraMotion';
import {
	canForkOwnCameraLeave,
	forkOwnCameraTrack,
	isForkOwnCameraOn,
} from '@app/features/voice/components/useForkOwnCameraView';
import voiceCallStyles from '@app/features/voice/components/VoiceCallView.module.css';
import {TrackVideo} from '@app/features/voice/components/voice_participant_tile/TrackVideo';
import VoiceSettings from '@app/features/voice/state/VoiceSettings';
import type {MessageDescriptor} from '@lingui/core';
import {msg} from '@lingui/core/macro';
import {useLingui} from '@lingui/react/macro';
import {ArrowsInSimpleIcon, ArrowsOutSimpleIcon} from '@phosphor-icons/react';
import {clsx} from 'clsx';
import {observer} from 'mobx-react-lite';
import type React from 'react';
import {useRef} from 'react';

const MINIMIZE_MY_OWN_CAMERA_DESCRIPTOR = msg({
	message: 'Minimize my own camera',
	comment: 'Tooltip / aria label on the button on your own picture in a call. It shrinks the picture into the corner.',
});
const SHOW_MY_OWN_CAMERA_DESCRIPTOR = msg({
	message: 'Show my own camera',
	comment: 'Tooltip / aria label on the corner button that brings your own minimized camera picture back.',
});
const OTHERS_STILL_SEE_YOU_DESCRIPTOR = msg({
	message: 'Others can still see you',
	comment: 'Second line of the tooltip on the buttons that minimize your own camera picture and bring it back.',
});

interface OwnCameraButtonProps {
	label: MessageDescriptor;
	className: string;
	marker: string;
	onPress: (move: {button: HTMLElement; byKeyboard: boolean}) => void;
	children: React.ReactNode;
}

function OwnCameraButton({label, className, marker, onPress, children}: OwnCameraButtonProps) {
	const {i18n} = useLingui();
	const text = i18n._(label);
	const hint = i18n._(OTHERS_STILL_SEE_YOU_DESCRIPTOR);
	return (
		<Tooltip
			text={() => (
				<TooltipWithKeybind label={text} hint={hint} data-flx="voice.fork-own-camera-controls.tooltip-with-keybind" />
			)}
			position="top"
			data-flx="voice.fork-own-camera-controls.tooltip"
		>
			<FocusRing offset={-2} data-flx="voice.fork-own-camera-controls.focus-ring">
				<button
					type="button"
					className={className}
					aria-label={text}
					aria-description={hint}
					{...{[marker]: ''}}
					onClick={(event) => {
						event.stopPropagation();
						onPress({button: event.currentTarget, byKeyboard: event.detail === 0});
					}}
					onKeyDown={(event) => event.stopPropagation()}
					onPointerDown={(event) => event.stopPropagation()}
					data-flx="voice.fork-own-camera-controls.button"
				>
					{children}
				</button>
			</FocusRing>
		</Tooltip>
	);
}

interface ForkOwnCameraMinimizeProps {
	/** Whether the tile around it is this device's own camera. */
	isOwnCamera: boolean;
}

/** On one's own picture, as a direct child of its tile. Not there while the picture is the only one. */
export const ForkOwnCameraMinimize = observer(function ForkOwnCameraMinimize({
	isOwnCamera,
}: ForkOwnCameraMinimizeProps) {
	if (!isOwnCamera || !VoiceSettings.showMyOwnCamera || !isForkOwnCameraOn() || !canForkOwnCameraLeave()) return null;
	return (
		<OwnCameraButton
			label={MINIMIZE_MY_OWN_CAMERA_DESCRIPTOR}
			className={clsx(voiceCallStyles.tileControlPill, styles.minimize)}
			marker={FORK_OWN_CAMERA_MINIMIZE_ATTRIBUTE}
			onPress={minimizeForkOwnCamera}
			data-flx="voice.fork-own-camera-controls.fork-own-camera-minimize.own-camera-button"
		>
			<ArrowsInSimpleIcon
				weight="bold"
				className={styles.minimizeIcon}
				data-flx="voice.fork-own-camera-controls.fork-own-camera-minimize.icon"
			/>
		</OwnCameraButton>
	);
});

/** One's own picture, tiny, in the corner of the call while it is minimized. It stays when the other controls fade. */
export const ForkOwnCameraRestore = observer(function ForkOwnCameraRestore() {
	const videoRef = useRef<HTMLVideoElement | null>(null);
	const user = Users.currentUser;
	if (!user || VoiceSettings.showMyOwnCamera || !isForkOwnCameraOn() || !canForkOwnCameraLeave()) return null;
	const track = forkOwnCameraTrack();
	return (
		<OwnCameraButton
			label={SHOW_MY_OWN_CAMERA_DESCRIPTOR}
			className={styles.restore}
			marker={FORK_OWN_CAMERA_RESTORE_ATTRIBUTE}
			onPress={restoreForkOwnCamera}
			data-flx="voice.fork-own-camera-controls.fork-own-camera-restore.own-camera-button"
		>
			{track ? (
				<TrackVideo
					ref={videoRef}
					track={track}
					className={clsx(styles.picture, VoiceSettings.mirrorCamera && styles.mirrored)}
					data-flx="voice.fork-own-camera-controls.fork-own-camera-restore.picture"
				/>
			) : (
				<Avatar user={user} size={28} data-flx="voice.fork-own-camera-controls.fork-own-camera-restore.avatar" />
			)}
			<span className={styles.expand} data-flx="voice.fork-own-camera-controls.fork-own-camera-restore.expand">
				<ArrowsOutSimpleIcon
					weight="bold"
					className={styles.expandIcon}
					data-flx="voice.fork-own-camera-controls.fork-own-camera-restore.expand-icon"
				/>
			</span>
		</OwnCameraButton>
	);
});
