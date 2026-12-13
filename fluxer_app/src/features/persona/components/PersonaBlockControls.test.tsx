// SPDX-License-Identifier: AGPL-3.0-or-later
// @vitest-environment happy-dom

import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

await vi.hoisted(async () => {
	const {installVoiceMenuTestBootstrap} = await import(
		'@app/features/ui/action_menu/items/__fixtures__/VoiceMenuTestBootstrap'
	);
	installVoiceMenuTestBootstrap();
});

const mocks = vi.hoisted(() => ({
	currentUserId: '100000000000000001',
	openedMenu: null as null | ((props: {onClose: () => void}) => unknown),
}));

vi.mock('@lingui/core/macro', () => {
	const descriptor = (value: unknown): unknown => (typeof value === 'string' ? {message: value} : value);
	return {msg: descriptor, t: descriptor, plural: () => '', select: () => '', selectOrdinal: () => ''};
});
vi.mock('@lingui/react/macro', () => ({
	Trans: ({children}: {children?: unknown}) => children ?? null,
	useLingui: () => ({i18n: {_: (descriptor: {message?: string}) => descriptor.message ?? '', locale: 'en'}}),
}));

vi.mock('@app/features/auth/state/Authentication', () => ({
	default: {
		get currentUserId() {
			return mocks.currentUserId;
		},
	},
}));

vi.mock('@app/features/persona/utils/PersonaBlockActions', async (importOriginal) => ({
	...(await importOriginal<Record<string, unknown>>()),
	togglePersonaBlock: vi.fn(),
	showUnblockPersonaConfirmation: vi.fn(),
}));

vi.mock('@app/features/ui/commands/ModalCommands', () => ({
	push: vi.fn(),
	modal: vi.fn((render) => render),
	runAfterBottomSheetClose: vi.fn((onClose: () => void, action: () => void) => {
		onClose();
		action();
	}),
}));

vi.mock('@app/features/ui/commands/ContextMenuCommands', () => ({
	openFromElementBottomRight: vi.fn((_event: unknown, render: (props: {onClose: () => void}) => unknown) => {
		mocks.openedMenu = render;
	}),
	close: vi.fn(),
}));

vi.mock('@app/features/ui/action_menu/MenuItem', () => ({
	MenuItem: ({children, onClick, icon, danger, ...props}: any) => (
		<button
			type="button"
			role="menuitem"
			data-danger={danger ? 'true' : 'false'}
			onClick={(event) => onClick?.({shiftKey: event.shiftKey})}
			data-flx="persona.persona-block-controls-test.menu-item"
			{...props}
		>
			{icon}
			{children}
		</button>
	),
}));

vi.mock('@app/features/ui/action_menu/MenuGroup', () => ({
	MenuGroup: ({children, ...props}: any) => (
		<div role="group" data-flx="persona.persona-block-controls-test.menu-group" {...props}>
			{children}
		</div>
	),
}));

vi.mock('@app/features/ui/menu_bottom_sheet/MenuBottomSheet', () => ({
	MenuBottomSheet: ({isOpen, groups}: any) =>
		isOpen ? (
			<div role="menu" data-flx="persona.persona-block-controls-test.menu-bottom-sheet">
				{groups.flatMap((group: any) =>
					group.items.map((item: any) => (
						<button
							key={item.label}
							type="button"
							role="menuitem"
							data-danger={item.danger ? 'true' : 'false'}
							onClick={() => item.onClick()}
							data-flx="persona.persona-block-controls-test.sheet-item"
						>
							{item.label}
						</button>
					)),
				)}
			</div>
		) : null,
}));

vi.mock('@app/features/user/utils/NicknameUtils', async (importOriginal) => ({
	...(await importOriginal<Record<string, unknown>>()),
	getNickname: vi.fn((user: {username: string}) => user.username),
}));

import {
	PersonaActionsSheet,
	PersonaBlockAccountMenuItem,
	PersonaBlockMenuItem,
	PersonaMoreActionsButton,
	PersonaUnblockButton,
	personaBlockSheetItems,
} from '@app/features/persona/components/PersonaBlockControls';
import {PersonaBlocks} from '@app/features/persona/state/PersonaBlocks';
import * as PersonaBlockActions from '@app/features/persona/utils/PersonaBlockActions';
import * as ContextMenuCommands from '@app/features/ui/commands/ContextMenuCommands';
import * as ModalCommands from '@app/features/ui/commands/ModalCommands';
import {User} from '@app/features/user/models/User';
import {PublicUserFlags} from '@fluxer/constants/src/UserConstants';
import type {I18n} from '@lingui/core';
import {runInAction} from 'mobx';
import {act, type ReactElement} from 'react';
import {createRoot, type Root} from 'react-dom/client';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

