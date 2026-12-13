// SPDX-License-Identifier: AGPL-3.0-or-later

import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import {describe, expect, it} from 'vitest';

const FEATURES = join(__dirname, '..', '..');
const read = (file: string) => readFileSync(join(FEATURES, file), 'utf8');

// Block persona sits just before the account's Block in upstream's user menus and long-press sheets
// (tyne-chat/tyne#1234), by one line each. These menus have no tests of their own here, so a rebase
// that drops or moves a hook fails this instead of quietly losing the item.
describe('Block persona in the account menus', () => {
	it.each([
		['ui/action_menu/GuildMemberContextMenu.tsx', '<PersonaBlockAccountMenuItem', 'persona={mentionPersona}'],
		['ui/action_menu/UserContextMenu.tsx', '<PersonaBlockAccountMenuItem', 'persona={mentionPersona}'],
		[
			'guild/components/modals/guild_tabs/GuildMemberActionsSheet.tsx',
			'personaBlockSheetItems(',
			'message?.subprofile',
		],
		['user/components/modals/UserProfileActionsSheet.tsx', 'personaBlockSheetItems(', 'message?.subprofile'],
	])('%s hands the persona over before the account’s Block', (file, hook, persona) => {
		const source = read(file);
		const at = source.indexOf(hook);
		expect(at).toBeGreaterThan(-1);
		expect(source.indexOf(persona, at)).toBeGreaterThan(at);
		const accountBlock = source.indexOf('BLOCK_DESCRIPTOR', at);
		const accountBlockItem = source.indexOf('BlockUserMenuItem', at);
		expect(Math.max(accountBlock, accountBlockItem)).toBeGreaterThan(at);
	});
});
