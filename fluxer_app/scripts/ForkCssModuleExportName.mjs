// SPDX-License-Identifier: AGPL-3.0-or-later

// Fork: the name under which the app's build exports a CSS module class (tyne-chat/tyne#1215). Shared by the
// fork's CSS module lint (scripts/fork-lint/css-module-usage.mjs, tyne-chat/tyne#1213) and the CSS module types
// (ForkGenerateCssTypes.ts), so that both read a module the way the build writes it.

/**
 * The name a class is exported under. The app's CSS modules use `exportsConvention: 'camel-case-only'`
 * (rspack.config.mjs): webpack's `camelCase` (`lib/util/conventions.js`) without its upper-casing after digits,
 * as rspack 2.3.6 builds it (`a1b` stays `a1b`, `type_update` becomes `typeUpdate`, `myURLThing` `myUrlThing`).
 * @param {string} className
 * @returns {string}
 */
export function cssModuleExportName(className) {
	let result = className.trim();
	if (result.length === 0) return '';
	if (result.length === 1) return result.toLowerCase();
	if (result !== result.toLowerCase()) result = preserveCamelCase(result);
	return result
		.replace(/^[_.\- ]+/, '')
		.toLowerCase()
		.replace(/[_.\- ]+([\p{Alpha}\p{N}_]|$)/gu, (_, p1) => p1.toUpperCase());
}

function preserveCamelCase(input) {
	let string = input;
	let isLastCharLower = false;
	let isLastCharUpper = false;
	let isLastLastCharUpper = false;
	for (let i = 0; i < string.length; i++) {
		const character = string[i];
		if (isLastCharLower && /[\p{Lu}]/u.test(character)) {
			string = `${string.slice(0, i)}-${string.slice(i)}`;
			isLastCharLower = false;
			isLastLastCharUpper = isLastCharUpper;
			isLastCharUpper = true;
			i++;
		} else if (isLastCharUpper && isLastLastCharUpper && /[\p{Ll}]/u.test(character)) {
			string = `${string.slice(0, i - 1)}-${string.slice(i - 1)}`;
			isLastLastCharUpper = isLastCharUpper;
			isLastCharUpper = false;
			isLastCharLower = true;
		} else {
			isLastCharLower = character.toLowerCase() === character && character.toUpperCase() !== character;
			isLastLastCharUpper = isLastCharUpper;
			isLastCharUpper = character.toUpperCase() === character && character.toLowerCase() !== character;
		}
	}
	return string;
}
