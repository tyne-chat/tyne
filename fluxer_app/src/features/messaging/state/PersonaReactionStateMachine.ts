// SPDX-License-Identifier: AGPL-3.0-or-later

// Persona reactions on upstream's counted sets (tyne-chat/tyne#123). An account can react with the same emoji as
// itself and as each of its personas, so a member is `userId` for the account and `userId:personaId` for a persona.
// Upstream's machine counts one member per account; this one also keeps, per item, whether the account itself
// reacted (`me_root`) and each persona's count (`persona_reactions`). CountedSetFamily.forkTransition hands a
// family's events here.

import {
	type CountedEntry,
	type CountedMap,
	type CountedRecord,
	type CountedSetEvent,
	type CountedSetFamily,
	emptyCountedMap,
	transitionCountedMap,
} from '@app/features/messaging/state/CountedSetStateMachine';
import type {UserPartial} from '@fluxer/schema/src/domains/user/UserResponseSchemas';

export interface PersonaReactionEntry {
	persona_id: string;
	count: number;
	me?: boolean;
}

export interface PersonaReactionRecord<K> extends CountedRecord<K> {
	me_root?: boolean;
	persona_reactions?: ReadonlyArray<PersonaReactionEntry>;
}

export interface PersonaReactionWireEntry<K> extends CountedEntry<K> {
	me_root?: boolean | null;
	persona_reactions?: ReadonlyArray<PersonaReactionEntry> | null;
}

export type PersonaReactionMap<K> = ReadonlyMap<string, PersonaReactionRecord<K>>;

export function isPersonaId(personaId: string | null | undefined): personaId is string {
	return Boolean(personaId && personaId !== '0');
}

export function getPersonaMemberKey(userId: string, personaId?: string | null): string {
	return isPersonaId(personaId) ? `${userId}:${personaId}` : userId;
}

function splitMemberKey(memberKey: string): {userId: string; personaId: string | null} {
	const separator = memberKey.indexOf(':');
	if (separator < 0) return {userId: memberKey, personaId: null};
	return {userId: memberKey.slice(0, separator), personaId: memberKey.slice(separator + 1)};
}

export function personaReactionWireFields<K>(record: CountedRecord<K>): {
	me_root?: true;
	persona_reactions?: ReadonlyArray<PersonaReactionEntry>;
} {
	const {me_root, persona_reactions} = record as PersonaReactionRecord<K>;
	return {
		me_root: me_root ? true : undefined,
		persona_reactions: persona_reactions && persona_reactions.length > 0 ? persona_reactions : undefined,
	};
}

export function personaReactionEntryFields(wire: {
	me_root?: boolean | null;
	persona_reactions?: ReadonlyArray<PersonaReactionEntry> | null;
}): Pick<PersonaReactionWireEntry<unknown>, 'me_root' | 'persona_reactions'> {
	return {me_root: wire.me_root, persona_reactions: wire.persona_reactions};
}

function withRecord<K>(
	map: PersonaReactionMap<K>,
	key: string,
	record: PersonaReactionRecord<K> | null,
): PersonaReactionMap<K> {
	const next = new Map(map);
	if (record === null) {
		next.delete(key);
	} else {
		next.set(key, record);
	}
	return next;
}

function clamp(n: number): number {
	return Math.max(n, 0);
}

const EMPTY_SET: ReadonlySet<string> = new Set();

