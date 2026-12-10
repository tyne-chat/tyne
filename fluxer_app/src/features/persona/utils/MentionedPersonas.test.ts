// SPDX-License-Identifier: AGPL-3.0-or-later

import {PersonaStore} from '@app/features/persona/state/PersonaStore';
import {rememberMentionedPersonas} from '@app/features/persona/utils/MentionedPersonas';
import type {MessageSubprofileResponse} from '@fluxer/schema/src/domains/persona/PersonaSchemas';
import {afterEach, describe, expect, it, vi} from 'vitest';

const persona = (id: string): MessageSubprofileResponse => ({id, name: `Persona ${id}`}) as MessageSubprofileResponse;

afterEach(() => {
	vi.restoreAllMocks();
});

function ownersRecorded(content: string, personas: Array<MessageSubprofileResponse>): Array<[string, unknown]> {
	const record = vi.spyOn(PersonaStore, 'recordKnownPersona').mockImplementation(() => {});
	rememberMentionedPersonas(content, personas);
	return record.mock.calls.map(([recorded, owner]) => [recorded.id, owner]);
}

describe('rememberMentionedPersonas', () => {
	it('records each mentioned persona with the account its mention names', () => {
		expect(ownersRecorded('hi <@30:111> and <@!31:222>', [persona('111'), persona('222')])).toEqual([
			['111', '30'],
			['222', '31'],
		]);
	});

	it('records a persona without an owner when the text holds no mention of it', () => {
		expect(ownersRecorded('`<@30:111>` and \\<@31:222>', [persona('111'), persona('222'), persona('333')])).toEqual([
			['111', undefined],
			['222', undefined],
			['333', undefined],
		]);
	});

	it('does nothing for a message that mentions no persona', () => {
		const record = vi.spyOn(PersonaStore, 'recordKnownPersona');
		rememberMentionedPersonas('<@30:111>', []);
		rememberMentionedPersonas(null, null);
		expect(record).not.toHaveBeenCalled();
	});
});
