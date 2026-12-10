// SPDX-License-Identifier: AGPL-3.0-or-later

// Fork: a persona's bio as one line of plain text, for the gallery's cards and rows
// (tyne-chat/tyne#189). Read by the markdown parser as the profile reads it, and written by
// upstream's plaintext renderer as a notification is: a spoiler stays hidden (█████).

import {MarkdownContext} from '@app/features/messaging/components/markdown/renderers/RendererTypes';
import {parseMarkdownContent} from '@app/features/messaging/utils/markdown/MarkdownParseCache';
import {renderAstToPlaintext} from '@app/features/messaging/utils/markdown/Plaintext';
import type {I18n} from '@lingui/core';

/** A bio as the profile shows it, without its formatting, on one line. */
export function plainBio(bio: string | null | undefined, i18n: I18n): string {
	if (!bio) return '';
	const {nodes} = parseMarkdownContent({content: bio, context: MarkdownContext.RESTRICTED_USER_BIO});
	return renderAstToPlaintext([...nodes], {i18n, includeEmojiNames: true, hideSpoilers: true})
		.replace(/\s+/g, ' ')
		.trim();
}
