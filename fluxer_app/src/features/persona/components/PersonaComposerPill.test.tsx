// SPDX-License-Identifier: AGPL-3.0-or-later
// @vitest-environment happy-dom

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

vi.mock('@app/features/user/state/Users', () => ({
	default: {
		getCurrentUser: vi.fn(),
	},
}));

// The tooltip's text, shown without a hover.
vi.mock('@app/features/ui/tooltip/Tooltip', () => ({
	Tooltip: ({children, text}: {children?: ReactNode; text: string | (() => ReactNode)}) => (
		<>
			{children}
			<span data-testid="tooltip" data-flx="persona.persona-composer-pill-test.tooltip.tooltip">
				{typeof text === 'function' ? text() : text}
			</span>
		</>
	),
}));

import {PersonaComposerPill} from '@app/features/persona/components/PersonaComposerPill';
import {PersonaStore} from '@app/features/persona/state/PersonaStore';
import {User} from '@app/features/user/models/User';
import Users from '@app/features/user/state/Users';
import {runInAction} from 'mobx';
import {act, type ReactNode} from 'react';
import {createRoot, type Root} from 'react-dom/client';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

describe('PersonaComposerPill Component', () => {
	let container: HTMLDivElement;
	let root: Root;
	const mockUser = new User({
		id: '100000000000000001',
		username: 'alice',
		discriminator: '0001',
		avatar: null,
		flags: 0,
	} as any);

	beforeEach(() => {
		container = document.createElement('div');
		document.body.appendChild(container);
		root = createRoot(container);
		vi.clearAllMocks();
		vi.mocked(Users.getCurrentUser).mockReturnValue(mockUser);
		runInAction(() => {
			PersonaStore.reset();
		});
	});

	afterEach(() => {
		act(() => {
			root.unmount();
		});
		container.remove();
	});

	it('returns null when user has no personas', async () => {
		runInAction(() => {
			PersonaStore.reset();
		});

		await act(async () => {
			root.render(<PersonaComposerPill data-flx="persona.persona-composer-pill-test.persona-composer-pill" />);
		});

		expect(container.innerHTML).toBe('');
	});

	it('renders root username when persona mode is active but unlatched', async () => {
		runInAction(() => {
			PersonaStore.setPersonas([{id: 'p1', name: 'Persona 1', avatar_hash: null} as any]);
			(PersonaStore as any)._activePersonaMode = 'last';
			(PersonaStore as any)._activePersonaId = null;
			(PersonaStore as any)._isPersonaLatched = false;
		});

		await act(async () => {
			root.render(<PersonaComposerPill data-flx="persona.persona-composer-pill-test.persona-composer-pill--2" />);
		});

		const button = container.querySelector('button');
		expect(button).not.toBeNull();
		expect(button?.getAttribute('aria-label')).toContain('alice');
	});

	it('renders latched active persona name', async () => {
		const activeP = {
			id: 'p_latched',
			name: 'Latched Persona',
			avatar_hash: null,
		} as any;

		runInAction(() => {
			PersonaStore.setPersonas([activeP]);
			(PersonaStore as any)._activePersonaId = 'p_latched';
			(PersonaStore as any)._isPersonaLatched = true;
		});

		await act(async () => {
			root.render(<PersonaComposerPill data-flx="persona.persona-composer-pill-test.persona-composer-pill--3" />);
		});

		const button = container.querySelector('button');
		expect(button).not.toBeNull();
		expect(button?.getAttribute('aria-label')).toContain('Latched Persona');
	});

	it('renders tag-matched persona name when draft text matches proxy tags', async () => {
		const tagMatchedP = {
			id: 'p_tag',
			name: 'Tag Persona',
			avatar_hash: null,
			persona_tags: [{prefix: '[', suffix: ']'}],
		} as any;

		runInAction(() => {
			PersonaStore.setPersonas([tagMatchedP]);
			(PersonaStore as any)._activePersonaId = null;
			(PersonaStore as any)._isPersonaLatched = false;
		});

		await act(async () => {
			root.render(
				<PersonaComposerPill
					text="[hello from tag]"
					data-flx="persona.persona-composer-pill-test.persona-composer-pill--4"
				/>,
			);
		});

		const button = container.querySelector('button');
		expect(button).not.toBeNull();
		expect(button?.getAttribute('aria-label')).toContain('Tag Persona');
	});

	// A message is trimmed before it is sent, and a backslash sends it as the account. The button is asked with
	// the text as typed, and names whoever that will be (tyne-chat/tyne#1395, #1396).
	it.each([
		['\\ hi', '@alice'],
		[' \\ hi', '@alice'],
		['  \\\\ hi', '@alice'],
		[' \\t: hi', '@alice'],
		[' t: hi', 'Tagged'],
		['t: hi ', 'Tagged'],
		[' hi', 'Selected'],
	])('names who %j goes out as while a persona is selected', async (text, name) => {
		runInAction(() => {
			PersonaStore.setPersonas([
				{id: 'p1', name: 'Selected', avatar_hash: null} as any,
				{id: 'p2', name: 'Tagged', avatar_hash: null, persona_tags: [{prefix: 't:', suffix: ''}]} as any,
			]);
			(PersonaStore as any)._activePersonaId = 'p1';
			(PersonaStore as any)._isPersonaLatched = true;
		});

		await act(async () => {
			root.render(
				<PersonaComposerPill text={text} data-flx="persona.persona-composer-pill-test.persona-composer-pill--7" />,
			);
		});

		expect(container.querySelector('button')?.getAttribute('aria-label')).toContain(name);
	});

	// A persona kept per channel shows a channel's #, so a switch to "Everywhere" is seen (tyne-chat/tyne#1355).
	it('marks the avatar with a # only while personas are kept per channel', async () => {
		const mark = () => container.querySelector('[data-flx="persona.persona-composer-pill.channel-mark"]');
		runInAction(() => {
			PersonaStore.setPersonas([{id: 'p1', name: 'Persona 1', avatar_hash: null} as any]);
			PersonaStore.updateSettings({active_persona_scope: 'channel'});
		});

		await act(async () => {
			root.render(
				<PersonaComposerPill channelId="c1" data-flx="persona.persona-composer-pill-test.persona-composer-pill--5" />,
			);
		});
		expect(mark()).not.toBeNull();

		// Another device, or a stray key in settings, sets it to "Everywhere".
		await act(async () => {
			PersonaStore.updateSettings({active_persona_scope: 'global'});
		});
		expect(mark()).toBeNull();
		expect(container.querySelector('button')).not.toBeNull();
	});

	it('explains the # while the pointer is on it, and the persona elsewhere on the button', async () => {
		runInAction(() => {
			PersonaStore.setPersonas([{id: 'p1', name: 'Persona 1', avatar_hash: null} as any]);
			PersonaStore.updateSettings({active_persona_scope: 'channel'});
		});
		await act(async () => {
			root.render(
				<PersonaComposerPill channelId="c1" data-flx="persona.persona-composer-pill-test.persona-composer-pill--6" />,
			);
		});
		const button = container.querySelector('button')!;
		const mark = container.querySelector('[data-flx="persona.persona-composer-pill.channel-mark"]')!;
		const move = (from: Element, to: Element) =>
			act(async () => {
				from.dispatchEvent(new MouseEvent('mouseout', {bubbles: true, relatedTarget: to}));
				to.dispatchEvent(new MouseEvent('mouseover', {bubbles: true, relatedTarget: from}));
			});
		const tooltip = () => container.querySelector('[data-testid="tooltip"]')?.textContent;

		await move(document.body, button);
		expect(tooltip()).toContain('Click to switch persona');
		await move(button, mark);
		expect(tooltip()).toBe('Active persona for this channel');
		expect(button.getAttribute('aria-label')).toContain('Click to switch persona');
		await move(mark, button);
		expect(tooltip()).toContain('Click to switch persona');
	});
});
