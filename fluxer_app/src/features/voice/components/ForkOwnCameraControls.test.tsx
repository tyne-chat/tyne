// SPDX-License-Identifier: AGPL-3.0-or-later
// @vitest-environment happy-dom

// Fork: one's own picture in a call is minimized from the picture itself and brought back from the corner
// (tyne-chat/tyne#1398).

import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

vi.mock('@lingui/core/macro', () => ({msg: (value: unknown) => value}));
vi.mock('@lingui/react/macro', () => ({
	useLingui: () => ({i18n: {_: (descriptor: {message?: string}) => descriptor.message ?? '', locale: 'en'}}),
}));
vi.mock('@app/features/ui/tooltip/Tooltip', () => ({Tooltip: ({children}: {children: unknown}) => children}));
vi.mock('@app/features/ui/focus_ring/FocusRing', () => ({default: ({children}: {children: unknown}) => children}));
vi.mock('@app/features/ui/keybind_hint/KeybindHint', () => ({TooltipWithKeybind: () => null}));
vi.mock('@app/features/ui/components/Avatar', () => ({
	Avatar: () => <i data-test-avatar data-flx="voice.fork-own-camera-controls-test.avatar.i" />,
}));
vi.mock('@app/features/user/state/Users', () => ({default: {currentUser: {id: '1'}}}));
vi.mock('@app/features/accessibility/state/Accessibility', () => ({default: {useReducedMotion: true}}));
vi.mock('@app/features/voice/state/VoiceSettings', async () => {
	const {observable} = await import('mobx');
	return {default: observable({showMyOwnCamera: true, mirrorCamera: true})};
});
vi.mock('@app/features/voice/commands/VoiceSettingsCommands', async () => {
	const {runInAction} = await import('mobx');
	const {default: settings} = await import('@app/features/voice/state/VoiceSettings');
	return {update: (patch: object) => runInAction(() => Object.assign(settings, patch))};
});
vi.mock('@app/features/voice/state/LocalVoiceState', async () => {
	const {observable} = await import('mobx');
	const state = observable({selfVideo: true});
	return {default: {state, getSelfVideo: () => state.selfVideo}};
});
vi.mock('@app/features/voice/engine/OwnCameraHandoff', () => ({default: {displayTrack: null}}));
vi.mock('@app/features/voice/engine/MediaEngineFacade', () => ({default: {guildId: null}}));

import Accessibility from '@app/features/accessibility/state/Accessibility';
import type {TrackReferenceOrPlaceholder} from '@app/features/voice/call/CallHooks';
import {ForkOwnCameraMinimize, ForkOwnCameraRestore} from '@app/features/voice/components/ForkOwnCameraControls';
import {useForkOwnCameraView} from '@app/features/voice/components/useForkOwnCameraView';
import voiceCallStyles from '@app/features/voice/components/VoiceCallView.module.css';
import LocalVoiceState from '@app/features/voice/state/LocalVoiceState';
import VoiceSettings from '@app/features/voice/state/VoiceSettings';
import {buildVoiceParticipantIdentity} from '@app/features/voice/utils/VoiceParticipantIdentity';
import {observable, observableRef, runInAction} from 'mobx';
import {observer} from 'mobx-react-lite';
import {act} from 'react';
import {createRoot, type Root} from 'react-dom/client';

(globalThis as {IS_REACT_ACT_ENVIRONMENT?: boolean}).IS_REACT_ACT_ENVIRONMENT = true;

const MY_CONNECTION = 'connection-me';
const camera = (LocalVoiceState as unknown as {state: {selfVideo: boolean}}).state;
const settings = VoiceSettings as unknown as {showMyOwnCamera: boolean; mirrorCamera: boolean};
const motion = Accessibility as unknown as {useReducedMotion: boolean};

/** A camera track as far as the corner button uses it. */
function cameraTrack() {
	const shownIn = new Set<HTMLMediaElement>();
	return {
		shownIn,
		attach: (video: HTMLMediaElement) => shownIn.add(video),
		detach: (video: HTMLMediaElement) => shownIn.delete(video),
	};
}

function tile(userId: string, connectionId: string, track?: object) {
	const participant = {identity: buildVoiceParticipantIdentity(userId, connectionId)};
	return {
		participant,
		source: 'camera',
		...(track && {publication: {track}}),
	} as unknown as TrackReferenceOrPlaceholder;
}

const myTrack = cameraTrack();
const mine = tile('1500000000000000001', MY_CONNECTION, myTrack);
const friend = tile('1500000000000000002', 'connection-friend', cameraTrack());
const call = observable({tiles: [mine, friend], isStage: false}, {tiles: observableRef});

