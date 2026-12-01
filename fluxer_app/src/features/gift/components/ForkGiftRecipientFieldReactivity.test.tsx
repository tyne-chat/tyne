// SPDX-License-Identifier: AGPL-3.0-or-later
// @vitest-environment happy-dom

// Fork: the gift recipient picker lists people who load after it opens: friends whose user arrives
// later, and community members the background member fetch brings in. Upstream memoised the list
// without tracking the stores it reads (tyne-chat/tyne#1042, the shape of tyne-chat/tyne#937).

import {runInAction} from 'mobx';
import {act} from 'react';
import {createRoot, type Root} from 'react-dom/client';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

(globalThis as {IS_REACT_ACT_ENVIRONMENT?: boolean}).IS_REACT_ACT_ENVIRONMENT = true;

interface FakeUser {
	id: string;
	displayName: string;
	bot: boolean;
}

const stores = await vi.hoisted(async () => {
	const {observable} = await import('mobx');
	return {
		users: observable.map<string, FakeUser>(),
		members: observable.map<string, {user: FakeUser}>(),
		friends: observable.array<{id: string; type: number}>(),
	};
});

vi.mock('@lingui/core/macro', () => ({msg: (value: unknown) => value}));
vi.mock('@lingui/react/macro', () => ({
	useLingui: () => ({i18n: {_: (descriptor: {message?: string}) => descriptor.message ?? '', locale: 'en'}}),
}));
vi.mock('@app/features/ui/components/form/FormCombobox', () => ({
	Combobox: ({options}: {options: Array<{value: string; label: string}>}) => (
		<ul data-flx="gift.fork-gift-recipient-field-reactivity-test.options">
			{options.map((option) => (
				<li key={option.value} data-flx="gift.fork-gift-recipient-field-reactivity-test.option">
					{option.label}
				</li>
			))}
		</ul>
	),
}));
vi.mock('@app/features/user/state/Users', () => ({default: {getUser: (id: string) => stores.users.get(id)}}));
vi.mock('@app/features/relationship/state/Relationships', () => ({
	default: {getRelationships: () => stores.friends},
}));
vi.mock('@app/features/channel/state/Channels', () => ({default: {dmChannels: []}}));
vi.mock('@app/features/member/state/GuildMembers', () => ({
	default: {
		getMembers: () => [...stores.members.values()],
		getMember: (_guildId: string, userId: string) => stores.members.get(userId),
		isGuildFullyLoaded: () => true,
	},
}));
vi.mock('@app/features/member/state/MemberSearch', () => ({
	default: {
		getSearchContext: () => ({destroy() {}, beginSearch() {}, cancelSearch() {}}),
		fetchMembersInBackground: async () => {},
	},
}));
vi.mock('@app/features/app/components/dialogs/shared/AddOverrideMemberSearch', () => ({
	selectOverrideMembers: ({cachedMembers}: {cachedMembers: Array<unknown>}) => cachedMembers,
}));
vi.mock('@app/features/user/utils/NicknameUtils', () => ({
	getDisplayName: (user: FakeUser) => user.displayName,
	getNickname: (user: FakeUser) => user.displayName,
}));

const {GiftRecipientField} = await import('@app/features/gift/components/GiftRecipientField');
const {RelationshipTypes} = await import('@fluxer/constants/src/UserConstants');

let container: HTMLDivElement;
let root: Root;

function render(guildId: string | null): void {
	act(() =>
		root.render(
			<GiftRecipientField
				ariaLabel="Recipient"
				value={null}
				fallbackUser={null}
				guildId={guildId}
				privateChannel={null}
				excludedUserId={null}
				disabled={false}
				onChange={() => {}}
				data-flx="gift.fork-gift-recipient-field-reactivity-test.gift-recipient-field"
			/>,
		),
	);
}

const shown = () => Array.from(container.querySelectorAll('li'), (item) => item.textContent);

beforeEach(() => {
	runInAction(() => {
		stores.users.clear();
		stores.members.clear();
		stores.friends.clear();
	});
	container = document.createElement('div');
	document.body.appendChild(container);
	root = createRoot(container);
});

afterEach(() => {
	act(() => root.unmount());
	container.remove();
});

describe('gift recipient picker (tyne-chat/tyne#1042)', () => {
	it('lists a friend whose user loads after the picker opens', () => {
		runInAction(() => stores.friends.push({id: 'u-1', type: RelationshipTypes.FRIEND}));
		render(null);
		expect(shown()).toEqual([]);

		act(() => runInAction(() => stores.users.set('u-1', {id: 'u-1', displayName: 'Ada', bot: false})));
		expect(shown()).toEqual(['Ada']);
	});

	it('lists a community member that loads after the picker opens', () => {
		render('g-1');
		expect(shown()).toEqual([]);

		act(() => runInAction(() => stores.members.set('u-2', {user: {id: 'u-2', displayName: 'Grace', bot: false}})));
		expect(shown()).toEqual(['Grace']);
	});
});
