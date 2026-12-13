// SPDX-License-Identifier: AGPL-3.0-or-later

// Message on a persona opens its account's DM. When you have blocked the account, the persona's
// button says Open DM and asks first, as the account's own profile does (upstream's
// UserProfilePopout and UserProfileModal; tyne-chat/tyne#1233). Labels read
// `Relationships.isBlocked(user.id)`, which observers follow.

import Relationships from '@app/features/relationship/state/Relationships';
import * as ModalCommands from '@app/features/ui/commands/ModalCommands';
import {blockedDmConfirmModal} from '@app/features/user/utils/DMActionUtils';
import type {I18n} from '@lingui/core';

/** Opens the DM at once, or after the blocked-user confirmation, which names `ownerName`. */
export function openPersonaOwnerDm(
	i18n: I18n,
	userId: string,
	ownerName: string,
	open: () => void | Promise<void>,
	dataFlx: string,
): void {
	if (!Relationships.isBlocked(userId)) {
		void open();
		return;
	}
	ModalCommands.push(blockedDmConfirmModal(i18n, ownerName, open, dataFlx));
}
