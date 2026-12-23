// SPDX-License-Identifier: AGPL-3.0-or-later
// @vitest-environment happy-dom

// The Community Settings window keeps unsaved edits when it is sent to another tab from outside, and
// when the permission its tab needs is taken away (tyne-chat/tyne#1273).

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
vi.mock('@lingui/react/macro', () => {
	const i18n = {_: (descriptor: {message?: string}) => descriptor.message ?? '', locale: 'en'};
	return {
		Trans: ({children}: {children?: unknown}) => children ?? null,
		Plural: () => null,
		useLingui: () => ({i18n}),
	};
});

const view = vi.hoisted(() => ({selectedTab: '', tabs: [] as Array<string>}));
vi.mock('@app/features/app/components/dialogs/components/DesktopGuildSettingsView', () => ({
	DesktopGuildSettingsView: (props: {
		selectedTab: string;
		groupedSettingsTabs: Record<string, Array<{type: string}>>;
	}) => {
		view.selectedTab = props.selectedTab;
		view.tabs = Object.values(props.groupedSettingsTabs).flatMap((tabs) => tabs.map((tab) => tab.type));
		return null;
	},
}));
vi.mock('@app/features/app/components/dialogs/components/MobileGuildSettingsView', () => ({
	MobileGuildSettingsView: () => null,
}));
vi.mock('@app/features/app/components/dialogs/Modal', () => ({
	Root: ({children}: {children?: unknown}) => children ?? null,
	ScreenReaderLabel: () => null,
}));

// Observable, as the permissions the real check reads are.
const permissions = await vi.hoisted(async () => {
	const {observable} = await import('mobx');
	return observable({denied: null as bigint | null});
});
vi.mock('@app/features/permissions/state/Permission', () => ({
	default: {can: (permission: bigint) => permission !== permissions.denied},
}));

import {GuildSettingsModal} from '@app/features/guild/components/modals/GuildSettingsModal';
import {Guild} from '@app/features/guild/models/Guild';
import GuildSettingsModalState from '@app/features/guild/state/GuildSettingsModal';
import Guilds from '@app/features/guild/state/Guilds';
import UnsavedChanges from '@app/features/ui/state/UnsavedChanges';
import {Permissions} from '@fluxer/constants/src/ChannelConstants';
import {runInAction} from 'mobx';
import {act} from 'react';
import {createRoot, type Root} from 'react-dom/client';

(globalThis as {IS_REACT_ACT_ENVIRONMENT?: boolean}).IS_REACT_ACT_ENVIRONMENT = true;

const GUILD_ID = '900000000000000001';
const flashes = (tabId: string): number => UnsavedChanges.flashTriggers[tabId] ?? 0;
const edit = (tabId: string, dirty = true) => act(() => UnsavedChanges.setUnsavedChanges(tabId, dirty));
const deny = (permission: bigint | null) =>
	act(() =>
		runInAction(() => {
			permissions.denied = permission;
		}),
	);

describe('the Community Settings window with unsaved edits (fork)', () => {
	let container: HTMLDivElement;
	let root: Root;

	beforeEach(() => {
		// The window asks the gateway to sync the community, which retries on a timer without a connection.
		vi.useFakeTimers();
		deny(null);
		view.selectedTab = '';
		view.tabs = [];
		act(() =>
			runInAction(() => {
				Guilds.guilds = {
					[GUILD_ID]: new Guild({
						id: GUILD_ID,
						name: 'Test community',
						owner_id: '900000000000000002',
						roles: {},
						features: [],
					} as unknown as ConstructorParameters<typeof Guild>[0]),
				};
			}),
		);
		container = document.createElement('div');
		document.body.appendChild(container);
		root = createRoot(container);
		act(() =>
			root.render(
				<GuildSettingsModal
					guildId={GUILD_ID}
					initialTab="overview"
					data-flx="guild.fork-guild-settings-modal-unsaved-edits-test.guild-settings-modal"
				/>,
			),
		);
	});

	afterEach(() => {
		act(() => root.unmount());
		container.remove();
		for (const tabId of Object.keys(UnsavedChanges.unsavedChanges)) UnsavedChanges.clearUnsavedChanges(tabId);
		UnsavedChanges.flashTriggers = {};
		runInAction(() => {
			Guilds.guilds = {};
		});
		vi.useRealTimers();
	});

	const jumpTo = (tab: 'overview' | 'roles') => {
		let handled = false;
		act(() => {
			handled = GuildSettingsModalState.navigateToTab(GUILD_ID, tab);
		});
		return handled;
	};

	it('goes to the tab asked for from outside when nothing is unsaved', () => {
		expect(view.selectedTab).toBe('overview');
		expect(jumpTo('roles')).toBe(true);
		expect(view.selectedTab).toBe('roles');
	});

	it('keeps the edited tab, flashes the bar, and still says the window took the request', () => {
		edit('overview');
		// A false here makes the caller open a second settings window over this one.
		expect(jumpTo('roles')).toBe(true);
		expect(view.selectedTab).toBe('overview');
		expect(flashes('overview')).toBe(1);

		edit('overview', false);
		jumpTo('roles');
		expect(view.selectedTab).toBe('roles');
	});

	it('leaves a clean tab whose permission is lost', () => {
		jumpTo('roles');
		deny(Permissions.MANAGE_ROLES);
		expect(view.tabs).not.toContain('roles');
		expect(view.selectedTab).not.toBe('roles');
	});

	it('keeps an edited tab whose permission is lost until its edits are gone', () => {
		jumpTo('roles');
		edit('roles');
		deny(Permissions.MANAGE_ROLES);
		expect(view.selectedTab).toBe('roles');

		edit('roles', false);
		expect(view.tabs).not.toContain('roles');
		expect(view.selectedTab).not.toBe('roles');
	});
});
