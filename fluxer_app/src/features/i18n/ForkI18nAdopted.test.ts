// SPDX-License-Identifier: AGPL-3.0-or-later

import {describe, expect, it} from 'vitest';
import {keptTranslations} from '../../../scripts/fork-i18n-adopted.mjs';

// Fork: the fork's translation of a string upstream has too stays until upstream translates it
// (tyne-chat/tyne#1295).

const entry = (msgid: string, msgstr = '', comments: Array<string> = []) => ({msgid, msgstr, comments});
const catalogue = (...entries: Array<ReturnType<typeof entry>>) => new Map(entries.map((e) => [e.msgid, e]));

describe('keptTranslations', () => {
	const used = catalogue(entry('Keep editing', '', ['#. now in source']));

	it("keeps the fork's translation while upstream's is empty, with the source's comments", () => {
		const kept = keptTranslations({
			used,
			fork: catalogue(entry('Keep editing', 'o awen ante', ['#. old'])),
			upstream: catalogue(entry('Keep editing')),
		});
		expect([...kept.values()]).toEqual([entry('Keep editing', 'o awen ante', ['#. now in source'])]);
	});

	it('gives it up once upstream has translated the string', () => {
		const kept = keptTranslations({
			used,
			fork: catalogue(entry('Keep editing', 'o awen ante')),
			upstream: catalogue(entry('Keep editing', 'o ante awen')),
		});
		expect(kept.size).toBe(0);
	});

	it('gives it up once the string is no longer used', () => {
		const kept = keptTranslations({
			used: catalogue(),
			fork: catalogue(entry('Keep editing', 'o awen ante')),
			upstream: catalogue(entry('Keep editing')),
		});
		expect(kept.size).toBe(0);
	});

	it("leaves out the fork's own strings and empty translations", () => {
		const kept = keptTranslations({
			used: catalogue(entry('Persona'), entry('Keep editing')),
			fork: catalogue(entry('Persona', 'jan insa'), entry('Keep editing')),
			upstream: catalogue(entry('Keep editing')),
		});
		expect(kept.size).toBe(0);
	});
});
