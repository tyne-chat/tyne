// SPDX-License-Identifier: AGPL-3.0-or-later

// Fork: a message box writes its text to the draft only when nothing was typed for a moment. Code that is about to
// change a draft asks for that first, or the last words typed are lost (tyne-chat/tyne#322).

const flushes = new Set<() => void>();

/** A message box says how to write its draft now. Returns what ends that. */
export function keepDraftFlush(flush: () => void): () => void {
	flushes.add(flush);
	return () => {
		flushes.delete(flush);
	};
}

export function flushPendingDrafts(): void {
	for (const flush of flushes) flush();
}
