// SPDX-License-Identifier: AGPL-3.0-or-later

// Fork: where a message belongs that comes by itself, by the gateway or as the answer to a send
// (tyne-chat/tyne#1424).
//
// The server gives a message its id first and announces it last, after handling its files, so news does not come in
// the order of the ids: a picture is announced after a text that was written while it was being handled. After a loss
// of the connection the gateway also tells of messages from before the loaded page. Upstream puts each at the end of
// the list, where it stays until the channel is loaded again.
//
// Here it goes to its place, if the window reaches there. If it does not, the message is left out: it comes with the
// page that is asked for next, provided that nothing kept beside the window claims to be complete there.
//
// These are the rules `placed` and `presentChecks` of the model in fluxer_app/formal/history/, which proves that no
// message is missing between two that are shown. Change the model first.

import {compare as compareMessageIds} from '@fluxer/snowflake/src/SnowflakeUtils';

interface Placeable {
	readonly id: string;
	readonly nonce?: string | null;
}

/** What a window shows, and whether the channel goes on above and below it. */
export interface ForkShownStretch {
	readonly list: ReadonlyArray<Placeable>;
	readonly hasMoreBefore: boolean;
	readonly hasMoreAfter: boolean;
}

export type ForkMessagePlace =
	| {readonly kind: 'shown'; readonly index: number}
	/** Older than all that is shown, or newer, and the channel goes on there. */
	| {readonly kind: 'above' | 'below'}
	/** Nothing is shown that it could be compared with, and that is not the whole channel. */
	| {readonly kind: 'unknown'};

/**
 * Whether the message is the app's own: not sent yet, failed, or a notice that no server knows. Its id is its nonce,
 * made from this device's clock, so it says nothing about the order.
 */
export function forkIsLocalMessage(message: Placeable): boolean {
	return message.nonce != null && message.nonce === message.id;
}

/**
 * Where the message with this id belongs. The newest goes to the end, below messages that are not sent yet. When it is
 * one of those that was just `confirmed`, it goes above the others, which were written later.
 */
export function forkPlaceOf(id: string, shown: ForkShownStretch, confirmed = false): ForkMessagePlace {
	let older = -1;
	let newer = -1;
	for (let index = shown.list.length - 1; index >= 0 && older === -1; index--) {
		const other = shown.list[index];
		if (forkIsLocalMessage(other)) continue;
		if (compareMessageIds(other.id, id) > 0) newer = index;
		else older = index;
	}
	if (older === -1 && newer === -1) {
		if (shown.hasMoreBefore || shown.hasMoreAfter) return {kind: 'unknown'};
		return {kind: 'shown', index: shown.list.length};
	}
	if (newer === -1) {
		if (shown.hasMoreAfter) return {kind: 'below'};
		return {kind: 'shown', index: confirmed ? older + 1 : shown.list.length};
	}
	if (older === -1 && shown.hasMoreBefore) return {kind: 'above'};
	return {kind: 'shown', index: newer};
}

/** Whether the pending copy at `index` stands where the message with this id belongs, now that the server has it. */
export function forkStandsRight(id: string, index: number, shown: ForkShownStretch): boolean {
	const isServers = (message: Placeable) => !forkIsLocalMessage(message);
	const older = shown.list.slice(0, index).findLast(isServers);
	const newer = shown.list.slice(index + 1).find(isServers);
	if (older === undefined ? shown.hasMoreBefore : compareMessageIds(older.id, id) > 0) return false;
	return newer === undefined ? !shown.hasMoreAfter : compareMessageIds(newer.id, id) > 0;
}
