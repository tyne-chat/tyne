// SPDX-License-Identifier: AGPL-3.0-or-later
// @vitest-environment happy-dom

import {MessageStates} from '@fluxer/constants/src/ChannelConstants';
import {act, createElement, Fragment} from 'react';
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
vi.mock('@app/features/channel/state/QuickReactionStore', () => ({useQuickReactionEmojis: () => []}));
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

// Every message hovered since the channel was opened keeps its action bar mounted, and each of those bars
// hears Shift wherever it is pressed, a capital letter in the composer included (tyne-chat/tyne#1344).
describe('refreshing the bookmark state when Shift expands the action bar', () => {
	let container: HTMLDivElement;
	let root: Root;

	async function renderBars(activeId: string | null): Promise<void> {
		await act(async () => {
			root.render(
				createElement(
					Fragment,
					null,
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

	it('asks once, for the message under the pointer, however many were hovered before', async () => {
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
