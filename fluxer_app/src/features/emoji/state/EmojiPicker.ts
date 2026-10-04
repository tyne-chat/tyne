// SPDX-License-Identifier: AGPL-3.0-or-later

import {
	dedupeBoundedIds,
	isValidUsageKey,
	makeUsageSyncHooks,
	type PendingUse,
	rankUsageMap,
	readUsageMap,
	recordUses,
	sanitizePendingUses,
	type UsageMap,
	type UsageRanking,
	UsageRankingCache,
	writeUsageMap,
} from '@app/features/emoji/state/UsageFrecency';
import type {FlatEmoji} from '@app/features/emoji/types/EmojiTypes';
import UnicodeEmojis from '@app/features/expressions/utils/UnicodeEmojis';
import {Logger} from '@app/features/platform/utils/AppLogger';
import {ComponentBus} from '@app/features/platform/utils/ComponentBus';
import {makePersistent} from '@app/features/platform/utils/MobXPersistence';
import {initializeStore} from '@app/features/platform/utils/StoreInitialization';
import {makeSyncedField} from '@app/features/user/state/SyncedField';
import {
	type EmojiPickerState,
	EmojiPickerStateSchema,
} from '@fluxer/schema/src/gen/fluxer/user/preferences/v1/pickers_pb';
import {makeAutoObservable, observableRef} from 'mobx';

// Fork imports.

import {PersonaStore} from '@app/features/persona/state/PersonaStore';

const logger = new Logger('EmojiPicker');

export const UNICODE_EMOJI_USAGE_KEY_PREFIX = 'unicode:';
export const CUSTOM_EMOJI_USAGE_KEY_PREFIX = 'custom:';

type EmojiUsageKeyInput = Readonly<Pick<FlatEmoji, 'id' | 'guildId' | 'uniqueName'>>;

export function getEmojiUsageKey(emoji: EmojiUsageKeyInput): string {
	if (emoji.id) {
		return `${CUSTOM_EMOJI_USAGE_KEY_PREFIX}${emoji.guildId ?? ''}:${emoji.id}`;
	}
	return `${UNICODE_EMOJI_USAGE_KEY_PREFIX}${emoji.uniqueName}`;
}

export function getCustomEmojiIdFromUsageKey(key: string): string | null {
	if (!key.startsWith(CUSTOM_EMOJI_USAGE_KEY_PREFIX)) return null;
	const emojiId = key.slice(key.lastIndexOf(':') + 1);
	return key.lastIndexOf(':') >= CUSTOM_EMOJI_USAGE_KEY_PREFIX.length && /^\d+$/.test(emojiId) ? emojiId : null;
}

function normalizeEmojiUsageKey(key: string): Readonly<{key: string; identity: string}> | null {
	if (!isValidUsageKey(key)) return null;
	if (key.startsWith(UNICODE_EMOJI_USAGE_KEY_PREFIX)) {
		const emoji = UnicodeEmojis.findEmojiByShortcodeName(key.slice(UNICODE_EMOJI_USAGE_KEY_PREFIX.length));
		const canonicalKey = emoji ? `${UNICODE_EMOJI_USAGE_KEY_PREFIX}${emoji.uniqueName}` : key;
		return {key: canonicalKey, identity: canonicalKey};
	}
	const emojiId = getCustomEmojiIdFromUsageKey(key);
	return emojiId ? {key, identity: `${CUSTOM_EMOJI_USAGE_KEY_PREFIX}${emojiId}`} : null;
}

function getEmojiUsageIdentity(emoji: EmojiUsageKeyInput): string | null {
	return normalizeEmojiUsageKey(getEmojiUsageKey(emoji))?.identity ?? null;
}

const MAX_FRECENT_EMOJIS = 42;
const MAX_FAVORITE_EMOJIS = 500;
const MAX_COLLAPSED_CATEGORIES = 200;
const USAGE_SYNC_DEBOUNCE_MS = 1_500;
const DEFAULT_EMOJI_NAMES = ['thumbsup', 'ok_hand', 'tada', 'heart'];
const DEFAULT_EMOJI_KEYS = DEFAULT_EMOJI_NAMES.map((name) => `${UNICODE_EMOJI_USAGE_KEY_PREFIX}${name}`);

