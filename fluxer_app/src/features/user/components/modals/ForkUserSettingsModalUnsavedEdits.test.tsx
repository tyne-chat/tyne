// SPDX-License-Identifier: AGPL-3.0-or-later
// @vitest-environment happy-dom

// The User Settings window keeps unsaved edits when something other than a click on a tab would take
// their tab away: a settings link, a section of another tab, the close button (tyne-chat/tyne#1272).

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

const view = vi.hoisted(() => ({selectedTab: '', pendingSection: null as string | null, close: () => {}}));
vi.mock('@app/features/app/components/dialogs/components/DesktopSettingsView', () => ({
	DesktopSettingsView: (props: {selectedTab: string; pendingSection: string | null}) => {
		view.selectedTab = props.selectedTab;
		view.pendingSection = props.pendingSection;
		return null;
	},
}));
vi.mock('@app/features/app/components/dialogs/components/MobileSettingsView', () => ({MobileSettingsView: () => null}));
vi.mock('@app/features/app/components/dialogs/Modal', () => ({
	Root: ({children, onClose}: {children?: unknown; onClose: () => void}) => {
		view.close = onClose;
		return children ?? null;
	},
	ScreenReaderLabel: () => null,
}));
const pop = vi.hoisted(() => vi.fn());
vi.mock('@app/features/ui/commands/ModalCommands', async (importOriginal) => ({
	...(await importOriginal<typeof import('@app/features/ui/commands/ModalCommands')>()),
	pop,
}));

import {ComponentBus} from '@app/features/platform/utils/ComponentBus';
import UnsavedChanges from '@app/features/ui/state/UnsavedChanges';
import {UserSettingsModal} from '@app/features/user/components/modals/UserSettingsModal';
import {act} from 'react';
import {createRoot, type Root} from 'react-dom/client';

(globalThis as {IS_REACT_ACT_ENVIRONMENT?: boolean}).IS_REACT_ACT_ENVIRONMENT = true;

const flashes = (tabId: string): number => UnsavedChanges.flashTriggers[tabId] ?? 0;
const edit = (tabId: string, dirty = true) => act(() => UnsavedChanges.setUnsavedChanges(tabId, dirty));
const jumpTo = (tab: string, section?: string) =>
	act(() => {
		ComponentBus.dispatch('USER_SETTINGS_TAB_SELECT', {tab, section});
	});

describe('the User Settings window with unsaved edits (fork)', () => {
	let container: HTMLDivElement;
	let root: Root;

	beforeEach(() => {
		pop.mockClear();
		container = document.createElement('div');
		document.body.appendChild(container);
		root = createRoot(container);
		act(() =>
			root.render(
				<UserSettingsModal
					initialTab="my_profile"
					data-flx="user.fork-user-settings-modal-unsaved-edits-test.user-settings-modal"
				/>,
			),
		);
	});

	afterEach(() => {
		act(() => root.unmount());
		container.remove();
		for (const tabId of Object.keys(UnsavedChanges.unsavedChanges)) UnsavedChanges.clearUnsavedChanges(tabId);
		UnsavedChanges.flashTriggers = {};
	});

	it('follows a link to another tab when nothing is unsaved', () => {
		expect(view.selectedTab).toBe('my_profile');
		jumpTo('appearance');
		expect(view.selectedTab).toBe('appearance');
	});

	it('keeps the edited tab on a link to another tab, and flashes the bar', () => {
		edit('my_profile');
		jumpTo('appearance', 'theme');
		expect(view.selectedTab).toBe('my_profile');
		expect(view.pendingSection).toBeNull();
		expect(flashes('my_profile')).toBe(1);

		edit('my_profile', false);
		jumpTo('appearance');
		expect(view.selectedTab).toBe('appearance');
	});

	it('still goes to a section of the edited tab itself', () => {
		edit('my_profile');
		jumpTo('my_profile', 'badges');
		expect(view.pendingSection).toBe('badges');
		expect(flashes('my_profile')).toBe(0);
	});

	it('does not close over edits made in another tab inside the search results', () => {
		jumpTo('appearance');
		edit('privacy_safety');
		act(() => view.close());
		expect(pop).not.toHaveBeenCalled();
		expect(flashes('privacy_safety')).toBe(1);

		edit('privacy_safety', false);
		act(() => view.close());
		expect(pop).toHaveBeenCalledTimes(1);
	});
});
