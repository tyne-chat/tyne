// SPDX-License-Identifier: AGPL-3.0-or-later
// @vitest-environment happy-dom

// Fork: what clicks on the audio player's title row do to playback (tyne-chat/tyne#1371).

import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

await vi.hoisted(async () => {
	const {installVoiceMenuTestBootstrap} = await import(
		'@app/features/ui/action_menu/items/__fixtures__/VoiceMenuTestBootstrap'
	);
	installVoiceMenuTestBootstrap();
});

vi.mock('@lingui/core/macro', () => {
	const descriptor = (value: unknown): unknown => (typeof value === 'string' ? {message: value} : value);
	return {msg: descriptor, t: descriptor, plural: () => '', select: () => '', selectOrdinal: () => ''};
});
vi.mock('@lingui/react/macro', () => ({
	Trans: ({children}: {children?: unknown}) => children ?? null,
	useLingui: () => ({i18n: {_: (descriptor: {message?: string}) => descriptor.message ?? '', locale: 'en'}}),
}));

// Named as the build names them, with a dot: a selector has to escape it.
vi.mock('@app/features/channel/components/embeds/media/fork_audio/ForkAudioPlayer.module.css', () => ({
	default: {name: 'ForkAudioPlayer.module__name___a1B2c3', titleRow: 'ForkAudioPlayer.module__titleRow___a1B2c3'},
}));

const playback = vi.hoisted(() => ({play: vi.fn(), toggle: vi.fn()}));
vi.mock('@app/features/voice/components/media_player/hooks/useMediaPlayer', () => ({
	useMediaPlayer: () => ({
		mediaRef: {current: null},
		state: {isPlaying: false, isBuffering: false, playbackRate: 1},
		play: playback.play,
		toggle: playback.toggle,
		setPlaybackRate: () => {},
	}),
}));
vi.mock('@app/features/voice/components/media_player/components/MediaPlaybackRate', () => ({
	MediaPlaybackRate: () => null,
}));
vi.mock('@app/features/voice/components/media_player/components/MediaVolumeControl', () => ({
	MediaVolumeControl: () => null,
}));

import {ForkAudioPlayer} from '@app/features/channel/components/embeds/media/fork_audio/ForkAudioPlayer';
import {act} from 'react';
import {createRoot, type Root} from 'react-dom/client';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

describe('clicks on the title row of ForkAudioPlayer', () => {
	let container: HTMLDivElement;
	let root: Root;
	let selected: Node | null;

	const name = () => container.querySelector('[data-flx="channel.embeds.media.fork-audio.fork-audio-name.span--2"]')!;
	const row = () => name().parentElement!.parentElement!;
	/** Starts and stops of the sound: the first start goes through `play`, the later ones through `toggle`. */
	const presses = () => playback.play.mock.calls.length + playback.toggle.mock.calls.length;
	const advance = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));
	/** The first start waits for a render and then a timer of no length, so time has to pass once more after it. */
	const wait = async (ms: number) => {
		await advance(ms - 1);
		await advance(1);
	};
	const click = (target: Element, detail = 1, pointerType = 'mouse') =>
		act(async () => {
			target.dispatchEvent(new PointerEvent('pointerdown', {bubbles: true, pointerType}));
			target.dispatchEvent(new MouseEvent('click', {bubbles: true, cancelable: true, button: 0, detail}));
		});

	beforeEach(async () => {
		vi.useFakeTimers();
		vi.clearAllMocks();
		selected = null;
		vi.spyOn(window, 'getSelection').mockImplementation(
			() => ({isCollapsed: selected === null, anchorNode: selected}) as unknown as Selection,
		);
		container = document.createElement('div');
		document.body.appendChild(container);
		root = createRoot(container);
		await act(async () =>
			root.render(
				<ForkAudioPlayer
					attachmentUrl="https://media.example/quiet%20orchard.wav"
					src="https://media.example/quiet%20orchard.wav"
					title="quiet orchard.wav"
					data-flx="channel.embeds.media.fork-audio.fork-audio-player-test.fork-audio-player"
				/>,
			),
		);
	});

	afterEach(() => {
		act(() => root.unmount());
		container.remove();
		vi.restoreAllMocks();
		vi.useRealTimers();
	});

	it('plays after one click on the name, once it is clear that no second one follows', async () => {
		await click(name());
		await wait(200);
		expect(presses()).toBe(0);
		await wait(100);
		expect(presses()).toBe(1);
	});

	it('leaves the sound alone when a double click selects a word of the name', async () => {
		await click(name());
		await wait(120);
		selected = name().firstChild;
		await click(name(), 2);
		await wait(1000);
		expect(presses()).toBe(0);
	});

	it('leaves the sound alone when a double click on the name selects nothing', async () => {
		await click(name());
		await wait(120);
		await click(name(), 2);
		await wait(1000);
		expect(presses()).toBe(0);
	});

	it('plays once when a click beside the name follows one on it', async () => {
		await click(name());
		await wait(120);
		await click(row(), 2);
		await wait(1000);
		expect(presses()).toBe(1);
	});

	it('plays at once on a tap and on a click beside the name', async () => {
		await click(name(), 1, 'touch');
		await wait(2);
		expect(presses()).toBe(1);
		await click(row());
		expect(presses()).toBe(2);
	});
});
