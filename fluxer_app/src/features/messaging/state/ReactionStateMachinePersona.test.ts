// SPDX-License-Identifier: AGPL-3.0-or-later

import {
	type CountedSetEvent,
	type CountedSetFamily,
	emptyCountedMap,
} from '@app/features/messaging/state/CountedSetStateMachine';
import {
	getPersonaMemberKey,
	type PersonaReactionMap,
	personaReactionEntryFields,
	personaReactionWireFields,
	transitionPersonaReactionMap,
} from '@app/features/messaging/state/PersonaReactionStateMachine';
import type {ReactionEmoji} from '@app/features/messaging/utils/ReactionUtils';
import type {MessageReaction} from '@fluxer/schema/src/domains/message/MessageResponseSchemas';
import {describe, expect, it} from 'vitest';

const ME = 'me-user-id';
const ALICE = 'alice-id';
const FIRE: ReactionEmoji = {name: '🔥'};

// These cases were written for the fork's own reaction machine, which upstream's counted sets replaced
// (fluxerapp/fluxer#1129). The helpers below speak its events and record names to the port in
// PersonaReactionStateMachine.ts, so each case checks what it checked before.
const FAMILY: CountedSetFamily<ReactionEmoji> = {
	keyOf: (emoji) => `${emoji.id ?? ''}:${emoji.name}`,
	same: (left, right) => (left.id ?? null) === (right.id ?? null) && left.name === right.name,
};
type ReactionMap = PersonaReactionMap<ReactionEmoji>;
type ReactionMachineEvent =
	| {type: 'reaction.hydrate'; reactions: ReadonlyArray<MessageReaction>; currentUserId?: string | null}
	| {
			type: 'reaction.add' | 'reaction.remove';
			emoji: ReactionEmoji;
			userId: string;
			isCurrentUser: boolean;
			personaId?: string | null;
	  }
	| {type: 'reaction.trackReactors'; emoji: ReactionEmoji; userIds: ReadonlyArray<string>};
const emptyMap = (): ReactionMap => emptyCountedMap();
function toCountedEvent(event: ReactionMachineEvent): CountedSetEvent<ReactionEmoji> {
	switch (event.type) {
		case 'reaction.hydrate':
			return {
				type: 'hydrate',
				entries: event.reactions.map((reaction) => ({
					...personaReactionEntryFields(reaction),
					item: reaction.emoji,
					count: reaction.count,
					me: reaction.me,
				})),
				currentUserId: event.currentUserId,
			};
		case 'reaction.add':
		case 'reaction.remove':
			return {
				type: event.type === 'reaction.add' ? 'add' : 'remove',
				item: event.emoji,
				userId: getPersonaMemberKey(event.userId, event.personaId),
				isCurrentUser: event.isCurrentUser,
			};
		case 'reaction.trackReactors':
			return {type: 'trackMembers', item: event.emoji, userIds: event.userIds};
	}
}
const transitionReactionMap = (map: ReactionMap, event: ReactionMachineEvent, currentUserId?: string | null) =>
	transitionPersonaReactionMap(map, FAMILY, toCountedEvent(event), currentUserId) as ReactionMap;
const mapToReactions = (map: ReactionMap): ReadonlyArray<MessageReaction> =>
	[...map.values()]
		.filter((record) => record.count > 0)
		.map(
			(record) =>
				({
					...personaReactionWireFields(record),
					emoji: record.item,
					count: record.count,
					me: record.me ? true : undefined,
				}) as MessageReaction,
		);

// Upstream dropped these one-line wrappers from the state machine; the tests keep their own.
const applyAdd = (
	map: ReactionMap,
	emoji: ReactionEmoji,
	userId: string,
	isCurrentUser: boolean,
	personaId?: string | null,
) => transitionReactionMap(map, {type: 'reaction.add', emoji, userId, isCurrentUser, personaId});
const applyRemove = (
	map: ReactionMap,
	emoji: ReactionEmoji,
	userId: string,
	isCurrentUser: boolean,
	personaId?: string | null,
) => transitionReactionMap(map, {type: 'reaction.remove', emoji, userId, isCurrentUser, personaId});
const sameEmoji = (a: ReactionEmoji, b: ReactionEmoji) => a.name === b.name && (a.id ?? null) === (b.id ?? null);
// A record under the old machine's names: its emoji, and the reactors it has seen and seen go.
const getRecord = (map: ReactionMap, emoji: ReactionEmoji) => {
	const record = [...map.values()].find((candidate) => sameEmoji(candidate.item, emoji));
	return (
		record && {
			...record,
			emoji: record.item,
			knownReactors: record.knownMembers,
			removedReactors: record.removedMembers,
		}
	);
};
const hydrate = (map: ReactionMap, reactions: ReadonlyArray<MessageReaction>, currentUserId?: string | null) =>
	transitionReactionMap(map, {type: 'reaction.hydrate', reactions, currentUserId}, currentUserId);

describe('ReactionStateMachine: several reactors', () => {
	it('preserves reaction count when another user removes their reaction', () => {
		let m = applyAdd(emptyMap(), FIRE, ME, true);
		m = applyAdd(m, FIRE, ALICE, false);
		expect(getRecord(m, FIRE)!.count).toBe(2);
		expect(getRecord(m, FIRE)!.me).toBe(true);

		m = applyRemove(m, FIRE, ALICE, false);
		expect(getRecord(m, FIRE)!.count).toBe(1);
		expect(getRecord(m, FIRE)!.me).toBe(true);
		expect(getRecord(m, FIRE)!.removedReactors.has(ALICE)).toBe(true);
	});
});

