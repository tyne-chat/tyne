// SPDX-License-Identifier: AGPL-3.0-or-later

// Fork: one's own picture shrinks into the corner button that brings it back, and grows out of it again
// (tyne-chat/tyne#1398). Seeing where it goes is how people know where to find it.

import Accessibility from '@app/features/accessibility/state/Accessibility';
import * as VoiceSettingsCommands from '@app/features/voice/commands/VoiceSettingsCommands';
import {isForkOwnCameraOn} from '@app/features/voice/components/useForkOwnCameraView';
import voiceCallStyles from '@app/features/voice/components/VoiceCallView.module.css';
import VoiceSettings from '@app/features/voice/state/VoiceSettings';

const FLIGHT_MS = 320;
const FLIGHT_EASING = 'cubic-bezier(0.2, 0, 0, 1)';

export const FORK_OWN_CAMERA_MINIMIZE_ATTRIBUTE = 'data-fork-own-camera-minimize';
export const FORK_OWN_CAMERA_RESTORE_ATTRIBUTE = 'data-fork-own-camera-restore';

const CELL_ATTRIBUTE = 'data-voice-stage-key';

type Picture = HTMLVideoElement | HTMLCanvasElement;

interface Place {
	readonly rect: DOMRect;
	readonly radius: string;
}

function placeOf(element: HTMLElement): Place {
	const view = element.ownerDocument.defaultView ?? window;
	return {rect: element.getBoundingClientRect(), radius: view.getComputedStyle(element).borderRadius};
}

function frameOf({rect, radius}: Place): Keyframe {
	return {
		left: `${rect.left}px`,
		top: `${rect.top}px`,
		width: `${rect.width}px`,
		height: `${rect.height}px`,
		borderRadius: radius,
	};
}

/** Paints what the tile shows now. A picture that has no frame yet leaves the canvas as it is. */
function paint(canvas: HTMLCanvasElement, picture: Picture | null): void {
	if (!picture) return;
	const isVideo = 'videoWidth' in picture;
	const width = isVideo ? picture.videoWidth : picture.width;
	const height = isVideo ? picture.videoHeight : picture.height;
	if (width === 0 || height === 0) return;
	if (canvas.width !== width) canvas.width = width;
	if (canvas.height !== height) canvas.height = height;
	canvas.getContext('2d')?.drawImage(picture, 0, 0, width, height);
}

function pictureIn(tile: HTMLElement): Picture | null {
	return tile.querySelector<Picture>('video, canvas');
}

/** The profile picture a tile shows while the camera is off, for a box that shrinks to the corner's size. */
function profilePictureOf(tile: HTMLElement): HTMLElement | null {
	const shown = tile.querySelector<HTMLElement>(`.${CSS.escape(voiceCallStyles.lkParticipantPlaceholder)}`);
	const copy = shown?.cloneNode(true) as HTMLElement | undefined;
	if (!copy) return null;
	copy.style.opacity = '1';
	// As in the tile, without its smallest size, which is more than the corner's.
	(copy.firstElementChild as HTMLElement | null)?.style.setProperty(
		'--tile-avatar-size',
		'min(clamp(5rem, 32cqmin, 12rem), 100cqmin - 0.75rem)',
	);
	return copy;
}

interface Flight {
	readonly canvas: HTMLCanvasElement;
	/** Shows the tile's profile picture instead of a picture from the camera. */
	showProfilePicture(tile: HTMLElement): void;
	fly(from: Place, to: Place, opacity: ReadonlyArray<Keyframe>): Promise<void>;
}

/** A copy of the picture above the call. The call's own boxes clip what leaves them, so the tile itself can't fly. */
function createFlight(doc: Document): Flight {
	const box = doc.createElement('div');
	box.setAttribute('aria-hidden', 'true');
	box.style.cssText =
		'position:fixed;container-type:size;overflow:hidden;pointer-events:none;z-index:10000;background:#1c1c1e;';
	const canvas = doc.createElement('canvas');
	canvas.style.cssText = 'display:block;width:100%;height:100%;object-fit:cover;';
	if (VoiceSettings.mirrorCamera) canvas.style.transform = 'scaleX(-1)';
	box.append(canvas);
	return {
		canvas,
		showProfilePicture(tile) {
			const picture = profilePictureOf(tile);
			if (picture) canvas.replaceWith(picture);
		},
		async fly(from, to, opacity) {
			(doc.fullscreenElement ?? doc.body).append(box);
			box.animate([...opacity], {duration: FLIGHT_MS, fill: 'forwards'});
			const flight = box.animate([frameOf(from), frameOf(to)], {
				duration: FLIGHT_MS,
				easing: FLIGHT_EASING,
				fill: 'forwards',
			});
			try {
				await flight.finished;
			} catch {
				// Cancelled, as when its window closes: nothing is left to show.
			} finally {
				box.remove();
			}
		},
	};
}

type TileRects = ReadonlyMap<HTMLElement, DOMRect>;

