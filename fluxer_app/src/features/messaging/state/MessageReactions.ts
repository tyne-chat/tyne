// SPDX-License-Identifier: AGPL-3.0-or-later

import {ResettableStates} from '@app/features/app/state/ResettableStates';
import Authentication from '@app/features/auth/state/Authentication';
import {CountedSetManager, type FetchStatus} from '@app/features/messaging/state/CountedSetManager';
import {getReactionKey, type ReactionEmoji} from '@app/features/messaging/utils/ReactionUtils';
import type {MessageReaction} from '@fluxer/schema/src/domains/message/MessageResponseSchemas';

// Fork imports.

import {
	getPersonaMemberKey,
	isPersonaId,
	personaMemberDescriptor,
	personaReactionEntryFields,
	personaReactionWireFields,
} from '@app/features/messaging/state/PersonaReactionStateMachine';
import {PersonaStore} from '@app/features/persona/state/PersonaStore';
import {User} from '@app/features/user/models/User';
import Users from '@app/features/user/state/Users';
import type {MessageSubprofileResponse} from '@fluxer/schema/src/domains/persona/PersonaSchemas';

export type {FetchStatus};

class MessageReactionsManager extends CountedSetManager<ReactionEmoji, MessageReaction> {
	constructor() {
		super({
			...personaMemberDescriptor,
			keyOf: (emoji) => `${emoji.id ?? ''}:${emoji.name}`,
			same: (left, right) => (left.id ?? null) === (right.id ?? null) && left.name === right.name,
			entryKey: getReactionKey,
			toWire: (record) =>
				({
					...personaReactionWireFields(record),
					emoji: record.item,
					count: record.count,
					me: record.me ? true : undefined,
				}) as MessageReaction,
		});
	}

	getMessageReactions(messageId: string): ReadonlyArray<MessageReaction> {
		return this.getItems(messageId);
	}

	hydrateMessageReactions(messageId: string, reactions: ReadonlyArray<MessageReaction> | null | undefined): void {
		this.hydrate(
			messageId,
			reactions?.map((reaction) => ({
				...personaReactionEntryFields(reaction),
				item: reaction.emoji,
				count: reaction.count,
				me: reaction.me || undefined,
			})),
		);
	}

	handleReactionAdd(
		messageId: string,
		userId: string,
		emoji: ReactionEmoji,
		isCurrentUser = Authentication.currentUserId === userId,
		personaId?: string | null,
		subprofile?: MessageSubprofileResponse | null,
	): void {
		this.handleAdd(messageId, getPersonaMemberKey(userId, personaId), emoji, isCurrentUser);
		// Fork: a persona's member key names no cached user, so list the persona's reactor here.
		if (isPersonaId(personaId)) this.forkAddPersonaReactor(messageId, userId, emoji, personaId, subprofile);
	}

	handleReactionRemove(
		messageId: string,
		userId: string,
		emoji: ReactionEmoji,
		isCurrentUser = Authentication.currentUserId === userId,
		personaId?: string | null,
	): void {
		this.handleRemove(messageId, getPersonaMemberKey(userId, personaId), emoji, isCurrentUser);
	}

	handleReactionRemoveAll(messageId: string): void {
		this.handleRemoveAll(messageId);
	}

	handleReactionRemoveEmoji(messageId: string, emoji: ReactionEmoji): void {
		this.handleRemoveItem(messageId, emoji);
	}

	getReactions(messageId: string, emoji: ReactionEmoji): ReadonlyArray<User> {
		return this.getUsers(messageId, emoji);
	}

	getReactionVersion(messageId: string, emoji: ReactionEmoji): number {
		return this.getUsersVersion(messageId, emoji);
	}

	subscribeReaction(messageId: string, emoji: ReactionEmoji, listener: () => void): () => void {
		return this.subscribeItem(messageId, emoji, listener);
	}

	// Fork: persona reactions (tyne-chat/tyne#123).
	private forkAddPersonaReactor(
		messageId: string,
		userId: string,
		emoji: ReactionEmoji,
		personaId: string,
		subprofile?: MessageSubprofileResponse | null,
	): void {
		const user = Users.getUser(userId);
		if (!user) return;
		const persona = subprofile ?? PersonaStore.getKnownPersona(personaId);
		const reactorUser = new User({
			...user,
			persona_id: personaId,
			subprofile: persona ?? (user as any).subprofile ?? null,
		} as any);
		this.forkAddUser(messageId, emoji, reactorUser);
	}

	handlePersonaUpdate(persona: {
		id: string;
		name: string;
		avatar?: string | null;
		avatar_hash?: string | null;
		avatar_color?: number | null;
		banner?: string | null;
		banner_hash?: string | null;
		display_tag_text?: string | null;
		display_tag_icon?: string | null;
		pronouns?: string | null;
		color?: number | null;
		bio?: string | null;
		visibility?: any;
	}): boolean {
		if (!persona?.id) return false;
		return this.forkUpdateAllUsers({type: 'persona.update', persona});
	}

	handleAuthorDisplayTagUpdate(action: {
		userId: string;
		display_tag_text?: string | null;
		display_tag_icon?: string | null;
	}): boolean {
		if (!action.userId) return false;
		return this.forkUpdateAllUsers({
			type: 'displayTag.update',
			userId: action.userId,
			display_tag_text: action.display_tag_text,
			display_tag_icon: action.display_tag_icon,
		});
	}
}

const messageReactions = new MessageReactionsManager();
ResettableStates.register(messageReactions, () => messageReactions.handleGatewayReady());
export default messageReactions;
