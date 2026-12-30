// SPDX-License-Identifier: AGPL-3.0-or-later

import Channels from '@app/features/channel/state/Channels';
import * as BookmarkCommands from '@app/features/favorites/commands/BookmarkCommands';
import ForumPosts from '@app/features/forum/state/ForumPosts';
import type {GatewayHandlerContext} from '@app/features/gateway/events/EventRouter';
import MessagePollVotes from '@app/features/messaging/state/MessagePollVotes';
import MessageReactions from '@app/features/messaging/state/MessageReactions';
import MessageReferences from '@app/features/messaging/state/MessageReferences';
import MessageReply from '@app/features/messaging/state/MessageReply';
import Messages from '@app/features/messaging/state/MessagingMessages';
import SavedMessageState from '@app/features/messaging/state/SavedMessageState';
import ReadStates from '@app/features/read_state/state/ReadStates';
import Notification from '@app/features/ui/state/Notification';

// Fork imports.

import ChannelPins from '@app/features/channel/state/ChannelPins';
import {forkRememberDeletedMessages} from '@app/features/messaging/state/ForkMessageNews';
import MentionFeed from '@app/features/notification/state/MentionFeed';

interface MessageDeleteBulkPayload {
	channel_id: string;
	ids: Array<string>;
}

export function handleMessageDeleteBulk(data: MessageDeleteBulkPayload, _context: GatewayHandlerContext): void {
	// Fork: no late answer or page brings a deleted message back (tyne-chat/tyne#1287, #1403).
	forkRememberDeletedMessages(data.channel_id, data.ids);
	// Fork: they leave the lists of pins and mentions, as a single one does (tyne-chat/tyne#1480).
	for (const id of data.ids) ChannelPins.handleMessageDelete(data.channel_id, id);
	MentionFeed.handleMessagesDelete(data.ids);
	Messages.handleMessageDeleteBulk({channelId: data.channel_id, ids: data.ids});
	SavedMessageState.handleMessagesDelete(data.ids);
	BookmarkCommands.markMessagesGone(data.ids);
	Channels.handleThreadMessageDeleteBulk(data.channel_id, data.ids);
	for (const id of data.ids) ForumPosts.handleMessageDelete(data.channel_id, id);
	MessageReferences.handleMessageDeleteBulk(data.channel_id, data.ids);
	MessageReactions.batch(() => {
		for (const id of data.ids) {
			MessageReactions.handleMessageDelete(id);
			MessagePollVotes.handleMessageDelete(id);
		}
	});
	MessageReply.handleMessageDeleteBulk(data.channel_id, data.ids);
	ReadStates.handleMessageDelete({channelId: data.channel_id});
	Notification.handleMessageDelete({channelId: data.channel_id});
}
