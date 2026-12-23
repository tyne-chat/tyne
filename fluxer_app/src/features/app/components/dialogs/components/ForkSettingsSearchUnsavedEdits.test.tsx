// SPDX-License-Identifier: AGPL-3.0-or-later
// @vitest-environment happy-dom

// Searching User Settings replaces the open tab, and the results hold sections that can be edited
// too, so both wait for unsaved edits (tyne-chat/tyne#1272).

import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

await vi.hoisted(async () => {
	const {installVoiceMenuTestBootstrap} = await import(
		'@app/features/ui/action_menu/items/__fixtures__/VoiceMenuTestBootstrap'
	);
	installVoiceMenuTestBootstrap();
});

// The sidebar animates; unmounting mid-animation rejects in happy-dom.
vi.mock('framer-motion', async () => {
	const actual = await vi.importActual<typeof import('framer-motion')>('framer-motion');
	const {forwardRef} = await import('react');
	const div = forwardRef<HTMLDivElement, Record<string, unknown>>(
		({initial, animate, exit, transition, variants, custom, onAnimationStart, onAnimationComplete, ...props}, ref) => (
			<div ref={ref} data-flx="app.fork-settings-search-unsaved-edits-test.div.div" {...props} />
		),
	);
	return {...actual, motion: {div}, AnimatePresence: ({children}: {children?: unknown}) => children ?? null};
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

const view = vi.hoisted(() => ({search: (_query: string) => {}, barShown: false}));
vi.mock('@app/features/app/components/dialogs/components/SettingsSearch', () => ({
	SettingsSearch: ({onChange}: {onChange: (query: string) => void}) => {
		view.search = onChange;
		return null;
	},
}));
vi.mock('@app/features/app/components/dialogs/components/SettingsModalHeader', () => ({
	SettingsModalHeader: ({showUnsavedBanner}: {showUnsavedBanner: boolean}) => {
		view.barShown = showUnsavedBanner;
		return null;
	},
}));
vi.mock('@app/features/ui/components/StatusAwareAvatar', () => ({StatusAwareAvatar: () => null}));
vi.mock('@app/features/user/components/settings_utils/DesktopSettingsTabs', () => ({
	getSettingsTabComponent: () => () => (
		<p id="open-tab" data-flx="app.fork-settings-search-unsaved-edits-test.p.open-tab" />
	),
}));
vi.mock('@app/features/user/components/modals/tabs/MyProfileTab', () => ({
	default: () => <p id="result-profile" data-flx="app.fork-settings-search-unsaved-edits-test.p.result-profile" />,
}));

import {AllSettingsRenderer} from '@app/features/app/components/dialogs/components/AllSettingsRenderer';
import {DesktopSettingsView} from '@app/features/app/components/dialogs/components/DesktopSettingsView';
import UnsavedChanges from '@app/features/ui/state/UnsavedChanges';
import type {SettingsTab} from '@app/features/user/components/settings_utils/SettingsConstants';
import {i18n} from '@lingui/core';
import {act, type ReactElement} from 'react';
import {createRoot, type Root} from 'react-dom/client';

(globalThis as {IS_REACT_ACT_ENVIRONMENT?: boolean}).IS_REACT_ACT_ENVIRONMENT = true;

const profileTab = {
	type: 'my_profile',
	category: 'user_settings',
	label: 'My profile',
	icon: () => null,
} as unknown as SettingsTab;

const flashes = (tabId: string): number => UnsavedChanges.flashTriggers[tabId] ?? 0;
const edit = (tabId: string, dirty = true) => act(() => UnsavedChanges.setUnsavedChanges(tabId, dirty));

describe('searching User Settings with unsaved edits (fork)', () => {
	let container: HTMLDivElement;
	let root: Root;

	const render = (element: ReactElement) => act(() => root.render(element));
	const shows = (id: string) => container.querySelector(`#${id}`) !== null;
	const search = (query: string) => {
		act(() => view.search(query));
		// The view waits for a pause in the typing.
		act(() => vi.advanceTimersByTime(300));
	};

	beforeEach(() => {
		vi.useFakeTimers();
		// The search index reads its labels from the app's own i18n.
		i18n.loadAndActivate({locale: 'en', messages: {}});
		container = document.createElement('div');
		document.body.appendChild(container);
		root = createRoot(container);
	});

	afterEach(() => {
		act(() => root.unmount());
		container.remove();
		vi.useRealTimers();
		for (const tabId of Object.keys(UnsavedChanges.unsavedChanges)) UnsavedChanges.clearUnsavedChanges(tabId);
		UnsavedChanges.flashTriggers = {};
	});

	const renderView = (selectedTab: 'my_profile' | 'appearance') =>
		render(
			<DesktopSettingsView
				groupedSettingsTabs={{user_settings: [profileTab]}}
				currentTab={{...profileTab, type: selectedTab}}
				selectedTab={selectedTab}
				onTabSelect={() => {}}
				data-flx="app.fork-settings-search-unsaved-edits-test.desktop-settings-view"
			/>,
		);

	it('keeps the edited tab open and shows the results once its edits are gone', () => {
		renderView('my_profile');
		edit('my_profile');
		search('pronouns');
		expect(shows('open-tab')).toBe(true);
		expect(flashes('my_profile')).toBe(1);

		edit('my_profile', false);
		expect(shows('open-tab')).toBe(false);
		expect(shows('result-profile')).toBe(true);
	});

	it('shows the bar for a section edited in the results, and keeps the results when the search is cleared', () => {
		renderView('appearance');
		search('pronouns');
		expect(shows('result-profile')).toBe(true);
		expect(view.barShown).toBe(false);

		edit('my_profile');
		expect(view.barShown).toBe(true);
		search('');
		expect(shows('result-profile')).toBe(true);

		edit('my_profile', false);
		expect(shows('open-tab')).toBe(true);
	});

	it('does not collapse a section of the results that has unsaved edits', () => {
		render(
			<AllSettingsRenderer
				searchQuery="pronouns"
				searchResults={[{tab: profileTab, matchedItems: [], score: 1}]}
				groupedSettingsTabs={{user_settings: [profileTab]}}
				data-flx="app.fork-settings-search-unsaved-edits-test.all-settings-renderer"
			/>,
		);
		const collapse = () =>
			act(() =>
				container
					.querySelector<HTMLElement>(
						'[data-flx="app.all-settings-renderer.settings-section.section-header.toggle-expand.button"]',
					)
					?.click(),
			);
		edit('my_profile');
		collapse();
		expect(shows('result-profile')).toBe(true);
		expect(flashes('my_profile')).toBe(1);

		edit('my_profile', false);
		collapse();
		expect(shows('result-profile')).toBe(false);
	});
});
