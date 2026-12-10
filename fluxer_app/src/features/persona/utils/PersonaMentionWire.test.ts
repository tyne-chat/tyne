// SPDX-License-Identifier: AGPL-3.0-or-later

import {personaIdOfMentionWire} from '@app/features/persona/utils/PersonaMentionWire';
import {describe, expect, it} from 'vitest';

describe('personaIdOfMentionWire', () => {
	it('reads the persona of a persona mention, numeric or a slug', () => {
		expect(personaIdOfMentionWire('<@123456789012345678:987654321>')).toBe('987654321');
		expect(personaIdOfMentionWire('<@!123:bob_the-fox9>')).toBe('bob_the-fox9');
	});

	it('gives null for a plain mention and for anything that is not one mention', () => {
		expect(personaIdOfMentionWire('<@123>')).toBeNull();
		expect(personaIdOfMentionWire('')).toBeNull();
		expect(personaIdOfMentionWire(' <@1:2>')).toBeNull();
		expect(personaIdOfMentionWire('<@1:2> and more')).toBeNull();
		expect(personaIdOfMentionWire('`<@1:2>`')).toBeNull();
		expect(personaIdOfMentionWire('<@1:a b>')).toBeNull();
		expect(personaIdOfMentionWire('<#1:2>')).toBeNull();
	});
});
