// SPDX-License-Identifier: AGPL-3.0-or-later
// @vitest-environment happy-dom

import {MessageStates} from '@fluxer/constants/src/ChannelConstants';
import {act, createElement, Fragment, useLayoutEffect} from 'react';
import {createRoot, type Root} from 'react-dom/client';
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

const mocks = vi.hoisted(() => ({
	get: vi.fn(),
	drawn: vi.fn(),
	permissions: {
		channel: {id: 'ch-1', guildId: 'g-1', isThread: () => false},
		canSendMessages: true,
		canAddReactions: false,
		canEditMessage: false,
		editBlock: null,
		canDeleteMessage: false,
		canPinMessage: false,
		canForwardMessage: false,
		canCrosspostMessage: false,
		shouldRenderSuppressEmbeds: false,
	},
}));

vi.mock('@app/features/platform/transport/RestTransport', () => ({http: {get: mocks.get}}));
vi.mock('@app/features/channel/components/MessageActionUtils', () => ({
	createMessageActionHandlers: () => ({handleSaveMessage: () => vi.fn()}),
	getEffectiveContent: () => '',
	getMessageEditBlockText: () => '',
	isClientSystemMessage: () => false,
	useMessagePermissions: () => mocks.permissions,
}));
// Every bar asks for its quick reactions each time it is drawn, which counts the draws.
vi.mock('@app/features/channel/state/QuickReactionStore', () => ({
	useQuickReactionEmojis: () => {
		mocks.drawn();
		return [];
	},
}));
vi.mock('@app/features/ui/tooltip/Tooltip', () => ({Tooltip: ({children}: {children: unknown}) => children}));

const {default: SavedMessageState} = await import('@app/features/messaging/state/SavedMessageState');
const {MessageActionBar} = await import('./MessageActionBar');

(globalThis as {IS_REACT_ACT_ENVIRONMENT?: boolean}).IS_REACT_ACT_ENVIRONMENT = true;

type BarMessage = Parameters<typeof MessageActionBar>[0]['message'];

const MESSAGES = Array.from(
	{length: 60},
	(_, index) =>
		({
			id: `msg-${index}`,
			channelId: 'ch-1',
			state: MessageStates.SENT,
			pinned: false,
			isCrossposted: false,
			isUserMessage: () => true,
		}) as unknown as BarMessage,
);

// Every message hovered since the channel was opened keeps its action bar mounted, hidden. Only the bar on
// show may hear Shift: when all of them did, a capital letter in the composer redrew every one
// (tyne-chat/tyne#1353) and had each ask for its message's bookmark state (tyne-chat/tyne#1344).
describe('Shift and the action bars of messages hovered before', () => {
	let container: HTMLDivElement;
	let root: Root;

	// Whether each commit that changed the bar on show had it expanded, as the browser would paint it.
	let expandedWhenShown: Array<boolean>;

	function ShownBarProbe({activeId}: {activeId: string | null}): null {
		useLayoutEffect(() => {
			const bar = container.querySelectorAll('[data-message-actions]')[MESSAGES.findIndex(({id}) => id === activeId)];
			if (bar) expandedWhenShown.push(bar.querySelector('[aria-label="Copy message ID"]') !== null);
		}, [activeId]);
		return null;
	}

	async function renderBars(activeId: string | null): Promise<void> {
		await act(async () => {
			root.render(
				createElement(
					Fragment,
					null,
					createElement(ShownBarProbe, {activeId}),
					MESSAGES.map((message) =>
						createElement(MessageActionBar, {
							key: message.id,
							message,
							handleDelete: vi.fn(),
							isActive: message.id === activeId,
						}),
					),
				),
			);
		});
	}

	async function dispatchShift(type: 'keydown' | 'keyup'): Promise<void> {
		await act(async () => {
			window.dispatchEvent(new KeyboardEvent(type, {key: 'Shift'}));
		});
	}

	function requestedUrls(): Array<string> {
		return mocks.get.mock.calls.map(([url]) => String(url));
	}

	beforeEach(() => {
		SavedMessageState.handleGatewayReady();
		expandedWhenShown = [];
		mocks.drawn.mockClear();
		mocks.get.mockReset();
		mocks.get.mockImplementation(async (url: string) => ({
			body: {id: url.split('/').at(-1), channel_id: 'ch-1', saved: false},
		}));
		container = document.createElement('div');
		document.body.appendChild(container);
		root = createRoot(container);
	});

	afterEach(async () => {
		await dispatchShift('keyup');
		act(() => root.unmount());
		container.remove();
	});

	it('redraws the bar on show and no other', async () => {
		await renderBars('msg-7');
		// The first press also brings the bookmark state, which draws the bar once more.
		await dispatchShift('keydown');
		await dispatchShift('keyup');
		mocks.drawn.mockClear();
		await dispatchShift('keydown');
		expect(mocks.drawn).toHaveBeenCalledTimes(1);
		await dispatchShift('keyup');
		expect(mocks.drawn).toHaveBeenCalledTimes(2);
	});

	it('redraws nothing when no bar is on show', async () => {
		await renderBars(null);
		mocks.drawn.mockClear();
		await dispatchShift('keydown');
		await dispatchShift('keyup');
		expect(mocks.drawn).not.toHaveBeenCalled();
	});

	it('shows the next bar expanded from its first frame when the pointer moves with Shift held', async () => {
		await renderBars('msg-7');
		expect(expandedWhenShown).toEqual([false]);
		await dispatchShift('keydown');
		await renderBars('msg-8');
		await renderBars('msg-9');
		expect(expandedWhenShown).toEqual([false, true, true]);
	});

	it('asks for the bookmark state once, for the message under the pointer, however many were hovered before', async () => {
		await renderBars('msg-7');
		await dispatchShift('keydown');
		expect(requestedUrls()).toEqual([expect.stringContaining('msg-7')]);
	});

	it('asks nothing when no message is under the pointer', async () => {
		await renderBars(null);
		await dispatchShift('keydown');
		expect(requestedUrls()).toEqual([]);
	});

	it('asks for the next message when the pointer moves there with Shift held', async () => {
		await renderBars('msg-7');
		await dispatchShift('keydown');
		await renderBars('msg-8');
		expect(requestedUrls()).toEqual([expect.stringContaining('msg-7'), expect.stringContaining('msg-8')]);
	});

	it('does not ask again for a fresh state', async () => {
		await renderBars('msg-7');
		await dispatchShift('keydown');
		await dispatchShift('keyup');
		await dispatchShift('keydown');
		expect(requestedUrls()).toHaveLength(1);
	});

	it('does not retry a failed request until Shift is pressed again', async () => {
		mocks.get.mockRejectedValue(new Error('429'));
		await renderBars('msg-7');
		await dispatchShift('keydown');
		await renderBars('msg-7');
		expect(requestedUrls()).toHaveLength(1);
		await dispatchShift('keyup');
		await dispatchShift('keydown');
		expect(requestedUrls()).toHaveLength(2);
	});
});
