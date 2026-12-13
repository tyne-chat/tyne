// SPDX-License-Identifier: AGPL-3.0-or-later

// Fork: the types of the app's CSS modules (`*.module.css.d.ts`) under the names the build exports
// (tyne-chat/tyne#1215). rspack exports a module's classes in camel case only (`exportsConvention:
// 'camel-case-only'` in rspack.config.mjs), so `.type_update` is `styles.typeUpdate`. typed-css-modules, as
// upstream's GenerateCssTypes.ts runs it, types the classes as the stylesheet spells them, so a read of a name the
// build never exports typechecked and was undefined at run time: the activity log's icon tones (#1215) and the
// group DM skeleton (#1232). Its own `camelCase` option is not the build's rule either: it upper-cases after a
// digit (`indicatorP2p` would be typed `indicatorP2P`). So this runs typed-css-modules for the class list and
// writes the names cssModuleExportName gives, which the fork's lint tests pin to rspack's output.

import {watch as watchDirectory} from 'node:fs';
import {glob, stat} from 'node:fs/promises';
import {EOL} from 'node:os';
import path from 'node:path';
import {DtsCreator} from 'typed-css-modules/lib/dts-creator';
import {cssModuleExportName} from './ForkCssModuleExportName.mjs';

/**
 * A CSS module's declaration file, in typed-css-modules' format, with each token under its exported name.
 */
export function forkCssModuleTypes(tokens: ReadonlyArray<string>, eol: string = EOL): string {
	const names = new Set(tokens.map((token) => cssModuleExportName(token)).filter((name) => name.length > 0));
	const lines = [...names].map((name) => `readonly ${JSON.stringify(name)}: string;`).sort();
	if (lines.length === 0) return 'export {};';
	return ['declare const styles: {', ...lines.map((line) => `  ${line}`), '};', 'export = styles;', ''].join(eol) + eol;
}

/**
 * Writes the declaration file of every CSS module under `searchDir` matching `pattern`, as typed-css-modules'
 * `run` does, and with `watch` keeps them up to date as modules are added, changed and removed.
 */
export async function forkGenerateCssTypes(
	searchDir: string,
	{pattern, watch}: {pattern: string; watch: boolean},
): Promise<void> {
	const creator = new DtsCreator({rootDir: process.cwd(), searchDir});
	const write = async (file: string): Promise<void> => {
		try {
			const content = await creator.create(file, undefined, watch);
			await content.writeFile(() => forkCssModuleTypes(content.tokens));
		} catch (error) {
			console.error(`[Error] ${file}: ${String(error)}`);
		}
	};
	const files: Array<string> = [];
	for await (const file of glob(`${searchDir}/${pattern}`)) files.push(file);
	await Promise.all(files.map(write));
	console.log(`Wrote the types of ${files.length} CSS modules`);
	if (!watch) return;

	const remove = async (file: string): Promise<void> => {
		try {
			await (await creator.create(file, undefined, true, true)).deleteFile();
		} catch (error) {
			console.error(`[Error] ${file}: ${String(error)}`);
		}
	};
	console.log(`Watch ${searchDir}/${pattern}...`);
	watchDirectory(searchDir, {recursive: true}, (_event, name) => {
		if (!name || !path.matchesGlob(name, pattern)) return;
		const file = path.join(searchDir, name);
		void stat(file).then(
			() => write(file),
			() => remove(file),
		);
	});
	await new Promise<never>(() => {});
}
