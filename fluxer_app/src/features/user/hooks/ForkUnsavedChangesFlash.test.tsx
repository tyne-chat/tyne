// SPDX-License-Identifier: AGPL-3.0-or-later
// @vitest-environment happy-dom

// The unsaved-changes bar counts each tab's flashes on their own. A settings window keeps one bar for
// all its tabs, and carried the last tab's count over to the next one (tyne-chat/tyne#1329).

import UnsavedChanges from '@app/features/ui/state/UnsavedChanges';
import {useUnsavedChangesFlash} from '@app/features/user/hooks/useUnsavedChangesFlash';
import {observer} from 'mobx-react-lite';
import {act, type ReactElement} from 'react';
import {createRoot, type Root} from 'react-dom/client';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

(globalThis as {IS_REACT_ACT_ENVIRONMENT?: boolean}).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;

const Bar = observer(({tabId}: {tabId: string}) => {
	const {flashBanner} = useUnsavedChangesFlash(tabId);
	return <output data-flx="user.fork-unsaved-changes-flash-test.bar.flash">{flashBanner ? 'flash' : 'calm'}</output>;
});

function render(element: ReactElement): void {
	act(() => root.render(element));
}

function showTab(tabId: string): void {
	render(<Bar tabId={tabId} data-flx="user.fork-unsaved-changes-flash-test.show-tab.bar" />);
}

function flash(tabId: string, times: number): void {
	for (let i = 0; i < times; i++) act(() => UnsavedChanges.triggerFlash(tabId));
	act(() => void vi.advanceTimersByTime(400));
}

beforeEach(() => {
	vi.useFakeTimers();
	UnsavedChanges.flashTriggers = {};
	container = document.createElement('div');
	document.body.appendChild(container);
	root = createRoot(container);
});

afterEach(() => {
	act(() => root.unmount());
	container.remove();
	UnsavedChanges.flashTriggers = {};
	vi.useRealTimers();
});

describe('useUnsavedChangesFlash across tabs (fork)', () => {
	it('flashes for a tab after another one flashed more often', () => {
		showTab('my_profile');
		flash('my_profile', 3);
		showTab('privacy_safety');
		expect(container.textContent).toBe('calm');
		act(() => UnsavedChanges.triggerFlash('privacy_safety'));
		expect(container.textContent).toBe('flash');
	});

	it('does not repeat an old flash when a tab comes back', () => {
		showTab('my_profile');
		flash('my_profile', 3);
		showTab('privacy_safety');
		showTab('my_profile');
		expect(container.textContent).toBe('calm');
	});
});
