// SPDX-License-Identifier: AGPL-3.0-or-later

import Messages from '@app/features/messaging/state/MessagingMessages';
import {PersonaStore} from '@app/features/persona/state/PersonaStore';
import type {MessageSubprofileResponse} from '@fluxer/schema/src/domains/persona/PersonaSchemas';
import {useLayoutEffect} from 'react';

/**
 * Records the persona from the newest loaded message of `channelId` that carries it as its
 * `subprofile`, and says whether one did.
 */
function recordFromLoadedMessages(personaId: string, userId: string | null | undefined, channelId: string): boolean {
	const loaded = Messages.getCachedMessages(channelId);
	if (!loaded) return false;
	const hit: {subprofile: MessageSubprofileResponse | null} = {subprofile: null};
	loaded.forEach(
		(message) => {
			const subprofile = message.subprofile;
			if (subprofile?.id !== personaId) return true;
			hit.subprofile = subprofile;
			return false;
		},
		undefined,
		true,
	);
	if (!hit.subprofile) return false;
	PersonaStore.recordKnownPersona(hit.subprofile, userId);
	return true;
}

/**
 * The persona a mention names, as `PersonaStore` knows it. An unknown one is looked up after render,
 * never during it (tyne-chat/tyne#121, #947): first in the channel's loaded messages, then with
 * `PersonaStore.fetchPersona`, which batches and cools down its requests. The store's update renders
 * the caller (an observer) again. A layout effect, so a persona found in the loaded messages shows
 * before the first paint.
 *
 * Requests: at most one `fetchPersona` per mount and per change of the arguments while the persona
 * is unknown, never one per render; a failed lookup is not retried until they change.
 */
export function useMentionedPersona(
	personaId: string | null | undefined,
	userId: string | null | undefined,
	channelId: string | null | undefined,
): MessageSubprofileResponse | null {
	const persona = personaId ? PersonaStore.getKnownPersona(personaId) : null;
	const known = persona != null;
	useLayoutEffect(() => {
		if (!personaId || known) return;
		if (channelId && recordFromLoadedMessages(personaId, userId, channelId)) return;
		if (userId) void PersonaStore.fetchPersona(userId, personaId);
	}, [personaId, userId, channelId, known]);
	return persona;
}
