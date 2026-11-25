// SPDX-License-Identifier: AGPL-3.0-or-later

import {PersonaBlocks} from '@app/features/persona/state/PersonaBlocks';
import Relationships from '@app/features/relationship/state/Relationships';

/**
 * Whether a message's author is blocked: the account (upstream's rule) or the persona it was sent
 * as (tyne-chat/tyne#921). `MessagingMessage.blocked` reads it, so a message follows both lists as
 * they change.
 */
export function isMessageAuthorBlocked(message: {author: {id: string}; subprofile?: {id: string} | null}): boolean {
	return (
		Relationships.isBlocked(message.author.id) || PersonaBlocks.isBlocked(message.author.id, message.subprofile?.id)
	);
}
