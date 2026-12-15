// SPDX-License-Identifier: AGPL-3.0-or-later
// @vitest-environment happy-dom

import {installVoiceMenuTestBootstrap} from '@app/features/ui/action_menu/items/__fixtures__/VoiceMenuTestBootstrap';
import type {User} from '@app/features/user/models/User';
import type {MessageSubprofileResponse} from '@fluxer/schema/src/domains/persona/PersonaSchemas';
import React, {act} from 'react';
import {createRoot, type Root} from 'react-dom/client';
import {afterEach, beforeEach, describe, expect, it, onTestFinished, vi} from 'vitest';

installVoiceMenuTestBootstrap();

// @ts-expect-error React act environment flag
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('@app/features/ui/action_menu/items/MediaMenuData', () => ({
	mediaMenuItemIds: {
		copy: 'copy',
		download: 'download',
		copyLink: 'copy-link',
		openLink: 'open-link',
		favorite: 'favorite',
		editAltText: 'edit-alt-text',
	},
	useMediaMenuData: vi.fn(),
}));

vi.mock('framer-motion', async () => {
	const actual = await vi.importActual<typeof import('framer-motion')>('framer-motion');
	return {
		...actual,
		motion: {
			div: React.forwardRef<HTMLDivElement, React.HTMLAttributes<HTMLDivElement>>((props, ref) => (
				<div ref={ref} data-flx="persona.persona-profile-mobile-sheet-test.div" {...props} />
			)),
			span: React.forwardRef<HTMLSpanElement, React.HTMLAttributes<HTMLSpanElement>>((props, ref) => (
				<span ref={ref} data-flx="persona.persona-profile-mobile-sheet-test.span" {...props} />
			)),
		},
	};
});

vi.mock('@lingui/core/macro', () => {
	const descriptor = (value: unknown): unknown => (typeof value === 'string' ? {message: value} : value);
	return {msg: descriptor, t: descriptor, plural: () => '', select: () => '', selectOrdinal: () => ''};
});

vi.mock('@lingui/react/macro', () => ({
	Trans: ({children}: {children?: React.ReactNode}) => <>{children}</>,
	useLingui: () => ({
		i18n: {
			_: (descriptor: {message?: string}, values?: Record<string, unknown>) => {
				let msg = descriptor?.message ?? '';
				if (values) {
					for (const [k, v] of Object.entries(values)) {
						msg = msg.replace(`{${k}}`, String(v));
					}
				}
				return msg;
			},
			locale: 'en',
		},
	}),
}));

vi.mock('@app/features/messaging/components/markdown', () => ({
	SafeMarkdown: ({content}: {content: string}) => (
		<div data-flx="persona.persona-profile-mobile-sheet-test.safe-markdown.div">{content}</div>
	),
}));

const mockOpenUserProfile = vi.fn();
vi.mock('@app/features/user/commands/UserProfileCommands', () => ({
	openUserProfile: (...args: Array<unknown>) => mockOpenUserProfile(...args),
}));

const mockOpenDMChannel = vi.fn();
vi.mock('@app/features/channel/commands/PrivateChannelCommands', () => ({
	openDMChannel: (...args: Array<unknown>) => mockOpenDMChannel(...args),
}));

vi.mock('@app/features/persona/commands/PersonaCommands', () => ({
	fetchPersonaProfile: vi.fn().mockResolvedValue({status: 'unavailable'}),
}));

// The blocked-DM confirmation is pushed as a modal (tyne-chat/tyne#1233); `modal` hands back its
// render function, so a test can read the confirmation's props.
const mockPushModal = vi.fn();
vi.mock('@app/features/ui/commands/ModalCommands', async (importOriginal) => ({
	...(await importOriginal<Record<string, unknown>>()),
	push: (...args: Array<unknown>) => mockPushModal(...args),
	modal: (render: unknown) => render,
}));

const {PersonaProfileMobileSheet} = await import('./PersonaProfileMobileSheet');
const {default: PersonaProfileMobile} = await import('../state/PersonaProfileMobile');
const PersonaCommands = await import('@app/features/persona/commands/PersonaCommands');
const {default: Relationships} = await import('@app/features/relationship/state/Relationships');
const {PersonaBlocks} = await import('@app/features/persona/state/PersonaBlocks');
const {RelationshipTypes} = await import('@fluxer/constants/src/UserConstants');