/** The parts of a call view that matter here: a tile for each picture shown, and the corner. */
const CallView = observer(function CallView() {
	const view = useForkOwnCameraView({
		cameraTracks: call.tiles,
		cameraTracksAll: call.tiles,
		screenShareTracks: [],
		stageEntries: null,
		localConnectionId: MY_CONNECTION,
		isStage: call.isStage,
	});
	return (
		<>
			{view.cameraTracks.map((shown) => (
				<div
					key={shown.participant.identity}
					className={voiceCallStyles.lkParticipantTile}
					data-test-tile={shown === mine ? 'mine' : 'friend'}
					data-flx="voice.fork-own-camera-controls-test.call-view.tile"
				>
					<div
						className={voiceCallStyles.lkParticipantPlaceholder}
						data-flx="voice.fork-own-camera-controls-test.call-view.placeholder"
					>
						<i data-test-profile-picture data-flx="voice.fork-own-camera-controls-test.call-view.profile-picture" />
					</div>
					<ForkOwnCameraMinimize
						isOwnCamera={shown === mine}
						data-flx="voice.fork-own-camera-controls-test.call-view.fork-own-camera-minimize"
					/>
				</div>
			))}
			<ForkOwnCameraRestore data-flx="voice.fork-own-camera-controls-test.call-view.fork-own-camera-restore" />
		</>
	);
});

