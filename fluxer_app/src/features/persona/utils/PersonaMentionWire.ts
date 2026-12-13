// SPDX-License-Identifier: AGPL-3.0-or-later

// Fork: the persona a composer mention's wire names (`<@user:persona>`), read by the markdown parser
// as a sent message's mention is (fluxer_common/js/fluxer-markdown-parser/AGENTS.md, "Persona mentions").

import {ParserFlags} from '@app/features/messaging/utils/markdown/parser/Enums';
import {parseSingleToken} from '@app/features/messaging/utils/markdown/parser/MarkdownParserWasm';

/** The persona id in a user mention's wire, or null for a plain mention or any other text. */
export function personaIdOfMentionWire(wire: string): string | null {
	if (wire.length === 0 || wire.trim() !== wire) return null;
	const node = parseSingleToken(wire, ParserFlags.ALLOW_USER_MENTIONS);
	return node?.type === 'Mention' && node.kind.kind === 'User' ? (node.kind.personaId ?? null) : null;
}
