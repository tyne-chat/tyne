// SPDX-License-Identifier: AGPL-3.0-or-later

// Fork: stores per-persona emoji frecency in AppStorage (not raw localStorage) so it survives
// production storage hardening and stays isolated per account scope (tyne-chat/tyne#140, tyne-chat/tyne#947).

import {
	readUsageMap,
	recordUses,
	type UsageKeyNormalizer,
	type UsageMap,
} from '@app/features/emoji/state/UsageFrecency';
import AppStorage from '@app/features/platform/state/PersistentStorage';

const PERSONA_USAGE_STORAGE_KEY = 'fluxer_persona_emoji_usage';

type PersonaUsageMap = Record<string, UsageMap>;

let cachedMap: PersonaUsageMap = {};
let loaded = false;

AppStorage.subscribe(({key}) => {
	if (key === null || key === PERSONA_USAGE_STORAGE_KEY) {
		loaded = false;
		cachedMap = {};
	}
});

function ensureLoaded(normalize: UsageKeyNormalizer): void {
	if (loaded) return;
	loaded = true;
	cachedMap = readStoredPersonaUsage(AppStorage.getJSON<unknown>(PERSONA_USAGE_STORAGE_KEY), normalize);
}

export function getPersonaEmojiUsage(personaId: string, normalize: UsageKeyNormalizer): UsageMap | undefined {
	ensureLoaded(normalize);
	return cachedMap[personaId];
}

export function recordPersonaEmojiUses(
	personaId: string,
	emojiKeys: ReadonlyArray<string>,
	usedAt: number,
	normalize: UsageKeyNormalizer,
): void {
	ensureLoaded(normalize);
	cachedMap[personaId] = recordUses(cachedMap[personaId] ?? {}, [], emojiKeys, usedAt, normalize).usage;
	AppStorage.setJSON(PERSONA_USAGE_STORAGE_KEY, cachedMap);
}

// Fork: persona emoji usage as stored before upstream's #4447 held {count, lastUsed} per emoji; since then
// {count, recentUses}. Both are read through upstream's own reader, which turns an old entry into uses at
// its last time, as it does for the account's usage.
function readStoredPersonaUsage(stored: unknown, normalize: UsageKeyNormalizer): PersonaUsageMap {
	const result: PersonaUsageMap = {};
	if (!stored || typeof stored !== 'object') return result;
	const now = Date.now();
	for (const [personaId, entries] of Object.entries(stored as Record<string, unknown>)) {
		if (!entries || typeof entries !== 'object') continue;
		const wire: Record<string, {count: number; lastUsedMs: bigint; recentUsesMs: Array<bigint>}> = {};
		for (const [key, value] of Object.entries(entries as Record<string, unknown>)) {
			const entry = value as {count?: unknown; lastUsed?: unknown; recentUses?: unknown};
			const recentUses = Array.isArray(entry?.recentUses)
				? entry.recentUses.filter((use): use is number => typeof use === 'number' && Number.isFinite(use))
				: [];
			const lastUsed = typeof entry?.lastUsed === 'number' ? entry.lastUsed : (recentUses[recentUses.length - 1] ?? 0);
			if (typeof entry?.count !== 'number' || !Number.isFinite(lastUsed)) continue;
			wire[key] = {
				count: entry.count,
				lastUsedMs: BigInt(Math.floor(lastUsed)),
				recentUsesMs: recentUses.map((use) => BigInt(Math.floor(use))),
			};
		}
		result[personaId] = readUsageMap(wire, now, normalize);
	}
	return result;
}
