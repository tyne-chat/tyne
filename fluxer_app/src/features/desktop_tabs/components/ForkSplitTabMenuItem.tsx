// SPDX-License-Identifier: AGPL-3.0-or-later

// Fork: "Open in split view" in the menu of the tab in front (tyne-chat/tyne#1311). Upstream has it only
// on the other tabs. It does what upstream's shortcut does: the next tab, or else the one before, opens
// on the right.

import {OPEN_IN_SPLIT_VIEW_DESCRIPTOR} from '@app/features/desktop_tabs/components/TabStripMessages';
import {forkSplitWithNeighbour} from '@app/features/desktop_tabs/model/ForkSplitNeighbour';
import LocationTabs from '@app/features/desktop_tabs/state/LocationTabs';
import {MenuGroup} from '@app/features/ui/action_menu/MenuGroup';
import {MenuItem} from '@app/features/ui/action_menu/MenuItem';
import {useLingui} from '@lingui/react/macro';
import {SquareSplitHorizontalIcon} from '@phosphor-icons/react';
import {observer} from 'mobx-react-lite';

interface ForkSplitTabMenuItemProps {
	readonly tabId: string;
	readonly onClose: () => void;
}

export const ForkSplitTabMenuItem = observer(function ForkSplitTabMenuItem({
	tabId,
	onClose,
}: ForkSplitTabMenuItemProps) {
	const {i18n} = useLingui();
	if (tabId !== LocationTabs.activeId || LocationTabs.shownSplit !== null) return null;
	if (forkSplitWithNeighbour(LocationTabs, 'left') === null) return null;
	return (
		<MenuGroup data-flx="desktop-tabs.fork-split-tab-menu-item.group">
			<MenuItem
				icon={<SquareSplitHorizontalIcon weight="fill" data-flx="desktop-tabs.fork-split-tab-menu-item.icon" />}
				onClick={() => {
					onClose();
					LocationTabs.toggleSplit();
				}}
				data-flx="desktop-tabs.fork-split-tab-menu-item.menu-item"
			>
				{i18n._(OPEN_IN_SPLIT_VIEW_DESCRIPTOR)}
			</MenuItem>
		</MenuGroup>
	);
});