describe('minimizing one’s own picture in a call (tyne-chat/tyne#1398)', () => {
	let container: HTMLDivElement;
	let root: Root;

	const minimize = () => container.querySelector<HTMLButtonElement>('[data-fork-own-camera-minimize]');
	const corner = () => container.querySelector<HTMLButtonElement>('[data-fork-own-camera-restore]');
	const tiles = () => [...container.querySelectorAll<HTMLElement>('[data-test-tile]')].map((e) => e.dataset.testTile);
	const change = (action: () => void) => act(async () => runInAction(action));
	const nextFrame = () => new Promise((resolve) => requestAnimationFrame(resolve));
	/** `detail` is the number of clicks for a mouse or a finger, and 0 when a key pressed the button. */
	const press = (button: HTMLElement | null, detail: number) =>
		act(async () => {
			button?.dispatchEvent(new MouseEvent('click', {bubbles: true, detail}));
			await nextFrame();
		});

	beforeEach(async () => {
		runInAction(() => {
			settings.showMyOwnCamera = true;
			settings.mirrorCamera = true;
			camera.selfVideo = true;
			call.tiles = [mine, friend];
			call.isStage = false;
		});
		motion.useReducedMotion = true;
		myTrack.shownIn.clear();
		container = document.createElement('div');
		document.body.append(container);
		root = createRoot(container);
		await act(async () => root.render(<CallView data-flx="voice.fork-own-camera-controls-test.call-view" />));
	});

	afterEach(async () => {
		await act(async () => root.unmount());
		container.remove();
		vi.restoreAllMocks();
	});

	it('goes into the corner and comes back out of it', async () => {
		expect(tiles()).toEqual(['mine', 'friend']);
		expect(minimize()?.closest<HTMLElement>('[data-test-tile]')?.dataset.testTile).toBe('mine');
		expect(minimize()?.getAttribute('aria-label')).toBe('Minimize my own picture');
		expect(corner()).toBeNull();

		await press(minimize(), 1);
		expect(tiles()).toEqual(['friend']);
		expect(minimize()).toBeNull();
		expect(corner()?.getAttribute('aria-label')).toBe('Show my own picture');

		await press(corner(), 1);
		expect(tiles()).toEqual(['mine', 'friend']);
		expect(minimize()).not.toBeNull();
		expect(corner()).toBeNull();
	});

	it('says both times that the others still see you, while the camera is on', async () => {
		expect(minimize()?.getAttribute('aria-description')).toBe('Others can still see you');
		await press(minimize(), 1);
		expect(corner()?.getAttribute('aria-description')).toBe('Others can still see you');
		await change(() => {
			camera.selfVideo = false;
		});
		expect(corner()?.hasAttribute('aria-description')).toBe(false);
	});

	it('shows the live picture in the corner, mirrored as in the call, and lets go of it again', async () => {
		await press(minimize(), 1);
		const picture = corner()?.querySelector('video');
		expect(picture).toBeTruthy();
		expect([...myTrack.shownIn]).toEqual([picture]);
		const mirrored = picture?.className;
		await change(() => {
			settings.mirrorCamera = false;
		});
		expect(corner()?.querySelector('video')?.className).not.toBe(mirrored);

		await press(corner(), 1);
		expect(myTrack.shownIn.size).toBe(0);
	});

	it('shows the avatar in the corner until the camera has a picture', async () => {
		await change(() => {
			settings.showMyOwnCamera = false;
			call.tiles = [tile('1500000000000000001', MY_CONNECTION), friend];
		});
		expect(corner()?.querySelector('[data-test-avatar]')).toBeTruthy();
		expect(corner()?.querySelector('video')).toBeNull();

		await change(() => {
			call.tiles = [mine, friend];
		});
		expect(corner()?.querySelector('[data-test-avatar]')).toBeNull();
		expect(corner()?.querySelector('video')).toBeTruthy();
	});

	it('keeps a picture that is alone in the call, and brings back a minimized one when the others leave', async () => {
		await press(minimize(), 1);
		await change(() => {
			call.tiles = [mine];
		});
		expect(tiles()).toEqual(['mine']);
		expect(minimize()).toBeNull();
		expect(corner()).toBeNull();
	});

	it('is the same with the camera off, with the avatar in the corner', async () => {
		await change(() => {
			camera.selfVideo = false;
		});
		await press(minimize(), 1);
		expect(tiles()).toEqual(['friend']);
		// The track can outlive the camera, without a picture.
		expect(corner()?.querySelector('[data-test-avatar]')).toBeTruthy();
		expect(corner()?.querySelector('video')).toBeNull();

		await change(() => {
			camera.selfVideo = true;
		});
		expect(corner()?.querySelector('video')).toBeTruthy();

		await press(corner(), 1);
		expect(tiles()).toEqual(['mine', 'friend']);
		expect(corner()).toBeNull();
	});

	it('is not there on a stage', async () => {
		await change(() => {
			call.isStage = true;
		});
		expect(minimize()).toBeNull();
		await change(() => {
			settings.showMyOwnCamera = false;
		});
		expect(tiles()).toEqual(['mine', 'friend']);
		expect(corner()).toBeNull();
	});

	it('moves the focus to the button that undoes it after a key press, and leaves it alone after a click', async () => {
		minimize()?.focus();
		await press(minimize(), 0);
		expect(document.activeElement).toBe(corner());
		await press(corner(), 0);
		expect(document.activeElement).toBe(minimize());

		minimize()?.blur();
		await press(minimize(), 1);
		expect(document.activeElement).not.toBe(corner());
	});

	describe('the movement', () => {
		interface Movement {
			readonly element: HTMLElement;
			readonly frames: Array<Keyframe>;
		}
		let movements: Array<Movement>;
		let land: () => void;
		const flying = () => [...document.body.children].filter((e) => (e as HTMLElement).style.position === 'fixed');

		beforeEach(() => {
			motion.useReducedMotion = false;
			movements = [];
			const landed = new Promise<void>((resolve) => {
				land = resolve;
			});
			Object.defineProperty(HTMLElement.prototype, 'animate', {
				configurable: true,
				value(this: HTMLElement, frames: Array<Keyframe>) {
					movements.push({element: this, frames});
					return {finished: landed, cancel: () => undefined};
				},
			});
			Object.defineProperty(HTMLElement.prototype, 'getAnimations', {configurable: true, value: () => []});
			// The friend's tile is half as wide while it shares the call with mine.
			vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
				if (this.matches('[data-fork-own-camera-restore]')) return new DOMRect(900, 700, 40, 40);
				if (this.dataset.testTile === 'mine') return new DOMRect(0, 0, 400, 225);
				if (this.dataset.testTile === 'friend')
					return tiles().length === 2 ? new DOMRect(400, 0, 400, 225) : new DOMRect(0, 0, 800, 450);
				return new DOMRect(0, 0, 0, 0);
			});
		});

		afterEach(() => {
			Reflect.deleteProperty(HTMLElement.prototype, 'animate');
			Reflect.deleteProperty(HTMLElement.prototype, 'getAnimations');
		});

		it('takes a copy from the tile to the corner while the other tile grows, and leaves nothing behind', async () => {
			await press(minimize(), 1);
			const [copy] = flying();
			const flight = movements.find(({element, frames}) => element === copy && 'left' in frames[0]);
			expect(flight?.frames[0]).toMatchObject({left: '0px', top: '0px', width: '400px', height: '225px'});
			expect(flight?.frames[1]).toMatchObject({left: '900px', top: '700px', width: '40px', height: '40px'});
			const other = movements.find(({element}) => element.dataset.testTile === 'friend');
			expect(other?.frames[0].transform).toBe('translate(400px, 0px) scale(0.5, 0.5)');
			expect(other?.frames[1].transform).toBe('none');

			land();
			await vi.waitFor(() => expect(flying()).toHaveLength(0));
		});

		it('takes it back from the corner to the tile', async () => {
			await change(() => {
				settings.showMyOwnCamera = false;
			});
			await press(corner(), 1);
			const [copy] = flying();
			const flight = movements.find(({element, frames}) => element === copy && 'left' in frames[0]);
			expect(flight?.frames[0]).toMatchObject({left: '900px', top: '700px', width: '40px', height: '40px'});
			expect(flight?.frames[1]).toMatchObject({left: '0px', top: '0px', width: '400px', height: '225px'});

			land();
			await vi.waitFor(() => expect(flying()).toHaveLength(0));
		});

		it('takes the profile picture there and back while the camera is off', async () => {
			await change(() => {
				camera.selfVideo = false;
			});
			for (const button of [minimize, corner]) {
				await press(button(), 1);
				const copy = flying().at(-1);
				expect(copy?.querySelector('[data-test-profile-picture]')).toBeTruthy();
				expect(copy?.querySelector('canvas')).toBeNull();
			}
			land();
			await vi.waitFor(() => expect(flying()).toHaveLength(0));
		});

		it('is left out with reduced motion', async () => {
			motion.useReducedMotion = true;
			await press(minimize(), 1);
			expect(corner()).not.toBeNull();
			await press(corner(), 1);
			expect(minimize()).not.toBeNull();
			expect(movements).toEqual([]);
			expect(flying()).toHaveLength(0);
		});
	});
});