function reactionUsageOrGeneral(message: EmojiPickerState): EmojiPickerState['usage'] {
	return Object.keys(message.reactionUsage).length > 0 ? message.reactionUsage : message.usage;
}

class EmojiPicker {
	emojiUsage: UsageMap = {};
	reactionUsage: UsageMap = {};
	pendingEmojiUses: ReadonlyArray<PendingUse> = [];
	pendingReactionUses: ReadonlyArray<PendingUse> = [];
	favoriteEmojis: Array<string> = [];
	pinnedEmojis: Array<string> = [];
	personaPinnedEmojis: Record<string, Array<string>> = {};
	collapsedCategories: Array<string> = [];
	private _favoriteSet: Set<string> = new Set();
	private _pinnedSet: Set<string> = new Set();
	private _personaPinnedSets: Record<string, Set<string>> = {};
	private _collapsedSet: Set<string> = new Set();
	private generalRanking = new UsageRankingCache('general', normalizeEmojiUsageKey);
	private reactionRanking = new UsageRankingCache('reaction', normalizeEmojiUsageKey);
	private personaUsageMap: Record<string, UsageMap> = {};
	private personaUsageLoaded = false;
	private pinnedLoaded = false;

	constructor() {
		makeAutoObservable<
			EmojiPicker,
			| '_favoriteSet'
			| '_pinnedSet'
			| '_personaPinnedSets'
			| '_collapsedSet'
			| 'generalRanking'
			| 'reactionRanking'
			| 'personaUsageMap'
			| 'personaUsageLoaded'
			| 'pinnedLoaded'
		>(
			this,
			{
				emojiUsage: observableRef,
				reactionUsage: observableRef,
				pendingEmojiUses: observableRef,
				pendingReactionUses: observableRef,
				_favoriteSet: false,
				_pinnedSet: false,
				_personaPinnedSets: false,
				_collapsedSet: false,
				generalRanking: false,
				reactionRanking: false,
				personaUsageMap: false,
				personaUsageLoaded: false,
				pinnedLoaded: false,
			},
			{autoBind: true},
		);
		initializeStore(this, () => this.initPersistence());
	}

	private async initPersistence(): Promise<void> {
		await makePersistent(this, 'EmojiPickerPendingUses', ['pendingEmojiUses', 'pendingReactionUses'], {
			onRehydrated: () => this.sanitizePendingUses(),
		});
		this.sanitizePendingUses();
		await makeSyncedField(this, {
			field: 'emojiPicker',
			schema: EmojiPickerStateSchema,
			persist: ['emojiUsage', 'reactionUsage', 'favoriteEmojis', 'collapsedCategories'],
			debounceMs: USAGE_SYNC_DEBOUNCE_MS,
			toMessage: (s) => ({
				usage: writeUsageMap(s.emojiUsage),
				reactionUsage: writeUsageMap(s.reactionUsage),
				favoriteEmojiIds: [...s.favoriteEmojis],
				collapsedCategoryIds: [...s.collapsedCategories],
			}),
			applyMessage: (s, m) => {
				const now = Date.now();
				s.emojiUsage = readUsageMap(m.usage, now, normalizeEmojiUsageKey);
				s.reactionUsage = readUsageMap(m.reactionUsage, now, normalizeEmojiUsageKey);
				s.favoriteEmojis = dedupeBoundedIds(m.favoriteEmojiIds, MAX_FAVORITE_EMOJIS);
				s.collapsedCategories = dedupeBoundedIds(m.collapsedCategoryIds, MAX_COLLAPSED_CATEGORIES);
				s._favoriteSet = new Set(s.favoriteEmojis);
				s._collapsedSet = new Set(s.collapsedCategories);
			},
			...makeUsageSyncHooks<EmojiPickerState>(
				[
					{
						field: 'usage',
						read: (m) => m.usage,
						pending: () => this.pendingEmojiUses,
						setPending: (pending) => {
							this.pendingEmojiUses = pending;
						},
						normalize: normalizeEmojiUsageKey,
					},
					{
						field: 'reactionUsage',
						read: reactionUsageOrGeneral,
						pending: () => this.pendingReactionUses,
						setPending: (pending) => {
							this.pendingReactionUses = pending;
						},
						normalize: normalizeEmojiUsageKey,
					},
				],
				(m) => ({
					favoriteEmojiIds: [...m.favoriteEmojiIds],
					collapsedCategoryIds: [...m.collapsedCategoryIds],
				}),
			),
			onServerLoaded: (s) => s.seedDefaultUsage(),
		});
		this._favoriteSet = new Set(this.favoriteEmojis);
		this._collapsedSet = new Set(this.collapsedCategories);
		ComponentBus.dispatch('EMOJI_PICKER_RERENDER');
	}

