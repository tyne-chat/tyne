// SPDX-License-Identifier: AGPL-3.0-or-later

// Fork: where the keyboard is when another tab comes to the front (tyne-chat/tyne#1311). As in a
// browser it is in the page and not on the tab bar, unless someone went to the bar with the keyboard.
// Changing tabs takes the old conversation's message box away, and upstream leaves nothing in its
// place: the caret was gone after every Ctrl+Tab.

import {isChannelTextareaElement} from '@app/features/app/keybindings/utils/EditableElement';
import {locationTabChannelId, type TabStripModel} from '@app/features/desktop_tabs/model/TabStripModel';
import {focusChannelTextareaIfFocusLost} from '@app/features/messaging/utils/ChannelTextareaFocusUtils';
import {canFocusTextarea, type FocusableElementType} from '@app/features/platform/utils/InputFocusManager';
import KeyboardMode from '@app/features/ui/state/KeyboardMode';
import {reaction} from 'mobx';
import type React from 'react';

const LEFT_BUTTON = 0;
const MIDDLE_BUTTON = 1;

// For onMouseDown on the tab bar: a press neither takes the focus from the page nor, with the middle
// button on Windows, starts to scroll a bar that is full.
export function keepFocusInPage(event: React.MouseEvent): void {
	if (event.button === LEFT_BUTTON || event.button === MIDDLE_BUTTON) event.preventDefault();
}

// What the keyboard was on in the old tab, such as the channel list after a click there, is not where
// anyone goes on in the new one. It stays where someone put it with the keyboard, and in a dialog or
// popout; but on the bar only with the tab that is now in front.
function leaveOldPlace(frontId: string | null): void {
	const {activeElement} = document;
	// The old message box goes away by itself.
	if (!(activeElement instanceof HTMLElement) || isChannelTextareaElement(activeElement)) return;
	const item = activeElement.closest<HTMLElement>('[data-strip-item]');
	const stays =
		item !== null
			? item.dataset.stripItem === frontId
			: KeyboardMode.keyboardModeEnabled || !canFocusTextarea(activeElement as FocusableElementType);
	if (!stays) activeElement.blur();
}

// The two sides of split view hand over between themselves (LocationSplitLayout.tsx).
export function followTabsWithFocus(model: TabStripModel): () => void {
	return reaction(
		() => model.activeId,
		() => {
			const front = model.tabs.find((tab) => tab.id === model.focusedTabId);
			leaveOldPlace(front?.id ?? null);
			const channelId = front === undefined ? null : locationTabChannelId(front.route);
			if (channelId !== null) focusChannelTextareaIfFocusLost(channelId);
		},
	);
}
