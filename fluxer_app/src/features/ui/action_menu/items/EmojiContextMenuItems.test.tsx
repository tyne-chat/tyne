// SPDX-License-Identifier: AGPL-3.0-or-later
// @vitest-environment happy-dom

import {runInAction} from 'mobx';
import React, {act} from 'react';
import {createRoot, type Root} from 'react-dom/client';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

await vi.hoisted(async () => {
	const {installVoiceMenuTestBootstrap} = await import(
		'@app/features/ui/action_menu/items/__fixtures__/VoiceMenuTestBootstrap'
	);
	installVoiceMenuTestBootstrap();
});

vi.mock('framer-motion', async () => {
	const actual = await vi.importActual<typeof import('framer-motion')>('framer-motion');
	return {
		...actual,
		motion: {
			div: React.forwardRef<HTMLDivElement, React.HTMLAttributes<HTMLDivElement>>((props, ref) => (
				<div ref={ref} data-flx="ui.action-menu.items.emoji-context-menu-items-test.div" {...props} />
			)),
			span: React.forwardRef<HTMLSpanElement, React.HTMLAttributes<HTMLSpanElement>>((props, ref) => (
				<span ref={ref} data-flx="ui.action-menu.items.emoji-context-menu-items-test.span" {...props} />
			)),
		},
	};
});

vi.mock('@lingui/core/macro', () => {
	const descriptor = (value: unknown): unknown => (typeof value === 'string' ? {message: value} : value);
	return {msg: descriptor, t: descriptor, plural: () => '', select: () => '', selectOrdinal: () => ''};
});
vi.mock('@lingui/react/macro', () => ({
	Trans: ({children}: {children?: unknown}) => children ?? null,
	useLingui: () => ({
		i18n: {
			_: (descriptor: {message?: string}, values?: Record<string, unknown>) => {
				let msg = descriptor.message ?? '';
				if (values) {
					for (const [k, v] of Object.entries(values)) {
						msg = msg.replaceAll(`{${k}}`, String(v));
					}
				}
				return msg;
			},
			locale: 'en',
		},
	}),
}));

vi.mock('@app/features/ui/action_menu/MenuItem', () => ({
	MenuItem: ({children, onClick, icon, ...props}: any) => (
		<button
			type="button"
			role="menuitem"
			onClick={onClick}
			data-flx="ui.action-menu.items.emoji-context-menu-items-test.menu-item.menuitem.click.button"
			{...props}
		>
			{icon}
			{children}
		</button>
	),
}));

vi.mock('@app/features/ui/action_menu/MenuGroup', () => ({
	MenuGroup: ({children, ...props}: any) => (
		<div role="group" data-flx="ui.action-menu.items.emoji-context-menu-items-test.menu-group.group" {...props}>
			{children}
		</div>
	),
}));

vi.mock('@app/features/app/state/GeoIP', () => ({default: {latitude: null, longitude: null}}));

vi.mock('@app/features/gateway/transport/GatewayConnection', () => ({
	default: {isReady: false, isConnected: false, connectionEpoch: 1},
}));

vi.mock('@app/features/ui/action_menu/ContextMenu', async () => ({
	...(await vi.importActual<typeof import('@app/features/ui/action_menu/ContextMenu')>(
		'@app/features/ui/action_menu/ContextMenu',
	)),
	SubMenu: ({label, render}: any) => (
		<div data-flx="ui.action-menu.items.emoji-context-menu-items-test.sub-menu.div">
			{label}
			{render?.()}
		</div>
	),
}));

vi.mock('@app/features/ui/commands/ModalCommands', () => ({
	push: vi.fn(),
	pop: vi.fn(),
	modal: (renderer: () => React.ReactNode) => renderer,
}));

vi.mock('@app/features/ui/commands/TextCopyCommands', () => ({
	copy: vi.fn(),
}));

vi.mock('@app/features/ui/commands/ToastCommands', () => ({
	createToast: vi.fn(),
}));

const media = vi.hoisted(() => ({
	createDownloadHandler: vi.fn((_src: string, _type: string, _name?: string) => async () => {}),
	copyMediaToClipboard: vi.fn(async (_options: {originalSrc: string; type: string; defaultName?: string}) => {}),
}));
vi.mock('@app/features/messaging/utils/FileDownloadUtils', async () => ({
	...(await vi.importActual<typeof import('@app/features/messaging/utils/FileDownloadUtils')>(
		'@app/features/messaging/utils/FileDownloadUtils',
	)),
	createDownloadHandler: media.createDownloadHandler,
}));
vi.mock('@app/features/ui/action_menu/items/MediaMenuData', async () => ({
	...(await vi.importActual<typeof import('@app/features/ui/action_menu/items/MediaMenuData')>(
		'@app/features/ui/action_menu/items/MediaMenuData',
	)),
	copyMediaToClipboard: media.copyMediaToClipboard,
}));

