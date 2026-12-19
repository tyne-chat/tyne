// SPDX-License-Identifier: AGPL-3.0-or-later

// Fork: an answer that arrives after the gateway's news of the same message keeps what the gateway
// brought.
//
// The server dispatches a send's MESSAGE_CREATE, or an edit's MESSAGE_UPDATE, before it answers the
// request, and the embed of a link in it follows by MESSAGE_UPDATE a few milliseconds later. The answer
// comes over HTTP and the events over the gateway, so the answer can arrive after the embed, or after a
// deletion. Upstream applied it anyway: the message as created or edited, without its embed, took the
// place of the gateway's copy (tyne-chat/tyne#1285, #1286), and a message deleted since came back
// (tyne-chat/tyne#1287). The phone app does the same in `fork_delivered_send.dart` and
// `fork_delivered_edit.dart` (tyne-chat/tyne#1284).

import {ChannelMessages} from '@app/features/messaging/state/ChannelMessages';
import Messages from '@app/features/messaging/state/MessagingMessages';
import type {Message as WireMessage} from '@fluxer/schema/src/domains/message/MessageResponseSchemas';

/** How many deletions are remembered; a send's answer comes within seconds of its deletion. */
const RECENT_DELETIONS_KEPT = 1000;

/** `channelId:messageId` of the messages the server deleted lately, oldest first. */
const recentDeletions = new Set<string>();

const deletionKey = (channelId: string, messageId: string) => `${channelId}:${messageId}`;

/** Remembers messages the server deleted, so a send's late answer does not bring one back. */
export function forkRememberDeletedMessages(channelId: string, messageIds: ReadonlyArray<string>): void {
	for (const messageId of messageIds) {
		const key = deletionKey(channelId, messageId);
		recentDeletions.delete(key);
		recentDeletions.add(key);
	}
	for (const key of recentDeletions) {
		if (recentDeletions.size <= RECENT_DELETIONS_KEPT) break;
		recentDeletions.delete(key);
	}
}

/** Forgets every remembered deletion, for tests: message ids never repeat, so a session needs no reset. */
export function forkForgetDeletedMessages(): void {
	recentDeletions.clear();
}

/**
 * Applies the answer to a send. When the gateway has already delivered the message and the pending copy
 * is gone, the gateway's copy is never older, so it stays; when the server has deleted the message since,
 * it stays deleted.
 */
export function forkHandleSendAnswer(channelId: string, message: WireMessage): void {
	const messages = ChannelMessages.get(channelId);
	const nonce = message.nonce ?? null;
	const possiblePending = nonce === null ? undefined : messages?.get(nonce, true);
	// The pending copy as ChannelMessages.applyIncomingMessage recognises it (tyne-chat/tyne#701).
	const pending =
		possiblePending !== undefined &&
		possiblePending.id === nonce &&
		possiblePending.nonce === nonce &&
		possiblePending.author.id === message.author.id
			? possiblePending
			: undefined;
	if (recentDeletions.has(deletionKey(channelId, message.id))) {
		if (pending !== undefined) {
			Messages.handleMessageDelete({channelId, id: pending.id});
		}
		return;
	}
	if (pending === undefined && messages?.get(message.id, true) !== undefined) {
		return;
	}
	Messages.handleIncomingMessage({channelId, message});
}

/**
 * Applies the answer to an edit. When the store already holds the gateway's copy of the same edit (the
 * same content, edited at the same moment: the server stamps both from the same row), that copy is never
 * older, so it stays.
 */
export function forkHandleEditAnswer(message: WireMessage): void {
	const current = Messages.getMessage(message.channel_id, message.id);
	const editedAt = message.edited_timestamp == null ? null : Date.parse(message.edited_timestamp);
	if (
		current !== undefined &&
		editedAt !== null &&
		current.content === message.content &&
		current.editedTimestamp?.getTime() === editedAt
	) {
		return;
	}
	Messages.handleMessageUpdate({message});
}
