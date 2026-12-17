// SPDX-License-Identifier: AGPL-3.0-or-later

import {PERSONA_EDIT_DRAFTS_STORAGE_KEY} from '@app/features/platform/state/ForkPersistentStorageKeys';
import {makePersistent} from '@app/features/platform/utils/MobXPersistence';
import {initializeStore} from '@app/features/platform/utils/StoreInitialization';
import {makeAutoObservable, runInAction} from 'mobx';

/** How long an unsaved draft is offered back. */
export const PERSONA_EDIT_DRAFT_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;

/** Drafts written in another shape are dropped, not restored into a form that changed since. */
const DRAFT_VERSION = 1;

export interface PersonaEditDraft {
	readonly version: number;
	/** The form as last edited, without picked pictures. */
	readonly form: Readonly<Record<string, unknown>>;
	/** The form as the editor opened it, to tell what the person changed (`mergeEditDraft`). */
	readonly base: Readonly<Record<string, unknown>>;
	readonly savedAt: number;
	/** Pictures were picked but are not kept: their data is too large for this storage. */
	readonly droppedPictures: boolean;
}

/**
 * Unsaved edits of the persona editor (tyne-chat/tyne#1267), kept on this device as a backstop:
 * when something closes the editor anyway (the app or window closes, the session ends, the
 * account switches), opening the same persona again (or Add Persona, or Duplicate of the same
 * persona) brings them back. Keyed by account and editor (`persona:<id>`, `new`, `copy:<id>`).
 * Not synced (tyne-chat/tyne#1269 would be). Its storage key is mirrored and kept on reset like
 * composer drafts (`ForkPersistentStorageKeys.ts`).
 */
class PersonaEditDraftsStore {
	drafts: Record<string, PersonaEditDraft> = {};
	hydrated = false;

	constructor() {
		makeAutoObservable(this, {}, {autoBind: true});
		initializeStore(this, async () => {
			await makePersistent(this, PERSONA_EDIT_DRAFTS_STORAGE_KEY, ['drafts']);
			runInAction(() => {
				this.hydrated = true;
			});
		});
	}

	get(accountId: string | null | undefined, draftKey: string, now = Date.now()): PersonaEditDraft | null {
		if (accountId == null) return null;
		const draft = this.drafts[storeKey(accountId, draftKey)];
		if (draft == null || draft.version !== DRAFT_VERSION || isExpired(draft, now)) return null;
		return draft;
	}

	save(
		accountId: string | null | undefined,
		draftKey: string,
		draft: Omit<PersonaEditDraft, 'version' | 'savedAt'>,
		now = Date.now(),
	): void {
		if (accountId == null) return;
		const next: Record<string, PersonaEditDraft> = {};
		for (const [key, kept] of Object.entries(this.drafts)) {
			if (!isExpired(kept, now)) next[key] = kept;
		}
		next[storeKey(accountId, draftKey)] = {...draft, version: DRAFT_VERSION, savedAt: now};
		this.drafts = next;
	}

	remove(accountId: string | null | undefined, draftKey: string): void {
		if (accountId == null) return;
		const key = storeKey(accountId, draftKey);
		if (!Object.hasOwn(this.drafts, key)) return;
		const next = {...this.drafts};
		delete next[key];
		this.drafts = next;
	}

	clear(): void {
		this.drafts = {};
	}
}

function storeKey(accountId: string, draftKey: string): string {
	return `${accountId}:${draftKey}`;
}

function isExpired(draft: PersonaEditDraft, now: number): boolean {
	return now - draft.savedAt > PERSONA_EDIT_DRAFT_MAX_AGE_MS;
}

export const PersonaEditDrafts = new PersonaEditDraftsStore();
