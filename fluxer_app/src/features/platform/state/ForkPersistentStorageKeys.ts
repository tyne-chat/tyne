// SPDX-License-Identifier: AGPL-3.0-or-later

// Fork: the fork's entries in upstream's storage key lists (PersistentStorage.ts).

/**
 * Unsaved persona edits (tyne-chat/tyne#1267, `features/persona/state/PersonaEditDrafts.ts`).
 * Kept like composer drafts: mirrored to raw storage as they are written, so a crash or a window
 * closed before the write queue settles still has them, and kept when a session is reset after an
 * authentication failure.
 */
export const PERSONA_EDIT_DRAFTS_STORAGE_KEY = 'PersonaEditDrafts';

export const FORK_RAW_MIRRORED_APP_STORAGE_KEYS = [PERSONA_EDIT_DRAFTS_STORAGE_KEY] as const;

export const FORK_RESET_KEPT_STORAGE_KEYS = [PERSONA_EDIT_DRAFTS_STORAGE_KEY] as const;