	private sanitizePendingUses(): void {
		this.pendingEmojiUses = sanitizePendingUses(this.pendingEmojiUses);
		this.pendingReactionUses = sanitizePendingUses(this.pendingReactionUses);
	}

	private seedDefaultUsage(): void {
		if (Object.keys(this.emojiUsage).length === 0 && this.pendingEmojiUses.length === 0) {
			this.emojiUsage = recordUses({}, [], DEFAULT_EMOJI_KEYS, Date.now(), normalizeEmojiUsageKey).usage;
		}
		if (Object.keys(this.reactionUsage).length === 0 && this.pendingReactionUses.length === 0) {
			this.reactionUsage = this.emojiUsage;
		}
	}

	getRanking(): UsageRanking {
		return this.generalRanking.get(this.emojiUsage);
	}

	getReactionRanking(): UsageRanking {
		return this.reactionRanking.get(this.reactionUsage);
	}

	private recordUses(
		usage: UsageMap,
		pending: ReadonlyArray<PendingUse>,
		emojiKeys: ReadonlyArray<string>,
		usedAt: number,
	): {usage: UsageMap; pending: ReadonlyArray<PendingUse>} {
		const recorded = recordUses(usage, pending, emojiKeys, usedAt, normalizeEmojiUsageKey);
		for (const key of recorded.invalidKeys) {
			logger.warn(`Ignored usage tracking for invalid emoji key: ${key}`);
		}
		return recorded;
	}

	recordMessageEmojiUses(emojiKeys: ReadonlyArray<string>, personaId?: string | null): void {
		if (emojiKeys.length === 0) return;
		const recorded = this.recordUses(this.emojiUsage, this.pendingEmojiUses, emojiKeys, Date.now());
		this.emojiUsage = recorded.usage;
		this.pendingEmojiUses = recorded.pending;
		this.recordPersonaEmojiUses(personaId, emojiKeys, Date.now());
	}

	recordReactionEmojiUse(emojiKey: string, personaId?: string | null): void {
		const usedAt = Date.now();
		const general = this.recordUses(this.emojiUsage, this.pendingEmojiUses, [emojiKey], usedAt);
		const reaction = this.recordUses(this.reactionUsage, this.pendingReactionUses, [emojiKey], usedAt);
		this.emojiUsage = general.usage;
		this.pendingEmojiUses = general.pending;
		this.reactionUsage = reaction.usage;
		this.pendingReactionUses = reaction.pending;
		this.recordPersonaEmojiUses(personaId, [emojiKey], usedAt);
	}

	// Fork: each persona's own emoji usage, kept on this device. It ranks a persona's emojis (after its
	// signature emojis) ahead of the account's when that persona is the one reacting or writing.
	private loadPersonaUsage(): void {
		if (this.personaUsageLoaded || typeof window === 'undefined') return;
		this.personaUsageLoaded = true;
		try {
			const raw = window.localStorage.getItem('fluxer_persona_emoji_usage');
			if (raw) {
				this.personaUsageMap = readStoredPersonaUsage(JSON.parse(raw));
			}
		} catch {}
	}

