// SPDX-License-Identifier: AGPL-3.0-or-later

// Fork: a typed `:name:` that is exactly a custom emoji's own name gives that emoji (tyne-chat/tyne#170, audit
// EM-4). Upstream's #4447 gives every custom emoji a name unique regardless of case for the picker (`Sleeping~1`
// beside Unicode's `sleeping`, `lamb~1` beside `Lamb`) and looks typed names up by that name, lowercased. On its
// own that turns `:Sleeping:` into the Unicode 😴 and `:lamb:` into `Lamb`. The names the picker shows are no
// emoji's own name, so they still go to upstream's lookup.

import type {FlatEmoji} from '@app/features/emoji/types/EmojiTypes';

const byOwnNameCache = new WeakMap<ReadonlyArray<FlatEmoji>, ReadonlyMap<string, FlatEmoji>>();

/** The first custom emoji of `emojis` (the context's order: this community's first) whose own name is `name`. */
export function findCustomEmojiByOwnName(emojis: ReadonlyArray<FlatEmoji>, name: string): FlatEmoji | undefined {
	let byOwnName = byOwnNameCache.get(emojis);
	if (!byOwnName) {
		const map = new Map<string, FlatEmoji>();
		for (const emoji of emojis) {
			if (!emoji.id || !emoji.guildId) continue;
			if (!map.has(emoji.uniqueName)) map.set(emoji.uniqueName, emoji);
		}
		byOwnName = map;
		byOwnNameCache.set(emojis, byOwnName);
	}
	return byOwnName.get(name);
}
