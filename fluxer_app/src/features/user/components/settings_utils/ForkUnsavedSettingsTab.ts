// SPDX-License-Identifier: AGPL-3.0-or-later

// Fork: which user settings tab holds unsaved edits, and a search that waits for it
// (tyne-chat/tyne#1272). The rule it serves is in ForkUnsavedTab.ts.
//
// The search results put several tabs on screen at once, so the bar and the guards follow the one
// with edits, not the selected tab. The open tab cannot simply stay mounted behind the results: they
// may show a second copy of it, and both copies would report their edits under the same key.

import UnsavedChanges from '@app/features/ui/state/UnsavedChanges';
import {forkHasUnsavedEdits, forkRefusesToLeaveTab} from '@app/features/ui/unsaved_changes/ForkUnsavedTab';
import {forkIsUserSettingsTabType} from '@app/features/user/components/settings_utils/UserSettingsDeepLinks';
import {useEffect, useState} from 'react';

/**
 * The user settings tab whose edits the window has to protect: the selected tab, or one edited
 * inside the search results. The selected tab when nothing is unsaved.
 */
export function forkUnsavedSettingsTab(selectedTab?: string | null): string | undefined {
	if (selectedTab != null && forkHasUnsavedEdits(selectedTab)) return selectedTab;
	const edited = Object.keys(UnsavedChanges.unsavedChanges).find(
		(tabId) => forkHasUnsavedEdits(tabId) && forkIsUserSettingsTabType(tabId),
	);
	return edited ?? selectedTab ?? undefined;
}

/**
 * The settings search's applied query, as `useState`. Applying one replaces the tabs on screen, so
 * while one of them has unsaved edits a new query flashes the bar and waits; it applies once the
 * edits are saved or reset. Call from an observer.
 */
export function useForkSearchHeldByEdits(selectedTab?: string | null): [string, (query: string) => void] {
	const [requested, setRequested] = useState('');
	const [applied, setApplied] = useState('');
	const protectedTab = forkUnsavedSettingsTab(selectedTab);
	const held = forkHasUnsavedEdits(protectedTab);
	useEffect(() => {
		if (requested === applied) return;
		if (held && forkRefusesToLeaveTab(protectedTab)) return;
		setApplied(requested);
	}, [requested, applied, held, protectedTab]);
	return [applied, setRequested];
}
