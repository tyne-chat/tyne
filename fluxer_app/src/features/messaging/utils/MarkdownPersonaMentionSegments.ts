// SPDX-License-Identifier: AGPL-3.0-or-later

import type {MarkdownToken} from '@app/features/lexical/composer/markdownSpans';
import type {MentionSegment} from '@app/features/messaging/utils/TextareaSegmentManager';
import {PersonaStore} from '@app/features/persona/state/PersonaStore';

/**
 * Fork: upstream makes the parser's user mention a segment that shows the account, so a persona
 * mention (`<@userId:personaId>`) lost its persona when a message was opened for editing
 * (tyne-chat/tyne#99) or pasted (tyne-chat/tyne#257). Makes it a user segment that keeps the persona
 * in its wire and shows `@PersonaName`, which the editor turns into a persona pill. A persona this
 * client does not know shows its ID, as a rendered message does, until the pill finds its name.
 */
export function personaMentionSegment(
	node: MarkdownToken['node'],
): {displayText: string; type: MentionSegment['type']; id: string} | null {
	if (node.type !== 'Mention' || node.kind.kind !== 'User' || !node.kind.personaId) {
		return null;
	}
	return {displayText: personaMentionDisplayText(node.kind.personaId), type: 'user', id: node.kind.id};
}

function personaMentionDisplayText(personaId: string): string {
	return `@${PersonaStore.getKnownPersona(personaId)?.name || personaId}`;
}
