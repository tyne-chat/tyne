// SPDX-License-Identifier: AGPL-3.0-or-later

// Fork: tests of the CSS module types (scripts/ForkGenerateCssTypes.ts, tyne-chat/tyne#1215): each class is typed
// under the name the build exports, so a read of a name the build never exports fails the typecheck.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {DtsCreator} from 'typed-css-modules/lib/dts-creator';
import {afterAll, describe, expect, it} from 'vitest';
import {forkCssModuleTypes} from '../../../../scripts/ForkGenerateCssTypes';

const SCRATCH = fs.mkdtempSync(path.join(os.tmpdir(), 'fork-css-types-'));

afterAll(() => {
	fs.rmSync(SCRATCH, {recursive: true, force: true});
});

async function libraryContent(css: string) {
	fs.writeFileSync(path.join(SCRATCH, 'Thing.module.css'), css);
	return new DtsCreator({rootDir: SCRATCH, searchDir: '.'}).create(path.join(SCRATCH, 'Thing.module.css'));
}

describe('forkCssModuleTypes', () => {
	it('types each class under the name rspack exports it as', () => {
		expect(forkCssModuleTypes(['type_update', 'icon', 'rowGroupDM', 'indicatorP2p', 'menu-item', 'x__y'], '\n')).toBe(
			[
				'declare const styles: {',
				'  readonly "icon": string;',
				'  readonly "indicatorP2p": string;',
				'  readonly "menuItem": string;',
				'  readonly "rowGroupDm": string;',
				'  readonly "typeUpdate": string;',
				'  readonly "xY": string;',
				'};',
				'export = styles;',
				'',
				'',
			].join('\n'),
		);
	});

	it('writes one key for classes the build exports under the same name', () => {
		expect(forkCssModuleTypes(['a-b', 'a_b', 'aB'], '\n')).toBe(
			['declare const styles: {', '  readonly "aB": string;', '};', 'export = styles;', '', ''].join('\n'),
		);
	});

	it('writes an empty module as typed-css-modules does', () => {
		expect(forkCssModuleTypes([])).toBe('export {};');
	});

	it("matches typed-css-modules' own file where the stylesheet already spells the exported names", async () => {
		const content = await libraryContent('.icon { color: red; }\n.iconGlyph { color: blue; }\n');
		expect(content.tokens.sort()).toEqual(['icon', 'iconGlyph']);
		expect(forkCssModuleTypes(content.tokens)).toBe(content.formatted);
	});

	it("differs from typed-css-modules' file where the build renames a class", async () => {
		const content = await libraryContent('.type_update .icon { color: red; }\n');
		expect(content.formatted).toContain('"type_update"');
		const typed = forkCssModuleTypes(content.tokens);
		expect(typed).toContain('"typeUpdate"');
		expect(typed).not.toContain('type_update');
	});
});
