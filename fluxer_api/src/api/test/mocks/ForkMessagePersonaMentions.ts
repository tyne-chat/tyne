// SPDX-License-Identifier: AGPL-3.0-or-later

import type {Embed} from '@app/api/models/Embed';
import type {Message} from '@app/api/models/Message';
import type {ContentRefs} from '@fluxer/markdown_parser/ts/ContentRefs';
import {MESSAGE_MARKDOWN_PARSER_FLAGS} from '@fluxer/markdown_parser/ts/ParserFlags';

/**
 * Fork: stands in for the messages service's persona mentions, as this mock's `extractMentions`
 * stands in for its mention parser, and through the same parser: `analyze` is the mock's WASM build
 * of it. A pair is kept as fluxer_messages' mention_extractor.rs keeps one: both ids numbers, neither
 * 0, each pair once.
 */

type PersonaPair = {user_id: string; persona_id: string};
type Analyze = (content: string, flags: number) => ContentRefs;

const NUMBER = /^\d+$/;

function isId(value: string | null | undefined): value is string {
	return value != null && NUMBER.test(value) && BigInt(value) !== 0n;
}

function personaPairsIn(texts: Iterable<string | null | undefined>, analyze: Analyze): Array<PersonaPair> {
	const pairs: Array<PersonaPair> = [];
	for (const text of texts) {
		if (!text) continue;
		for (const token of analyze(text, MESSAGE_MARKDOWN_PARSER_FLAGS).mention_tokens) {
			const {kind, id: userId, persona_id: personaId} = token;
			if (kind !== 'User' || !isId(userId) || !isId(personaId)) continue;
			if (pairs.some((p) => p.user_id === userId && p.persona_id === personaId)) continue;
			pairs.push({user_id: userId, persona_id: personaId});
		}
	}
	return pairs;
}

/** What `ExtractMentions` adds for one text: the `<@user:persona>` pairs. */
export function extractedPersonaPairs(content: string, analyze: Analyze): Array<PersonaPair> {
	return personaPairsIn([content], analyze);
}

/** The response's `persona_mentions`: in the content, the embeds and what a forward carries. */
export function personaMentionsOf(message: Message, analyze: Analyze): Array<PersonaPair> | undefined {
	const embedTexts = (embed: Embed): Array<string | null | undefined> => [
		embed.title,
		embed.description,
		embed.author?.name,
		embed.footer?.text,
		embed.image?.description,
		embed.thumbnail?.description,
		embed.video?.description,
		embed.audio?.description,
		...embed.fields.flatMap((field) => [field.name, field.value]),
		...embed.children.flatMap(embedTexts),
	];
	const pairs = personaPairsIn(
		[
			message.content,
			...message.embeds.flatMap(embedTexts),
			...message.messageSnapshots.flatMap((snapshot) => [snapshot.content, ...snapshot.embeds.flatMap(embedTexts)]),
		],
		analyze,
	);
	return pairs.length > 0 ? pairs : undefined;
}
