// SPDX-License-Identifier: AGPL-3.0-or-later
// @vitest-environment happy-dom

import MemberList from '@app/features/member/state/MemberList';
import {installVoiceMenuTestBootstrap} from '@app/features/ui/action_menu/items/__fixtures__/VoiceMenuTestBootstrap';
import LayoutState from '@app/features/ui/state/LayoutState';
import MobileLayout from '@app/features/ui/state/MobileLayout';
import {runInAction} from 'mobx';
import {act, type ReactNode} from 'react';
import {createRoot, type Root} from 'react-dom/client';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

vi.mock('@lingui/core/macro', () => {
	const descriptor = (value: unknown): unknown => (typeof value === 'string' ? {message: value} : value);
	return {msg: descriptor, t: descriptor, plural: () => '', select: () => '', selectOrdinal: () => ''};
});
vi.mock('@lingui/react/macro', () => ({
	Trans: ({children}: {children?: unknown}) => children ?? null,
	useLingui: () => ({i18n: {_: (descriptor: {message?: string}) => descriptor.message ?? '', locale: 'en'}}),
}));

installVoiceMenuTestBootstrap();

vi.mock('@app/features/ui/state/LayerManager', () => ({
	LayerType: {CONTEXT_MENU: 'contextmenu', MODAL: 'modal', POPOUT: 'popout'},
	default: {hasType: () => false},
}));

vi.mock('@app/features/ui/state/ContextMenu', () => ({
	default: {contextMenu: null},
}));

// @ts-expect-error React act environment flag
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const {RightPeekStrip, withRightPeekStrip} = await import('./RightPeekStrip');
const {EdgeProximitySensor} = await import('./EdgeProximitySensor');
const {ChannelChatLayout} = await import('@app/features/channel/components/ChannelChatLayout');
const {ChannelViewScaffold} = await import('@app/features/channel/components/channel_view/ChannelViewScaffold');

const STRIP = '[data-flx="ui.right-peek-strip.strip"]';