	private savePersonaUsage(): void {
		if (typeof window === 'undefined') return;
		try {
			window.localStorage.setItem('fluxer_persona_emoji_usage', JSON.stringify(this.personaUsageMap));
		} catch {}
	}

	/** @internal */
	resetPinnedEmojis(): void {
		this.pinnedEmojis = [];
		this._pinnedSet = new Set();
		this.personaPinnedEmojis = {};
		this._personaPinnedSets = {};
		this.pinnedLoaded = false;
	}

	private loadPinnedEmojis(): void {
		if (this.pinnedLoaded || typeof window === 'undefined') return;
		this.pinnedLoaded = true;
		this.pinnedEmojis = [];
		this._pinnedSet = new Set();
		this.personaPinnedEmojis = {};
		this._personaPinnedSets = {};
		try {
			const globalRaw = window.localStorage.getItem('fluxer_pinned_emojis');
			if (globalRaw) {
				const parsed = JSON.parse(globalRaw);
				if (Array.isArray(parsed)) {
					this.pinnedEmojis = parsed.filter(isEmojiUsageKey);
					this._pinnedSet = new Set(this.pinnedEmojis);
				}
			}
		} catch {}
		try {
			const personaRaw = window.localStorage.getItem('fluxer_persona_pinned_emojis');
			if (personaRaw) {
				const parsed = JSON.parse(personaRaw);
				if (parsed && typeof parsed === 'object') {
					for (const [pId, keys] of Object.entries(parsed)) {
						if (Array.isArray(keys)) {
							const validKeys = keys.filter(isEmojiUsageKey);
							this.personaPinnedEmojis[pId] = validKeys;
							this._personaPinnedSets[pId] = new Set(validKeys);
						}
					}
				}
			}
		} catch {}
	}

	private savePinnedEmojis(): void {
		if (typeof window === 'undefined') return;
		try {
			window.localStorage.setItem('fluxer_pinned_emojis', JSON.stringify(this.pinnedEmojis));
		} catch {}
		try {
			window.localStorage.setItem('fluxer_persona_pinned_emojis', JSON.stringify(this.personaPinnedEmojis));
		} catch {}
	}

	getGloballyPinnedEmojiKeys(): ReadonlyArray<string> {
		this.loadPinnedEmojis();
		return this.pinnedEmojis;
	}

	getPersonaPinnedEmojiKeys(personaId: string): ReadonlyArray<string> {
		this.loadPinnedEmojis();
		return this.personaPinnedEmojis[personaId] ?? [];
	}

	getAllEffectivePinnedEmojiKeys(personaId?: string | null): ReadonlyArray<string> {
		this.loadPinnedEmojis();
		const result: Array<string> = [];
		const seen = new Set<string>();
		for (const key of this.pinnedEmojis) {
			if (!seen.has(key)) {
				seen.add(key);
				result.push(key);
			}
		}
		if (personaId) {
			const personaPins = this.personaPinnedEmojis[personaId];
			if (personaPins) {
				for (const key of personaPins) {
					if (!seen.has(key)) {
						seen.add(key);
						result.push(key);
					}
				}
			}
		}
		return result;
	}

	isGloballyPinned(emoji: FlatEmoji | string): boolean {
		this.loadPinnedEmojis();
		void this.pinnedEmojis.length;
		const key = typeof emoji === 'string' ? emoji : getEmojiUsageKey(emoji);
		return this._pinnedSet.has(key);
	}

	isPersonaPinned(emoji: FlatEmoji | string, personaId: string): boolean {
		this.loadPinnedEmojis();
		void this.personaPinnedEmojis[personaId]?.length;
		const key = typeof emoji === 'string' ? emoji : getEmojiUsageKey(emoji);
		return this._personaPinnedSets[personaId]?.has(key) ?? false;
	}

