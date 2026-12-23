// SPDX-License-Identifier: AGPL-3.0-or-later
// @vitest-environment happy-dom

// What the settings windows ask before a tab goes away, and the search that waits for unsaved edits
// (tyne-chat/tyne#1272, tyne-chat/tyne#1273).

import {observer} from 'mobx-react-lite';
import {act, type ReactElement} from 'react';
import {createRoot, type Root} from 'react-dom/client';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

(globalThis as {IS_REACT_ACT_ENVIRONMENT?: boolean}).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('@lingui/core/macro', () => {
	const descriptor = (value: unknown): unknown => (typeof value === 'string' ? {message: value} : value);
	return {msg: descriptor, t: descriptor, plural: () => '', select: () => '', selectOrdinal: () => ''};
});

const {default: UnsavedChanges} = await import('@app/features/ui/state/UnsavedChanges');
const {forkRefusesToLeaveTab} = await import('@app/features/ui/unsaved_changes/ForkUnsavedTab');
const {forkUnsavedSettingsTab, useForkSearchHeldByEdits} = await import(
	'@app/features/user/components/settings_utils/ForkUnsavedSettingsTab'
);

const TABS = ['my_profile', 'privacy_safety', 'overview'];

function flashes(tabId: string): number {
	return UnsavedChanges.flashTriggers[tabId] ?? 0;
}

function reset(): void {
	for (const tabId of TABS) UnsavedChanges.clearUnsavedChanges(tabId);
	UnsavedChanges.flashTriggers = {};
}

let container: HTMLDivElement;
let root: Root;

function render(element: ReactElement): void {
	act(() => root.render(element));
}

beforeEach(() => {
	reset();
	container = document.createElement('div');
	document.body.appendChild(container);
	root = createRoot(container);
});

afterEach(() => {
	act(() => root.unmount());
	container.remove();
	reset();
});

describe('the settings tab to protect (fork)', () => {
	it('is the selected tab when nothing is unsaved', () => {
		UnsavedChanges.setUnsavedChanges('my_profile', false);
		expect(forkUnsavedSettingsTab('themes')).toBe('themes');
		expect(forkUnsavedSettingsTab(null)).toBeUndefined();
	});

	it('is the one edited inside the search results, not the selected tab', () => {
		UnsavedChanges.setUnsavedChanges('my_profile', true);
		expect(forkUnsavedSettingsTab('themes')).toBe('my_profile');
	});

	it('is the selected tab first when both have edits', () => {
		UnsavedChanges.setUnsavedChanges('my_profile', true);
		UnsavedChanges.setUnsavedChanges('privacy_safety', true);
		expect(forkUnsavedSettingsTab('privacy_safety')).toBe('privacy_safety');
	});

	it("ignores another window's edits: community and channel settings use the same store", () => {
		UnsavedChanges.setUnsavedChanges('overview', true);
		expect(forkUnsavedSettingsTab('themes')).toBe('themes');
	});

	it('refuses to leave only a tab with edits, and flashes its bar', () => {
		expect(forkRefusesToLeaveTab(undefined)).toBe(false);
		expect(forkRefusesToLeaveTab('my_profile')).toBe(false);
		expect(flashes('my_profile')).toBe(0);
		UnsavedChanges.setUnsavedChanges('my_profile', true);
		expect(forkRefusesToLeaveTab('my_profile')).toBe(true);
		expect(flashes('my_profile')).toBe(1);
	});
});

describe('the settings search (fork)', () => {
	let search: (query: string) => void = () => {};
	const Search = observer(({selectedTab}: {selectedTab: string}) => {
		const [applied, setQuery] = useForkSearchHeldByEdits(selectedTab);
		search = setQuery;
		return <output data-flx="user.fork-unsaved-settings-tab-test.search.applied">{applied}</output>;
	});
	const applied = () => container.textContent;

	it('applies at once when nothing is unsaved', () => {
		render(<Search selectedTab="my_profile" data-flx="user.fork-unsaved-settings-tab-test.search" />);
		act(() => search('theme'));
		expect(applied()).toBe('theme');
		act(() => search(''));
		expect(applied()).toBe('');
	});

	it('waits for the open tab, flashes once for each query, and applies after a save', () => {
		render(<Search selectedTab="my_profile" data-flx="user.fork-unsaved-settings-tab-test.search" />);
		act(() => UnsavedChanges.setUnsavedChanges('my_profile', true));
		act(() => search('theme'));
		expect(applied()).toBe('');
		expect(flashes('my_profile')).toBe(1);
		act(() => search('themes'));
		expect(applied()).toBe('');
		expect(flashes('my_profile')).toBe(2);
		act(() => UnsavedChanges.setUnsavedChanges('my_profile', false));
		expect(applied()).toBe('themes');
		expect(flashes('my_profile')).toBe(2);
	});

	it('forgets a waiting query that is cleared again', () => {
		render(<Search selectedTab="my_profile" data-flx="user.fork-unsaved-settings-tab-test.search" />);
		act(() => UnsavedChanges.setUnsavedChanges('my_profile', true));
		act(() => search('theme'));
		act(() => search(''));
		act(() => UnsavedChanges.setUnsavedChanges('my_profile', false));
		expect(applied()).toBe('');
	});

	it('keeps the results while a tab inside them has edits, also when the search is cleared', () => {
		render(<Search selectedTab="themes" data-flx="user.fork-unsaved-settings-tab-test.search" />);
		act(() => search('pronouns'));
		act(() => UnsavedChanges.setUnsavedChanges('my_profile', true));
		act(() => search(''));
		expect(applied()).toBe('pronouns');
		expect(flashes('my_profile')).toBe(1);
		act(() => UnsavedChanges.clearUnsavedChanges('my_profile'));
		expect(applied()).toBe('');
	});
});