function tilesIn(doc: Document): Array<HTMLElement> {
	return [...doc.querySelectorAll<HTMLElement>(`.${CSS.escape(voiceCallStyles.lkParticipantTile)}`)];
}

function tileRects(doc: Document): TileRects {
	return new Map(tilesIn(doc).map((tile) => [tile, tile.getBoundingClientRect()]));
}

/**
 * Moves the others from where they were to where they are now, in step with one's own picture. Of the two call views
 * only the newer one slides its tiles by itself, without their change of size, so this takes its place there.
 */
function moveOthers(doc: Document, before: TileRects): void {
	for (const tile of tilesIn(doc)) {
		const from = before.get(tile);
		if (!from || from.width === 0) continue;
		for (const slide of tile.closest(`[${CELL_ATTRIBUTE}]`)?.getAnimations() ?? []) slide.cancel();
		const to = tile.getBoundingClientRect();
		if (to.width === 0 || to.height === 0) continue;
		const x = from.left - to.left;
		const y = from.top - to.top;
		if (Math.abs(x) < 1 && Math.abs(y) < 1 && Math.abs(from.width - to.width) < 1) continue;
		const start = `translate(${x}px, ${y}px) scale(${from.width / to.width}, ${from.height / to.height})`;
		tile.animate(
			[
				{transform: start, transformOrigin: '0 0'},
				{transform: 'none', transformOrigin: '0 0'},
			],
			{duration: FLIGHT_MS, easing: FLIGHT_EASING},
		);
	}
}

function canAnimate(element: HTMLElement): boolean {
	return !Accessibility.useReducedMotion && typeof element.animate === 'function';
}

interface ForkOwnCameraMove {
	/** The button that was pressed: on the tile, or in the corner. */
	readonly button: HTMLElement;
	/** Pressed with a key: the button goes with the press, so the one that undoes it takes the focus. */
	readonly byKeyboard: boolean;
}

function afterRender(button: HTMLElement, attribute: string, done: (next: HTMLElement | null) => void): void {
	const doc = button.ownerDocument;
	(doc.defaultView ?? window).requestAnimationFrame(() => done(doc.querySelector<HTMLElement>(`[${attribute}]`)));
}

export function minimizeForkOwnCamera({button, byKeyboard}: ForkOwnCameraMove): void {
	const doc = button.ownerDocument;
	const tile = button.parentElement;
	const animated = tile !== null && canAnimate(tile);
	const from = animated ? placeOf(tile) : null;
	const others = animated ? tileRects(doc) : null;
	const flight = animated ? createFlight(doc) : null;
	if (flight && tile) {
		if (isForkOwnCameraOn()) paint(flight.canvas, pictureIn(tile));
		else flight.showProfilePicture(tile);
	}
	VoiceSettingsCommands.update({showMyOwnCamera: false});
	afterRender(button, FORK_OWN_CAMERA_RESTORE_ATTRIBUTE, (corner) => {
		if (!corner) return;
		if (byKeyboard) corner.focus();
		if (!from || !flight || !others) return;
		moveOthers(doc, others);
		void flight.fly(from, placeOf(corner), [{opacity: 1}, {opacity: 1}]);
		// The live picture is there just before the copy lands on it, and then gives a small bounce.
		corner.animate(
			[
				{opacity: 0, transform: 'none', easing: 'step-end'},
				{opacity: 1, transform: 'none', offset: 0.6},
				{opacity: 1, transform: 'none', offset: 2 / 3},
				{opacity: 1, transform: 'scale(1.12)', offset: 0.82},
				{opacity: 1, transform: 'none'},
			],
			{duration: FLIGHT_MS * 1.5, easing: 'linear'},
		);
	});
}

export function restoreForkOwnCamera({button, byKeyboard}: ForkOwnCameraMove): void {
	const doc = button.ownerDocument;
	const animated = canAnimate(button);
	const from = animated ? placeOf(button) : null;
	const others = animated ? tileRects(doc) : null;
	const flight = animated ? createFlight(doc) : null;
	if (flight) paint(flight.canvas, pictureIn(button));
	VoiceSettingsCommands.update({showMyOwnCamera: true});
	afterRender(button, FORK_OWN_CAMERA_MINIMIZE_ATTRIBUTE, (minimize) => {
		if (!minimize) return;
		if (byKeyboard) minimize.focus();
		const tile = minimize.parentElement;
		if (!from || !flight || !others || !tile) return;
		if (!isForkOwnCameraOn()) flight.showProfilePicture(tile);
		moveOthers(doc, others);
		const view = doc.defaultView ?? window;
		let flying = true;
		const follow = () => {
			if (!flying) return;
			paint(flight.canvas, pictureIn(tile));
			view.requestAnimationFrame(follow);
		};
		follow();
		tile.animate([{opacity: 0}, {opacity: 0, offset: 0.8}, {opacity: 1}], {duration: FLIGHT_MS});
		void flight.fly(from, placeOf(tile), [{opacity: 1}, {opacity: 1, offset: 0.9}, {opacity: 0}]).then(() => {
			flying = false;
		});
	});
}