function addToMap<K>(
	map: PersonaReactionMap<K>,
	family: CountedSetFamily<K>,
	item: K,
	memberKey: string,
	isCurrentUser: boolean,
): PersonaReactionMap<K> {
	const key = family.keyOf(item);
	const {personaId} = splitMemberKey(memberKey);
	const isPersona = isPersonaId(personaId);
	const existing = map.get(key);
	if (!existing) {
		const personaReactions: Array<PersonaReactionEntry> = isPersona
			? [{persona_id: personaId, count: 1, me: isCurrentUser ? true : undefined}]
			: [];
		return withRecord(map, key, {
			item,
			count: 1,
			me: isCurrentUser,
			me_root: !isPersona && isCurrentUser ? true : undefined,
			persona_reactions: personaReactions.length > 0 ? personaReactions : undefined,
			knownMembers: new Set<string>([memberKey]),
			removedMembers: EMPTY_SET,
		});
	}
	let removedMembers = existing.removedMembers;
	if (removedMembers.has(memberKey)) {
		const next = new Set(removedMembers);
		next.delete(memberKey);
		removedMembers = next;
	}
	if (existing.knownMembers.has(memberKey)) {
		if (
			(isCurrentUser && !existing.me) ||
			(isCurrentUser && !isPersona && !existing.me_root) ||
			removedMembers !== existing.removedMembers
		) {
			let personaReactions = existing.persona_reactions;
			if (isCurrentUser && isPersona && personaReactions) {
				personaReactions = personaReactions.map((p) => (p.persona_id === personaId ? {...p, me: true} : p));
			}
			return withRecord(map, key, {
				...existing,
				me: existing.me || isCurrentUser,
				me_root: !isPersona && isCurrentUser ? true : existing.me_root,
				persona_reactions: personaReactions,
				removedMembers,
			});
		}
		return map;
	}
	const members = new Set(existing.knownMembers);
	members.add(memberKey);
	const personaReactions: Array<PersonaReactionEntry> = existing.persona_reactions
		? [...existing.persona_reactions]
		: [];
	if (isPersona) {
		const idx = personaReactions.findIndex((p) => p.persona_id === personaId);
		if (idx >= 0) {
			const current = personaReactions[idx];
			personaReactions[idx] = {
				...current,
				count: current.count + 1,
				me: isCurrentUser ? true : current.me,
			};
		} else {
			personaReactions.push({
				persona_id: personaId,
				count: 1,
				me: isCurrentUser ? true : undefined,
			});
		}
	}
	return withRecord(map, key, {
		item: existing.item,
		count: existing.count + 1,
		me: existing.me || isCurrentUser,
		me_root: !isPersona && isCurrentUser ? true : existing.me_root,
		persona_reactions: personaReactions.length > 0 ? personaReactions : undefined,
		knownMembers: members,
		removedMembers,
	});
}

function removeFromMap<K>(
	map: PersonaReactionMap<K>,
	family: CountedSetFamily<K>,
	item: K,
	memberKey: string,
	isCurrentUser: boolean,
): PersonaReactionMap<K> {
	const key = family.keyOf(item);
	const {personaId} = splitMemberKey(memberKey);
	const isPersona = isPersonaId(personaId);
	const existing = map.get(key);
	if (!existing) return map;
	if (existing.removedMembers.has(memberKey)) {
		if (!existing.knownMembers.has(memberKey) && !(isCurrentUser && existing.me)) return map;
		const members = new Set(existing.knownMembers);
		members.delete(memberKey);
		return withRecord(map, key, {
			...existing,
			me: isCurrentUser ? Boolean(existing.persona_reactions?.some((p) => p.me) || existing.me_root) : existing.me,
			knownMembers: members,
		});
	}
	const wasKnown = existing.knownMembers.has(memberKey);
	const hasPersonaReaction = isPersona && Boolean(existing.persona_reactions?.some((p) => p.persona_id === personaId));
	const hasRootReaction = !isPersona && Boolean(existing.me_root ?? existing.me);

	let nextCount = existing.count;
	let nextMembers = existing.knownMembers;
	if (wasKnown) {
		const members = new Set(existing.knownMembers);
		members.delete(memberKey);
		nextMembers = members;
		nextCount = clamp(existing.count - 1);
	} else if (isCurrentUser && (hasPersonaReaction || hasRootReaction)) {
		nextCount = clamp(existing.count - 1);
	} else if (!isCurrentUser) {
		nextCount = clamp(existing.count - 1);
	} else {
		return map;
	}
	if (nextCount <= 0) {
		return withRecord(map, key, null);
	}
	const removed = new Set(existing.removedMembers);
	removed.add(memberKey);

	const personaReactions: Array<PersonaReactionEntry> | undefined = existing.persona_reactions
		? [...existing.persona_reactions]
		: undefined;
	if (isPersona && personaReactions) {
		const idx = personaReactions.findIndex((p) => p.persona_id === personaId);
		if (idx >= 0) {
			const current = personaReactions[idx];
			const newCount = current.count - 1;
			if (newCount <= 0) {
				personaReactions.splice(idx, 1);
			} else {
				personaReactions[idx] = {
					...current,
					count: newCount,
					me: isCurrentUser ? false : current.me,
				};
			}
		}
	}

	const nextMeRoot = isCurrentUser && !isPersona ? false : existing.me_root;

	const anyPersonaMe = Boolean(personaReactions?.some((p) => p.me));
	const nextMe = isCurrentUser ? Boolean(nextMeRoot || anyPersonaMe) : existing.me;

	return withRecord(map, key, {
		item: existing.item,
		count: nextCount,
		me: nextMe,
		me_root: nextMeRoot,
		persona_reactions: personaReactions && personaReactions.length > 0 ? personaReactions : undefined,
		knownMembers: nextMembers,
		removedMembers: removed,
	});
}

