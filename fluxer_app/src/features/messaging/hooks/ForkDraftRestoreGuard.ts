// SPDX-License-Identifier: AGPL-3.0-or-later

import {segmentsEqual} from '@app/features/messaging/state/MessagingDrafts';
import type {MentionSegment, TextareaSegmentManager} from '@app/features/messaging/utils/TextareaSegmentManager';

/** Snapshot of a debounced draft flush initiated by this composer instance. */
export interface FlushedDraftSnapshot {
	channelId: string;
	value: string;
	segments: Array<MentionSegment> | null;
}

interface RedundantDraftRestoreInput {
	flushedRef: {current: FlushedDraftSnapshot | null};
	channelId: string;
	draft: string;
	draftSegments: ReadonlyArray<MentionSegment> | null | undefined;
	value: string;
	segmentManager: Pick<TextareaSegmentManager, 'getSegments'> | null | undefined;
}

/** Records a non-empty draft flush so its echo render does not arm `isRestoringDraftRef`. */
export function recordOwnDraftFlush(
	flushedRef: {current: FlushedDraftSnapshot | null},
	pending: FlushedDraftSnapshot,
): void {
	flushedRef.current = {
		channelId: pending.channelId,
		value: pending.value,
		segments: pending.segments ? pending.segments.map((segment) => ({...segment})) : null,
	};
}

/**
 * Returns `true` when the incoming `draft` is either the composer's own debounced flush echoing
 * back (even if newer keystrokes already advanced `value`) or already identical to the live
 * composer state (`value` and `segments`).
 */
export function shouldSkipRedundantDraftRestore({
	flushedRef,
	channelId,
	draft,
	draftSegments,
	value,
	segmentManager,
}: RedundantDraftRestoreInput): boolean {
	const incomingSegments = draftSegments ?? [];
	const flushed = flushedRef.current;
	if (flushed !== null) {
		if (flushed.channelId !== channelId) {
			flushedRef.current = null;
		} else if (
			flushed.value === draft &&
			(flushed.segments === null || segmentsEqual(flushed.segments, incomingSegments))
		) {
			flushedRef.current = null;
			return true;
		}
	}
	return draft === value && (!segmentManager || segmentsEqual(incomingSegments, segmentManager.getSegments()));
}
