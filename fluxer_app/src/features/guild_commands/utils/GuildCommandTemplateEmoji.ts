// SPDX-License-Identifier: AGPL-3.0-or-later

import type {Channel} from '@app/features/channel/models/Channel';
import {analyzeComposerMarkdown} from '@app/features/lexical/composer/markdownSpans';
import {findTypedEmojiShortcodes, readTypedEmojiSource} from '@app/features/messaging/utils/markdown/TypedEmojiMatch';
import {resolveTypedEmojiShortcodes} from '@app/features/messaging/utils/TypedEmojiShortcodeUtils';
import type {I18n} from '@lingui/core';

// Fork: custom emoji in a command's template (docs/design/server-commands.md, "Phase 1 on the web,
// as built"). The server posts a template as written, so a custom emoji is stored as in a message,
// `<:name:id>`. The settings field shows it as `:name:`, and saving turns `:name:` back the way the
// composer does when sending. Standard emoji need nothing: the renderer shows `:smile:` as is.
// Both directions find emoji as the parser does in a message, so one in code stays as written.

/** The custom emoji in `template` where a message would show one, in order. */
function customEmoji(template: string): Array<{start: number; end: number; name: string}> {
	return analyzeComposerMarkdown(template)
		.tokens.flatMap(({start, end, node}) =>
			node.type === 'Emoji' && node.kind.kind === 'Custom' ? [{start, end, name: node.kind.name}] : [],
		)
		.sort((a, b) => a.start - b.start);
}

/** The template as the settings field shows it: custom emoji as `:name:`. */
export function templateForEditing(template: string): string {
	let result = template;
	const emoji = customEmoji(template);
	for (let index = emoji.length - 1; index >= 0; index -= 1) {
		const {start, end, name} = emoji[index]!;
		result = `${result.slice(0, start)}:${name}:${result.slice(end)}`;
	}
	return result;
}

/** The custom emoji a stored template uses, by name. */
export function templateEmojiByName(template: string): Map<string, string> {
	const byName = new Map<string, string>();
	for (const {start, end, name} of customEmoji(template)) {
		if (!byName.has(name)) byName.set(name, template.slice(start, end));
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
