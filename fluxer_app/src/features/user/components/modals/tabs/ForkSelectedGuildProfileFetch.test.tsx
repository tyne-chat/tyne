// SPDX-License-Identifier: AGPL-3.0-or-later
// @vitest-environment happy-dom

import {act, useState} from 'react';
import {createRoot, type Root} from 'react-dom/client';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

const fetchProfile = vi.hoisted(() => vi.fn());
vi.mock('@app/features/user/commands/UserProfileCommands', () => ({fetch: fetchProfile}));

const {useForkSelectedGuildProfileFetch} = await import(
	'@app/features/user/components/modals/tabs/ForkSelectedGuildProfileFetch'
);

interface FakeProfile {
	guildId: string;
}

function deferred() {
	let resolve!: (profile: FakeProfile) => void;
	const promise = new Promise<FakeProfile>((done) => {
		resolve = done;
	});
	return {promise, resolve};
}

const state = {profile: null as FakeProfile | null, loading: false};

function Probe({guildId}: {guildId: string | null}) {
	const [profile, setProfile] = useState<FakeProfile | null>(null);
	const [loading, setLoading] = useState(false);
	useForkSelectedGuildProfileFetch('u1', guildId, setProfile as never, setLoading);
	state.profile = profile;
	state.loading = loading;
	return null;
}

// Fork: picking another community while the first one's profile is still loading
// must leave the second one's profile and spinner in charge (tyne-chat/tyne#990).
describe('MyProfileTab: fetching the selected community profile', () => {
	let container: HTMLDivElement;
	let root: Root;
	const show = (guildId: string | null) =>
		act(() => {
			root.render(<Probe guildId={guildId} data-flx="user.my-profile-tab-test.probe" />);
		});

	beforeEach(() => {
		vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
		fetchProfile.mockReset();
		state.profile = null;
		state.loading = false;
		container = document.createElement('div');
		document.body.appendChild(container);
		root = createRoot(container);
	});

	afterEach(() => {
		act(() => root.unmount());
		container.remove();
		vi.unstubAllGlobals();
	});

	it("keeps the newer community's profile when the older one answers last", async () => {
		const a = deferred();
		const b = deferred();
		fetchProfile.mockReturnValueOnce(a.promise).mockReturnValueOnce(b.promise);

		await show('A');
		await show('B');
		await act(async () => b.resolve({guildId: 'B'}));
		await act(async () => a.resolve({guildId: 'A'}));

		expect(state.profile).toEqual({guildId: 'B'});
		expect(state.loading).toBe(false);
	});

	it("keeps the spinner while the newer community's profile is still loading", async () => {
		const a = deferred();
		const b = deferred();
		fetchProfile.mockReturnValueOnce(a.promise).mockReturnValueOnce(b.promise);

		await show('A');
		await show('B');
		await act(async () => a.resolve({guildId: 'A'}));
		expect(state.loading).toBe(true);

		await act(async () => b.resolve({guildId: 'B'}));
		expect(state.loading).toBe(false);
		expect(state.profile).toEqual({guildId: 'B'});
	});
});