describe('ReactionStateMachine: persona reactions', () => {
	it('tracks reactions per persona independently for the same user', () => {
		let m = applyAdd(emptyMap(), FIRE, ME, true, 'persona-a');
		let rec = getRecord(m, FIRE);
		expect(rec).toBeDefined();
		expect(rec!.count).toBe(1);
		expect(rec!.me).toBe(true);
		expect(rec!.me_root).toBeUndefined();
		expect(rec!.persona_reactions).toEqual([{persona_id: 'persona-a', count: 1, me: true}]);

		// Add second persona for same user
		m = applyAdd(m, FIRE, ME, true, 'persona-b');
		rec = getRecord(m, FIRE);
		expect(rec!.count).toBe(2);
		expect(rec!.me).toBe(true);
		expect(rec!.persona_reactions).toEqual([
			{persona_id: 'persona-a', count: 1, me: true},
			{persona_id: 'persona-b', count: 1, me: true},
		]);

		// Remove persona-b
		m = applyRemove(m, FIRE, ME, true, 'persona-b');
		rec = getRecord(m, FIRE);
		expect(rec!.count).toBe(1);
		expect(rec!.me).toBe(true);
		expect(rec!.persona_reactions).toEqual([{persona_id: 'persona-a', count: 1, me: true}]);

		// Remove persona-a
		m = applyRemove(m, FIRE, ME, true, 'persona-a');
		expect(getRecord(m, FIRE)).toBeUndefined();
	});

	it('tracks root reaction alongside persona reactions', () => {
		// Root reaction
		let m = applyAdd(emptyMap(), FIRE, ME, true, null);
		let rec = getRecord(m, FIRE);
		expect(rec!.count).toBe(1);
		expect(rec!.me).toBe(true);
		expect(rec!.me_root).toBe(true);
		expect(rec!.persona_reactions).toBeUndefined();

		// Persona reaction alongside root
		m = applyAdd(m, FIRE, ME, true, 'persona-a');
		rec = getRecord(m, FIRE);
		expect(rec!.count).toBe(2);
		expect(rec!.me).toBe(true);
		expect(rec!.me_root).toBe(true);
		expect(rec!.persona_reactions).toEqual([{persona_id: 'persona-a', count: 1, me: true}]);

		// Remove root reaction
		m = applyRemove(m, FIRE, ME, true, '0');
		rec = getRecord(m, FIRE);
		expect(rec!.count).toBe(1);
		expect(rec!.me).toBe(true);
		expect(rec!.me_root).toBe(false);
		expect(rec!.persona_reactions).toEqual([{persona_id: 'persona-a', count: 1, me: true}]);

		// Remove persona reaction
		m = applyRemove(m, FIRE, ME, true, 'persona-a');
		expect(getRecord(m, FIRE)).toBeUndefined();
	});

	it('hydrates persona_reactions and me_root correctly into message reactions', () => {
		const wireReactions = [
			{
				emoji: FIRE,
				count: 2,
				me: true as const,
				me_root: false,
				persona_reactions: [
					{persona_id: 'persona-a', count: 1, me: true},
					{persona_id: 'persona-b', count: 1, me: false},
				],
			},
		];
		const m = hydrate(emptyMap(), wireReactions, ME);
		const rec = getRecord(m, FIRE);
		expect(rec).toBeDefined();
		expect(rec!.count).toBe(2);
		expect(rec!.me).toBe(true);
		expect(rec!.me_root).toBeUndefined();
		expect(rec!.persona_reactions).toEqual([
			{persona_id: 'persona-a', count: 1, me: true},
			{persona_id: 'persona-b', count: 1, me: false},
		]);

		const output = mapToReactions(m);
		expect(output).toHaveLength(1);
		expect(output[0].me_root).toBeUndefined();
		expect(output[0].persona_reactions).toEqual([
			{persona_id: 'persona-a', count: 1, me: true},
			{persona_id: 'persona-b', count: 1, me: false},
		]);
	});

	it('transitions the reaction map through events that carry a personaId', () => {
		let m = transitionReactionMap(emptyMap(), {
			type: 'reaction.add',
			emoji: FIRE,
			userId: ME,
			isCurrentUser: true,
			personaId: 'persona-a',
		});
		expect(getRecord(m, FIRE)!.count).toBe(1);

		m = transitionReactionMap(m, {
			type: 'reaction.add',
			emoji: FIRE,
			userId: ME,
			isCurrentUser: true,
			personaId: 'persona-b',
		});
		expect(getRecord(m, FIRE)!.count).toBe(2);

		m = transitionReactionMap(m, {
			type: 'reaction.remove',
			emoji: FIRE,
			userId: ME,
			isCurrentUser: true,
			personaId: 'persona-a',
		});
		expect(getRecord(m, FIRE)!.count).toBe(1);

		m = transitionReactionMap(m, {
			type: 'reaction.remove',
			emoji: FIRE,
			userId: ME,
			isCurrentUser: true,
			personaId: 'persona-b',
		});
		expect(getRecord(m, FIRE)).toBeUndefined();
	});
});