function countCurrentUserTombstones(removedMembers: ReadonlySet<string>, currentUserId?: string | null): number {
	if (currentUserId == null) return 0;
	let count = 0;
	for (const key of removedMembers) {
		if (key === currentUserId || key.startsWith(`${currentUserId}:`)) count += 1;
	}
	return count;
}

function hydrateMap<K>(
	map: PersonaReactionMap<K>,
	family: CountedSetFamily<K>,
	wire: ReadonlyArray<PersonaReactionWireEntry<K>> | null | undefined,
	currentUserId?: string | null,
): PersonaReactionMap<K> {
	if (!wire || wire.length === 0) {
		return map.size === 0 ? map : emptyCountedMap();
	}
	const next = new Map<string, PersonaReactionRecord<K>>();
	for (const entry of wire) {
		const wireCount = Math.max(0, Math.floor(entry.count ?? 0));
		if (wireCount === 0) continue;
		const key = family.keyOf(entry.item);
		const wireMe = Boolean(entry.me);
		const wireMeRoot = Boolean(entry.me_root ?? (entry.me && !entry.persona_reactions?.some((p) => p.me)));
		const prev = map.get(key);
		if (!prev) {
			next.set(key, {
				item: entry.item,
				count: wireCount,
				me: wireMe,
				me_root: wireMeRoot ? true : undefined,
				persona_reactions: entry.persona_reactions ?? undefined,
				knownMembers: EMPTY_SET,
				removedMembers: EMPTY_SET,
			});
			continue;
		}
		const members = new Set<string>();
		for (const memberKey of prev.knownMembers) {
			if (!prev.removedMembers.has(memberKey)) members.add(memberKey);
		}
		const currentUserWasRemoved =
			currentUserId != null &&
			(prev.removedMembers.has(currentUserId) ||
				Array.from(prev.removedMembers).some((r) => r.startsWith(`${currentUserId}:`)));
		const pendingCurrentUserRemoval = wireMe ? countCurrentUserTombstones(prev.removedMembers, currentUserId) : 0;
		const count = Math.max(clamp(wireCount - pendingCurrentUserRemoval), members.size);
		next.set(key, {
			item: entry.item,
			count,
			me: currentUserWasRemoved ? wireMe && !prev.removedMembers.has(currentUserId) : wireMe || prev.me,
			me_root: currentUserWasRemoved
				? wireMeRoot && !prev.removedMembers.has(currentUserId)
				: wireMeRoot || prev.me_root,
			persona_reactions: entry.persona_reactions ?? prev.persona_reactions,
			knownMembers: members,
			removedMembers: prev.removedMembers,
		});
	}
	if (mapsEqual(family, map, next)) return map;
	return next;
}

