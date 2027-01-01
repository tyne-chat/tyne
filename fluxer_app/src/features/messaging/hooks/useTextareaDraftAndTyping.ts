// SPDX-License-Identifier: AGPL-3.0-or-later

import * as DraftCommands from '@app/features/messaging/commands/DraftCommands';
import {segmentsEqual} from '@app/features/messaging/state/MessagingDrafts';
import type {MentionSegment, TextareaSegmentManager} from '@app/features/messaging/utils/TextareaSegmentManager';
import {onBeforeAppStorageScopeChange} from '@app/features/platform/state/PersistentStorage';
import {flushPendingPersistWrites} from '@app/features/platform/utils/MobXPersistence';
import RollingTypingSender from '@app/features/typing/rolling/RollingTypingSender';
import {useEffect, useRef} from 'react';

// Fork imports.

import {
	type FlushedDraftSnapshot,
	recordOwnDraftFlush,
	shouldSkipRedundantDraftRestore,
} from '@app/features/messaging/hooks/ForkDraftRestoreGuard';
import {keepDraftFlush} from '@app/features/messaging/utils/ForkPendingDrafts';
import {normalizeSubprofile, PersonaStore} from '@app/features/persona/state/PersonaStore';
import SignalBarStore from '@app/features/signal_bar/state/SignalBarStore';
import type {MessageSubprofileResponse} from '@fluxer/schema/src/domains/persona/PersonaSchemas';

interface UseTextareaDraftAndTypingOptions {
	bootFrameDraftRef?: React.RefObject<boolean>;
	draftOwner: DraftCommands.DraftOwner;
	channelId: string;
	value: string;
	setValue: React.Dispatch<React.SetStateAction<string>>;
	draft: string | null;
	draftSegments?: ReadonlyArray<MentionSegment> | null;
	previousValueRef: React.RefObject<string>;
	segmentManagerRef?: React.RefObject<TextareaSegmentManager>;
	enabled: boolean;
	typingEnabled?: boolean;
	isEditingMessageInComposer: boolean;
}

function cloneSegments(segments: ReadonlyArray<MentionSegment> | null | undefined): Array<MentionSegment> {
	return segments?.map((segment) => ({...segment})) ?? [];
}

