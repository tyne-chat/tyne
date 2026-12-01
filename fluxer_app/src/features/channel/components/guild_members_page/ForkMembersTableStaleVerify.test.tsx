// SPDX-License-Identifier: AGPL-3.0-or-later
// @vitest-environment happy-dom

import {act} from 'react';
import {createRoot, type Root} from 'react-dom/client';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

vi.mock('@lingui/core/macro', () => {
	const descriptor = (value: unknown): unknown => (typeof value === 'string' ? {message: value} : value);
	return {msg: descriptor, t: descriptor, plural: () => '', select: () => '', selectOrdinal: () => ''};
});
const lingui = vi.hoisted(() => ({
	i18n: {_: (descriptor: {message?: string}) => descriptor?.message ?? '', locale: 'en-US'},
}));
vi.mock('@lingui/react/macro', () => ({
	Trans: ({children}: {children?: unknown}) => children,
	useLingui: () => lingui,
}));

interface BodyProps {
	members: ReadonlyArray<{userId: string}>;
	showProgress: boolean;
	showEmptySearch: boolean;
}
const seen = vi.hoisted(() => ({
	body: [] as Array<BodyProps>,
	onInputChange: null as null | ((event: {target: {value: string}}) => void),
}));
vi.mock('@app/features/channel/components/guild_members_page/MembersTableBody', () => ({
	MembersTableBody: (props: BodyProps) => {
		seen.body.push(props);
		return null;
	},
}));
vi.mock('@app/features/channel/components/guild_members_page/MembersTableToolbar', () => ({
	MembersTableToolbar: (props: {onInputChange: (event: {target: {value: string}}) => void}) => {
		seen.onInputChange = props.onInputChange;
		return null;
	},
}));
vi.mock('@app/features/channel/components/guild_members_page/MembersTableHeaderRow', () => ({
	MembersTableHeaderRow: () => null,
}));
vi.mock('@app/features/channel/components/guild_members_page/MembersTableProgressSlot', () => ({
	MembersTableProgressSlot: () => null,
}));
vi.mock('@app/features/channel/components/guild_members_page/MembersTableFooter', () => ({
	MembersTableFooter: () => null,
}));
vi.mock('@app/features/ui/components/Scroller', async () => {
	const {forwardRef} = await import('react');
	return {Scroller: forwardRef(({children}: {children?: unknown}, _ref) => children as never)};
});
const searchGuildMembers = vi.hoisted(() => vi.fn());
vi.mock('@app/features/channel/components/guild_members_page/SearchApi', async (importOriginal) => ({
	...(await importOriginal<object>()),
	searchGuildMembers,
	// Rows need only their ids here; the real mapping formats tags through the instance runtime.
	toMemberDisplayData: (member: {user_id: string}) => ({userId: member.user_id, inviterId: null}),
}));

const loaded = vi.hoisted(() => new Set<string>());
const ensureMembersLoaded = vi.hoisted(() => vi.fn());
vi.mock('@app/features/guild/state/Guilds', () => ({
	default: {getGuild: () => ({ownerId: '1', features: new Set()}), getGuildRoles: () => []},
}));
vi.mock('@app/features/member/state/GuildMembers', () => ({
	default: {
		getMember: (_guildId: string, userId: string) => (loaded.has(userId) ? {user: {id: userId}} : null),
		ensureMembersLoaded,
	},
}));

const {SEARCH_DEBOUNCE_MS} = await import('@app/features/channel/components/guild_members_page/GuildMembersPageShared');
const {MembersTableView} = await import('@app/features/channel/components/guild_members_page/MembersTableView');

function searchMember(userId: string) {
	return {
		user_id: userId,
		username: `user${userId}`,
		discriminator: '0001',
		global_name: null,
		nickname: null,
		is_bot: false,
		joined_at: '2026-01-01T00:00:00.000Z',
		role_ids: [],
	};
}

function deferred() {
	let resolve!: () => void;
	const promise = new Promise<void>((done) => {
		resolve = done;
	});
	return {promise, resolve};
}

// Fork: a members search's late "loaded" must not mark a newer search's page ready
// (tyne-chat/tyne#990).
describe('MembersTableView member loading', () => {
	let container: HTMLDivElement;
	let root: Root;

	beforeEach(() => {
		vi.useFakeTimers({toFake: ['setTimeout', 'clearTimeout', 'Date']});
		vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
		seen.body.length = 0;
		seen.onInputChange = null;
		loaded.clear();
		ensureMembersLoaded.mockReset();
		searchGuildMembers.mockReset();
		container = document.createElement('div');
		document.body.appendChild(container);
		root = createRoot(container);
	});

	afterEach(() => {
		act(() => root.unmount());
		container.remove();
		vi.unstubAllGlobals();
		vi.useRealTimers();
	});

	it("keeps a newer search's page in progress until its own members have loaded", async () => {
		const firstLoad = deferred();
		const secondLoad = deferred();
		const ensure = ensureMembersLoaded.mockReturnValueOnce(firstLoad.promise).mockReturnValueOnce(secondLoad.promise);
		searchGuildMembers
			.mockResolvedValueOnce({members: [searchMember('1000000000000000011')], total_result_count: 1, indexing: false})
			.mockResolvedValueOnce({members: [searchMember('1000000000000000022')], total_result_count: 1, indexing: false});

		await act(async () => {
			root.render(<MembersTableView guildId="g1" data-flx="channel.guild-members-page.fork-test.view" />);
		});
		await act(async () => {
			await vi.advanceTimersByTimeAsync(0);
		});
		expect(ensure).toHaveBeenLastCalledWith('g1', ['1000000000000000011']);

		await act(async () => {
			seen.onInputChange!({target: {value: 'user1000000000000000022'}});
			await vi.advanceTimersByTimeAsync(SEARCH_DEBOUNCE_MS);
		});
		await act(async () => {});
		expect(ensure).toHaveBeenLastCalledWith('g1', ['1000000000000000022']);

		// The first search's members arrive while the second's are still loading.
		loaded.add('1000000000000000011');
		await act(async () => {
			firstLoad.resolve();
		});
		const during = seen.body.at(-1)!;
		expect(during.showProgress, 'still loading the second page').toBe(true);
		expect(during.showEmptySearch, 'no "no members" state').toBe(false);

		loaded.add('1000000000000000022');
		await act(async () => {
			secondLoad.resolve();
		});
		const after = seen.body.at(-1)!;
		expect(after.showProgress).toBe(false);
		expect(after.members.map((member) => member.userId)).toEqual(['1000000000000000022']);
	});
});
