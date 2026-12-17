// SPDX-License-Identifier: AGPL-3.0-or-later
// @vitest-environment happy-dom

import {PERSONA_EDIT_DRAFT_MAX_AGE_MS, PersonaEditDrafts} from '@app/features/persona/state/PersonaEditDrafts';
import {
	FORK_RAW_MIRRORED_APP_STORAGE_KEYS,
	FORK_RESET_KEPT_STORAGE_KEYS,
	PERSONA_EDIT_DRAFTS_STORAGE_KEY,
} from '@app/features/platform/state/ForkPersistentStorageKeys';
import {PRESERVED_RESET_STORAGE_KEYS} from '@app/features/platform/state/PersistentStorage';
import {beforeEach, describe, expect, it} from 'vitest';

const draft = (bio: string) => ({form: {bio}, base: {bio: ''}, droppedPictures: false});

describe('PersonaEditDrafts (tyne-chat/tyne#1267)', () => {
	beforeEach(() => {
		PersonaEditDrafts.clear();
	});

	it('keeps a draft per account and editor', () => {
		PersonaEditDrafts.save('a1', 'persona:1', draft('one'), 1000);
		PersonaEditDrafts.save('a2', 'persona:1', draft('other account'), 1000);
		PersonaEditDrafts.save('a1', 'new', draft('new persona'), 1000);
		expect(PersonaEditDrafts.get('a1', 'persona:1', 2000)?.form).toEqual({bio: 'one'});
		expect(PersonaEditDrafts.get('a2', 'persona:1', 2000)?.form).toEqual({bio: 'other account'});
		expect(PersonaEditDrafts.get('a1', 'new', 2000)?.savedAt).toBe(1000);
		expect(PersonaEditDrafts.get('a1', 'copy:1', 2000)).toBeNull();
	});

	it('removes a draft', () => {
		PersonaEditDrafts.save('a1', 'persona:1', draft('one'), 1000);
		PersonaEditDrafts.remove('a1', 'persona:1');
		expect(PersonaEditDrafts.get('a1', 'persona:1', 2000)).toBeNull();
	});

	it('offers a draft for 30 days, and drops old ones when it saves another', () => {
		PersonaEditDrafts.save('a1', 'persona:1', draft('old'), 0);
		expect(PersonaEditDrafts.get('a1', 'persona:1', PERSONA_EDIT_DRAFT_MAX_AGE_MS)).not.toBeNull();
		expect(PersonaEditDrafts.get('a1', 'persona:1', PERSONA_EDIT_DRAFT_MAX_AGE_MS + 1)).toBeNull();
		PersonaEditDrafts.save('a1', 'persona:2', draft('new'), PERSONA_EDIT_DRAFT_MAX_AGE_MS + 1);
		expect(Object.keys(PersonaEditDrafts.drafts)).toEqual(['a1:persona:2']);
	});

	it('does nothing without an account', () => {
		PersonaEditDrafts.save(null, 'persona:1', draft('one'), 1000);
		expect(PersonaEditDrafts.drafts).toEqual({});
		expect(PersonaEditDrafts.get(undefined, 'persona:1', 1000)).toBeNull();
	});

	it('is mirrored to raw storage and kept on a session reset, like composer drafts', () => {
		expect(FORK_RAW_MIRRORED_APP_STORAGE_KEYS).toContain(PERSONA_EDIT_DRAFTS_STORAGE_KEY);
		expect(FORK_RESET_KEPT_STORAGE_KEYS).toContain(PERSONA_EDIT_DRAFTS_STORAGE_KEY);
		expect(PRESERVED_RESET_STORAGE_KEYS).toContain(PERSONA_EDIT_DRAFTS_STORAGE_KEY);
	});
});