export const useTextareaDraftAndTyping = ({
	bootFrameDraftRef,
	draftOwner,
	channelId,
	value,
	setValue,
	draft,
	draftSegments,
	previousValueRef,
	segmentManagerRef,
	enabled,
	typingEnabled = enabled,
	isEditingMessageInComposer,
}: UseTextareaDraftAndTypingOptions) => {
	const isRestoringDraftRef = useRef(false);
	const isEditingMessageInComposerRef = useRef(isEditingMessageInComposer);
	const typingPreviousValueRef = useRef<{channelId: string; value: string} | null>(null);
	const currentDraftRef = useRef(draft);
	const currentDraftSegmentsRef = useRef<ReadonlyArray<MentionSegment>>(draftSegments ?? []);
	const pendingDraftRef = useRef<{
		channelId: string;
		value: string;
		segments: Array<MentionSegment> | null;
	} | null>(null);
	// Fork: avoid re-arming restore suppression when our own debounced flush echoes back.
	const ownFlushedDraftRef = useRef<FlushedDraftSnapshot | null>(null);
	useEffect(() => {
		currentDraftRef.current = draft;
		currentDraftSegmentsRef.current = draftSegments ?? [];
	}, [draft, draftSegments]);
	useEffect(() => {
		isEditingMessageInComposerRef.current = isEditingMessageInComposer;
	}, [isEditingMessageInComposer]);
	useEffect(() => {
		if (enabled) {
			return;
		}
		RollingTypingSender.stopTyping(channelId);
		pendingDraftRef.current = null;
		if (currentDraftRef.current) {
			DraftCommands.deleteDraft(draftOwner, channelId);
		}
		segmentManagerRef?.current.clear();
		isRestoringDraftRef.current = true;
		setValue('');
		if (previousValueRef.current !== undefined && previousValueRef.current !== null) {
			previousValueRef.current = '';
		}
		const timer = setTimeout(() => {
			isRestoringDraftRef.current = false;
		}, 0);
		return () => {
			clearTimeout(timer);
			isRestoringDraftRef.current = false;
		};
	}, [draftOwner, channelId, enabled, setValue, previousValueRef]);
	useEffect(() => {
		if (isEditingMessageInComposer || bootFrameDraftRef?.current) {
			return;
		}
		if (!draft || previousValueRef.current === undefined || !DraftCommands.ownsActiveDrafts(draftOwner)) {
			return;
		}
		if (
			shouldSkipRedundantDraftRestore({
				flushedRef: ownFlushedDraftRef,
				channelId,
				draft,
				draftSegments,
				value,
				segmentManager: segmentManagerRef?.current,
			})
		) {
			return;
		}
		isRestoringDraftRef.current = true;
		segmentManagerRef?.current.setSegments(cloneSegments(draftSegments));
		if (draft !== value) {
			setValue(draft);
		}
		if (previousValueRef.current !== null) {
			previousValueRef.current = draft;
		}
		const timer = setTimeout(() => {
			isRestoringDraftRef.current = false;
		}, 0);
		return () => {
			clearTimeout(timer);
			isRestoringDraftRef.current = false;
		};
	}, [draftOwner, draft, draftSegments, previousValueRef, setValue, isEditingMessageInComposer]);
	const flushDraftRef = useRef<() => void>(() => {});
	useEffect(() => {
		const flush = () => {
			const pending = pendingDraftRef.current;
			if (!pending) return;
			pendingDraftRef.current = null;
			const currentDraft = currentDraftRef.current ?? '';
			const currentSegments = currentDraftSegmentsRef.current ?? [];
			if (
				pending.value === currentDraft &&
				(pending.segments === null || segmentsEqual(pending.segments, currentSegments))
			) {
				return;
			}
			if (pending.value) {
				recordOwnDraftFlush(ownFlushedDraftRef, pending);
				if (pending.segments === null) {
					DraftCommands.createDraft(draftOwner, pending.channelId, pending.value);
				} else {
					DraftCommands.createDraft(draftOwner, pending.channelId, pending.value, pending.segments);
				}
			} else {
				DraftCommands.deleteDraft(draftOwner, pending.channelId);
			}
		};
		flushDraftRef.current = flush;
		if (isEditingMessageInComposer || isRestoringDraftRef.current || !DraftCommands.ownsActiveDrafts(draftOwner)) {
			return;
		}
		if (!value) {
			pendingDraftRef.current = null;
			if (currentDraftRef.current) {
				DraftCommands.deleteDraft(draftOwner, channelId);
			}
			return;
		}
		pendingDraftRef.current = {
			channelId,
			value,
			segments: segmentManagerRef ? cloneSegments(segmentManagerRef.current.getSegments()) : null,
		};
		const timer = setTimeout(flush, 400);
		return () => {
			clearTimeout(timer);
		};
	}, [draftOwner, channelId, value, isEditingMessageInComposer]);
	useEffect(() => {
		return () => {
			flushDraftRef.current();
		};
	}, [channelId, isEditingMessageInComposer]);
	useEffect(() => {
		return () => SignalBarStore.clearComposerPersona(channelId);
	}, [channelId]);
	// This channel's selection, which with per-channel personas the selection for every channel does
	// not follow: the effect below runs again when it changes (tyne-chat/tyne#990).
	const latchedPersonaId = PersonaStore.latchedPersonaFor(channelId)?.id ?? null;
	useEffect(() => {
		const flushBeforeUnload = (): void => {
			flushDraftRef.current();
			flushPendingPersistWrites();
		};
		const stopScopeChange = onBeforeAppStorageScopeChange(flushBeforeUnload);
		window.addEventListener('pagehide', flushBeforeUnload);
		window.addEventListener('beforeunload', flushBeforeUnload);
		return () => {
			stopScopeChange();
			window.removeEventListener('pagehide', flushBeforeUnload);
			window.removeEventListener('beforeunload', flushBeforeUnload);
		};
	}, []);
	useEffect(() => {
		const typingPreviousValue = typingPreviousValueRef.current;
		typingPreviousValueRef.current = {channelId, value};
		if (isRestoringDraftRef.current) {
			return;
		}
		// Tags are matched against the wire text, as on send: an emoji or mention in a tag shows
		// differently in the composer (tyne-chat/tyne#320).
		const wireText = value ? (segmentManagerRef?.current?.displayToActual(value) ?? value) : value;
		const {persona: effectivePersona, isTagUnfinished} = PersonaStore.getEffectivePersonaForText(
			channelId,
			wireText,
			false,
		);
		const subprofile: MessageSubprofileResponse | null = effectivePersona
			? normalizeSubprofile(effectivePersona, {
					display_tag_text: PersonaStore.displayTagText || null,
					display_tag_icon: PersonaStore.displayTagIcon || null,
				})
			: null;
		if (!isEditingMessageInComposerRef.current) {
			SignalBarStore.setComposerPersona(channelId, subprofile, {
				value,
				previousValue: typingPreviousValue?.channelId === channelId ? typingPreviousValue.value : null,
				typingEnabled: enabled && typingEnabled && !isTagUnfinished,
			});
		}
		// The text may still become another persona's tag. Until it is one or stops looking like
		// one, neither the signals nor the typing indicator say who is typing.
		if (isTagUnfinished) return;

		RollingTypingSender.handleComposerChange({
			channelId,
			value,
			previousValue: typingPreviousValue?.channelId === channelId ? typingPreviousValue.value : null,
			enabled,
			typingEnabled,
			isEditingMessageInComposer: isEditingMessageInComposerRef.current,
			subprofile,
		});
	}, [channelId, value, enabled, typingEnabled, latchedPersonaId]);
	// Fork: a failed message that comes back is put next to all that was typed (tyne-chat/tyne#322).
	useEffect(() => keepDraftFlush(() => flushDraftRef.current()), []);
};
