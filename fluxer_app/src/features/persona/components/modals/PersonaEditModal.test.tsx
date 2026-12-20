// SPDX-License-Identifier: AGPL-3.0-or-later
// @vitest-environment happy-dom

import {afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi} from 'vitest';

await vi.hoisted(async () => {
	const {installVoiceMenuTestBootstrap} = await import(
		'@app/features/ui/action_menu/items/__fixtures__/VoiceMenuTestBootstrap'
	);
	installVoiceMenuTestBootstrap();
});

import {runInAction} from 'mobx';
import React, {act} from 'react';
import {createRoot, type Root} from 'react-dom/client';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('framer-motion', async () => {
	const actual = await vi.importActual<typeof import('framer-motion')>('framer-motion');
	return {
		...actual,
		motion: {
			div: React.forwardRef<HTMLDivElement, React.HTMLAttributes<HTMLDivElement>>((props, ref) => (
				<div ref={ref} data-flx="persona.persona-edit-modal-test.div" {...props} />
			)),
			span: React.forwardRef<HTMLSpanElement, React.HTMLAttributes<HTMLSpanElement>>((props, ref) => (
				<span ref={ref} data-flx="persona.persona-edit-modal-test.span" {...props} />
			)),
		},
		AnimatePresence: ({children}: {children?: React.ReactNode}) => <>{children}</>,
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
				let msg = descriptor?.message ?? '';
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

const mockCurrentUser = {
	id: '100000000000000001',
	username: 'alice',
	discriminator: '0001',
	avatar: null,
	avatarColor: 1,
	flags: 0,
};

vi.mock('@app/features/user/state/Users', () => ({
	default: {
		getCurrentUser: vi.fn(() => mockCurrentUser),
		get currentUser() {
			return mockCurrentUser;
		},
	},
}));

vi.mock('@app/features/persona/commands/PersonaCommands', () => ({
	createPersona: vi.fn().mockResolvedValue({id: '100000000000000099', name: 'New Persona'}),
	updatePersona: vi.fn().mockResolvedValue(undefined),
	deletePersona: vi.fn().mockResolvedValue(undefined),
	uploadPersonaImage: vi.fn(),
	personaErrorMessage: vi.fn((_err: unknown, fallback: string) => fallback),
}));

// Upstream's uploaders open a file picker and a cropper; these hand the editor a picked image directly.
vi.mock('@app/features/user/components/modals/tabs/my_profile_tab/AvatarUploader', () => ({
	AvatarUploader: ({onAvatarChange}: {onAvatarChange: (base64: string) => void}) => (
		<button
			type="button"
			onClick={() => onAvatarChange('data:image/png;base64,AVATAR')}
			data-flx="persona.persona-edit-modal-test.pick-avatar"
		/>
	),
}));
vi.mock('@app/features/user/components/modals/tabs/my_profile_tab/BannerUploader', () => ({
	BannerUploader: ({onBannerChange}: {onBannerChange: (base64: string) => void}) => (
		<button
			type="button"
			onClick={() => onBannerChange('data:image/png;base64,BANNER')}
			data-flx="persona.persona-edit-modal-test.pick-banner"
		/>
	),
}));

vi.mock('@app/features/ui/commands/ToastCommands', () => ({
	createToast: vi.fn(),
}));

vi.mock('@app/features/ui/commands/ModalCommands', () => ({
	push: vi.fn((modalFn) => (typeof modalFn === 'function' ? modalFn() : modalFn)),
	pushWithKey: vi.fn(),
	popWithKey: vi.fn(),
	modal: vi.fn((fn) => fn),
}));

vi.mock('@app/features/user/utils/NicknameUtils', async (importOriginal) => {
	const actual = await importOriginal<Record<string, unknown>>();
	return {
		...actual,
		getNickname: vi.fn((user: {username: string}) => user.username),
		formatNicknameForStreamerMode: vi.fn((nick: string) => nick),
		formatTagForStreamerMode: vi.fn((tag: string) => tag),
	};
});

vi.mock('@app/features/messaging/components/markdown', () => ({
	SafeMarkdown: ({content}: {content?: string}) => (
		<div data-testid="markdown" data-flx="persona.persona-edit-modal-test.safe-markdown.markdown">
			{content}
		</div>
	),
}));

import * as PersonaCommands from '@app/features/persona/commands/PersonaCommands';
import {PersonaEditModal} from '@app/features/persona/components/modals/PersonaEditModal';
import {PersonaEditDrafts} from '@app/features/persona/state/PersonaEditDrafts';
import {PersonaStore} from '@app/features/persona/state/PersonaStore';
import {PERSONA_EDIT_DRAFTS_STORAGE_KEY} from '@app/features/platform/state/ForkPersistentStorageKeys';
import {awaitHydration} from '@app/features/platform/utils/MobXPersistence';
import * as ModalCommands from '@app/features/ui/commands/ModalCommands';
import * as ToastCommands from '@app/features/ui/commands/ToastCommands';
import Modal from '@app/features/ui/state/Modal';
import {forkTopModalRefusesPop} from '@app/features/ui/unsaved_changes/ForkModalCloseGuards';
import {forkIsQuestionAboutModalBelow} from '@app/features/ui/unsaved_changes/ForkModalStackVisibility';
import {ModalStackContext, UNSTACKED_MODAL_CONTEXT} from '@app/features/ui/utils/ModalStackContext';

/** Answers the discard question that the last Reset or Cancel asked with "Discard changes" (tyne-chat/tyne#1258). */
async function confirmDiscard(): Promise<void> {
	const [render] =
		vi.mocked(ModalCommands.pushWithKey).mock.calls.findLast(([, key]) => forkIsQuestionAboutModalBelow(key)) ?? [];
	const pushed = (render as unknown as (() => React.ReactElement<{onDiscard?: () => void}>) | undefined)?.();
	expect(pushed?.props.onDiscard).toBeTypeOf('function');
	await act(async () => {
		pushed?.props.onDiscard?.();
	});
}

describe('PersonaEditModal Component', () => {
	let container: HTMLDivElement;
	let root: Root;

	beforeAll(async () => {
		await awaitHydration(PERSONA_EDIT_DRAFTS_STORAGE_KEY);
		await vi.waitFor(() => expect(PersonaEditDrafts.hydrated).toBe(true));
	});

	beforeEach(() => {
		container = document.createElement('div');
		document.body.appendChild(container);
		root = createRoot(container);
		vi.clearAllMocks();
		runInAction(() => {
			PersonaStore.reset();
		});
		// Every test types into an editor and unmounts it, which keeps a draft (tyne-chat/tyne#1267).
		PersonaEditDrafts.clear();
	});

	afterEach(() => {
		act(() => {
			root.unmount();
		});
		container.remove();
		document.body.innerHTML = '';
	});

	it('renders in create mode with empty form and creates a persona upon submit', async () => {
		const onClose = vi.fn();

		await act(async () => {
			root.render(<PersonaEditModal onClose={onClose} data-flx="persona.persona-edit-modal-test.persona-edit-modal" />);
		});

		expect(document.body.textContent).toContain('New Persona');
		// Delete button should not exist in create mode
		expect(document.body.querySelector('[aria-label="Delete persona"]')).toBeNull();

		const nameInput = document.body.querySelector(
			'[data-flx="persona.persona-edit-modal.input.name"]',
		) as HTMLInputElement;
		expect(nameInput).not.toBeNull();

		// Type persona name
		await act(async () => {
			const nativeInputValueSetter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')?.set;
			nativeInputValueSetter?.call(nameInput, 'Sparkle');
			nameInput.dispatchEvent(new Event('input', {bubbles: true}));
		});

		// Unsaved changes banner should now be visible with save button
		const saveButton = document.body.querySelector(
			'[data-flx="persona.persona-edit-modal.button.save"]',
		) as HTMLButtonElement | null;
		expect(saveButton).not.toBeNull();

		await act(async () => {
			saveButton?.click();
		});

		expect(PersonaCommands.createPersona).toHaveBeenCalledWith(
			expect.objectContaining({
				name: 'Sparkle',
				visibility: 'unlisted',
			}),
		);
		expect(ToastCommands.createToast).toHaveBeenCalledWith(
			expect.objectContaining({
				type: 'success',
			}),
		);
		expect(onClose).toHaveBeenCalledTimes(1);
	});

	it('renders in edit mode, prepopulates data, and updates persona upon submit', async () => {
		const onClose = vi.fn();
		const existingPersona = {
			id: '100000000000000088',
			name: 'Existing Persona',
			pronouns: 'they/them',
			bio: 'Existing bio description',
			visibility: 'public' as const,
			persona_tags: [{prefix: '<', suffix: '>'}],
		} as any;

		runInAction(() => {
			PersonaStore.setPersonas([existingPersona]);
		});

		await act(async () => {
			root.render(
				<PersonaEditModal
					persona={existingPersona}
					onClose={onClose}
					data-flx="persona.persona-edit-modal-test.persona-edit-modal--2"
				/>,
			);
		});

		expect(document.body.textContent).toContain('Existing Persona');

		// Delete button should exist in edit mode
		const deleteBtn = document.body.querySelector('[aria-label="Delete persona"]') as HTMLButtonElement | null;
		expect(deleteBtn).not.toBeNull();

		// Change pronouns
		const pronounsInput = document.body.querySelector(
			'[data-flx="persona.persona-edit-modal.input.pronouns"]',
		) as HTMLInputElement;
		expect(pronounsInput).not.toBeNull();
		expect(pronounsInput.value).toBe('they/them');

		await act(async () => {
			const nativeInputValueSetter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')?.set;
			nativeInputValueSetter?.call(pronounsInput, 'she/her');
			pronounsInput.dispatchEvent(new Event('input', {bubbles: true}));
		});

		const saveButton = document.body.querySelector(
			'[data-flx="persona.persona-edit-modal.button.save"]',
		) as HTMLButtonElement | null;
		expect(saveButton).not.toBeNull();

		await act(async () => {
			saveButton?.click();
		});

		// Only the field changed here (tyne-chat/tyne#1268).
		expect(PersonaCommands.updatePersona).toHaveBeenCalledWith(existingPersona.id, {pronouns: 'she/her'});
		expect(ToastCommands.createToast).toHaveBeenCalledWith(
			expect.objectContaining({
				type: 'success',
			}),
		);
		expect(onClose).toHaveBeenCalledTimes(1);
	});

	// tyne-chat/tyne#1268: Save sent every field as the editor had it when it opened, so a bio changed on
	// another device since was put back by a pronouns change saved here.
	it('sends only the fields changed here, so changes made elsewhere since it opened stay', async () => {
		const onClose = vi.fn();
		const opened = {
			id: '100000000000000089',
			name: 'Lyra',
			pronouns: 'they/them',
			bio: 'Bio as it was',
			visibility: 'public' as const,
			persona_tags: [{prefix: 'l:', suffix: ''}],
			signature_emojis: [{id: null, name: '🌙', animated: null}],
		} as any;
		runInAction(() => {
			PersonaStore.setPersonas([opened]);
		});
		const render = async (persona: any) => {
			await act(async () => {
				root.render(
					<PersonaEditModal
						persona={persona}
						onClose={onClose}
						data-flx="persona.persona-edit-modal-test.persona-edit-modal--elsewhere"
					/>,
				);
			});
		};
		await render(opened);

		// Changed on another device while the editor is open.
		const elsewhere = {...opened, bio: 'Bio written on the phone', persona_tags: [{prefix: 'ly:', suffix: ''}]};
		runInAction(() => {
			PersonaStore.setPersonas([elsewhere]);
		});
		await render(elsewhere);

		const pronounsInput = document.body.querySelector(
			'[data-flx="persona.persona-edit-modal.input.pronouns"]',
		) as HTMLInputElement;
		await act(async () => {
			Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')?.set?.call(pronounsInput, 'she/her');
			pronounsInput.dispatchEvent(new Event('input', {bubbles: true}));
		});
		await act(async () => {
			(document.body.querySelector('[data-flx="persona.persona-edit-modal.button.save"]') as HTMLButtonElement).click();
		});

		expect(PersonaCommands.updatePersona).toHaveBeenCalledTimes(1);
		expect(PersonaCommands.updatePersona).toHaveBeenCalledWith(opened.id, {pronouns: 'she/her'});
		expect(onClose).toHaveBeenCalledTimes(1);
	});

	it("saves the switch for not matching the persona's tags", async () => {
		const existingPersona = {id: '100000000000000088', name: 'Existing Persona', auto_tag_disabled: false} as any;
		runInAction(() => {
			PersonaStore.setPersonas([existingPersona]);
		});
		await act(async () => {
			root.render(
				<PersonaEditModal
					persona={existingPersona}
					onClose={vi.fn()}
					data-flx="persona.persona-edit-modal-test.persona-edit-modal--auto-tag"
				/>,
			);
		});
		const saveButton = () =>
			document.body.querySelector('[data-flx="persona.persona-edit-modal.button.save"]') as HTMLButtonElement | null;
		expect(saveButton()).toBeNull();

		const toggle = document.body.querySelector('[role="switch"]') as HTMLElement;
		expect(toggle.getAttribute('aria-checked')).toBe('false');
		await act(async () => {
			toggle.click();
		});
		await act(async () => {
			saveButton()?.click();
		});

		expect(PersonaCommands.updatePersona).toHaveBeenCalledWith(existingPersona.id, {auto_tag_disabled: true});
	});

	it('shows the saved value of the switch and can turn it off', async () => {
		const existingPersona = {id: '100000000000000088', name: 'Existing Persona', auto_tag_disabled: true} as any;
		runInAction(() => {
			PersonaStore.setPersonas([existingPersona]);
		});
		await act(async () => {
			root.render(
				<PersonaEditModal
					persona={existingPersona}
					onClose={vi.fn()}
					data-flx="persona.persona-edit-modal-test.persona-edit-modal--auto-tag-on"
				/>,
			);
		});
		const toggle = document.body.querySelector('[role="switch"]') as HTMLElement;
		expect(toggle.getAttribute('aria-checked')).toBe('true');
		await act(async () => {
			toggle.click();
		});
		await act(async () => {
			(document.body.querySelector('[data-flx="persona.persona-edit-modal.button.save"]') as HTMLButtonElement).click();
		});

		expect(PersonaCommands.updatePersona).toHaveBeenCalledWith(existingPersona.id, {auto_tag_disabled: false});
	});

	it('resets form data when reset button is clicked', async () => {
		const onClose = vi.fn();
		const existingPersona = {
			id: '100000000000000088',
			name: 'Existing Persona',
			pronouns: 'they/them',
		} as any;

		await act(async () => {
			root.render(
				<PersonaEditModal
					persona={existingPersona}
					onClose={onClose}
					data-flx="persona.persona-edit-modal-test.persona-edit-modal--3"
				/>,
			);
		});

		const pronounsInput = document.body.querySelector(
			'[data-flx="persona.persona-edit-modal.input.pronouns"]',
		) as HTMLInputElement;
		expect(pronounsInput).not.toBeNull();

		await act(async () => {
			const nativeInputValueSetter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')?.set;
			nativeInputValueSetter?.call(pronounsInput, 'he/him');
			pronounsInput.dispatchEvent(new Event('input', {bubbles: true}));
		});

		expect(pronounsInput.value).toBe('he/him');

		const resetBtn = document.body.querySelector(
			'[data-flx="persona.persona-edit-modal.button.reset"]',
		) as HTMLButtonElement | null;
		expect(resetBtn).not.toBeNull();

		await act(async () => {
			resetBtn?.click();
		});

		// Reset asks first; the edit stays until the question is answered with Discard.
		expect(ModalCommands.pushWithKey).toHaveBeenCalledTimes(1);
		expect(pronounsInput.value).toBe('he/him');
		await confirmDiscard();
		expect(pronounsInput.value).toBe('they/them');
	});

	it('handles delete persona confirmation and deletion', async () => {
		const onClose = vi.fn();
		const existingPersona = {
			id: '100000000000000088',
			name: 'Persona to Delete',
		} as any;

		await act(async () => {
			root.render(
				<PersonaEditModal
					persona={existingPersona}
					onClose={onClose}
					data-flx="persona.persona-edit-modal-test.persona-edit-modal--4"
				/>,
			);
		});

		const deleteBtn = document.body.querySelector('[aria-label="Delete persona"]') as HTMLButtonElement | null;
		expect(deleteBtn).not.toBeNull();

		await act(async () => {
			deleteBtn?.click();
		});

		// ModalCommands.push should have been called with confirmation modal
		expect(ModalCommands.push).toHaveBeenCalledTimes(1);
	});

	it('renders signature emoji chips from existing persona and allows removal', async () => {
		const onClose = vi.fn();
		const existingPersona = {
			id: '100000000000000099',
			name: 'Fox Persona',
			signature_emojis: [{name: '🦊'}, {name: '⭐'}],
		} as any;

		await act(async () => {
			root.render(
				<PersonaEditModal
					persona={existingPersona}
					onClose={onClose}
					data-flx="persona.persona-edit-modal-test.persona-edit-modal--5"
				/>,
			);
		});

		// Verify signature emoji chips are rendered
		expect(document.body.textContent).toContain('🦊');
		expect(document.body.textContent).toContain('⭐');

		const removeBtns = document.body.querySelectorAll('[aria-label="Remove signature emoji"]');
		expect(removeBtns.length).toBe(2);

		// Remove the first emoji (🦊)
		await act(async () => {
			(removeBtns[0] as HTMLElement).click();
		});

		// Only ⭐ should remain
		const remainingRemoveBtns = document.body.querySelectorAll('[aria-label="Remove signature emoji"]');
		expect(remainingRemoveBtns.length).toBe(1);
	});

	// Prefix 'a:::' with suffix 'b' and prefix 'a' with suffix ':::b' are different tags; the check once
	// joined them with ':::' and saw the same key.
	it('does not take tags containing the old separator for duplicates', async () => {
		await act(async () => {
			root.render(
				<PersonaEditModal onClose={vi.fn()} data-flx="persona.persona-edit-modal-test.persona-edit-modal--colons" />,
			);
		});
		const type = async (input: HTMLInputElement, value: string) => {
			await act(async () => {
				Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')?.set?.call(input, value);
				input.dispatchEvent(new Event('input', {bubbles: true}));
			});
		};
		const click = async (flx: string) => {
			await act(async () => {
				(document.body.querySelector(`[data-flx="${flx}"]`) as HTMLButtonElement).click();
			});
		};
		const prefixes = () =>
			document.body.querySelectorAll<HTMLInputElement>(
				'[data-flx="persona.persona-edit-modal.tag-input.tag-change.text"]',
			);
		const suffixes = () =>
			document.body.querySelectorAll<HTMLInputElement>(
				'[data-flx="persona.persona-edit-modal.tag-input.tag-change.text--2"]',
			);

		await type(document.body.querySelector('[data-flx="persona.persona-edit-modal.input.name"]')!, 'Colons');
		await type(prefixes()[0], 'a:::');
		await type(suffixes()[0], 'b');
		await click('persona.persona-edit-modal.button.add-tag-row');
		await type(prefixes()[1], 'a');
		await type(suffixes()[1], ':::b');
		await click('persona.persona-edit-modal.button.save');

		expect(PersonaCommands.createPersona).toHaveBeenCalledWith(
			expect.objectContaining({
				persona_tags: [
					{prefix: 'a:::', suffix: 'b'},
					{prefix: 'a', suffix: ':::b'},
				],
			}),
		);
	});

	// Like upstream's profile fields, each input stops at the server's limit (tyne#160, M4-12).
	it('limits proxy tag prefixes and suffixes to 32 characters', async () => {
		await act(async () => {
			root.render(
				<PersonaEditModal
					onClose={vi.fn()}
					data-flx="persona.persona-edit-modal-test.persona-edit-modal--tag-limits"
				/>,
			);
		});

		for (const flx of [
			'persona.persona-edit-modal.tag-input.tag-change.text',
			'persona.persona-edit-modal.tag-input.tag-change.text--2',
		]) {
			const input = document.body.querySelector(`[data-flx="${flx}"]`) as HTMLInputElement | null;
			expect(input).not.toBeNull();
			expect(input?.maxLength).toBe(32);
		}
	});

	// Like upstream's profile editor, a picked image is only uploaded on Save (tyne#160, M4-6).
	describe('picked images', () => {
		const existingPersona = {id: '100000000000000088', name: 'Existing Persona', pronouns: 'they/them'} as any;
		const click = async (flx: string) => {
			const el = document.body.querySelector(`[data-flx="${flx}"]`) as HTMLButtonElement | null;
			expect(el).not.toBeNull();
			await act(async () => {
				el?.click();
			});
		};
		const render = async (onClose = vi.fn()) => {
			await act(async () => {
				root.render(
					<PersonaEditModal
						persona={existingPersona}
						onClose={onClose}
						data-flx="persona.persona-edit-modal-test.persona-edit-modal--images"
					/>,
				);
			});
			return onClose;
		};

		it('uploads a picked avatar only on Save, then saves its hash', async () => {
			vi.mocked(PersonaCommands.uploadPersonaImage).mockResolvedValue({hash: 'avatarhash', avatarColor: 0x123456});
			const onClose = await render();

			await click('persona.persona-edit-modal-test.pick-avatar');
			expect(PersonaCommands.uploadPersonaImage).not.toHaveBeenCalled();

			await click('persona.persona-edit-modal.button.save');

			expect(PersonaCommands.uploadPersonaImage).toHaveBeenCalledTimes(1);
			expect(PersonaCommands.uploadPersonaImage).toHaveBeenCalledWith('avatar', 'data:image/png;base64,AVATAR');
			expect(PersonaCommands.updatePersona).toHaveBeenCalledWith(existingPersona.id, {
				avatar_hash: 'avatarhash',
				avatar_color: 0x123456,
			});
			expect(onClose).toHaveBeenCalledTimes(1);
		});

		it('drops a picked image on Reset without uploading it', async () => {
			await render();

			await click('persona.persona-edit-modal-test.pick-banner');
			await click('persona.persona-edit-modal.button.reset');
			await confirmDiscard();

			expect(document.body.querySelector('[data-flx="persona.persona-edit-modal.button.reset"]')).toBeNull();
			expect(PersonaCommands.uploadPersonaImage).not.toHaveBeenCalled();
		});

		it('saves nothing when an upload fails, and does not upload a stored image again', async () => {
			let bannerAttempts = 0;
			vi.mocked(PersonaCommands.uploadPersonaImage).mockImplementation(async (kind) => {
				if (kind === 'avatar') return {hash: 'avatarhash', avatarColor: null};
				bannerAttempts++;
				if (bannerAttempts === 1) throw new Error('offline');
				return {hash: 'bannerhash', avatarColor: null};
			});
			const onClose = await render();
			await click('persona.persona-edit-modal-test.pick-avatar');
			await click('persona.persona-edit-modal-test.pick-banner');

			await click('persona.persona-edit-modal.button.save');

			expect(PersonaCommands.updatePersona).not.toHaveBeenCalled();
			expect(onClose).not.toHaveBeenCalled();
			expect(ToastCommands.createToast).toHaveBeenCalledWith(expect.objectContaining({type: 'error'}));

			await click('persona.persona-edit-modal.button.save');

			expect(vi.mocked(PersonaCommands.uploadPersonaImage).mock.calls.map(([kind]) => kind)).toEqual([
				'avatar',
				'banner',
				'banner',
			]);
			expect(PersonaCommands.updatePersona).toHaveBeenCalledTimes(1);
			expect(PersonaCommands.updatePersona).toHaveBeenCalledWith(existingPersona.id, {
				avatar_hash: 'avatarhash',
				avatar_color: null,
				banner_hash: 'bannerhash',
			});
			expect(onClose).toHaveBeenCalledTimes(1);
		});

		// tyne-chat/tyne#1219: the preview showed only the still frame of a stored GIF, so a picked GIF
		// stopped moving once saved.
		it('previews a stored animated avatar and banner animated', async () => {
			const animatedPersona = {...existingPersona, avatar_hash: 'a_2a7e2e86', banner_hash: 'a_eedd653d'};
			await act(async () => {
				root.render(
					<PersonaEditModal
						persona={animatedPersona}
						onClose={vi.fn()}
						data-flx="persona.persona-edit-modal-test.persona-edit-modal--animated"
					/>,
				);
			});

			const html = document.body.innerHTML;
			expect(html).toMatch(/avatars\/[0-9]+\/a_2a7e2e86\.webp\?[^"]*animated=true/);
			expect(html).toMatch(/banners\/[0-9]+\/a_eedd653d\.webp\?[^"]*animated=true/);
		});
	});

	describe('duplicating a persona (tyne-chat/tyne#599)', () => {
		const lyra = {
			id: '100000000000000077',
			name: 'Lyra',
			aliases: ['Lyre'],
			pronouns: 'she/they',
			bio: 'Night owl, stargazer.',
			visibility: 'public' as const,
			avatar_hash: '0a1b2c3d',
			avatar_color: 0x26225e,
			banner_hash: 'a_4e5f6a7b',
			color: 0x7b6cf6,
			auto_tag_disabled: true,
			persona_tags: [{prefix: 'Ly:'}, {prefix: '[', suffix: ']'}],
			signature_emojis: [{id: null, name: '🌙', animated: null}],
		} as any;
		const query = (flx: string) => document.body.querySelector(`[data-flx="${flx}"]`) as HTMLElement | null;
		const click = async (flx: string) => {
			await act(async () => {
				query(flx)?.click();
			});
		};
		const renderCopy = async (onClose = vi.fn()) => {
			await act(async () => {
				root.render(
					<PersonaEditModal
						copyOf={lyra}
						onClose={onClose}
						data-flx="persona.persona-edit-modal-test.persona-edit-modal--copy"
					/>,
				);
			});
			return onClose;
		};

		beforeEach(() => {
			runInAction(() => {
				PersonaStore.setPersonas([lyra, {id: '100000000000000078', name: 'Lyra (2)'} as any]);
			});
		});

		it('starts as a copy under the next free number, with no tags or signature emojis', async () => {
			await renderCopy();

			expect(query('persona.persona-edit-modal.copy-banner-text')?.textContent).toBe('Copy of Lyra');
			// The badge on the preview's banner tells the copy from the persona it came from.
			expect(query('persona.persona-edit-modal.copy-preview-badge')?.textContent).toBe('New Persona');
			expect((query('persona.persona-edit-modal.input.name') as HTMLInputElement).value).toBe('Lyra (3)');
			expect((query('persona.persona-edit-modal.input.pronouns') as HTMLInputElement).value).toBe('she/they');
			expect(
				document.body.querySelectorAll('[data-flx="persona.persona-edit-modal.tag-input.tag-change.text"]'),
			).toHaveLength(1);
			expect((query('persona.persona-edit-modal.tag-input.tag-change.text') as HTMLInputElement).value).toBe('');
			expect(query('persona.persona-edit-modal.signature-emoji-chip.signature-emoji-chip')).toBeNull();
			// Neither the edit's bar nor its actions on the saved persona.
			expect(query('persona.persona-edit-modal.button.save')).toBeNull();
			expect(query('persona.persona-edit-modal.button.duplicate-persona')).toBeNull();
			expect(document.body.querySelector('[aria-label="Delete persona"]')).toBeNull();
		});

		it('opens on the name, selected, so typing replaces it', async () => {
			await renderCopy();
			const nameInput = query('persona.persona-edit-modal.input.name') as HTMLInputElement;

			await vi.waitFor(() => expect(document.activeElement).toBe(nameInput));
			expect([nameInput.selectionStart, nameInput.selectionEnd]).toEqual([0, 'Lyra (3)'.length]);
		});

		it('creates the copy in one request, with the same pictures and nothing uploaded', async () => {
			const onClose = await renderCopy();

			await click('persona.persona-edit-modal.button.create-copy');

			expect(PersonaCommands.uploadPersonaImage).not.toHaveBeenCalled();
			expect(PersonaCommands.createPersona).toHaveBeenCalledTimes(1);
			expect(PersonaCommands.createPersona).toHaveBeenCalledWith({
				name: 'Lyra (3)',
				aliases: ['Lyre'],
				pronouns: 'she/they',
				avatar_hash: '0a1b2c3d',
				avatar_color: 0x26225e,
				banner_hash: 'a_4e5f6a7b',
				color: 0x7b6cf6,
				bio: 'Night owl, stargazer.',
				visibility: 'public',
				mentionable_by: null,
				persona_tags: [],
				auto_tag_disabled: true,
				signature_emojis: [],
			});
			expect(PersonaCommands.updatePersona).not.toHaveBeenCalled();
			expect(onClose).toHaveBeenCalledTimes(1);
		});

		it('keeps the aliases, and sends a new one tidied (tyne-chat/tyne#707)', async () => {
			await renderCopy();
			expect((query('persona.persona-edit-modal.input.alias') as HTMLInputElement).value).toBe('Lyre');

			await click('persona.persona-edit-modal.button.add-alias');
			const rows = document.body.querySelectorAll('[data-flx="persona.persona-edit-modal.input.alias"]');
			expect(rows).toHaveLength(2);
			await act(async () => {
				const input = rows[1] as HTMLInputElement;
				Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')?.set?.call(input, '  Lyra Star ');
				input.dispatchEvent(new Event('input', {bubbles: true}));
			});
			await click('persona.persona-edit-modal.button.create-copy');

			expect(PersonaCommands.createPersona).toHaveBeenCalledWith(
				expect.objectContaining({aliases: ['Lyre', 'Lyra Star']}),
			);
		});

		it('stays open, with the form as it was, when the request fails', async () => {
			vi.mocked(PersonaCommands.createPersona).mockRejectedValueOnce(new Error('limit'));
			const onClose = await renderCopy();

			await click('persona.persona-edit-modal.button.create-copy');

			expect(PersonaCommands.createPersona).toHaveBeenCalledTimes(1);
			expect(ToastCommands.createToast).toHaveBeenCalledWith(expect.objectContaining({type: 'error'}));
			expect(onClose).not.toHaveBeenCalled();
			expect((query('persona.persona-edit-modal.input.name') as HTMLInputElement).value).toBe('Lyra (3)');
		});

		it('Cancel closes without a request', async () => {
			const onClose = await renderCopy();

			await click('persona.persona-edit-modal.button.cancel-copy');

			expect(onClose).toHaveBeenCalledTimes(1);
			expect(PersonaCommands.createPersona).not.toHaveBeenCalled();
		});

		it('Cancel on a changed copy asks first, and closes only on Discard (tyne-chat/tyne#1258)', async () => {
			const onClose = await renderCopy();
			const nameInput = query('persona.persona-edit-modal.input.name') as HTMLInputElement;
			await act(async () => {
				Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')?.set?.call(nameInput, 'Lyra Two');
				nameInput.dispatchEvent(new Event('input', {bubbles: true}));
			});

			await click('persona.persona-edit-modal.button.cancel-copy');
			expect(onClose).not.toHaveBeenCalled();

			await confirmDiscard();
			expect(onClose).toHaveBeenCalledTimes(1);
			expect(PersonaCommands.createPersona).not.toHaveBeenCalled();
		});

		it("Duplicate in a persona's editor closes it and opens the copy of the saved persona", async () => {
			await act(async () => {
				root.render(
					<PersonaEditModal
						persona={lyra}
						onClose={vi.fn()}
						data-flx="persona.persona-edit-modal-test.persona-edit-modal--duplicate"
					/>,
				);
			});

			expect(query('persona.persona-edit-modal.copy-preview-badge')).toBeNull();

			await click('persona.persona-edit-modal.button.duplicate-persona');

			expect(ModalCommands.popWithKey).toHaveBeenCalledWith('persona-edit-modal');
			expect(ModalCommands.pushWithKey).toHaveBeenCalledTimes(1);
			const [render, key] = vi.mocked(ModalCommands.pushWithKey).mock.calls[0]!;
			expect(key).toBe('persona-copy-modal');
			const copy = (render as unknown as () => React.ReactElement<{copyOf: unknown}>)();
			expect(copy.props.copyOf).toMatchObject({id: lyra.id, name: 'Lyra', avatar_hash: '0a1b2c3d'});
			expect(PersonaCommands.createPersona).not.toHaveBeenCalled();
		});

		it('Duplicate does nothing while the persona has unsaved changes', async () => {
			await act(async () => {
				root.render(
					<PersonaEditModal
						persona={lyra}
						onClose={vi.fn()}
						data-flx="persona.persona-edit-modal-test.persona-edit-modal--duplicate-dirty"
					/>,
				);
			});
			const pronounsInput = query('persona.persona-edit-modal.input.pronouns') as HTMLInputElement;
			await act(async () => {
				Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')?.set?.call(
					pronounsInput,
					'she/her',
				);
				pronounsInput.dispatchEvent(new Event('input', {bubbles: true}));
			});

			await click('persona.persona-edit-modal.button.duplicate-persona');

			expect(ModalCommands.popWithKey).not.toHaveBeenCalled();
			expect(ModalCommands.pushWithKey).not.toHaveBeenCalled();
			expect(query('persona.persona-edit-modal.button.save')).not.toBeNull();
		});
	});

	// "Allow mentions by" (tyne-chat/tyne#652): null follows visibility until a value is picked.
	describe('the mention setting', () => {
		const tab = (group: string, label: string) =>
			Array.from(document.body.querySelectorAll<HTMLButtonElement>(`[aria-label="${group}"] button`)).find(
				(button) => button.textContent === label,
			)!;
		const MENTIONS = 'Who gets this persona in mention suggestions';
		const pick = async (group: string, label: string) => {
			await act(async () => {
				tab(group, label).click();
			});
		};
		const clickFlx = async (flx: string) => {
			await act(async () => {
				(document.body.querySelector(`[data-flx="${flx}"]`) as HTMLButtonElement).click();
			});
		};
		const renderNew = async () => {
			await act(async () => {
				root.render(
					<PersonaEditModal
						onClose={vi.fn()}
						data-flx="persona.persona-edit-modal-test.persona-edit-modal--mentions"
					/>,
				);
			});
			await act(async () => {
				const input = document.body.querySelector(
					'[data-flx="persona.persona-edit-modal.input.name"]',
				) as HTMLInputElement;
				Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')?.set?.call(input, 'Lyra');
				input.dispatchEvent(new Event('input', {bubbles: true}));
			});
		};

		it('follows visibility until picked, and sends null meanwhile', async () => {
			await renderNew();
			expect(tab(MENTIONS, 'Everyone').getAttribute('aria-selected')).toBe('true');

			await pick('Persona visibility', 'Private');
			expect(tab(MENTIONS, 'Only you').getAttribute('aria-selected')).toBe('true');
			expect(
				document.body.querySelector('[data-flx="persona.persona-edit-modal.button.mentions-follow-visibility"]'),
			).toBeNull();

			await clickFlx('persona.persona-edit-modal.button.save');
			expect(PersonaCommands.createPersona).toHaveBeenCalledWith(
				expect.objectContaining({visibility: 'private', mentionable_by: null}),
			);
		});

		it('sends a picked value, and Follow Visibility drops it again', async () => {
			await renderNew();
			await pick(MENTIONS, 'Nobody');
			await pick('Persona visibility', 'Public');
			expect(tab(MENTIONS, 'Nobody').getAttribute('aria-selected')).toBe('true');

			await clickFlx('persona.persona-edit-modal.button.mentions-follow-visibility');
			expect(tab(MENTIONS, 'Everyone').getAttribute('aria-selected')).toBe('true');
			await pick(MENTIONS, 'Nobody');

			await clickFlx('persona.persona-edit-modal.button.save');
			expect(PersonaCommands.createPersona).toHaveBeenCalledWith(
				expect.objectContaining({visibility: 'public', mentionable_by: 'nobody'}),
			);
		});
	});

	it('clears the flash timer when the editor closes (tyne-chat/tyne#861)', async () => {
		const setTimeoutSpy = vi.spyOn(window, 'setTimeout');
		const clearTimeoutSpy = vi.spyOn(window, 'clearTimeout');
		try {
			await act(async () => {
				root.render(
					<PersonaEditModal
						persona={{id: '100000000000000099', name: 'Flash', pronouns: 'they/them'} as any}
						onClose={vi.fn()}
						data-flx="persona.persona-edit-modal-test.persona-edit-modal--flash-timer"
					/>,
				);
			});
			const pronounsInput = document.body.querySelector(
				'[data-flx="persona.persona-edit-modal.input.pronouns"]',
			) as HTMLInputElement;
			await act(async () => {
				Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')?.set?.call(pronounsInput, 'he/him');
				pronounsInput.dispatchEvent(new Event('input', {bubbles: true}));
			});

			// Duplicating with an unsaved change flashes the bar instead, for 300 ms.
			setTimeoutSpy.mockClear();
			await act(async () => {
				(
					document.body.querySelector(
						'[data-flx="persona.persona-edit-modal.button.duplicate-persona"]',
					) as HTMLButtonElement
				).click();
			});
			const flashIndex = setTimeoutSpy.mock.calls.findIndex((call) => call[1] === 300);
			expect(flashIndex).toBeGreaterThanOrEqual(0);
			const flashTimer = setTimeoutSpy.mock.results[flashIndex]!.value;

			act(() => {
				root.unmount();
			});
			root = createRoot(container);
			expect(clearTimeoutSpy).toHaveBeenCalledWith(flashTimer);
		} finally {
			setTimeoutSpy.mockRestore();
			clearTimeoutSpy.mockRestore();
		}
	});

	// The settings window's own close pops "the dialog on top"; with the editor on top, that closed it
	// without asking (tyne-chat/tyne#1259).
	it('refuses to be closed as the dialog on top while it has edits, and flashes', async () => {
		const onClose = vi.fn();
		const setTimeoutSpy = vi.spyOn(window, 'setTimeout');
		Modal.push(
			Object.assign(() => <div data-flx="persona.persona-edit-modal-test.div--stacked" />, {modalType: undefined}),
			'persona-edit-modal',
		);
		try {
			await act(async () => {
				root.render(
					<ModalStackContext.Provider value={{...UNSTACKED_MODAL_CONTEXT, stackIndex: 0}}>
						<PersonaEditModal
							persona={{id: '100000000000000077', name: 'Mercy', pronouns: 'she/her'} as any}
							onClose={onClose}
							data-flx="persona.persona-edit-modal-test.persona-edit-modal--close-guard"
						/>
					</ModalStackContext.Provider>,
				);
			});
			expect(forkTopModalRefusesPop(document)).toBe(false);

			const pronounsInput = document.body.querySelector(
				'[data-flx="persona.persona-edit-modal.input.pronouns"]',
			) as HTMLInputElement;
			await act(async () => {
				Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')?.set?.call(
					pronounsInput,
					'they/them',
				);
				pronounsInput.dispatchEvent(new Event('input', {bubbles: true}));
			});
			setTimeoutSpy.mockClear();
			let refused = false;
			await act(async () => {
				refused = forkTopModalRefusesPop(document);
			});
			expect(refused).toBe(true);
			expect(setTimeoutSpy.mock.calls.some((call) => call[1] === 300)).toBe(true);
			expect(onClose).not.toHaveBeenCalled();
		} finally {
			setTimeoutSpy.mockRestore();
			Modal.popAll();
		}
	});

	// Unsaved edits stay on this device when something closes the editor anyway, and come back when it
	// opens again (tyne-chat/tyne#1267).
	describe('drafts kept on this device', () => {
		const ACCOUNT = '100000000000000001';
		const mercy = {id: '100000000000000066', name: 'Mercy', pronouns: 'she/her', bio: 'Old bio'} as any;
		const query = (flx: string) => document.body.querySelector(`[data-flx="${flx}"]`) as HTMLElement | null;
		const setValue = async (flx: string, value: string) => {
			const field = query(flx) as HTMLInputElement | HTMLTextAreaElement;
			const prototype =
				field instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
			await act(async () => {
				Object.getOwnPropertyDescriptor(prototype, 'value')?.set?.call(field, value);
				field.dispatchEvent(new Event('input', {bubbles: true}));
			});
		};
		const value = (flx: string) => (query(flx) as HTMLInputElement | HTMLTextAreaElement).value;
		const open = async (props: Record<string, unknown> = {persona: mercy}) => {
			const onClose = vi.fn();
			await act(async () => {
				root.render(
					<PersonaEditModal
						onClose={onClose}
						{...props}
						data-flx="persona.persona-edit-modal-test.persona-edit-modal--drafts"
					/>,
				);
			});
			return onClose;
		};
		/** As a closed window or an ended session closes it: no Save, no Reset. */
		const closeAnyway = () => {
			act(() => {
				root.unmount();
			});
			root = createRoot(container);
		};
		const bannerText = () => query('persona.persona-edit-modal.banner-text')?.textContent ?? '';
		const BIO = 'persona.persona-edit-modal.textarea.bio';
		const PRONOUNS = 'persona.persona-edit-modal.input.pronouns';

		afterAll(() => {
			PersonaEditDrafts.clear();
		});

		it('keeps the edits when the editor closes anyway, and brings them back when it opens again', async () => {
			await open();
			await setValue(BIO, 'A long bio, typed and never saved');
			closeAnyway();
			expect(PersonaEditDrafts.get(ACCOUNT, `persona:${mercy.id}`)?.form).toMatchObject({
				bio: 'A long bio, typed and never saved',
			});

			await open();
			expect(value(BIO)).toBe('A long bio, typed and never saved');
			expect(bannerText()).toMatch(/^Restored unsaved changes \(.+\)\.$/);

			// The notice gives way to the usual text at the next edit.
			await setValue(PRONOUNS, 'she/they');
			expect(bannerText()).toBe('You have unsaved changes.');
		});

		it('brings back only what was changed here, over what was saved elsewhere since', async () => {
			await open();
			await setValue(BIO, 'Typed here');
			closeAnyway();

			await open({persona: {...mercy, pronouns: 'they/them'}});
			expect(value(BIO)).toBe('Typed here');
			expect(value(PRONOUNS)).toBe('they/them');
		});

		it('drops the draft when the persona is saved', async () => {
			await open();
			await setValue(BIO, 'Saved now');
			await act(async () => {
				(query('persona.persona-edit-modal.button.save') as HTMLButtonElement).click();
			});
			expect(PersonaCommands.updatePersona).toHaveBeenCalled();
			closeAnyway();
			expect(PersonaEditDrafts.get(ACCOUNT, `persona:${mercy.id}`)).toBeNull();
		});

		it('drops the draft when the changes are discarded with Reset', async () => {
			await open();
			await setValue(BIO, 'Not wanted');
			await act(async () => {
				(query('persona.persona-edit-modal.button.reset') as HTMLButtonElement).click();
			});
			await confirmDiscard();
			closeAnyway();
			expect(PersonaEditDrafts.get(ACCOUNT, `persona:${mercy.id}`)).toBeNull();
		});

		it('keeps a draft of a new persona, and of a copy, apart from the persona', async () => {
			await open({});
			await setValue('persona.persona-edit-modal.input.name', 'Brand new');
			closeAnyway();
			expect(PersonaEditDrafts.get(ACCOUNT, 'new')?.form).toMatchObject({name: 'Brand new'});
			expect(PersonaEditDrafts.get(ACCOUNT, `persona:${mercy.id}`)).toBeNull();

			await open({});
			expect(value('persona.persona-edit-modal.input.name')).toBe('Brand new');
		});

		it('does not keep picked pictures, and says so when it brings the rest back', async () => {
			await open();
			await act(async () => {
				(query('persona.persona-edit-modal-test.pick-avatar') as HTMLButtonElement).click();
			});
			closeAnyway();
			// A picture alone leaves nothing to bring back.
			expect(PersonaEditDrafts.get(ACCOUNT, `persona:${mercy.id}`)).toBeNull();

			await open();
			await act(async () => {
				(query('persona.persona-edit-modal-test.pick-avatar') as HTMLButtonElement).click();
			});
			await setValue(BIO, 'With a picture');
			closeAnyway();
			const draft = PersonaEditDrafts.get(ACCOUNT, `persona:${mercy.id}`);
			expect(draft?.droppedPictures).toBe(true);
			expect(JSON.stringify(draft)).not.toContain('base64');

			await open();
			expect(value(BIO)).toBe('With a picture');
			expect(bannerText()).toMatch(/without the new pictures\.$/);
		});

		it('drops the draft of a copy when its changes are discarded with Cancel', async () => {
			const lyra = {id: '100000000000000077', name: 'Lyra', pronouns: 'she/her'} as any;
			runInAction(() => {
				PersonaStore.setPersonas([lyra]);
			});
			const onClose = await open({copyOf: lyra});
			await setValue(PRONOUNS, 'they/them');
			await act(async () => {
				(query('persona.persona-edit-modal.button.cancel-copy') as HTMLButtonElement).click();
			});
			await confirmDiscard();
			expect(onClose).toHaveBeenCalledTimes(1);
			closeAnyway();
			expect(PersonaEditDrafts.get(ACCOUNT, `copy:${lyra.id}`)).toBeNull();
		});
	});
});