import EmojiPicker, {getEmojiUsageKey} from '@app/features/emoji/state/EmojiPicker';
import EmojiPins from '@app/features/emoji/state/EmojiPins';
import ExpressionPicker from '@app/features/emoji/state/ExpressionPicker';
import type {FlatEmoji} from '@app/features/emoji/types/EmojiTypes';
import Messages from '@app/features/messaging/state/MessagingMessages';
import {PersonaStore} from '@app/features/persona/state/PersonaStore';
import * as ModalCommands from '@app/features/ui/commands/ModalCommands';
import * as TextCopyCommands from '@app/features/ui/commands/TextCopyCommands';
import {EmojiContextMenuItems, EmojiInlineMenuItems} from './EmojiContextMenuItems';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

describe('EmojiContextMenuItems', () => {
	let container: HTMLDivElement;
	let root: Root;
	const mockOnClose = vi.fn();

	const unicodeEmoji: FlatEmoji = {
		name: 'thumbsup',
		surrogates: '👍',
		uniqueName: 'thumbsup',
		allNamesString: ':thumbsup:',
		animated: false,
	};

	const customEmoji: FlatEmoji = {
		id: '123456789012345678',
		name: 'super_fox',
		uniqueName: 'super_fox:123456789012345678',
		allNamesString: ':super_fox:',
		animated: false,
		guildId: 'guild-1',
	};

	beforeEach(() => {
		container = document.createElement('div');
		document.body.appendChild(container);
		root = createRoot(container);
		mockOnClose.mockClear();
		vi.clearAllMocks();

		runInAction(() => {
			PersonaStore.setPersonas([
				{
					id: 'p1',
					name: 'Kitsune',
				} as any,
			]);
		});
	});

	afterEach(() => {
		act(() => {
			root.unmount();
		});
		container.remove();
		document.body.replaceChildren();
		vi.clearAllMocks();
	});

	it('renders "React as..." item when user has personas and message/channel IDs are provided', async () => {
		await act(async () => {
			root.render(
				<EmojiContextMenuItems
					emoji={unicodeEmoji}
					channelId="c1"
					messageId="m1"
					onClose={mockOnClose}
					data-flx="ui.action-menu.items.emoji-context-menu-items-test.emoji-context-menu-items"
				/>,
			);
		});

		expect(document.body.textContent).toContain('React as...');
		const reactAsGroup = document.querySelector(
			'[data-flx="ui.action-menu.items.emoji-context-menu-items.react-as-menu-group"]',
		);
		expect(reactAsGroup).not.toBeNull();
	});

	it('opens PersonaReactAsModal and closes menu when "React as..." is clicked', async () => {
		await act(async () => {
			root.render(
				<EmojiContextMenuItems
					emoji={unicodeEmoji}
					channelId="c1"
					messageId="m1"
					onClose={mockOnClose}
					data-flx="ui.action-menu.items.emoji-context-menu-items-test.emoji-context-menu-items--2"
				/>,
			);
		});

		const reactAsItem = document.querySelector(
			'[data-flx="ui.action-menu.items.emoji-context-menu-items.react-as-menu-group"] [role="menuitem"]',
		) as HTMLElement;
		expect(reactAsItem).not.toBeNull();

		await act(async () => {
			reactAsItem.click();
		});

		expect(mockOnClose).toHaveBeenCalledTimes(1);
		expect(ModalCommands.push).toHaveBeenCalledTimes(1);
	});

	it('hides "React as..." when user has no personas', async () => {
		runInAction(() => {
			PersonaStore.setPersonas([]);
		});

		await act(async () => {
			root.render(
				<EmojiContextMenuItems
					emoji={unicodeEmoji}
					channelId="c1"
					messageId="m1"
					onClose={mockOnClose}
					data-flx="ui.action-menu.items.emoji-context-menu-items-test.emoji-context-menu-items--3"
				/>,
			);
		});

		expect(document.body.textContent).not.toContain('React as...');
		const reactAsGroup = document.querySelector(
			'[data-flx="ui.action-menu.items.emoji-context-menu-items.react-as-menu-group"]',
		);
		expect(reactAsGroup).toBeNull();
	});

	it('hides "React as..." when channelId or messageId is missing', async () => {
		await act(async () => {
			root.render(
				<EmojiContextMenuItems
					emoji={unicodeEmoji}
					onClose={mockOnClose}
					data-flx="ui.action-menu.items.emoji-context-menu-items-test.emoji-context-menu-items--4"
				/>,
			);
		});

		expect(document.body.textContent).not.toContain('React as...');
	});

	describe('with a stale expression picker channel (EM-1)', () => {
		beforeEach(() => {
			runInAction(() => {
				ExpressionPicker.open('c-picker', 'emojis');
				ExpressionPicker.close();
			});
			Messages.handleLoadMessagesSuccess({
				channelId: 'c-picker',
				messages: [
					{
						id: '1555923739894349824',
						channel_id: 'c-picker',
						author: {
							id: '100',
							username: 'fox',
							discriminator: '0001',
							global_name: null,
							avatar: null,
							avatar_color: null,
							flags: 0,
						},
						type: 0,
						flags: 0,
						pinned: false,
						tts: false,
						mention_everyone: false,
						mentions: [],
						mention_roles: [],
						content: 'latest message in the picker channel',
						timestamp: '2026-10-04T18:50:00.000Z',
					},
				],
			});
			expect(Messages.getMessages('c-picker').toArray()).toHaveLength(1);
		});

		afterEach(() => {
			Messages.handleSessionInvalidated();
		});

		it('hides "React as..." when no message is given', async () => {
			await act(async () => {
				root.render(
					<EmojiContextMenuItems
						emoji={customEmoji}
						onClose={mockOnClose}
						data-flx="ui.action-menu.items.emoji-context-menu-items-test.emoji-context-menu-items--5"
					/>,
				);
			});
			expect(document.body.textContent).toContain('Copy emoji ID');
			expect(document.body.textContent).not.toContain('React as...');

			await act(async () => {
				root.render(
					<EmojiContextMenuItems
						emoji={customEmoji}
						channelId="c-picker"
						onClose={mockOnClose}
						data-flx="ui.action-menu.items.emoji-context-menu-items-test.emoji-context-menu-items--6"
					/>,
				);
			});
			expect(document.body.textContent).not.toContain('React as...');
		});

		it('never offers "React as..." on an emoji in message text', async () => {
			await act(async () => {
				root.render(
					<EmojiInlineMenuItems
						emoji={customEmoji}
						channelId="c-picker"
						onClose={mockOnClose}
						data-flx="ui.action-menu.items.emoji-context-menu-items-test.emoji-inline-menu-items"
					/>,
				);
			});
			expect(document.body.textContent).toContain('Copy image');
			expect(document.body.textContent).not.toContain('React as...');
		});
	});

	it('keeps download and both kinds of pin in view and the rest under "More emoji actions"', async () => {
		await act(async () => {
			root.render(
				<EmojiContextMenuItems
					emoji={customEmoji}
					channelId="c1"
					messageId="m1"
					onClose={mockOnClose}
					data-flx="ui.action-menu.items.emoji-context-menu-items-test.emoji-context-menu-items--9"
				/>,
			);
		});

		const submenu = document.querySelector(
			'[data-flx="ui.action-menu.items.emoji-context-menu-items-test.sub-menu.div"]',
		) as HTMLElement;
		expect(submenu.textContent).toContain('More emoji actions');
		const submenuItems = Array.from(submenu.querySelectorAll('[role="menuitem"]')).map((el) => el.textContent);
		expect(submenuItems).toEqual(expect.arrayContaining(['Copy image', 'Copy image link', 'Copy emoji ID']));

		const topLevelItems = Array.from(document.querySelectorAll('[role="menuitem"]'))
			.filter((el) => !submenu.contains(el))
			.map((el) => el.textContent);
		// No persona is selected here, and the emoji's server is not loaded, so it cannot be pinned to the picker.
		expect(topLevelItems).toEqual(['React as...', 'Download image', 'Mark as frequently used']);
		expect(document.body.textContent).not.toContain('Open image link');
	});

	it('shows only the two kinds of pin for a standard emoji without an image', async () => {
		await act(async () => {
			root.render(
				<EmojiInlineMenuItems
					emoji={unicodeEmoji}
					channelId="c1"
					onClose={mockOnClose}
					data-flx="ui.action-menu.items.emoji-context-menu-items-test.emoji-inline-menu-items--2"
				/>,
			);
		});

		expect(document.body.textContent).not.toContain('More emoji actions');
		const items = Array.from(document.querySelectorAll('[role="menuitem"]')).map((el) => el.textContent);
		expect(items).toEqual(['Mark as frequently used', 'Pin to emoji picker']);
	});

	// Upstream's Pinned section and the fork's place in "Frequently used" are two features (tyne-chat/tyne#1317).
	it("calls only the emoji picker's own section pinning, before and after a click", async () => {
		const key = getEmojiUsageKey(unicodeEmoji);
		const render = () =>
			act(async () => {
				root.render(
					<EmojiInlineMenuItems
						key={String(EmojiPins.isGloballyPinned(key))}
						emoji={unicodeEmoji}
						channelId="c1"
						onClose={mockOnClose}
						data-flx="ui.action-menu.items.emoji-context-menu-items-test.emoji-inline-menu-items--3"
					/>,
				);
			});
		const items = () => Array.from(document.querySelectorAll<HTMLElement>('[role="menuitem"]'));
		await render();
		await act(async () => items().forEach((item) => item.click()));
		await render();
		expect(EmojiPins.isGloballyPinned(key)).toBe(true);
		expect(EmojiPicker.isFavorite(unicodeEmoji)).toBe(true);
		expect(items().map((item) => item.textContent)).toEqual(['Unmark as frequently used', 'Unpin from emoji picker']);
		await act(async () => items().forEach((item) => item.click()));
		expect(EmojiPins.isGloballyPinned(key)).toBe(false);
		expect(EmojiPicker.isFavorite(unicodeEmoji)).toBe(false);
	});

	it('supports copying custom emoji ID', async () => {
		await act(async () => {
			root.render(
				<EmojiContextMenuItems
					emoji={customEmoji}
					channelId="c1"
					messageId="m1"
					onClose={mockOnClose}
					data-flx="ui.action-menu.items.emoji-context-menu-items-test.emoji-context-menu-items--8"
				/>,
			);
		});

		const copyIdItem = Array.from(document.querySelectorAll('[role="menuitem"]')).find((el) =>
			el.textContent?.includes('Copy emoji ID'),
		) as HTMLElement;

		expect(copyIdItem).toBeTruthy();
		await act(async () => {
			copyIdItem.click();
		});

		expect(TextCopyCommands.copy).toHaveBeenCalledWith(expect.anything(), '123456789012345678');
		expect(mockOnClose).toHaveBeenCalled();
	});

	describe('the file name of a downloaded or copied emoji (tyne-chat/tyne#395)', () => {
		const clickItem = async (label: string) => {
			const item = Array.from(document.querySelectorAll('[role="menuitem"]')).find(
				(el) => el.textContent === label,
			) as HTMLElement;
			expect(item).toBeTruthy();
			await act(async () => item.click());
		};
		const renderMenu = async (emoji: FlatEmoji) => {
			await act(async () => {
				root.render(
					<EmojiContextMenuItems
						emoji={emoji}
						onClose={mockOnClose}
						data-flx="ui.action-menu.items.emoji-context-menu-items-test.emoji-context-menu-items--file-name"
					/>,
				);
			});
		};

		it('saves a Unicode emoji under the extension of its file, an SVG', async () => {
			const url = 'https://static.test/emoji/1f44d.svg?v=15';
			await renderMenu({...unicodeEmoji, url});

			await clickItem('Download image');

			expect(media.createDownloadHandler).toHaveBeenCalledWith(url, 'image', 'thumbsup.svg');
		});

		it('saves and copies a custom emoji that shares its name under that name, without the ~1', async () => {
			const duplicate: FlatEmoji = {
				id: '223456789012345678',
				name: 'super_fox~1',
				uniqueName: 'super_fox',
				allNamesString: ':super_fox~1:',
				animated: true,
				guildId: 'guild-2',
			};
			await renderMenu(duplicate);

			await clickItem('Download GIF');
			await clickItem('Copy GIF');

			expect(media.createDownloadHandler).toHaveBeenCalledWith(
				expect.stringContaining('/emojis/223456789012345678.gif'),
				'gif',
				'super_fox.gif',
			);
			expect(media.copyMediaToClipboard).toHaveBeenCalledWith(
				expect.objectContaining({type: 'gif', defaultName: 'super_fox.gif'}),
			);
		});

		it('saves a still custom emoji as a PNG', async () => {
			await renderMenu({...customEmoji, uniqueName: 'super_fox'});

			await clickItem('Download image');

			expect(media.createDownloadHandler).toHaveBeenCalledWith(
				expect.stringContaining('/emojis/123456789012345678.png'),
				'image',
				'super_fox.png',
			);
		});
	});
});
