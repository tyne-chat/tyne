// SPDX-License-Identifier: AGPL-3.0-or-later

import UnicodeEmojis from '@app/features/expressions/utils/UnicodeEmojis';
import type {PersonaTagEmoji} from '@fluxer/schema/src/domains/persona/PersonaMatcher';

/**
 * The emoji that persona tags know: with them 🦊 and `:fox:` are the same character to the matcher
 * (tyne-chat/tyne#357). tyne-mobile gives its own table in `persona_matcher.dart`.
 */
export const personaTagEmoji: PersonaTagEmoji = {
	named(name) {
		// The skin tones are no emoji of their own there.
		if (name.startsWith('skin-tone-')) return UnicodeEmojis.surrogateForName(name) || null;
		return UnicodeEmojis.findEmojiByShortcodeName(name)?.surrogates ?? null;
	},
	namesOf(bareEmoji) {
		const name = UnicodeEmojis.getSurrogateName(bareEmoji);
		if (!name) return null;
		if (name.startsWith('skin-tone-')) return [name];
		const [, tone] = name.split('::');
		const names = UnicodeEmojis.findEmojiByShortcodeName(name)?.names ?? null;
		return tone && names ? names.map((base) => `${base}::${tone}`) : names;
	},
};