const owner = new User({
	id: '100000000000000002',
	username: 'bob',
	discriminator: '0002',
	avatar: null,
	flags: 0,
} as any);
const persona = {id: '100000000000000099', name: 'Wren'};
const target = {userId: owner.id, personaId: persona.id, personaName: 'Wren', ownerName: 'bob'};
const i18n = {_: (descriptor: {message?: string}) => descriptor.message ?? ''} as unknown as I18n;

function setBlocked(blocked: boolean): void {
	runInAction(() => {
		PersonaBlocks.setBlocks(blocked ? [{user_id: owner.id, persona_id: persona.id}] : []);
	});
}

describe('PersonaBlockControls (tyne-chat/tyne#1234)', () => {
	let container: HTMLDivElement;
	let root: Root;

	const render = async (element: ReactElement) => {
		await act(async () => {
			root.render(element);
		});
	};
	const menuItem = () => container.querySelector<HTMLButtonElement>('[role="menuitem"]');

	beforeEach(() => {
		container = document.createElement('div');
		document.body.appendChild(container);
		root = createRoot(container);
		vi.clearAllMocks();
		mocks.currentUserId = '100000000000000001';
		mocks.openedMenu = null;
		setBlocked(false);
	});

	afterEach(() => {
		act(() => {
			root.unmount();
		});
		container.remove();
		runInAction(() => PersonaBlocks.reset());
	});

	describe('PersonaBlockMenuItem', () => {
		it('reads Block, in red, as the account’s own "…" does, and asks before blocking', async () => {
			const onClose = vi.fn();
			await render(
				<PersonaBlockMenuItem
					target={target}
					onClose={onClose}
					data-flx="persona.persona-block-controls-test.persona-block-menu-item"
				/>,
			);

			expect(menuItem()?.textContent).toBe('Block');
			expect(menuItem()?.dataset.danger).toBe('true');
			await act(async () => menuItem()?.click());

			expect(onClose).toHaveBeenCalledTimes(1);
			expect(PersonaBlockActions.togglePersonaBlock).toHaveBeenCalledWith(expect.anything(), target, false, {
				bypassConfirm: false,
			});
		});

		it('reads Unblock, not in red, while the persona is blocked', async () => {
			setBlocked(true);
			await render(
				<PersonaBlockMenuItem
					target={target}
					onClose={vi.fn()}
					data-flx="persona.persona-block-controls-test.persona-block-menu-item--2"
				/>,
			);

			expect(menuItem()?.textContent).toBe('Unblock');
			expect(menuItem()?.dataset.danger).toBe('false');
			await act(async () => menuItem()?.click());

			expect(PersonaBlockActions.togglePersonaBlock).toHaveBeenCalledWith(expect.anything(), target, true, {
				bypassConfirm: false,
			});
		});

		it('skips the confirmation on Shift, as for an account', async () => {
			await render(
				<PersonaBlockMenuItem
					target={target}
					onClose={vi.fn()}
					data-flx="persona.persona-block-controls-test.persona-block-menu-item--3"
				/>,
			);
			await act(async () => {
				menuItem()?.dispatchEvent(new MouseEvent('click', {bubbles: true, shiftKey: true}));
			});

			expect(PersonaBlockActions.togglePersonaBlock).toHaveBeenCalledWith(expect.anything(), target, false, {
				bypassConfirm: true,
			});
		});

		it('names the persona in the account’s menu, where Block alone would mean the account', async () => {
			await render(
				<PersonaBlockMenuItem
					target={target}
					onClose={vi.fn()}
					inAccountMenu={true}
					data-flx="persona.persona-block-controls-test.persona-block-menu-item--4"
				/>,
			);
			expect(menuItem()?.textContent).toBe('Block persona');

			setBlocked(true);
			await render(
				<PersonaBlockMenuItem
					target={target}
					onClose={vi.fn()}
					inAccountMenu={true}
					data-flx="persona.persona-block-controls-test.persona-block-menu-item--5"
				/>,
			);
			expect(menuItem()?.textContent).toBe('Unblock persona');
		});
	});

	describe('PersonaMoreActionsButton', () => {
		it('opens a menu at the button holding Block', async () => {
			await render(
				<PersonaMoreActionsButton
					target={target}
					data-flx="persona.persona-block-controls-test.persona-more-actions-button"
				/>,
			);
			const button = container.querySelector<HTMLButtonElement>('button');
			expect(button?.getAttribute('aria-label')).toBe('More actions');

			await act(async () => button?.click());
			expect(ContextMenuCommands.openFromElementBottomRight).toHaveBeenCalledTimes(1);

			const menuRender = mocks.openedMenu;
			expect(menuRender).not.toBeNull();
			await render(menuRender?.({onClose: vi.fn()}) as ReactElement);
			expect(menuItem()?.textContent).toBe('Block');
		});
	});

	describe('PersonaUnblockButton', () => {
		it('is shown only while the persona is blocked', async () => {
			await render(
				<PersonaUnblockButton target={target} data-flx="persona.persona-block-controls-test.persona-unblock-button" />,
			);
			expect(container.querySelector('button')).toBeNull();

			setBlocked(true);
			await render(
				<PersonaUnblockButton
					target={target}
					data-flx="persona.persona-block-controls-test.persona-unblock-button--2"
				/>,
			);
			const button = container.querySelector<HTMLButtonElement>('button');
			expect(button?.getAttribute('aria-label')).toBe('Unblock persona');

			await act(async () => button?.click());
			expect(PersonaBlockActions.showUnblockPersonaConfirmation).toHaveBeenCalledWith(expect.anything(), target, {
				bypassConfirm: false,
			});
		});
	});

	describe('PersonaActionsSheet', () => {
		it('offers Block, then Unblock once blocked, closing the sheet before the confirmation', async () => {
			const onClose = vi.fn();
			await render(
				<PersonaActionsSheet
					isOpen={true}
					onClose={onClose}
					target={target}
					data-flx="persona.persona-block-controls-test.persona-actions-sheet"
				/>,
			);
			expect(menuItem()?.textContent).toBe('Block');
			expect(menuItem()?.dataset.danger).toBe('true');

			await act(async () => menuItem()?.click());
			expect(ModalCommands.runAfterBottomSheetClose).toHaveBeenCalledTimes(1);
			expect(onClose).toHaveBeenCalledTimes(1);
			expect(PersonaBlockActions.togglePersonaBlock).toHaveBeenCalledWith(expect.anything(), target, false);

			await act(async () => setBlocked(true));
			expect(menuItem()?.textContent).toBe('Unblock');
			expect(menuItem()?.dataset.danger).toBe('false');
		});
	});

	describe('PersonaBlockAccountMenuItem', () => {
		it('adds Block persona when the menu was opened on a persona', async () => {
			await render(
				<PersonaBlockAccountMenuItem
					user={owner}
					persona={persona}
					onClose={vi.fn()}
					data-flx="persona.persona-block-controls-test.persona-block-account-menu-item"
				/>,
			);
			expect(menuItem()?.textContent).toBe('Block persona');
		});

		it('adds nothing without a persona, for one’s own account, or for an imported placeholder', async () => {
			await render(
				<PersonaBlockAccountMenuItem
					user={owner}
					persona={null}
					onClose={vi.fn()}
					data-flx="persona.persona-block-controls-test.persona-block-account-menu-item--2"
				/>,
			);
			expect(menuItem()).toBeNull();

			mocks.currentUserId = owner.id;
			await render(
				<PersonaBlockAccountMenuItem
					user={owner}
					persona={{...persona}}
					onClose={vi.fn()}
					data-flx="persona.persona-block-controls-test.persona-block-account-menu-item--3"
				/>,
			);
			expect(menuItem()).toBeNull();

			mocks.currentUserId = '100000000000000001';
			const placeholder = new User({
				id: '100000000000000003',
				username: 'ghost',
				discriminator: '0003',
				avatar: null,
				flags: PublicUserFlags.IMPORTED,
			} as any);
			await render(
				<PersonaBlockAccountMenuItem
					user={placeholder}
					persona={persona}
					onClose={vi.fn()}
					data-flx="persona.persona-block-controls-test.persona-block-account-menu-item--4"
				/>,
			);
			expect(menuItem()).toBeNull();
		});
	});

	describe('personaBlockSheetItems', () => {
		it('gives the long-press sheets one Block persona item, or none without a persona', () => {
			expect(personaBlockSheetItems(i18n, owner, null, vi.fn(), 'icon')).toEqual([]);

			const onClose = vi.fn();
			const [item, ...rest] = personaBlockSheetItems(i18n, owner, persona, onClose, 'icon');
			expect(rest).toEqual([]);
			expect(item?.label).toBe('Block persona');
			expect(item?.danger).toBe(true);
			item?.onClick();
			expect(onClose).toHaveBeenCalledTimes(1);
			expect(PersonaBlockActions.togglePersonaBlock).toHaveBeenCalledWith(i18n, target, false);

			setBlocked(true);
			const [blockedItem] = personaBlockSheetItems(i18n, owner, persona, vi.fn(), 'icon');
			expect(blockedItem?.label).toBe('Unblock persona');
			expect(blockedItem?.danger).toBe(false);
		});
	});
});
