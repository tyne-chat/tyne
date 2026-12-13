// SPDX-License-Identifier: AGPL-3.0-or-later

// Fork: the activity log reads its icon tones under the names the CSS module really exports (tyne-chat/tyne#1215).

import fs from 'node:fs';
import path from 'node:path';
import {forkAuditLogActionClassKey} from '@app/features/guild/components/modals/guild_tabs/ForkGuildAuditLogEntryTone';
import {AuditLogActionKind} from '@app/features/guild/components/modals/guild_tabs/GuildAuditLogTabConstants';
import {describe, expect, it} from 'vitest';
import {
	cssModuleExportName,
	extractCssModuleClassSelectors,
} from '../../../../../../scripts/fork-lint/css-module-usage.mjs';

const CSS = fs.readFileSync(path.resolve(__dirname, 'GuildAuditLogTab.module.css'), 'utf8');
const EXPORTED = new Set(extractCssModuleClassSelectors(CSS).map((selector) => cssModuleExportName(selector.name)));

describe('forkAuditLogActionClassKey', () => {
	it.each(Object.values(AuditLogActionKind))('reads the exported name of .type_%s', (kind) => {
		const key = forkAuditLogActionClassKey(kind);
		expect(EXPORTED.has(key), key).toBe(true);
		expect(key).toBe(cssModuleExportName(`type_${kind}`));
	});

	it('never reads the class as the stylesheet spells it, which the module does not export', () => {
		for (const kind of Object.values(AuditLogActionKind)) {
			expect(EXPORTED.has(`type_${kind}`)).toBe(false);
		}
	});
});
