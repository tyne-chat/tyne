// SPDX-License-Identifier: AGPL-3.0-or-later
// @vitest-environment happy-dom

// Fork: a reaction made as a persona shows the persona's own picture in the list of who reacted,
// still and on hover, never the account's (tyne-chat/tyne#1219). Avatar falls back to the account's
// picture for any URL it is not given, so the row must hand it both of the persona's.

import {installVoiceMenuTestBootstrap} from '@app/features/ui/action_menu/items/__fixtures__/VoiceMenuTestBootstrap';
import {act} from 'react';
import {createRoot, type Root} from 'react-dom/client';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

installVoiceMenuTestBootstrap();

// @ts-expect-error React act environment flag
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('@lingui/core/macro', () => {
	const descriptor = (value: unknown): unknown => (typeof value === 'string' ? {message: value} : value);
	return {msg: descriptor, t: descriptor, plural: () => '', select: () => '', selectOrdinal: () => ''};
});
vi.mock('@lingui/react/macro', () => ({
	Trans: ({children}: {children?: unknown}) => children ?? null,
	useLingui: () => ({
		i18n: {
			_: (descriptor: {message?: string}) => descriptor.message ?? '',
			locale: 'en',
		},
	}),
}));
// Records the addresses the row hands upstream's Avatar.
vi.mock('@app/features/ui/components/Avatar', () => ({
	Avatar: (props: {avatarUrl?: string; hoverAvatarUrl?: string; 'data-flx'?: string}) => (
		<span
			data-flx={props['data-flx']}
			data-avatar-url={props.avatarUrl ?? ''}
			data-hover-avatar-url={props.hoverAvatarUrl ?? ''}
		/>
	),
}));

const {MessageReactionsReactorsList} = await import('@app/features/app/components/shared/MessageReactionsContent');
const {User} = await import('@app/features/user/models/User');

const reactor = new User({
	id: '100000000000000002',
	username: 'bob',
	discriminator: '0002',
	avatar: 'a_11112222',
	flags: 0,
	subprofile: {id: '200000000000000003', name: 'Fox', avatar: 'a_2a7e2e86'},
} as any);

describe('MessageReactionsReactorsList with a persona reactor', () => {
	let container: HTMLDivElement;
	let root: Root;

	beforeEach(() => {
		container = document.createElement('div');
		document.body.appendChild(container);
		root = createRoot(container);
	});

	afterEach(() => {
		act(() => root.unmount());
		container.remove();
	});

	it("hands Avatar the persona's still and animated pictures", async () => {
		await act(async () => {
			root.render(
				<MessageReactionsReactorsList
					channelId="300000000000000001"
					reactors={[reactor]}
					isLoading={false}
					canManageMessages={false}
					currentUserId={null}
					scrollerKey="reactors"
					data-flx="app.message-reactions-content-persona-test.message-reactions-reactors-list"
				/>,
			);
		});

		const avatar = container.querySelector(
			'[data-flx="app.message-reactions-content.reactor-list-item.avatar"]',
		) as HTMLElement;
		expect(avatar.dataset.avatarUrl).toMatch(/avatars\/100000000000000002\/2a7e2e86\.webp/);
		expect(avatar.dataset.hoverAvatarUrl).toMatch(/avatars\/100000000000000002\/a_2a7e2e86\.webp\?.*animated=true/);
	});
});
