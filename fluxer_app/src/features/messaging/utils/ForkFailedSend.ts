// SPDX-License-Identifier: AGPL-3.0-or-later

// Fork: a message with files that could not be sent goes back into the message box (upstream). Here it goes back as it
// was typed, with its persona's tag, so that sending it again is the same message (tyne-chat/tyne#322), and next to
// whatever the person typed or added while it was on its way, instead of over it.

import Channels from '@app/features/channel/state/Channels';
import * as DraftCommands from '@app/features/messaging/commands/DraftCommands';
import Drafts from '@app/features/messaging/state/MessagingDrafts';
import {CloudUpload, type MessageUpload} from '@app/features/messaging/upload/CloudUpload';
import {flushPendingDrafts} from '@app/features/messaging/utils/ForkPendingDrafts';
import {convertMarkdownToSegments} from '@app/features/messaging/utils/MarkdownToSegmentUtils';
import SessionManager from '@app/features/platform/state/AuthSession';

/** Keeps the text as typed with the files a message took from the message box. Call it after they are claimed. */
export function forkKeepTypedText(nonce: string, typedContent: string): void {
	const upload = CloudUpload.getMessageUpload(nonce);
	if (upload) upload.typedContent = typedContent;
}

function restoreFiles(channelId: string, upload: MessageUpload): void {
	const added = CloudUpload.getTextareaAttachments(channelId);
	if (upload.channelId === channelId) {
		CloudUpload.restoreAttachmentsToTextarea(upload.nonce);
		if (added.length > 0) CloudUpload.reorderAttachments(channelId, [...upload.attachments, ...added]);
		return;
	}
	// The first message of a new thread: its files were added in the box that starts threads, and it failed in the
	// thread, which is where the person is now.
	const addedThere = CloudUpload.getTextareaAttachments(upload.channelId);
	CloudUpload.restoreAttachmentsToTextarea(upload.nonce);
	CloudUpload.reorderAttachments(upload.channelId, addedThere);
	const moved = upload.attachments.map((attachment) => ({...attachment, channelId}));
	CloudUpload.reorderAttachments(channelId, [...moved, ...added]);
}

function restoreText(channelId: string, text: string): void {
	if (!text) return;
	flushPendingDrafts();
	// What was sent has mentions and emoji in it as the server reads them, and the message box shows their names.
	const failed = convertMarkdownToSegments(text, Channels.getChannel(channelId)?.guildId);
	const typedSince = Drafts.getDraft(channelId);
	const before = typedSince ? `${failed.displayText}\n` : failed.displayText;
	const segments = [
		...failed.segments.map((segment) => ({...segment, end: segment.start + segment.displayText.length})),
		...Drafts.getDraftSegments(channelId).map((segment) => ({
			...segment,
			start: segment.start + before.length,
			end: segment.end + before.length,
		})),
	];
	DraftCommands.createDraft(SessionManager.currentAccountKey, channelId, before + typedSince, segments);
}

/** Puts the text and the files of a message that could not be sent back into the channel's message box. */
export function forkRestoreFailedSend(channelId: string, upload: MessageUpload): void {
	restoreFiles(channelId, upload);
	restoreText(channelId, upload.typedContent ?? upload.content ?? '');
}
