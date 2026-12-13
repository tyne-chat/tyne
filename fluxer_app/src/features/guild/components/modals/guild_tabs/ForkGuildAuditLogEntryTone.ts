// SPDX-License-Identifier: AGPL-3.0-or-later

// Fork: the GuildAuditLogTab.module.css key that tints an activity log entry's icon by what the action did: green
// for a creation, yellow for an update, red for a deletion (tyne-chat/tyne#1215). The app's CSS modules export class
// names in camel case only (`exportsConvention: 'camel-case-only'` in rspack.config.mjs), so `.type_update` is read
// as `typeUpdate`. Upstream's `type_${actionKind}` matched no class, and every entry kept the neutral icon.

import {AuditLogActionKind} from '@app/features/guild/components/modals/guild_tabs/GuildAuditLogTabConstants';

const ACTION_CLASS_KEYS = {
	[AuditLogActionKind.CREATE]: 'typeCreate',
	[AuditLogActionKind.UPDATE]: 'typeUpdate',
	[AuditLogActionKind.DELETE]: 'typeDelete',
} as const satisfies Record<AuditLogActionKind, string>;

export function forkAuditLogActionClassKey(
	actionKind: AuditLogActionKind,
): (typeof ACTION_CLASS_KEYS)[AuditLogActionKind] {
	return ACTION_CLASS_KEYS[actionKind];
}
