// SPDX-License-Identifier: AGPL-3.0-or-later

// Fork: "Move to new window" in the menus of a tab and of a group of tabs. The same as dragging it off
// the strip (ForkTabTear.ts), for the keyboard and for anyone who would rather not drag.

import {canLeaveWindow, moveToAnotherWindow} from '@app/features/desktop_tabs/state/ForkWindowTabs';
import LocationTabs from '@app/features/desktop_tabs/state/LocationTabs';
import {Logger} from '@app/features/platform/utils/AppLogger';
import {MOVE_TO_NEW_WINDOW_DESCRIPTOR} from '@app/features/platform/utils/ForkAppWindowMessageDescriptors';
import {OpenLinkIcon} from '@app/features/ui/action_menu/ContextMenuIcons';
import {MenuItem} from '@app/features/ui/action_menu/MenuItem';
import {useLingui} from '@lingui/react/macro';
import {observer} from 'mobx-react-lite';

const logger = new Logger('ForkMoveToNewWindowMenuItem');

interface ForkMoveToNewWindowMenuItemProps {
	readonly stripItemId: string;
	readonly onClose: () => void;
}

export const ForkMoveToNewWindowMenuItem = observer(function ForkMoveToNewWindowMenuItem({
	stripItemId,
	onClose,
}: ForkMoveToNewWindowMenuItemProps) {
	const {i18n} = useLingui();
	if (!canLeaveWindow(LocationTabs, stripItemId, false)) return null;
	return (
		<MenuItem
			icon={<OpenLinkIcon data-flx="desktop-tabs.fork-move-to-new-window-menu-item.icon" />}
			onClick={() => {
				onClose();
				moveToAnotherWindow(LocationTabs, stripItemId, {byPointer: false}).catch((error: unknown) =>
					logger.error('Failed to move a tab to a new window', error),
				);
			}}
			data-flx="desktop-tabs.fork-move-to-new-window-menu-item.menu-item"
		>
			{i18n._(MOVE_TO_NEW_WINDOW_DESCRIPTOR)}
		</MenuItem>
	);
});
