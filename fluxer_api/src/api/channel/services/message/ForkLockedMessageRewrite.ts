// SPDX-License-Identifier: AGPL-3.0-or-later

import type {ChannelID, MessageID} from '@app/api/BrandedTypes';
import {MessageWriteLock} from '@app/api/channel/services/message/MessageWriteLock';
import type {MessageRow} from '@app/api/database/types/MessageTypes';
import {getCacheService} from '@app/api/middleware/ServiceSingletons';
import type {Message} from '@app/api/models/Message';

export interface LockedMessageStore {
	getMessage(channelId: ChannelID, messageId: MessageID): Promise<Message | null>;
	upsertMessage(data: MessageRow, oldData?: MessageRow | null): Promise<Message>;
}

export interface LockedMessageRewrite {
	/** The message as stored once the lock was held; null when it no longer exists. */
	readonly fresh: Message | null;
	/** The message as rewritten; null when nothing was written. */
	readonly written: Message | null;
}

/**
 * Rewrites a stored message under its write lock, from a fresh read (`api/channel/AGENTS.md`,
 * tyne-chat/tyne#1010). `upsertMessage` writes every column that differs from the row it is given
 * as the old one, and keeps `channel_pins` in step from it, so a row read before another writer's
 * change would undo that change. `rewrite` gets the message as stored now and returns its new row,
 * or null to leave it alone.
 */
export async function rewriteMessageLocked(
	messages: LockedMessageStore,
	channelId: ChannelID,
	messageId: MessageID,
	rewrite: (fresh: Message) => MessageRow | null | Promise<MessageRow | null>,
): Promise<LockedMessageRewrite> {
	return new MessageWriteLock(getCacheService(), messages).withFreshMessage(channelId, messageId, async (fresh) => {
		if (!fresh) return {fresh: null, written: null};
		const row = await rewrite(fresh);
		if (!row) return {fresh, written: null};
		return {fresh, written: await messages.upsertMessage(row, fresh.toRow())};
	});
}

/** Whether nothing has written the message since `read` was read: the stored version is the same. */
export function unchangedSince(fresh: Message, read: Message): boolean {
	return fresh.version === read.version;
}