	isPinned(emoji: FlatEmoji | string, personaId?: string | null): boolean {
		if (personaId && this.isPersonaPinned(emoji, personaId)) {
			return true;
		}
		return this.isGloballyPinned(emoji);
	}

	togglePin(emoji: FlatEmoji | string, personaId?: string | null): void {
		const key = typeof emoji === 'string' ? emoji : getEmojiUsageKey(emoji);
		if (!isEmojiUsageKey(key)) {
			logger.warn(`Ignored pin toggle for invalid emoji key: ${key}`);
			return;
		}
		this.loadPinnedEmojis();
		if (personaId) {
			if (!this.personaPinnedEmojis[personaId]) {
				this.personaPinnedEmojis[personaId] = [];
			}
			const personaList = this.personaPinnedEmojis[personaId];
			let personaSet = this._personaPinnedSets[personaId];
			if (!personaSet) {
				personaSet = new Set();
				this._personaPinnedSets[personaId] = personaSet;
			}
			if (personaSet.has(key)) {
				personaSet.delete(key);
				const index = personaList.indexOf(key);
				if (index > -1) personaList.splice(index, 1);
			} else {
				personaSet.add(key);
				personaList.push(key);
			}
		} else {
			if (this._pinnedSet.has(key)) {
				this._pinnedSet.delete(key);
				const index = this.pinnedEmojis.indexOf(key);
				if (index > -1) this.pinnedEmojis.splice(index, 1);
			} else {
				this._pinnedSet.add(key);
				this.pinnedEmojis.push(key);
			}
		}
		this.savePinnedEmojis();
		ComponentBus.dispatch('EMOJI_PICKER_RERENDER');
	}

	pinEmoji(emoji: FlatEmoji | string, personaId?: string | null): void {
		const key = typeof emoji === 'string' ? emoji : getEmojiUsageKey(emoji);
		if (!isEmojiUsageKey(key)) return;
		this.loadPinnedEmojis();
		if (personaId) {
			if (!this.personaPinnedEmojis[personaId]) {
				this.personaPinnedEmojis[personaId] = [];
			}
			const personaList = this.personaPinnedEmojis[personaId];
			let personaSet = this._personaPinnedSets[personaId];
			if (!personaSet) {
				personaSet = new Set();
				this._personaPinnedSets[personaId] = personaSet;
			}
			if (!personaSet.has(key)) {
				personaSet.add(key);
				personaList.push(key);
				this.savePinnedEmojis();
				ComponentBus.dispatch('EMOJI_PICKER_RERENDER');
			}
		} else {
			if (!this._pinnedSet.has(key)) {
				this._pinnedSet.add(key);
				this.pinnedEmojis.push(key);
				this.savePinnedEmojis();
				ComponentBus.dispatch('EMOJI_PICKER_RERENDER');
			}
		}
	}

	unpinEmoji(emoji: FlatEmoji | string, personaId?: string | null): void {
		const key = typeof emoji === 'string' ? emoji : getEmojiUsageKey(emoji);
		if (!isEmojiUsageKey(key)) return;
		this.loadPinnedEmojis();
		if (personaId) {
			const personaList = this.personaPinnedEmojis[personaId];
			const personaSet = this._personaPinnedSets[personaId];
			if (personaSet?.has(key)) {
				personaSet.delete(key);
				const index = personaList ? personaList.indexOf(key) : -1;
				if (index > -1 && personaList) personaList.splice(index, 1);
				this.savePinnedEmojis();
				ComponentBus.dispatch('EMOJI_PICKER_RERENDER');
			}
		} else {
			if (this._pinnedSet.has(key)) {
				this._pinnedSet.delete(key);
				const index = this.pinnedEmojis.indexOf(key);
				if (index > -1) this.pinnedEmojis.splice(index, 1);
				this.savePinnedEmojis();
				ComponentBus.dispatch('EMOJI_PICKER_RERENDER');
			}
		}
	}

