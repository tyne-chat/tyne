// SPDX-License-Identifier: AGPL-3.0-or-later

// Fork: an answer that arrives after the gateway's news of the same message keeps what the gateway
// brought.
//
// The server dispatches a send's MESSAGE_CREATE, or an edit's MESSAGE_UPDATE, before it answers the
// request, and the embed of a link in it follows by MESSAGE_UPDATE a few milliseconds later. The answer
// comes over HTTP and the events over the gateway, so the answer can arrive after the embed, after a
// deletion, or after somebody else's change. Upstream applied it anyway: the message as created or edited,
// without its embed, took the place of the gateway's copy (tyne-chat/tyne#1285, #1286, #1402), and a
// message deleted since came back (tyne-chat/tyne#1287). A page of messages is such an answer too: it took
// the place of all that had come while it was on its way (tyne-chat/tyne#1403). The phone app has the same
// rules in `fork_delivered_send.dart` and `fork_delivered_edit.dart` (tyne-chat/tyne#1284).
//
// Which copy is newer: `ForkMessageNews.ts`. The rules are those of the TLA+ model of tyne-chat/tyne#1405.

import {ChannelMessages} from '@app/features/messaging/state/ChannelMessages';
import {
	forkCanCompareCopies,
	forkHasNewsOf,
	forkIsOlderCopy,
	forkNewsSince,
	forkWasDeleted,
} from '@app/features/messaging/state/ForkMessageNews';
import MessageReferences from '@app/features/messaging/state/MessageReferences';
import Messages from '@app/features/messaging/state/MessagingMessages';
import type {Message as WireMessage} from '@fluxer/schema/src/domains/message/MessageResponseSchemas';

/**
 * Applies the answer to a send. `session` is the `Messages.cacheGeneration` the send started in.
 *
 * When the gateway has already delivered the message, its copy stays unless the answer is known to be
 * newer. When the server has deleted the message since, it stays deleted. A page that lacks the message
 * took it away only if it was deleted: when the gateway had brought it before, the answer does not bring it
 * back, nor when a new session has loaded the channel, since the deletion may have come while the app was
 * away. Were it sent after that, this session's MESSAGE_CREATE brings it.
 */
export function forkHandleSendAnswer(
	channelId: string,
	message: WireMessage,
	session = Messages.cacheGeneration,
): void {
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
	if (forkWasDeleted(channelId, message.id)) {
		if (pending !== undefined) {
			Messages.handleMessageDelete({channelId, id: pending.id});
		}
		return;
	}
	const shown = messages?.get(message.id, true);
	if (pending === undefined && shown !== undefined) {
		if (forkIsOlderCopy(shown, message)) Messages.handleMessageUpdate({message});
		return;
	}
	if (pending === undefined) {
		if (session !== Messages.cacheGeneration || forkHasNewsOf(message.id)) return;
	} else if (messages?.ready === false) {
		// The channel is being loaded again and takes no message until then, but keeps the pending copy, which
		// nothing would replace any more (tyne-chat/tyne#1408).
		Messages.handleMessageDelete({channelId, id: pending.id});
	}
	Messages.handleIncomingMessage({channelId, message});
}

/**
 * Applies the answer to an edit, unless the message on the screen is as new. Without versions, that is one
 * edited later, or the gateway's copy of the same edit (the same content, edited at the same moment: the
 * server stamps both from the same row), which can only have gained something since, such as an embed.
 */
export function forkHandleEditAnswer(message: WireMessage): void {
	const current = Messages.getMessage(message.channel_id, message.id);
	if (current !== undefined && hasEditAnswer(current, message)) return;
	Messages.handleMessageUpdate({message});
}

function hasEditAnswer(current: NonNullable<ReturnType<typeof Messages.getMessage>>, answer: WireMessage): boolean {
	if (forkCanCompareCopies(current, answer)) return !forkIsOlderCopy(current, answer);
	const shownAt = current.editedTimestamp?.getTime();
	const answeredAt = answer.edited_timestamp == null ? undefined : Date.parse(answer.edited_timestamp);
	if (shownAt === undefined || answeredAt === undefined) return false;
	return shownAt > answeredAt || (shownAt === answeredAt && current.content === answer.content);
}

/** A page of messages as the server sent it, without those that it has deleted since (tyne-chat/tyne#1403). */
export function forkWithoutDeletedMessages(channelId: string, page: ReadonlyArray<WireMessage>): Array<WireMessage> {
	return page.filter((message) => !forkWasDeleted(channelId, message.id));
}

/**
 * What a page that is about to be applied is too old for. Call the result once the page is applied: it brings
 * the messages up to date with what the gateway said while the page was on its way (tyne-chat/tyne#1403).
 * `asked` is the `forkNewsMark` of the moment the page was asked for: the server read the page later than
 * that, so it has everything from before.
 */
export function forkNewsForPage(channelId: string, asked: number): () => void {
	const before = ChannelMessages.get(channelId);
	const missed = forkNewsSince(channelId, asked).map((entry) => {
		const shown = before?.get(entry.message.id, true);
		// An answer can have told more than the gateway did, and the page may lack the message altogether.
		return shown !== undefined && forkIsOlderCopy(entry.message, shown)
			? {...entry, message: shown.toBootStateJSON()}
			: entry;
	});
	return () => {
		for (const {message, createdAt, heardAt} of missed) {
			const messages = ChannelMessages.get(channelId);
			const shown = messages?.get(message.id, true);
			const isPending = message.nonce != null && messages?.get(message.nonce, true)?.nonce === message.nonce;
			if (createdAt !== null && createdAt > asked && (shown === undefined || isPending)) {
				Messages.handleLocalMessage({channelId, message});
			} else if (shown !== undefined && !(heardAt === createdAt || isAsNew(shown, message))) {
				Messages.handleMessageUpdate({message});
			}
			if (heardAt !== createdAt) MessageReferences.handleMessageUpdate(message);
		}
	};
}

/** Whether the copy on the screen is known to have all that `message` says. */
function isAsNew(shown: {readonly version?: number | null}, message: WireMessage): boolean {
	return forkCanCompareCopies(shown, message) && !forkIsOlderCopy(shown, message);
}