describe('RightPeekStrip', () => {
	let container: HTMLDivElement;
	let root: Root;

	beforeEach(() => {
		vi.useFakeTimers();
		document.documentElement.classList.add('window-focused');
		container = document.createElement('div');
		document.body.appendChild(container);
		root = createRoot(container);

		runInAction(() => {
			MobileLayout.enabled = false;
			LayoutState.setEdgeHoverPeekEnabled(true);
			LayoutState.setLeftSidebarVisible(true);
			LayoutState.setRightHoverPeeking(false);
			LayoutState.setCanRightPeek(true);
			MemberList.isMembersOpen = false;
		});
	});

	afterEach(() => {
		act(() => {
			root.unmount();
		});
		container.remove();
		document.body.replaceChildren();
		document.documentElement.classList.remove('window-focused');
		vi.clearAllTimers();
		vi.useRealTimers();
	});

	async function renderStrip(show: boolean) {
		await act(async () => {
			root.render(withRightPeekStrip(<RightPeekStrip data-flx="ui.right-peek-strip-test.right-peek-strip" />, show));
		});
		return container.querySelector<HTMLDivElement>(STRIP);
	}

	function hover(strip: HTMLElement) {
		act(() => {
			strip.dispatchEvent(new MouseEvent('mouseover', {bubbles: true, relatedTarget: null}));
		});
	}

	it('renders nothing outside a chat area that asked for it', async () => {
		await act(async () => {
			root.render(<RightPeekStrip data-flx="ui.right-peek-strip-test.right-peek-strip--bare" />);
		});
		expect(container.querySelector(STRIP)).toBeNull();

		expect(await renderStrip(false)).toBeNull();
	});

	it('peeks the member list after the intent delay, and the sensor retracts it when the pointer leaves', async () => {
		const drawer = document.createElement('div');
		drawer.setAttribute('data-peek-drawer', 'right');
		drawer.getBoundingClientRect = () => new DOMRect(800, 0, 224, 1000);
		document.body.appendChild(drawer);

		await act(async () => {
			root.render(
				<>
					<EdgeProximitySensor data-flx="ui.right-peek-strip-test.edge-proximity-sensor" />
					{withRightPeekStrip(
						<RightPeekStrip data-flx="ui.right-peek-strip-test.right-peek-strip--with-sensor" />,
						true,
					)}
				</>,
			);
		});
		const strip = container.querySelector<HTMLDivElement>(STRIP);
		expect(strip).not.toBeNull();

		hover(strip!);
		expect(LayoutState.isRightHoverPeeking).toBe(false);
		act(() => {
			vi.advanceTimersByTime(65);
		});
		expect(LayoutState.isRightHoverPeeking).toBe(true);

		// Far to the left of the drawer.
		act(() => {
			window.dispatchEvent(new PointerEvent('pointermove', {clientX: 100}));
		});
		act(() => {
			vi.advanceTimersByTime(85);
		});
		expect(LayoutState.isRightHoverPeeking).toBe(false);
	});

	it('does not peek when the mouse leaves before the intent delay', async () => {
		const strip = await renderStrip(true);
		hover(strip!);
		act(() => {
			strip!.dispatchEvent(new MouseEvent('mouseout', {bubbles: true, relatedTarget: document.body}));
			vi.advanceTimersByTime(100);
		});
		expect(LayoutState.isRightHoverPeeking).toBe(false);
	});

	it('does not peek when the window is not focused, or loses focus during the intent delay', async () => {
		document.documentElement.classList.remove('window-focused');
		const strip = await renderStrip(true);
		hover(strip!);
		act(() => {
			vi.advanceTimersByTime(100);
		});
		expect(LayoutState.isRightHoverPeeking).toBe(false);

		document.documentElement.classList.add('window-focused');
		act(() => {
			strip!.dispatchEvent(new MouseEvent('mouseout', {bubbles: true, relatedTarget: document.body}));
		});
		hover(strip!);
		document.documentElement.classList.remove('window-focused');
		act(() => {
			vi.advanceTimersByTime(100);
		});
		expect(LayoutState.isRightHoverPeeking).toBe(false);
	});

	it('does not peek where the view has no member list', async () => {
		runInAction(() => {
			LayoutState.setCanRightPeek(false);
		});
		const strip = await renderStrip(true);
		hover(strip!);
		act(() => {
			vi.advanceTimersByTime(100);
		});
		expect(LayoutState.isRightHoverPeeking).toBe(false);
	});

	it('drops a pending peek when the strip goes away during the intent delay', async () => {
		const strip = await renderStrip(true);
		hover(strip!);
		await renderStrip(false);
		act(() => {
			vi.advanceTimersByTime(100);
		});
		expect(LayoutState.isRightHoverPeeking).toBe(false);
	});

	describe('in ChannelViewScaffold', () => {
		function chat(name: string) {
			return (
				<ChannelChatLayout
					messages={<div data-flx={`ui.right-peek-strip-test.${name}-messages`} />}
					textarea={<div data-flx={`ui.right-peek-strip-test.${name}-textarea`} />}
					data-flx={`ui.right-peek-strip-test.${name}-chat-layout`}
				/>
			);
		}

		async function renderScaffold(props: {sidePanel?: ReactNode; hasMemberList?: boolean}) {
			await act(async () => {
				root.render(
					<ChannelViewScaffold
						header={<div data-flx="ui.right-peek-strip-test.header">{chat('header')}</div>}
						chatArea={chat('main')}
						{...props}
						data-flx="ui.right-peek-strip-test.channel-view-scaffold"
					/>,
				);
			});
			return [...container.querySelectorAll(STRIP)];
		}

		it('puts the strip at the end of its own message list only, not beside the composer or another chat', async () => {
			const strips = await renderScaffold({});
			expect(strips).toHaveLength(1);
			const messagesArea = strips[0].parentElement!;
			expect(messagesArea.getAttribute('data-flx')).toBe('channel.channel-chat-layout.messages-area');
			expect(messagesArea.lastElementChild).toBe(strips[0]);
			expect(
				messagesArea.closest('[data-flx="channel.channel-view.channel-view-scaffold.chat-area-slot"]'),
			).not.toBeNull();
		});

		it('shows no strip while the member list is open, a side panel is open, or the view has no member list', async () => {
			runInAction(() => {
				MemberList.isMembersOpen = true;
			});
			expect(await renderScaffold({})).toHaveLength(0);

			runInAction(() => {
				MemberList.isMembersOpen = false;
			});
			expect(
				await renderScaffold({sidePanel: <div data-flx="ui.right-peek-strip-test.search-panel">{chat('side')}</div>}),
			).toHaveLength(0);
			expect(await renderScaffold({hasMemberList: false})).toHaveLength(0);
		});

		it('keeps the strip while the peeked drawer is the side panel, so the list does not change width', async () => {
			runInAction(() => {
				LayoutState.setRightHoverPeeking(true);
			});
			expect(await renderScaffold({sidePanel: <div data-flx="ui.right-peek-strip-test.peek-drawer" />})).toHaveLength(
				1,
			);
		});

		it('shows no strip on phones or with hover peek switched off', async () => {
			runInAction(() => {
				MobileLayout.enabled = true;
			});
			expect(await renderScaffold({})).toHaveLength(0);

			runInAction(() => {
				MobileLayout.enabled = false;
				LayoutState.setEdgeHoverPeekEnabled(false);
			});
			expect(await renderScaffold({})).toHaveLength(0);
		});
	});
});