	getPersonaUsage(personaId: string): UsageMap | undefined {
		this.loadPersonaUsage();
		return this.personaUsageMap[personaId];
	}

	private recordPersonaEmojiUses(
		personaId: string | null | undefined,
		emojiKeys: ReadonlyArray<string>,
		usedAt: number,
	): void {
		if (!personaId || emojiKeys.length === 0) return;
		this.loadPersonaUsage();
		const usage = this.personaUsageMap[personaId] ?? {};
		this.personaUsageMap[personaId] = recordUses(usage, [], emojiKeys, usedAt, normalizeEmojiUsageKey).usage;
		this.savePersonaUsage();
	}

	// Fork: pinned emojis (the account's, then the persona's) lead, then the persona's signature emojis and
	// its own usage, then upstream's ranking.
	private getForkFirstEmojiKeys(personaId: string | null | undefined, ranking: UsageRanking): ReadonlyArray<string> {
		const result: Array<string> = [];
		const seen = new Set<string>();
		const add = (key: string): void => {
			const identity = normalizeEmojiUsageKey(key)?.identity ?? key;
			if (seen.has(identity)) return;
			seen.add(identity);
			result.push(key);
		};
		for (const key of this.getAllEffectivePinnedEmojiKeys(personaId)) {
			add(key);
		}
		if (personaId) {
			const persona = PersonaStore.personas.find((p) => p.id === personaId);
			for (const sig of persona?.signature_emojis ?? persona?.signatureEmojis ?? []) {
				if (sig.id) {
					add(`${CUSTOM_EMOJI_USAGE_KEY_PREFIX}:${sig.id}`);
				} else if (sig.name) {
					const surrogate = UnicodeEmojis.normalizeEmojiNameToSurrogate(sig.name);
					add(`${UNICODE_EMOJI_USAGE_KEY_PREFIX}${UnicodeEmojis.getSurrogateName(surrogate) || sig.name}`);
				}
			}
			const personaUsage = this.getPersonaUsage(personaId);
			if (personaUsage) {
				for (const key of rankUsageMap(personaUsage, Date.now(), 0, 'general', normalizeEmojiUsageKey).rankedKeys) {
					add(key);
				}
			}
		}
		for (const key of ranking.rankedKeys.length > 0 ? ranking.rankedKeys : this.getDefaultEmojiKeys()) {
			add(key);
		}
		return result;
	}

	toggleFavorite(emojiKey: string): void {
		if (this._favoriteSet.has(emojiKey)) {
			this._favoriteSet.delete(emojiKey);
			const index = this.favoriteEmojis.indexOf(emojiKey);
			if (index > -1) this.favoriteEmojis.splice(index, 1);
		} else {
			if (this.favoriteEmojis.length >= MAX_FAVORITE_EMOJIS) {
				logger.warn(`Favorite emoji limit of ${MAX_FAVORITE_EMOJIS} reached; ignoring ${emojiKey}`);
				return;
			}
			this._favoriteSet.add(emojiKey);
			this.favoriteEmojis.push(emojiKey);
		}
		ComponentBus.dispatch('EMOJI_PICKER_RERENDER');
	}

	reorderFavorite(sourceKey: string, targetKey: string, position: 'before' | 'after' = 'before'): void {
		const fromIndex = this.favoriteEmojis.indexOf(sourceKey);
		const targetIndex = this.favoriteEmojis.indexOf(targetKey);
		if (fromIndex === -1 || targetIndex === -1 || fromIndex === targetIndex) return;

		this.favoriteEmojis.splice(fromIndex, 1);
		let newTargetIndex = this.favoriteEmojis.indexOf(targetKey);
		if (position === 'after') {
			newTargetIndex += 1;
		}
		this.favoriteEmojis.splice(newTargetIndex, 0, sourceKey);
		ComponentBus.dispatch('EMOJI_PICKER_RERENDER');
	}

