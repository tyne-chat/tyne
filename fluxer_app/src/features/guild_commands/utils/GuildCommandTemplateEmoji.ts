// SPDX-License-Identifier: AGPL-3.0-or-later

import type {Channel} from '@app/features/channel/models/Channel';
import {findTypedEmojiShortcodes, readTypedEmojiSource} from '@app/features/messaging/utils/markdown/TypedEmojiMatch';
import {resolveTypedEmojiShortcodes} from '@app/features/messaging/utils/TypedEmojiShortcodeUtils';
import type {I18n} from '@lingui/core';

// Fork: custom emoji in a command's template (docs/design/server-commands.md, "Phase 1 on the web,
// as built"). The server posts a template as written, so a custom emoji is stored as in a message,
// `<:name:id>`. The settings field shows it as `:name:`, and saving turns `:name:` back the way the
// composer does when sending. Standard emoji need nothing: the renderer shows `:smile:` as is.

const CUSTOM_EMOJI_MARKDOWN = /<a?:([a-zA-Z0-9_+~-]{2,}):\d+>/g;

/** The template as the settings field shows it: custom emoji as `:name:`. */
export function templateForEditing(template: string): string {
	return template.replace(CUSTOM_EMOJI_MARKDOWN, (_match, name: string) => `:${name}:`);
}

/** The custom emoji a stored template uses, by name. */
export function templateEmojiByName(template: string): Map<string, string> {
	const byName = new Map<string, string>();
	for (const match of template.matchAll(CUSTOM_EMOJI_MARKDOWN)) {
		if (!byName.has(match[1]!)) byName.set(match[1]!, match[0]);
	}
	return byName;
}

/**
 * The field's text as stored. A name the stored template already used keeps that emoji, so saving
 * does not drop one the editor cannot look up (another community's); other names resolve as in a
 * message sent in `channel`.
 */
export function templateForSaving(params: {
	text: string;
	stored: ReadonlyMap<string, string>;
	channel: Channel | null;
	guildId: string;
	i18n: I18n;
}): string {
	const {text, stored, channel, guildId, i18n} = params;
	const kept = stored.size === 0 ? text : withStoredEmoji(text, stored);
	return resolveTypedEmojiShortcodes({content: kept, channel, guildIdFallback: guildId, i18n});
}

/** `:name:` shortcodes the stored template used, back as its emoji; found as a message's are. */
function withStoredEmoji(text: string, stored: ReadonlyMap<string, string>): string {
	let result = text;
	const matches = findTypedEmojiShortcodes(readTypedEmojiSource(text));
	for (let index = matches.length - 1; index >= 0; index -= 1) {
		const match = matches[index]!;
		const markdown = stored.get(match.name);
		if (markdown) result = `${result.slice(0, match.start)}${markdown}${result.slice(match.end)}`;
	}
	return result;
}
