// SPDX-License-Identifier: AGPL-3.0-or-later

// Fork: strings both the fork and upstream have (upstream adopted one of the fork's, or ships the same
// words). Upstream adds a string in English first and translates it later, if at all: on 2026-12-19 it
// had translated 90 of its 9,714 Toki Pona strings. Until it has, the fork's translation is the only
// one, so the fork keeps it (tyne-chat/tyne#1295).

/**
 * The fork's translations, in one language, of strings upstream has but has not translated there.
 * `ForkI18n.ts` layers the fork's catalogue over upstream's, so an entry must go once upstream
 * translates the string.
 * @template {{msgstr: string}} Entry
 * @param {{
 *   used: ReadonlyMap<string, Entry>;
 *   fork: ReadonlyMap<string, Entry>;
 *   upstream: ReadonlyMap<string, Entry>;
 * }} catalogues strings used in source, and the language's fork and upstream catalogues, by entry key
 * @returns {Map<string, Entry>} source entries with the fork's `msgstr`
 */
export function keptTranslations({used, fork, upstream}) {
	const kept = new Map();
	for (const [key, entry] of fork) {
		const source = used.get(key);
		const theirs = upstream.get(key);
		if (source && theirs && !theirs.msgstr && entry.msgstr) {
			kept.set(key, {...source, msgstr: entry.msgstr});
		}
	}
	return kept;
}