	toggleCategory(category: string): void {
		if (this._collapsedSet.has(category)) {
			this._collapsedSet.delete(category);
			const index = this.collapsedCategories.indexOf(category);
			if (index > -1) this.collapsedCategories.splice(index, 1);
		} else {
			if (this.collapsedCategories.length >= MAX_COLLAPSED_CATEGORIES) {
				return;
			}
			this._collapsedSet.add(category);
			this.collapsedCategories.push(category);
		}
		ComponentBus.dispatch('EMOJI_PICKER_RERENDER');
	}

	isFavorite(emoji: FlatEmoji): boolean {
		void this.favoriteEmojis.length;
		return this._favoriteSet.has(getEmojiUsageKey(emoji));
	}

	isCategoryCollapsed(categoryId: string): boolean {
		void this.collapsedCategories.length;
		return this._collapsedSet.has(categoryId);
	}

	getDefaultEmojiKeys(): ReadonlyArray<string> {
		return DEFAULT_EMOJI_KEYS;
	}

	getFrecentEmojiKeys(ranking: UsageRanking, personaId?: string | null): ReadonlyArray<string> {
		if (personaId || this.getGloballyPinnedEmojiKeys().length > 0) return this.getForkFirstEmojiKeys(personaId, ranking);
		return ranking.rankedKeys.length > 0 ? ranking.rankedKeys : DEFAULT_EMOJI_KEYS;
	}

	getFrecentEmojis(
		allEmojis: ReadonlyArray<FlatEmoji>,
		limit: number = MAX_FRECENT_EMOJIS,
		ranking: UsageRanking = this.getRanking(),
		personaId?: string | null,
	): Array<FlatEmoji> {
		const byIdentity = new Map<string, FlatEmoji>();
		for (const emoji of allEmojis) {
			const identity = getEmojiUsageIdentity(emoji);
			if (identity !== null && !byIdentity.has(identity)) {
				byIdentity.set(identity, emoji);
			}
		}
		const result: Array<FlatEmoji> = [];
		const seen = new Set<string>();
		for (const key of this.getFrecentEmojiKeys(ranking, personaId)) {
			const identity = normalizeEmojiUsageKey(key)?.identity;
			if (identity === undefined || seen.has(identity)) continue;
			const emoji = byIdentity.get(identity);
			if (!emoji) continue;
			seen.add(identity);
			result.push(emoji);
			if (limit > 0 && result.length >= limit) break;
		}
		return result;
	}

	getFavoriteEmojis(allEmojis: ReadonlyArray<FlatEmoji>): Array<FlatEmoji> {
		const emojiByKey = new Map<string, FlatEmoji>();
		for (const emoji of allEmojis) {
			const key = getEmojiUsageKey(emoji);
			if (this._favoriteSet.has(key)) {
				emojiByKey.set(key, emoji);
			}
		}
		const favorites: Array<FlatEmoji> = [];
		for (const key of this.favoriteEmojis) {
			const emoji = emojiByKey.get(key);
			if (emoji) {
				favorites.push(emoji);
			}
		}
		return favorites;
	}

	getUsageScore(emoji: FlatEmoji, ranking: UsageRanking = this.getRanking()): number {
		const identity = getEmojiUsageIdentity(emoji);
		return identity === null ? 0 : (ranking.scoreByIdentity.get(identity) ?? 0);
	}
}

export default new EmojiPicker();

// Fork: persona emoji usage as stored before upstream's #4447 held {count, lastUsed} per emoji; since then
// {count, recentUses}. Both are read through upstream's own reader, which turns an old entry into uses at
// its last time, as it does for the account's usage.
function readStoredPersonaUsage(stored: unknown): Record<string, UsageMap> {
	const result: Record<string, UsageMap> = {};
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
		result[personaId] = readUsageMap(wire, now, normalizeEmojiUsageKey);
	}
	return result;
}

// Fork: upstream's #4447 replaced isEmojiUsageKey with its key normalizer; the fork's pins still check keys.
function isEmojiUsageKey(key: string): boolean {
	return normalizeEmojiUsageKey(key) !== null;
}