describe('PersonaProfileMobileSheet', () => {
	let container: HTMLDivElement;
	let root: Root;

	beforeEach(() => {
		container = document.createElement('div');
		document.body.appendChild(container);
		root = createRoot(container);
		PersonaProfileMobile.close();
		vi.clearAllMocks();
	});

	afterEach(() => {
		act(() => {
			root.unmount();
		});
		container.remove();
		document.body.replaceChildren();
		PersonaProfileMobile.close();
		Relationships.removeRelationship(mockUser.id);
		PersonaBlocks.reset();
		vi.clearAllMocks();
	});

	const mockUser = {
		id: '123456789012345678',
		username: 'testuser',
		tag: 'testuser#0001',
	} as unknown as User;

	const mockSubprofile: MessageSubprofileResponse = {
		id: 'sub_123',
		name: 'Caelum',
		avatar: null,
		display_tag_text: 'Starlight',
	};

	it('renders nothing when closed', () => {
		act(() => {
			root.render(
				<PersonaProfileMobileSheet data-flx="persona.persona-profile-mobile-sheet-test.persona-profile-mobile-sheet" />,
			);
		});

		expect(document.querySelector('[data-flx="persona.persona-profile-mobile-sheet.bottom-sheet"]')).toBeNull();
	});

	it('renders bottom sheet when opened with persona info', async () => {
		// Pronouns come from the profile, not from the persona beside a message.
		vi.mocked(PersonaCommands.fetchPersonaProfile).mockResolvedValueOnce({
			status: 'ready',
			profile: {
				id: mockSubprofile.id,
				name: mockSubprofile.name,
				avatar_hash: null,
				banner_hash: null,
				pronouns: 'they/them',
				color: null,
				avatar_color: null,
				bio: null,
				visibility: 'public',
			},
		});
		act(() => {
			root.render(
				<PersonaProfileMobileSheet data-flx="persona.persona-profile-mobile-sheet-test.persona-profile-mobile-sheet--2" />,
			);
		});

		act(() => {
			PersonaProfileMobile.open(mockSubprofile, mockUser, 'guild_456');
		});

		await act(async () => {
			await Promise.resolve();
		});

		const sheet = document.querySelector('[data-flx="persona.persona-profile-mobile-sheet.container"]');
		expect(sheet).not.toBeNull();

		const username = document.querySelector('[data-flx="persona.persona-profile-mobile-sheet.username"]');
		expect(username?.textContent).toBe('Caelum');

		const pronouns = document.querySelector('[data-flx="persona.persona-profile-mobile-sheet.pronouns"]');
		expect(pronouns?.textContent).toBe('they/them');

		const rootAccountButton = document.querySelector(
			'[data-flx="persona.persona-profile-mobile-sheet.root-account-button"]',
		);
		expect(rootAccountButton).not.toBeNull();
		expect(rootAccountButton?.textContent).toContain('@testuser');
	});

	it('plays an animated avatar all the time, as the account’s phone sheet does (tyne-chat/tyne#1219)', async () => {
		// jsdom's window never has focus, and pictures play only in an active window. Phones never hover.
		const hasFocus = vi.spyOn(document, 'hasFocus').mockReturnValue(true);
		onTestFinished(() => hasFocus.mockRestore());
		act(() => {
			root.render(
				<PersonaProfileMobileSheet data-flx="persona.persona-profile-mobile-sheet-test.persona-profile-mobile-sheet--animated" />,
			);
		});
		act(() => {
			PersonaProfileMobile.open({...mockSubprofile, avatar: 'a_2a7e2e86'}, mockUser, 'guild_456');
		});
		await act(async () => {
			await Promise.resolve();
		});

		const avatar = document.querySelector('[data-flx="persona.persona-profile-mobile-sheet.avatar-container"]');
		const srcs = [...(avatar?.querySelectorAll('img') ?? [])].map((img) => img.src);
		expect(srcs).toEqual([expect.stringMatching(/a_2a7e2e86\.webp\?.*animated=true/)]);
	});

	it('says the profile is private when the server refuses it as private', async () => {
		vi.mocked(PersonaCommands.fetchPersonaProfile).mockResolvedValueOnce({status: 'private'});
		act(() => {
			root.render(
				<PersonaProfileMobileSheet data-flx="persona.persona-profile-mobile-sheet-test.persona-profile-mobile-sheet--3" />,
			);
		});
		act(() => {
			PersonaProfileMobile.open({...mockSubprofile, id: 'sub_private'}, mockUser, 'guild_456');
		});
		await act(async () => {
			await Promise.resolve();
		});

		const notice = document.querySelector('[data-flx="persona.persona-profile-mobile-sheet.private-notice"]');
		expect(notice?.textContent).toBe('This persona’s profile is private.');
		expect(document.querySelector('[data-flx="persona.persona-profile-mobile-sheet.bio-section"]')).toBeNull();
	});

	it('navigates to main account profile on root account click and closes sheet', async () => {
		act(() => {
			root.render(
				<PersonaProfileMobileSheet data-flx="persona.persona-profile-mobile-sheet-test.persona-profile-mobile-sheet--4" />,
			);
		});

		act(() => {
			PersonaProfileMobile.open(mockSubprofile, mockUser, 'guild_456');
		});

		await act(async () => {
			await Promise.resolve();
		});

		const rootAccountButton = document.querySelector<HTMLButtonElement>(
			'[data-flx="persona.persona-profile-mobile-sheet.root-account-button"]',
		);
		expect(rootAccountButton).not.toBeNull();

		act(() => {
			rootAccountButton?.click();
		});

		expect(mockOpenUserProfile).toHaveBeenCalledWith('123456789012345678', 'guild_456');
		expect(PersonaProfileMobile.isOpen).toBe(false);
	});

	it('triggers direct message action on message button click', async () => {
		act(() => {
			root.render(
				<PersonaProfileMobileSheet data-flx="persona.persona-profile-mobile-sheet-test.persona-profile-mobile-sheet--5" />,
			);
		});

		act(() => {
			PersonaProfileMobile.open(mockSubprofile, mockUser, 'guild_456');
		});

		await act(async () => {
			await Promise.resolve();
		});

		const messageButton = document.querySelector<HTMLButtonElement>(
			'[data-flx="persona.persona-profile-mobile-sheet.action-card.message"]',
		);
		expect(messageButton).not.toBeNull();

		act(() => {
			messageButton?.click();
		});

		expect(mockOpenDMChannel).toHaveBeenCalledWith('123456789012345678');
		expect(PersonaProfileMobile.isOpen).toBe(false);
	});

	it('puts Block in a "…" at the top right, and a round Unblock while blocked, as the account’s sheet has (tyne-chat/tyne#1234)', async () => {
		act(() => {
			root.render(
				<PersonaProfileMobileSheet data-flx="persona.persona-profile-mobile-sheet-test.persona-profile-mobile-sheet--block" />,
			);
		});
		act(() => {
			PersonaProfileMobile.open(mockSubprofile, mockUser, 'guild_456');
		});
		await act(async () => {
			await Promise.resolve();
		});
		const topRight = () =>
			[...document.querySelectorAll('[data-flx="persona.persona-profile-mobile-sheet.actions-container"] button')].map(
				(button) => button.getAttribute('data-flx'),
			);

		expect(topRight()).toEqual([
			'persona.persona-profile-mobile-sheet.action-button.message',
			'persona.persona-profile-mobile-sheet.action-button.more-actions',
		]);
		expect(document.querySelector('[data-flx="persona.persona-profile-mobile-sheet.action-card.block"]')).toBeNull();

		await act(async () => {
			document
				.querySelector<HTMLButtonElement>(
					'[data-flx="persona.persona-profile-mobile-sheet.action-button.more-actions"]',
				)
				?.click();
		});
		const blockItem = [...document.querySelectorAll('button')].find((button) => button.textContent === 'Block');
		expect(blockItem).toBeDefined();

		await act(async () => {
			PersonaBlocks.setBlocks([{user_id: mockUser.id, persona_id: mockSubprofile.id}]);
		});
		expect(topRight()).toEqual([
			'persona.persona-profile-mobile-sheet.action-button.message',
			'persona.persona-profile-mobile-sheet.action-button.unblock',
			'persona.persona-profile-mobile-sheet.action-button.more-actions',
		]);
	});

	it('says Open DM on a blocked account’s persona and asks before opening the DM (tyne-chat/tyne#1233)', async () => {
		Relationships.updateRelationship({id: mockUser.id, type: RelationshipTypes.BLOCKED, since: '2026-01-01'});
		act(() => {
			root.render(
				<PersonaProfileMobileSheet data-flx="persona.persona-profile-mobile-sheet-test.persona-profile-mobile-sheet--blocked" />,
			);
		});

		act(() => {
			PersonaProfileMobile.open(mockSubprofile, mockUser, 'guild_456');
		});

		await act(async () => {
			await Promise.resolve();
		});

		const messageButton = document.querySelector<HTMLButtonElement>(
			'[data-flx="persona.persona-profile-mobile-sheet.action-card.message"]',
		);
		expect(messageButton?.textContent).toBe('Open DM');

		act(() => {
			messageButton?.click();
		});

		expect(mockPushModal).toHaveBeenCalledTimes(1);
		expect(mockOpenDMChannel).not.toHaveBeenCalled();
		expect(PersonaProfileMobile.isOpen).toBe(true);

		const confirm = (
			mockPushModal.mock.calls[0]![0] as () => React.ReactElement<{
				description: string;
				primaryText: string;
				onPrimary: () => Promise<void>;
			}>
		)();
		expect(confirm.props.description).toContain('You blocked');
		expect(confirm.props.primaryText).toBe('Open DM');
		await act(async () => {
			await confirm.props.onPrimary();
		});

		expect(mockOpenDMChannel).toHaveBeenCalledWith('123456789012345678');
		expect(PersonaProfileMobile.isOpen).toBe(false);
	});
});
