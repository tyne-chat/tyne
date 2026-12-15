// SPDX-License-Identifier: AGPL-3.0-or-later
// @vitest-environment happy-dom

import {afterEach, beforeEach, describe, expect, it, onTestFinished, vi} from 'vitest';

await vi.hoisted(async () => {
	const {installVoiceMenuTestBootstrap} = await import(
		'@app/features/ui/action_menu/items/__fixtures__/VoiceMenuTestBootstrap'
	);
	installVoiceMenuTestBootstrap();
});

let mockCurrentUserId = '100000000000000001';
const mockDirectory = vi.hoisted(() => ({
	get: vi.fn(),
	ensure: vi.fn(),
	retry: vi.fn(),
	forget: vi.fn(),
	revision: vi.fn(() => 0),
}));

vi.mock('@lingui/core/macro', () => {
	const descriptor = (value: unknown): unknown => (typeof value === 'string' ? {message: value} : value);
	return {msg: descriptor, t: descriptor, plural: () => '', select: () => '', selectOrdinal: () => ''};
});
vi.mock('@lingui/react/macro', () => ({
	Trans: ({children}: {children?: unknown}) => children ?? null,
	useLingui: () => ({
		i18n: {
			_: (descriptor: {message?: string}, values?: Record<string, unknown>) =>
				(descriptor.message ?? '').replace(/\{(\w+)\}/g, (_, key: string) => String(values?.[key] ?? `{${key}}`)),
			locale: 'en',
		},
	}),
}));
vi.mock('@app/features/auth/state/Authentication', () => ({
	default: {
		get currentUserId() {
			return mockCurrentUserId;
		},
	},
}));
vi.mock('@app/features/persona/state/PersonaDirectory', () => ({PersonaDirectory: mockDirectory}));
vi.mock('@app/features/persona/commands/PersonaCommands', () => ({fetchPersonaProfile: vi.fn()}));
vi.mock('@app/features/channel/commands/PrivateChannelCommands', () => ({
	openDMChannel: vi.fn().mockResolvedValue(undefined),
}));
// tyne-chat/tyne#1219: jsdom has no hover and loads no image, so a test that checks which animated
// picture the gallery offers has upstream's hook play it at once (set before rendering).
const animate = vi.hoisted(() => ({now: false}));
vi.mock('@app/features/app/hooks/useAnimatedImageUrl', async (importOriginal) => {
	const actual = await importOriginal<typeof import('@app/features/app/hooks/useAnimatedImageUrl')>();
	return {
		useAnimatedImageUrl: (options: Parameters<typeof actual.useAnimatedImageUrl>[0]) =>
			animate.now
				? {
						hoverRef: () => {},
						imageUrl: options.animatedUrl ?? options.staticUrl,
						shouldAnimate: true,
						showGifIndicator: false,
					}
				: actual.useAnimatedImageUrl(options),
	};
});
vi.mock('@app/features/ui/commands/ModalCommands', () => ({push: vi.fn(), modal: vi.fn((fn) => fn), pop: vi.fn()}));
vi.mock('@app/features/ui/commands/ContextMenuCommands', async (importOriginal) => ({
	...(await importOriginal<typeof import('@app/features/ui/commands/ContextMenuCommands')>()),
	openFromEvent: vi.fn(),
	openFromElementBottomRight: vi.fn(),
}));
vi.mock('@app/features/messaging/components/markdown', () => ({
	SafeMarkdown: ({content}: {content?: string}) => <div data-flx="persona.gallery-test.safe-markdown">{content}</div>,
}));

import * as PrivateChannelCommands from '@app/features/channel/commands/PrivateChannelCommands';
import {PersonaGallery} from '@app/features/persona/components/gallery/PersonaGallery';
import {PersonaBlocks} from '@app/features/persona/state/PersonaBlocks';
import {PersonaGalleryNav} from '@app/features/persona/state/PersonaGalleryNav';
import {PersonaGalleryPrefs} from '@app/features/persona/state/PersonaGalleryPrefs';
import {PersonaStore} from '@app/features/persona/state/PersonaStore';
import Relationships from '@app/features/relationship/state/Relationships';
import * as ContextMenuCommands from '@app/features/ui/commands/ContextMenuCommands';
import * as ModalCommands from '@app/features/ui/commands/ModalCommands';
import {User} from '@app/features/user/models/User';
import {RelationshipTypes} from '@fluxer/constants/src/UserConstants';
import {runInAction} from 'mobx';
import {act, type ReactElement} from 'react';
import {createRoot, type Root} from 'react-dom/client';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

