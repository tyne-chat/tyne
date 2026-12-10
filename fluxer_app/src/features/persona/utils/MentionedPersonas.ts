// SPDX-License-Identifier: AGPL-3.0-or-later

import {parseMessageMarkdownRefs} from '@app/features/messaging/utils/markdown/MarkdownRefs';
import type {MessageSubprofileResponse} from '@fluxer/schema/src/domains/persona/PersonaSchemas';
import {PersonaStore} from '../state/PersonaStore';

/**
 * Fork: remembers the personas a message mentions, each with its owner, read from the mentions the
 * parser finds in the text (the message's `mention_personas` do not name their owners).
 */
export function rememberMentionedPersonas(
	content: string | null | undefined,
	personas: ReadonlyArray<MessageSubprofileResponse> | null | undefined,
): void {
	if (!personas || personas.length === 0) return;
	const owners = new Map<string, string>();
	for (const mention of parseMessageMarkdownRefs(content).mentions) {
		if (mention.kind === 'User' && mention.personaId) owners.set(mention.personaId, mention.id);
	}
	for (const persona of personas) PersonaStore.recordKnownPersona(persona, owners.get(persona.id));
}