function trackMembersInMap<K>(
	map: PersonaReactionMap<K>,
	family: CountedSetFamily<K>,
	item: K,
	memberKeys: ReadonlyArray<string>,
): PersonaReactionMap<K> {
	const key = family.keyOf(item);
	const existing = map.get(key);
	if (memberKeys.length === 0 || !existing) return map;
	let members: Set<string> | null = null;
	for (const memberKey of memberKeys) {
		if (existing.knownMembers.has(memberKey) || members?.has(memberKey)) continue;
		members ??= new Set(existing.knownMembers);
		members.add(memberKey);
	}
	if (members === null) return map;
	return withRecord(map, key, {...existing, count: Math.max(existing.count, members.size), knownMembers: members});
}

// A family's forkTransition: every event of a family with persona members. Anonymous members and setMine (poll
// votes only, never a reaction) go to upstream's machine, which knows no personas.
export function transitionPersonaReactionMap<K>(
	map: CountedMap<K>,
	family: CountedSetFamily<K>,
	event: CountedSetEvent<K>,
	currentUserId?: string | null,
): CountedMap<K> {
	const personaMap = map as PersonaReactionMap<K>;
	switch (event.type) {
		case 'hydrate':
			return hydrateMap(personaMap, family, event.entries, event.currentUserId ?? currentUserId);
		case 'add':
			if (event.userId === null) break;
			return addToMap(personaMap, family, event.item, event.userId, event.isCurrentUser);
		case 'remove':
			if (event.userId === null) break;
			return removeFromMap(personaMap, family, event.item, event.userId, event.isCurrentUser);
		case 'removeAll':
			return map.size === 0 ? map : emptyCountedMap();
		case 'removeItem': {
			const key = family.keyOf(event.item);
			return map.has(key) ? withRecord(personaMap, key, null) : map;
		}
		case 'trackMembers':
			return trackMembersInMap(personaMap, family, event.item, event.userIds);
		case 'setMine':
			break;
	}
	const plainFamily: CountedSetFamily<K> = {
		keyOf: (item) => family.keyOf(item),
		same: (left, right) => family.same(left, right),
	};
	return transitionCountedMap(map, plainFamily, event, currentUserId);
}

function personaReactionsEqual(
	a?: ReadonlyArray<PersonaReactionEntry> | null,
	b?: ReadonlyArray<PersonaReactionEntry> | null,
): boolean {
	if (a === b) return true;
	const aEmpty = !a || a.length === 0;
	const bEmpty = !b || b.length === 0;
	if (aEmpty && bEmpty) return true;
	if (!a || !b || a.length !== b.length) return false;
	for (let i = 0; i < a.length; i++) {
		if (a[i].persona_id !== b[i].persona_id || a[i].count !== b[i].count || Boolean(a[i].me) !== Boolean(b[i].me)) {
			return false;
		}
	}
	return true;
}

function setsEqual(left: ReadonlySet<string>, right: ReadonlySet<string>): boolean {
	if (left.size !== right.size) return false;
	for (const id of left) {
		if (!right.has(id)) return false;
	}
	return true;
}

function mapsEqual<K>(family: CountedSetFamily<K>, a: PersonaReactionMap<K>, b: PersonaReactionMap<K>): boolean {
	if (a === b) return true;
	if (a.size !== b.size) return false;
	for (const [key, left] of a) {
		const right = b.get(key);
		if (!right) return false;
		if (left.count !== right.count || left.me !== right.me) return false;
		if (Boolean(left.me_root) !== Boolean(right.me_root)) return false;
		if (!personaReactionsEqual(left.persona_reactions, right.persona_reactions)) return false;
		if (!family.same(left.item, right.item)) return false;
		if (!setsEqual(left.knownMembers, right.knownMembers)) return false;
		if (!setsEqual(left.removedMembers, right.removedMembers)) return false;
	}
	return true;
}

function getFetchedMemberKey(user: UserPartial): string {
	const reactor = user as UserPartial & {persona_id?: string | null; subprofile?: {id?: string} | null};
	return getPersonaMemberKey(user.id, reactor.persona_id ?? reactor.subprofile?.id);
}

// Spread first into a counted set's descriptor whose members can be personas.
export const personaMemberDescriptor = {
	forkTransition: transitionPersonaReactionMap,
	forkMemberIdOf: getFetchedMemberKey,
};