const owner = new User({
	id: '100000000000000001',
	username: 'lantern',
	discriminator: '0001',
	avatar: null,
	flags: 0,
} as any);
const other = new User({
	id: '100000000000000002',
	username: 'bob',
	discriminator: '0002',
	avatar: null,
	flags: 0,
} as any);

const names = (container: HTMLElement, selector: string) =>
	Array.from(container.querySelectorAll(selector)).map((el) => el.textContent);

describe('PersonaGallery', () => {
	let container: HTMLDivElement;
	let root: Root;

	beforeEach(() => {
		container = document.createElement('div');
		document.body.appendChild(container);
		root = createRoot(container);
		vi.clearAllMocks();
		mockCurrentUserId = owner.id;
		runInAction(() => {
			PersonaStore.reset();
			PersonaGalleryPrefs.setView('gallery');
		});
		mockDirectory.get.mockReturnValue({
			status: 'ready',
			list: {
				display_tag_text: 'LANTERN',
				display_tag_icon: null,
				personas: [
					{
						id: '200000000000000002',
						name: 'Wren',
						pronouns: 'she/her',
						bio: 'Keeps the **calendar**',
						visibility: 'public',
						avatar_hash: 'a1b2c3d4',
						banner_hash: 'e5f6a7b8',
					},
					{id: '200000000000000001', name: 'Ash', bio: 'Night-shift writer', visibility: 'public'},
				],
			},
		});
	});

	afterEach(() => {
		animate.now = false;
		act(() => root.unmount());
		container.remove();
		Relationships.removeRelationship(other.id);
		runInAction(() => PersonaBlocks.reset());
	});

	const render = async (user: User) => {
		await act(async () => {
			root.render(<PersonaGallery user={user} data-flx="persona.gallery-test.gallery" />);
		});
	};
	const typeSearch = async (value: string) => {
		const input = container.querySelector('input[type="text"]') as HTMLInputElement;
		await act(async () => {
			const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
			setter.call(input, value);
			input.dispatchEvent(new Event('input', {bubbles: true}));
		});
	};

	it("shows someone else's public personas by name, asks the shared directory, and searches", async () => {
		await render(other);

		expect(mockDirectory.ensure).toHaveBeenCalledWith(other.id);
		expect(names(container, '[data-flx="persona.gallery.card.name-text"]')).toEqual(['Ash', 'Wren']);
		expect(container.textContent).toContain('Keeps the calendar');
		expect(container.textContent).not.toContain('Recently used');

		await typeSearch('writer');
		expect(names(container, '[data-flx="persona.gallery.card.name-text"]')).toEqual(['Ash']);
	});

	it('shows one’s own personas as others see them until unlisted and private are switched on, without a request', async () => {
		runInAction(() => {
			PersonaStore.setPersonas([
				{id: '300000000000000001', name: 'Shown', visibility: 'public', persona_tags: [{prefix: 's:', suffix: ''}]},
				{id: '300000000000000002', name: 'Hidden', visibility: 'unlisted'},
				{id: '300000000000000003', name: 'Secret', visibility: 'private'},
			] as any);
			PersonaGalleryPrefs.setView('list');
		});
		await render(owner);

		expect(mockDirectory.ensure).not.toHaveBeenCalled();
		expect(names(container, '[data-flx="persona.gallery.row.name"]')).toEqual(['Shown']);
		expect(container.textContent).toContain('s:text');

		const toggle = container.querySelector('[data-flx="persona.gallery.owner-bar"] [role="switch"]') as HTMLElement;
		await act(async () => toggle.click());
		expect(names(container, '[data-flx="persona.gallery.row.name"]')).toEqual(['Hidden', 'Secret', 'Shown']);
		expect(container.textContent).toContain('Unlisted');
		expect(container.textContent).toContain('Private');
	});

	it('opens a persona in place and steps through the list in its order', async () => {
		await render(other);
		const first = container.querySelector('[data-flx="persona.gallery.card.button"]') as HTMLElement;
		await act(async () => first.click());

		expect(container.querySelector('[data-flx="persona.gallery.detail.name"]')?.textContent).toBe('Ash');
		expect(container.textContent).toContain('1 of 2');

		await act(async () => (container.querySelector('[data-flx="persona.gallery.detail.next"]') as HTMLElement).click());
		expect(container.querySelector('[data-flx="persona.gallery.detail.name"]')?.textContent).toBe('Wren');

		await act(async () => (container.querySelector('[data-flx="persona.gallery.detail.back"]') as HTMLElement).click());
		expect(names(container, '[data-flx="persona.gallery.card.name-text"]')).toEqual(['Ash', 'Wren']);
	});

	const openWrenOf = async (user: User) => {
		PersonaGalleryNav.request(user.id, '200000000000000002');
		await render(user);
		return container.querySelector('[data-flx="persona.gallery.detail.message"]') as HTMLButtonElement;
	};

	it('opens the account’s DM from Message on one of its personas', async () => {
		const message = await openWrenOf(other);
		expect(message.textContent).toBe('Message');

		await act(async () => message.click());

		expect(PrivateChannelCommands.openDMChannel).toHaveBeenCalledWith(other.id);
		expect(ModalCommands.push).not.toHaveBeenCalled();
	});

	it('says Open DM on a blocked account’s persona and asks before opening the DM (tyne-chat/tyne#1233)', async () => {
		Relationships.updateRelationship({id: other.id, type: RelationshipTypes.BLOCKED, since: '2026-01-01'});
		const message = await openWrenOf(other);
		expect(message.textContent).toBe('Open DM');

		await act(async () => message.click());

		expect(ModalCommands.push).toHaveBeenCalledTimes(1);
		expect(PrivateChannelCommands.openDMChannel).not.toHaveBeenCalled();
		const confirm = (
			vi.mocked(ModalCommands.push).mock.calls[0]![0] as unknown as () => ReactElement<{
				description: string;
				onPrimary: () => Promise<void>;
			}>
		)();
		expect(confirm.props.description).toContain('You blocked bob.');
		await act(async () => confirm.props.onPrimary());

		expect(PrivateChannelCommands.openDMChannel).toHaveBeenCalledWith(other.id);
	});

	it('puts Block in a "…" after Message, and a square Unblock while blocked, as on the account (tyne-chat/tyne#1234)', async () => {
		await openWrenOf(other);
		const actions = () =>
			[...container.querySelectorAll('[data-flx="persona.gallery.detail.actions"] button')].map((button) =>
				button.getAttribute('data-flx'),
			);
		expect(actions()).toEqual(['persona.gallery.detail.message', 'persona.gallery.detail.more-actions']);

		const more = container.querySelector<HTMLButtonElement>('[data-flx="persona.gallery.detail.more-actions"]');
		expect(more?.getAttribute('aria-label')).toBe('More actions');
		await act(async () => more?.click());
		expect(ContextMenuCommands.openFromElementBottomRight).toHaveBeenCalledTimes(1);

		await act(async () => {
			PersonaBlocks.setBlocks([{user_id: other.id, persona_id: '200000000000000002'}]);
		});
		expect(actions()).toEqual([
			'persona.gallery.detail.message',
			'persona.gallery.detail.unblock',
			'persona.gallery.detail.more-actions',
		]);
	});

	it('puts Message and "…" under the banner, beside the avatar, as on the account’s profile (tyne-chat/tyne#1234)', async () => {
		await openWrenOf(other);
		const row = container.querySelector('[data-flx="persona.gallery.detail.actions"]');
		const info = container.querySelector('[data-flx="persona.gallery.detail.info"]');

		expect(row?.previousElementSibling?.getAttribute('data-flx')).toBe('persona.gallery.detail.banner-wrap');
		expect(row?.nextElementSibling).toBe(info);
		expect(info?.contains(row ?? null)).toBe(false);
		expect(info?.querySelector('[data-flx="persona.gallery.detail.name"]')).not.toBeNull();
		expect(row?.querySelector('[data-flx="persona.gallery.detail.message"]')).not.toBeNull();
		expect(row?.querySelector('[data-flx="persona.gallery.detail.more-actions"]')).not.toBeNull();
	});

	it('sizes the avatar to the banner as the account’s profile window does, and keeps 80 on phones (tyne-chat/tyne#1234)', async () => {
		const measured = HTMLElement.prototype.getBoundingClientRect;
		const spy = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
			this: HTMLElement,
		) {
			return this.getAttribute('data-flx') === 'persona.gallery.detail.banner'
				? new DOMRect(0, 0, 632, 221.2)
				: measured.call(this);
		});
		const avatarSize = () =>
			Number(
				container
					.querySelector('[data-flx="persona.gallery.detail.avatar"] [data-flx-size]')
					?.getAttribute('data-flx-size'),
			);
		try {
			await openWrenOf(other);
			expect(avatarSize()).toBeCloseTo((120 * 632) / 600, 6);
			const body = container.querySelector('[data-flx="persona.gallery.detail.body"]') as HTMLElement;
			expect(body.style.getPropertyValue('--persona-detail-avatar-left')).toBe('1.05333rem');
			expect(container.querySelector('[data-flx="persona.gallery.detail.heading"]')?.textContent).toContain('she/her');

			PersonaGalleryNav.request(other.id, '200000000000000002');
			await act(async () => {
				root.render(<PersonaGallery user={other} isMobile data-flx="persona.gallery-test.gallery" />);
			});
			expect(avatarSize()).toBe(80);
		} finally {
			spy.mockRestore();
		}
	});

	it('lays a persona out as the account’s phone sheet on phones: round "…", then Message, then About me in a card (tyne-chat/tyne#1234)', async () => {
		PersonaGalleryNav.request(other.id, '200000000000000002');
		await act(async () => {
			root.render(<PersonaGallery user={other} isMobile data-flx="persona.gallery-test.gallery" />);
		});
		const query = (flx: string) => container.querySelector(`[data-flx="${flx}"]`) as HTMLElement | null;
		const topRight = () =>
			[...container.querySelectorAll('[data-flx="persona.gallery.detail.actions"] button')].map((button) =>
				button.getAttribute('data-flx'),
			);

		expect(topRight()).toEqual(['persona.gallery.detail.phone-more-actions']);
		expect(query('persona.gallery.detail.message')).toBeNull();
		expect(query('persona.gallery.detail.separator')).toBeNull();
		expect([...query('persona.gallery.detail.info')!.children].map((child) => child.getAttribute('data-flx'))).toEqual([
			'persona.gallery.detail.heading',
			'persona.gallery.detail.phone-buttons',
			'persona.gallery.detail.info-card',
		]);
		expect(query('persona.gallery.detail.phone-message')?.textContent).toBe('Message');
		const card = query('persona.gallery.detail.info-card')!;
		expect(card.querySelector('[data-flx="persona.gallery.detail.bio-header"]')?.textContent).toBe('About me');
		expect(card.querySelector('[data-flx="persona.gallery.detail.bio"]')?.textContent).toBe('Keeps the **calendar**');
		expect(card.querySelector('[data-flx="persona.gallery.detail.since"]')).not.toBeNull();

		// "…" opens the phone sheet with Block; while blocked, the round Unblock comes first.
		await act(async () => query('persona.gallery.detail.phone-more-actions')!.click());
		expect([...document.querySelectorAll('button')].some((button) => button.textContent === 'Block')).toBe(true);
		await act(async () => PersonaBlocks.setBlocks([{user_id: other.id, persona_id: '200000000000000002'}]));
		expect(topRight()).toEqual(['persona.gallery.detail.phone-unblock', 'persona.gallery.detail.phone-more-actions']);
	});

	it('gives one’s own persona the phone sheet’s wide Edit persona and no round buttons (tyne-chat/tyne#1234)', async () => {
		runInAction(() =>
			PersonaStore.setPersonas([{id: '300000000000000001', name: 'Shown', visibility: 'public'}] as any),
		);
		PersonaGalleryNav.request(owner.id, '300000000000000001');
		await act(async () => {
			root.render(<PersonaGallery user={owner} isMobile data-flx="persona.gallery-test.gallery" />);
		});

		expect(container.querySelectorAll('[data-flx="persona.gallery.detail.actions"] button')).toHaveLength(0);
		expect(container.querySelector('[data-flx="persona.gallery.detail.phone-edit"]')?.textContent).toBe('Edit persona');
		expect(container.querySelector('[data-flx="persona.gallery.detail.edit"]')).toBeNull();
		// No bio: the card holds only the date, as the account's holds Member since.
		expect(container.querySelector('[data-flx="persona.gallery.detail.bio-header"]')).toBeNull();
		expect(
			container.querySelector(
				'[data-flx="persona.gallery.detail.info-card"] [data-flx="persona.gallery.detail.since"]',
			),
		).not.toBeNull();
	});

	it('opens the persona a popout asked for', async () => {
		PersonaGalleryNav.request(other.id, '200000000000000002');
		await render(other);

		expect(container.querySelector('[data-flx="persona.gallery.detail.name"]')?.textContent).toBe('Wren');
		expect(PersonaGalleryNav.pendingPersona(other.id)).toBeNull();
	});

	it('offers Try again after a failed request, and does not ask by itself', async () => {
		mockDirectory.get.mockReturnValue({status: 'failed', list: null});
		await render(other);
		const ensureCalls = mockDirectory.ensure.mock.calls.length;
		const retry = container.querySelector('[data-flx="persona.gallery.retry"]') as HTMLElement;

		expect(retry).not.toBeNull();
		await act(async () => retry.click());
		expect(mockDirectory.retry).toHaveBeenCalledWith(other.id);
		expect(mockDirectory.ensure.mock.calls.length).toBe(ensureCalls);
	});

	it('expands to the whole profile window and folds back with the button or Escape', async () => {
		const modalRoot = document.createElement('div');
		modalRoot.setAttribute('data-flx', 'user.user-profile-modal.modal-root');
		document.body.appendChild(modalRoot);
		const modalContainer = document.createElement('div');
		modalRoot.appendChild(modalContainer);
		const modalReactRoot = createRoot(modalContainer);
		await act(async () => {
			modalReactRoot.render(<PersonaGallery user={other} data-flx="persona.gallery-test.gallery" />);
		});
		const query = (flx: string) => modalContainer.querySelector(`[data-flx="${flx}"]`) as HTMLElement | null;

		expect(query('persona.gallery.expanded-bar')).toBeNull();
		const expand = query('persona.gallery.expand')!;
		expect(query('persona.gallery.toolbar')?.lastElementChild?.contains(expand)).toBe(true);
		expand.focus();
		await act(async () => expand.click());
		expect(modalRoot.getAttribute('data-persona-gallery-expanded')).toBe('true');
		expect(modalRoot.getAttribute('data-persona-gallery-full-window')).toBe('true');
		expect(query('persona.gallery.expanded-bar')?.textContent).toContain('bob');
		expect(query('persona.gallery.expand')).toBeNull();
		// Restore takes Expand's place, last in the toolbar, and the slim bar has no button
		// (tyne-chat/tyne#589). It is the same button, so the keyboard's focus stays on it.
		const collapse = query('persona.gallery.collapse')!;
		expect(collapse).toBe(expand);
		expect(query('persona.gallery.toolbar')?.lastElementChild?.contains(collapse)).toBe(true);
		expect(query('persona.gallery.expanded-bar')?.querySelector('button')).toBeNull();
		expect(document.activeElement).toBe(collapse);

		await act(async () => collapse.click());
		expect(modalRoot.hasAttribute('data-persona-gallery-expanded')).toBe(false);
		expect(modalRoot.hasAttribute('data-persona-gallery-full-window')).toBe(false);

		await act(async () => query('persona.gallery.expand')!.click());
		expect(modalRoot.getAttribute('data-persona-gallery-full-window')).toBe('true');
		await act(async () => {
			window.dispatchEvent(new KeyboardEvent('keydown', {key: 'Escape', bubbles: true, cancelable: true}));
		});
		expect(modalRoot.hasAttribute('data-persona-gallery-expanded')).toBe(false);
		expect(modalRoot.hasAttribute('data-persona-gallery-full-window')).toBe(false);
		expect(query('persona.gallery.expanded-bar')).toBeNull();

		act(() => modalReactRoot.unmount());
		modalRoot.remove();
	});
	it('opens a persona asked for expanded, as its own profile, and folds back to the header (tyne-chat/tyne#702)', async () => {
		const modalRoot = document.createElement('div');
		modalRoot.setAttribute('data-flx', 'user.user-profile-modal.modal-root');
		document.body.appendChild(modalRoot);
		const modalContainer = document.createElement('div');
		modalRoot.appendChild(modalContainer);
		const modalReactRoot = createRoot(modalContainer);
		PersonaGalleryNav.request(other.id, '200000000000000002', {expanded: true});
		await act(async () => {
			modalReactRoot.render(<PersonaGallery user={other} data-flx="persona.gallery-test.gallery" />);
		});
		const query = (flx: string) => modalContainer.querySelector(`[data-flx="${flx}"]`) as HTMLElement | null;

		expect(query('persona.gallery.detail.name')?.textContent).toBe('Wren');
		expect(modalRoot.getAttribute('data-persona-gallery-expanded')).toBe('true');
		// Single-persona detail keeps the profile card's width; full-window is for the list (tyne-chat/tyne#825).
		expect(modalRoot.hasAttribute('data-persona-gallery-full-window')).toBe(false);
		expect(query('persona.gallery.expanded-bar')).not.toBeNull();
		await act(async () => query('persona.gallery.collapse')!.click());
		expect(modalRoot.hasAttribute('data-persona-gallery-expanded')).toBe(false);
		expect(query('persona.gallery.detail.name')?.textContent).toBe('Wren');
		act(() => modalReactRoot.unmount());

		// Without the flag (the Personas pill, the tab) the persona opens under the profile's header.
		const plainRoot = createRoot(modalContainer);
		PersonaGalleryNav.request(other.id, '200000000000000002');
		await act(async () => {
			plainRoot.render(<PersonaGallery user={other} data-flx="persona.gallery-test.gallery" />);
		});
		expect(query('persona.gallery.detail.name')?.textContent).toBe('Wren');
		expect(modalRoot.hasAttribute('data-persona-gallery-expanded')).toBe(false);
		expect(query('persona.gallery.expanded-bar')).toBeNull();

		act(() => plainRoot.unmount());
		modalRoot.remove();
	});

	it('does not expand on phones, where there is no expanded view', async () => {
		PersonaGalleryNav.request(other.id, '200000000000000002', {expanded: true});
		await act(async () => {
			root.render(<PersonaGallery user={other} isMobile data-flx="persona.gallery-test.gallery" />);
		});
		expect(container.querySelector('[data-flx="persona.gallery.detail.name"]')?.textContent).toBe('Wren');
		expect(container.querySelector('[data-flx="persona.gallery.expanded-bar"]')).toBeNull();
		expect(container.querySelector('[data-flx="persona.gallery.detail-wrap"]')?.className).toBe('');
	});

	it('opens a persona picked from the list expanded, on computers only (tyne-chat/tyne#702)', async () => {
		const modalRoot = document.createElement('div');
		modalRoot.setAttribute('data-flx', 'user.user-profile-modal.modal-root');
		document.body.appendChild(modalRoot);
		const modalContainer = document.createElement('div');
		modalRoot.appendChild(modalContainer);
		const modalReactRoot = createRoot(modalContainer);
		await act(async () => {
			modalReactRoot.render(<PersonaGallery user={other} data-flx="persona.gallery-test.gallery" />);
		});
		const query = (flx: string) => modalContainer.querySelector(`[data-flx="${flx}"]`) as HTMLElement | null;
		expect(modalRoot.hasAttribute('data-persona-gallery-expanded')).toBe(false);
		await act(async () => query('persona.gallery.card.button')!.click());
		expect(query('persona.gallery.detail.name')).not.toBeNull();
		expect(modalRoot.getAttribute('data-persona-gallery-expanded')).toBe('true');
		expect(modalRoot.hasAttribute('data-persona-gallery-full-window')).toBe(false);
		// Back to the list keeps expanded and fills the whole client window; Restore folds it.
		await act(async () => query('persona.gallery.detail.back')!.click());
		expect(modalRoot.getAttribute('data-persona-gallery-expanded')).toBe('true');
		expect(modalRoot.getAttribute('data-persona-gallery-full-window')).toBe('true');
		await act(async () => query('persona.gallery.collapse')!.click());
		expect(modalRoot.hasAttribute('data-persona-gallery-expanded')).toBe(false);
		expect(modalRoot.hasAttribute('data-persona-gallery-full-window')).toBe(false);
		act(() => modalReactRoot.unmount());
		modalRoot.remove();

		await act(async () => {
			root.render(<PersonaGallery user={other} isMobile data-flx="persona.gallery-test.gallery" />);
		});
		await act(async () => (container.querySelector('[data-flx="persona.gallery.card.button"]') as HTMLElement).click());
		expect(container.querySelector('[data-flx="persona.gallery.detail.name"]')).not.toBeNull();
		expect(container.querySelector('[data-flx="persona.gallery.expanded-bar"]')).toBeNull();
	});

	it('expands from an open persona too, and keeps it open', async () => {
		const modalRoot = document.createElement('div');
		modalRoot.setAttribute('data-flx', 'user.user-profile-modal.modal-root');
		document.body.appendChild(modalRoot);
		const modalContainer = document.createElement('div');
		modalRoot.appendChild(modalContainer);
		const modalReactRoot = createRoot(modalContainer);
		await act(async () => {
			modalReactRoot.render(<PersonaGallery user={other} data-flx="persona.gallery-test.gallery" />);
		});
		const query = (flx: string) => modalContainer.querySelector(`[data-flx="${flx}"]`) as HTMLElement | null;
		await act(async () => query('persona.gallery.card.button')!.click());
		// The button is last in the persona's nav row, after the arrows, in both states (tyne-chat/tyne#589).
		const lastInNav = () => query('persona.gallery.detail.nav')?.lastElementChild ?? null;

		// Picked from the list, it opens expanded (tyne-chat/tyne#702); fold it to start from the header.
		expect(lastInNav()?.querySelector('[data-flx="persona.gallery.collapse"]')).not.toBeNull();
		await act(async () => query('persona.gallery.collapse')!.click());
		expect(lastInNav()?.querySelector('[data-flx="persona.gallery.expand"]')).not.toBeNull();
		await act(async () => query('persona.gallery.expand')!.click());
		expect(modalRoot.getAttribute('data-persona-gallery-expanded')).toBe('true');
		expect(query('persona.gallery.expanded-bar')).not.toBeNull();
		expect(query('persona.gallery.expanded-bar')?.querySelector('button')).toBeNull();
		expect(query('persona.gallery.detail.name')?.textContent).toBe('Ash');
		expect(query('persona.gallery.expand')).toBeNull();
		expect(lastInNav()?.querySelector('[data-flx="persona.gallery.collapse"]')).not.toBeNull();

		await act(async () => query('persona.gallery.collapse')!.click());
		expect(modalRoot.hasAttribute('data-persona-gallery-expanded')).toBe(false);
		expect(query('persona.gallery.detail.name')?.textContent).toBe('Ash');
		expect(lastInNav()?.querySelector('[data-flx="persona.gallery.expand"]')).not.toBeNull();

		act(() => modalReactRoot.unmount());
		modalRoot.remove();
	});

	it('opens the avatar and banner menus on right-click in every view and in a persona, as profile cards do', async () => {
		const openFromEvent = vi.mocked(ContextMenuCommands.openFromEvent);
		// The variant of the menu each right-click opened ('avatar' or 'banner'), in order.
		const opened = () =>
			openFromEvent.mock.calls.map(([, renderMenu]) => (renderMenu({onClose: () => {}}) as any).props.variant);
		const rightClick = async (selector: string, index = 0) => {
			const target = container.querySelectorAll(selector)[index] as HTMLElement;
			await act(async () => {
				target.dispatchEvent(new MouseEvent('contextmenu', {bubbles: true, cancelable: true}));
			});
		};
		const show = async (view: 'gallery' | 'list' | 'avatars') => {
			runInAction(() => PersonaGalleryPrefs.setView(view));
			await render(other);
		};

		// Gallery, in name order. Ash has no pictures of its own: its avatar is the account's default one
		// and it has no banner, so neither has a menu, as on an account's profile card.
		await show('gallery');
		await rightClick('[data-flx="persona.gallery.card.avatar"]', 0);
		await rightClick('[data-flx="persona.gallery.card.banner"]', 0);
		expect(opened()).toEqual([]);
		await rightClick('[data-flx="persona.gallery.card.avatar"]', 1);
		await rightClick('[data-flx="persona.gallery.card.banner"]', 1);
		expect(opened()).toEqual(['avatar', 'banner']);

		openFromEvent.mockClear();
		await show('list');
		await rightClick('[data-flx="persona.gallery.row.avatar-menu-target"]', 1);
		await rightClick('[data-flx="persona.gallery.row.strip"]', 1);
		expect(opened()).toEqual(['avatar', 'banner']);

		openFromEvent.mockClear();
		await show('avatars');
		await rightClick('[data-flx="persona.gallery.tile.image"]', 1);
		expect(opened()).toEqual(['avatar']);

		openFromEvent.mockClear();
		await act(async () =>
			(container.querySelectorAll('[data-flx="persona.gallery.tile.button"]')[1] as HTMLElement).click(),
		);
		expect(container.querySelector('[data-flx="persona.gallery.detail.name"]')?.textContent).toBe('Wren');
		await rightClick('[data-flx="persona.gallery.detail.avatar"]');
		await rightClick('[data-flx="persona.gallery.detail.banner"]');
		expect(opened()).toEqual(['avatar', 'banner']);
	});

	it('scrolls the enclosing scroller back to the top when searching from further down the list (tyne-chat/tyne#825)', async () => {
		const scroller = document.createElement('div');
		scroller.setAttribute('data-fluxer-scroll-container', 'true');
		document.body.appendChild(scroller);
		const mount = document.createElement('div');
		scroller.appendChild(mount);
		const scrollerRoot = createRoot(mount);
		await act(async () => {
			scrollerRoot.render(<PersonaGallery user={other} data-flx="persona.gallery-test.gallery" />);
		});

		scroller.scrollTop = 420;
		const input = mount.querySelector('input[type="text"]') as HTMLInputElement;
		await act(async () => {
			const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
			setter.call(input, 'wren');
			input.dispatchEvent(new Event('input', {bubbles: true}));
		});
		expect(scroller.scrollTop).toBe(0);

		scroller.scrollTop = 200;
		const clear = mount.querySelector('[data-flx="persona.gallery.clear-search"]') as HTMLElement;
		await act(async () => clear.click());
		expect(scroller.scrollTop).toBe(0);

		act(() => scrollerRoot.unmount());
		scroller.remove();
	});

	it('offers the animated avatar and banner in every view, as on the account (tyne-chat/tyne#1219)', async () => {
		animate.now = true;
		mockDirectory.get.mockReturnValue({
			status: 'ready',
			list: {
				display_tag_text: null,
				display_tag_icon: null,
				personas: [
					{
						id: '200000000000000003',
						name: 'Fox',
						visibility: 'public',
						avatar_hash: 'a_2a7e2e86',
						banner_hash: 'a_eedd653d',
					},
				],
			},
		});
		const src = (flx: string) => (container.querySelector(`[data-flx="${flx}"]`) as HTMLImageElement).src;
		const banner = /banners\/[0-9]+\/a_eedd653d\.webp\?.*animated=true/;

		await render(other);
		expect(src('persona.gallery.card.banner-image')).toMatch(banner);

		act(() => PersonaGalleryPrefs.setView('list'));
		expect(src('persona.gallery.row.strip-image')).toMatch(banner);

		act(() => PersonaGalleryPrefs.setView('avatars'));
		expect(src('persona.gallery.tile.image')).toMatch(/avatars\/[0-9]+\/a_2a7e2e86\.webp\?.*animated=true/);
	});

	it("plays the open persona as the account's full profile does: avatar always, banner by GIF autoplay (tyne-chat/tyne#1219)", async () => {
		// jsdom's window never has focus, and pictures play only in an active window. Nothing hovers.
		const hasFocus = vi.spyOn(document, 'hasFocus').mockReturnValue(true);
		onTestFinished(() => hasFocus.mockRestore());
		mockDirectory.get.mockReturnValue({
			status: 'ready',
			list: {
				display_tag_text: null,
				display_tag_icon: null,
				personas: [
					{
						id: '200000000000000003',
						name: 'Fox',
						visibility: 'public',
						avatar_hash: 'a_2a7e2e86',
						banner_hash: 'a_eedd653d',
					},
				],
			},
		});
		PersonaGalleryNav.request(other.id, '200000000000000003');
		await render(other);
		const srcs = (flx: string) =>
			[...container.querySelectorAll(`[data-flx="${flx}"] img, img[data-flx="${flx}"]`)].map(
				(e) => (e as HTMLImageElement).src,
			);

		expect(srcs('persona.gallery.detail.avatar')).toEqual([expect.stringMatching(/a_2a7e2e86\.webp\?.*animated=true/)]);
		expect(srcs('persona.gallery.detail.banner-image')).toEqual([
			expect.stringMatching(/a_eedd653d\.webp\?.*animated=true/),
		]);
	});
});
