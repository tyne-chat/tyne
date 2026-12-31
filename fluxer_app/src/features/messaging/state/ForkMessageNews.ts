// SPDX-License-Identifier: AGPL-3.0-or-later

// Fork: which of two copies of a message is newer, and what the gateway said of messages lately
// (tyne-chat/tyne#1405).
//
// Copies of a message reach the app as live events, as the answer to a send or an edit, and in pages of
// a channel. Answers and pages show the message as it was when the server read it, so they can arrive
// after events that are newer than they are. The server counts a message's changes in `version` and sends
// it with every copy; the app never puts a copy with a lower version in the place of a higher one.
//
// A server without the field (Fluxer's, or an older Tyne) leaves the order unknown. Then nothing here says
// that a copy is older, and the rules of `ForkLateAnswers.ts` decide by what a copy says.
//
// The version alone cannot tell a page that lacks a message because it was read too early from one that
// lacks it because the message is gone. So the latest events are remembered: a page brings back what it
// was too early for (tyne-chat/tyne#1403), and never what the server has deleted.

import type {Message as WireMessage} from '@fluxer/schema/src/domains/message/MessageResponseSchemas';

/** How many messages' latest news is remembered; it only has to outlast a page request. */
const NEWS_KEPT = 500;

/** How many deletions are remembered; an answer or a page comes within seconds of them. */
const DELETIONS_KEPT = 1000;

export interface ForkMessageNews {
	readonly channelId: string;
	/** The newest copy that the gateway brought. */
	readonly message: WireMessage;
	/** When it came, as counted by `forkNewsMark`. */
	readonly heardAt: number;
	/** When the message's MESSAGE_CREATE came, if that was remembered. */
	readonly createdAt: number | null;
}

type Versioned = {readonly version?: number | null};

/** By message id, the one that was silent the longest first. */
const news = new Map<string, ForkMessageNews>();
/** The messages that the server deleted lately, oldest first. */
const deletions = new Set<string>();
let heard = 0;
/** When the present session began, as counted by `forkNewsMark`. */
let sessionBegan = 0;

const messageKey = (channelId: string, messageId: string) => `${channelId}:${messageId}`;

function keepNewest(entries: Map<string, unknown> | Set<string>, kept: number): void {
	for (const key of entries.keys()) {
		if (entries.size <= kept) return;
		entries.delete(key);
	}
}

/** Whether `copy` is known to be older than `than`. False when either has no version. */
export function forkIsOlderCopy(copy: Versioned, than: Versioned | null | undefined): boolean {
	return !!copy.version && !!than?.version && copy.version < than.version;
}

/** Whether both copies say how new they are, so that `forkIsOlderCopy` can be relied on either way. */
export function forkCanCompareCopies(a: Versioned, b: Versioned): boolean {
	return !!a.version && !!b.version;
}

function remember(message: WireMessage, createdAt: number | null): void {
	news.delete(message.id);
	news.set(message.id, {channelId: message.channel_id, message, heardAt: heard, createdAt});
	keepNewest(news, NEWS_KEPT);
}

/** Remembers a MESSAGE_CREATE. */
export function forkHearCreate(message: WireMessage): void {
	const previous = news.get(message.id)?.message;
	heard += 1;
	remember(previous !== undefined && forkIsOlderCopy(message, previous) ? previous : message, heard);
}

/**
 * Remembers a MESSAGE_UPDATE. Returns false when a newer copy of the message has already come: the server
 * can announce two changes made at almost the same time in the wrong order (tyne-chat/tyne#1404), and then
 * nothing may apply the older one.
 */
export function forkHearUpdate(update: WireMessage): boolean {
	const previous = news.get(update.id);
	if (forkIsOlderCopy(update, previous?.message)) return false;
	heard += 1;
	let message = update;
	if (previous !== undefined) {
		// A whole message says what it is by what it leaves out too: with an author and no persona it is the
		// account's. Only the nonce, which finds the pending copy, is carried over.
		message =
			update.author === undefined
				? {...previous.message, ...update}
				: {...update, nonce: update.nonce ?? previous.message.nonce};
	}
	remember(message, previous?.createdAt ?? null);
	return true;
}

/** Remembers messages the server deleted, so that no late answer or page brings one back. */
export function forkRememberDeletedMessages(channelId: string, messageIds: ReadonlyArray<string>): void {
	for (const messageId of messageIds) {
		news.delete(messageId);
		deletions.delete(messageKey(channelId, messageId));
		deletions.add(messageKey(channelId, messageId));
	}
	keepNewest(deletions, DELETIONS_KEPT);
}

export function forkWasDeleted(channelId: string, messageId: string): boolean {
	return deletions.has(messageKey(channelId, messageId));
}

/** Whether the gateway has said anything of the message lately, in this session. */
export function forkHasNewsOf(messageId: string): boolean {
	return news.has(messageId);
}

/** The latest that the gateway has said of the message, if it is remembered. */
export function forkNewsOf(messageId: string): ForkMessageNews | undefined {
	return news.get(messageId);
}

/** The present moment, to ask later what came since. */
export function forkNewsMark(): number {
	return heard;
}

/** What the gateway said of the channel's messages since the mark, in the order it came. */
export function forkNewsSince(channelId: string, mark: number): ReadonlyArray<ForkMessageNews> {
	return [...news.values()].filter((entry) => entry.channelId === channelId && entry.heardAt > mark);
}

/**
 * Forgets the copies when a new session starts. After the server's database was restored from a backup its
 * versions start again from lower numbers, so a copy from before must not be compared with what follows.
 */
export function forkForgetMessageNews(): void {
	news.clear();
	heard += 1;
	sessionBegan = heard;
}

/** Whether a new session has begun since the mark. What was asked for before it can lack what the app then missed. */
export function forkSessionBeganSince(mark: number): boolean {
	return mark < sessionBegan;
}

/** Forgets every remembered deletion, for tests: message ids never repeat, so a session needs no reset. */
export function forkForgetDeletedMessages(): void {
	deletions.clear();
}

/**
 * A MESSAGE_UPDATE for stores that merge it into the copy they have. The server leaves the persona out of a message that is the
 * account's, so a whole message, with an author, says that it has none (tyne-chat/tyne#1482).
 */
export function forkMergeableUpdate(update: WireMessage): WireMessage {
	return update.author === undefined || update.subprofile !== undefined ? update : {...update, subprofile: null};
}

/** A copy to store on disk: without versions, for the reason `forkForgetMessageNews` gives. */
export function forkWithoutVersion(message: WireMessage): WireMessage {
	const {version: _version, ...rest} = message;
	return rest.referenced_message == null
		? rest
		: {...rest, referenced_message: forkWithoutVersion(rest.referenced_message)};
}
