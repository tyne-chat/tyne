// SPDX-License-Identifier: AGPL-3.0-or-later

import {User} from '@app/features/user/models/User';
import type {UserPartial} from '@fluxer/schema/src/domains/user/UserResponseSchemas';
import {assign, initialTransition, type SnapshotFrom, setup, transition} from 'xstate';

// Fork imports.

import type {MessageSubprofileResponse} from '@fluxer/schema/src/domains/persona/PersonaSchemas';

export type FetchStatus = 'idle' | 'pending' | 'success' | 'error';

interface ReactionUsersContext {
	users: ReadonlyMap<string, User>;
	userSnapshot: ReadonlyArray<User>;
	hasMore: boolean;
	lastUserId: string | null;
	changesDuringFetch: ReadonlyMap<string, User | null>;
	requestSerial: number;
	newestSettledRequest: number;
	activeRequestId: number | null;
	version: number;
}

interface ReactionUsersInput {
	requestSerial?: number;
}

export type ReactionUsersMachineEvent =
	| {type: 'fetch.pending'}
	| {
			type: 'fetch.success';
			mode: 'replace' | 'append';
			users: ReadonlyArray<UserPartial>;
			requestedLimit?: number;
			responseHasMore?: boolean;
			totalCount?: number;
			requestId?: number;
			nextAfter?: string | null;
	  }
	| {type: 'fetch.error'; requestId?: number}
	| {type: 'user.add'; user: User}
	| {type: 'user.remove'; userId: string; personaId?: string | null}
	| {
			type: 'persona.update';
			persona: {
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
			};
	  }
	| {
			type: 'displayTag.update';
			userId: string;
			display_tag_text?: string | null;
			display_tag_icon?: string | null;
	  };

const EMPTY_USERS: ReadonlyArray<User> = Object.freeze([]);
const NO_CHANGES: ReadonlyMap<string, User | null> = new Map();

function normalizeTotalCount(totalCount: number | undefined): number | undefined {
	if (totalCount === undefined || !Number.isFinite(totalCount)) return undefined;
	return Math.max(0, Math.floor(totalCount));
}

function inferHasMore({
	userCount,
	pageUserCount,
	requestedLimit,
	responseHasMore,
	totalCount,
}: {
	userCount: number;
	pageUserCount: number;
	requestedLimit?: number;
	responseHasMore?: boolean;
	totalCount?: number;
}): boolean {
	if (responseHasMore !== undefined) return responseHasMore;
	if (pageUserCount === 0) return false;
	const normalizedTotalCount = normalizeTotalCount(totalCount);
	if (normalizedTotalCount !== undefined) return userCount < normalizedTotalCount;
	return requestedLimit !== undefined ? pageUserCount >= requestedLimit : false;
}

function freezeUserSnapshot(users: Iterable<User>): ReadonlyArray<User> {
	const snapshot = Array.from(users);
	return snapshot.length > 0 ? Object.freeze(snapshot) : EMPTY_USERS;
}

function getReactorKey(
	userPartial:
		| {id: string; persona_id?: string | null; personaId?: string | null; subprofile?: {id?: string} | null}
		| User,
): string {
	const personaId =
		('personaId' in userPartial && userPartial.personaId) ||
		(userPartial as any).persona_id ||
		(userPartial as any).subprofile?.id;
	return personaId && personaId !== '0' ? `${userPartial.id}:${personaId}` : userPartial.id;
}

function findReactorKeyToRemove(
	users: ReadonlyMap<string, User>,
	userId: string,
	personaId?: string | null,
): string {
	const rKey = personaId && personaId !== '0' ? `${userId}:${personaId}` : userId;
	if (users.has(rKey) || !personaId || personaId === '0') return rKey;
	for (const [key, user] of users) {
		if (user.id === userId && (user.personaId === personaId || (user as any).subprofile?.id === personaId)) {
			return key;
		}
	}
	return rKey;
}

function hasReactor(users: ReadonlyMap<string, User>, userId: string, personaId?: string | null): boolean {
	const rKey = personaId && personaId !== '0' ? `${userId}:${personaId}` : userId;
	if (users.has(rKey)) return true;
	for (const [key, user] of users) {
		if (
			user.id === userId &&
			(!personaId || personaId === '0' || user.personaId === personaId || (user as any).subprofile?.id === personaId)
		) {
			return true;
		}
		if (key === rKey || (!personaId && key.startsWith(`${userId}:`))) return true;
	}
	return false;
}

function toUserMap(users: ReadonlyArray<UserPartial>): Map<string, User> {
	const userMap = new Map<string, User>();
	for (const userPartial of users) userMap.set(getReactorKey(userPartial), new User(userPartial as any));
	return userMap;
}

function getLastUserId(snapshot: ReadonlyArray<User>): string | null {
	return snapshot.length > 0 ? snapshot[snapshot.length - 1].id : null;
}

function replaceUsers(
	fetchedUsers: ReadonlyArray<UserPartial>,
): Pick<ReactionUsersContext, 'users' | 'userSnapshot' | 'lastUserId'> {
	const users = toUserMap(fetchedUsers);
	const userSnapshot = freezeUserSnapshot(users.values());
	return {users, userSnapshot, lastUserId: getLastUserId(userSnapshot)};
}

function appendUsers(
	context: ReactionUsersContext,
	fetchedUsers: ReadonlyArray<UserPartial>,
): Pick<ReactionUsersContext, 'users' | 'userSnapshot' | 'lastUserId'> {
	if (fetchedUsers.length === 0) {
		return {users: context.users, userSnapshot: context.userSnapshot, lastUserId: context.lastUserId};
	}
	const users = new Map(context.users);
	const orderedUsers = [...context.userSnapshot];
	for (const userPartial of fetchedUsers) {
		const user = new User(userPartial as any);
		const key = getReactorKey(userPartial);
		if (!users.has(key)) orderedUsers.push(user);
		users.set(key, user);
	}
	return {
		users,
		userSnapshot: freezeUserSnapshot(orderedUsers),
		lastUserId: fetchedUsers[fetchedUsers.length - 1].id,
	};
}

function settleFetch(
	context: ReactionUsersContext,
	requestId: number | undefined,
): Pick<ReactionUsersContext, 'newestSettledRequest' | 'activeRequestId'> {
	if (requestId == null) {
		return {
			newestSettledRequest: context.newestSettledRequest,
			activeRequestId: context.activeRequestId,
		};
	}
	const activeRequestId = context.activeRequestId;
	return {
		newestSettledRequest: Math.max(context.newestSettledRequest, requestId),
		activeRequestId: activeRequestId === requestId ? null : activeRequestId,
	};
}

function replayChangesDuringFetch(
	changes: ReadonlyMap<string, User | null>,
	fetched: Pick<ReactionUsersContext, 'users' | 'userSnapshot' | 'lastUserId'>,
): Pick<ReactionUsersContext, 'users' | 'userSnapshot' | 'lastUserId'> {
	if (changes.size === 0) return fetched;
	const users = new Map(fetched.users);
	for (const [userId, user] of changes) {
		if (user === null) users.delete(userId);
		else if (!users.has(userId)) users.set(userId, user);
	}
	return {users, userSnapshot: freezeUserSnapshot(users.values()), lastUserId: fetched.lastUserId};
}

function applyFetchSuccess(
	context: ReactionUsersContext,
	event: Extract<ReactionUsersMachineEvent, {type: 'fetch.success'}>,
) {
	const fetched = event.mode === 'append' ? appendUsers(context, event.users) : replaceUsers(event.users);
	const merged = replayChangesDuringFetch(context.changesDuringFetch, fetched);
	const lastUserId = event.nextAfter !== undefined ? event.nextAfter : merged.lastUserId;
	return {
		...context,
		...merged,
		lastUserId,
		changesDuringFetch: NO_CHANGES,
		hasMore: inferHasMore({
			userCount: merged.users.size,
			pageUserCount: event.users.length,
			requestedLimit: event.requestedLimit,
			responseHasMore: event.responseHasMore,
			totalCount: event.totalCount,
		}),
		...settleFetch(context, event.requestId),
		version: context.version + 1,
	};
}

function recordChangeDuringFetch(
	context: ReactionUsersContext,
	userId: string,
	user: User | null,
): ReadonlyMap<string, User | null> {
	if (context.activeRequestId == null) return context.changesDuringFetch;
	const changes = new Map(context.changesDuringFetch);
	changes.set(userId, user);
	return changes;
}

function addUser(context: ReactionUsersContext, user: User): ReactionUsersContext {
	const users = new Map(context.users);
	const key = getReactorKey(user);
	if (!users.has(key)) users.set(key, user);
	return {
		...context,
		users,
		userSnapshot: freezeUserSnapshot(users.values()),
		changesDuringFetch: recordChangeDuringFetch(context, key, user),
		version: context.version + 1,
	};
}

function removeUser(context: ReactionUsersContext, userId: string, personaId?: string | null): ReactionUsersContext {
	const users = new Map(context.users);
	const key = findReactorKeyToRemove(users, userId, personaId);
	users.delete(key);
	return {
		...context,
		users,
		userSnapshot: freezeUserSnapshot(users.values()),
		changesDuringFetch: recordChangeDuringFetch(context, key, null),
		version: context.version + 1,
	};
}

function updatePersonaInUsers(
	context: ReactionUsersContext,
	persona: {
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
	},
): ReactionUsersContext {
	let hasChanges = false;
	const nextUsers = new Map(context.users);

	for (const [key, user] of context.users) {
		const matchesPersona = user.personaId === persona.id || (user as any).subprofile?.id === persona.id;

		if (matchesPersona) {
			const currentSubprofile = user.subprofile;
			const updatedAvatar =
				persona.avatar !== undefined
					? persona.avatar
					: persona.avatar_hash !== undefined
						? persona.avatar_hash
						: (currentSubprofile?.avatar ?? null);
			const updatedBanner =
				persona.banner !== undefined
					? persona.banner
					: persona.banner_hash !== undefined
						? persona.banner_hash
						: (currentSubprofile?.banner ?? null);
			const updatedAvatarColor =
				persona.avatar_color !== undefined
					? persona.avatar_color
					: persona.color !== undefined
						? persona.color
						: (currentSubprofile?.avatar_color ?? null);

			const updatedSubprofile: MessageSubprofileResponse = {
				id: persona.id,
				name: persona.name,
				avatar: updatedAvatar,
				avatar_color: updatedAvatarColor,
				banner: updatedBanner,
				display_tag_text:
					persona.display_tag_text !== undefined
						? persona.display_tag_text
						: (currentSubprofile?.display_tag_text ?? null),
				display_tag_icon:
					persona.display_tag_icon !== undefined
						? persona.display_tag_icon
						: (currentSubprofile?.display_tag_icon ?? null),
				pronouns: persona.pronouns !== undefined ? persona.pronouns : (currentSubprofile?.pronouns ?? null),
				color: persona.color !== undefined ? persona.color : (currentSubprofile?.color ?? null),
				bio: persona.bio !== undefined ? persona.bio : (currentSubprofile?.bio ?? null),
				visibility: persona.visibility !== undefined ? persona.visibility : (currentSubprofile?.visibility ?? null),
			};

			const nextUser = user.withUpdates({
				persona_id: persona.id,
				subprofile: updatedSubprofile,
			} as any);

			nextUsers.set(key, nextUser);
			hasChanges = true;
		}
	}

	if (!hasChanges) {
		return context;
	}

	const orderedUsers = context.userSnapshot.map((user) => {
		if (user.personaId === persona.id || (user as any).subprofile?.id === persona.id) {
			const key = getReactorKey(user);
			return nextUsers.get(key) ?? user;
		}
		return user;
	});

	const userSnapshot = freezeUserSnapshot(orderedUsers);
	return {
		...context,
		users: nextUsers,
		userSnapshot,
		lastUserId: getLastUserId(userSnapshot),
		version: context.version + 1,
	};
}

function updateDisplayTagInUsers(
	context: ReactionUsersContext,
	userId: string,
	displayTagText?: string | null,
	displayTagIcon?: string | null,
): ReactionUsersContext {
	let hasChanges = false;
	const nextUsers = new Map(context.users);

	for (const [key, user] of context.users) {
		if (user.id === userId && user.subprofile) {
			const updatedSubprofile: MessageSubprofileResponse = {
				...user.subprofile,
				display_tag_text: displayTagText !== undefined ? displayTagText : user.subprofile.display_tag_text,
				display_tag_icon: displayTagIcon !== undefined ? displayTagIcon : user.subprofile.display_tag_icon,
			};
			const nextUser = user.withUpdates({
				subprofile: updatedSubprofile,
			} as any);
			nextUsers.set(key, nextUser);
			hasChanges = true;
		}
	}

	if (!hasChanges) {
		return context;
	}

	const orderedUsers = context.userSnapshot.map((user) => {
		if (user.id === userId && user.subprofile) {
			const key = getReactorKey(user);
			return nextUsers.get(key) ?? user;
		}
		return user;
	});

	const userSnapshot = freezeUserSnapshot(orderedUsers);
	return {
		...context,
		users: nextUsers,
		userSnapshot,
		lastUserId: getLastUserId(userSnapshot),
		version: context.version + 1,
	};
}

const reactionUsersStateMachine = setup({
	types: {} as {
		context: ReactionUsersContext;
		events: ReactionUsersMachineEvent;
		input: ReactionUsersInput;
	},
	actions: {
		startFetch: assign(({context}) => {
			const requestId = context.requestSerial + 1;
			return {
				requestSerial: requestId,
				activeRequestId: requestId,
				changesDuringFetch: NO_CHANGES,
				version: context.version + 1,
			};
		}),
		applyFetchSuccess: assign(({context, event}) =>
			event.type === 'fetch.success' ? applyFetchSuccess(context, event) : context,
		),
		applyFetchError: assign(({context, event}) =>
			event.type === 'fetch.error'
				? {
						...settleFetch(context, event.requestId),
						version: context.version + 1,
					}
				: context,
		),
		addUser: assign(({context, event}) => (event.type === 'user.add' ? addUser(context, event.user) : context)),
		removeUser: assign(({context, event}) =>
			event.type === 'user.remove' ? removeUser(context, event.userId, event.personaId) : context,
		),
		updatePersona: assign(({context, event}) =>
			event.type === 'persona.update' ? updatePersonaInUsers(context, event.persona) : context,
		),
		updateDisplayTag: assign(({context, event}) =>
			event.type === 'displayTag.update'
				? updateDisplayTagInUsers(context, event.userId, event.display_tag_text, event.display_tag_icon)
				: context,
		),
	},
	guards: {
		isFetchResultCurrent: ({context, event}) => {
			if (event.type !== 'fetch.success' && event.type !== 'fetch.error') return false;
			if (event.requestId == null) return true;
			if (event.requestId < context.newestSettledRequest) return false;
			return context.activeRequestId == null || event.requestId === context.activeRequestId;
		},
		shouldApplyUserAdd: ({context, event}) =>
			event.type === 'user.add' &&
			(context.activeRequestId != null || !context.users.has(getReactorKey(event.user))),
		shouldApplyUserRemove: ({context, event}) =>
			event.type === 'user.remove' &&
			(context.activeRequestId != null || hasReactor(context.users, event.userId, event.personaId)),
	},
}).createMachine({
	id: 'messageReactionUsers',
	context: ({input}) => {
		const requestSerial = input.requestSerial ?? 0;
		return {
			users: new Map(),
			userSnapshot: EMPTY_USERS,
			hasMore: true,
			lastUserId: null,
			changesDuringFetch: NO_CHANGES,
			requestSerial,
			newestSettledRequest: requestSerial,
			activeRequestId: null,
			version: 0,
		};
	},
	initial: 'idle',
	states: {
		idle: {
			on: {
				'persona.update': {actions: 'updatePersona'},
				'displayTag.update': {actions: 'updateDisplayTag'},
				'fetch.pending': {target: 'pending', actions: 'startFetch'},
				'fetch.success': {guard: 'isFetchResultCurrent', target: 'success', actions: 'applyFetchSuccess'},
				'fetch.error': {guard: 'isFetchResultCurrent', target: 'error', actions: 'applyFetchError'},
				'user.add': {guard: 'shouldApplyUserAdd', actions: 'addUser'},
				'user.remove': {guard: 'shouldApplyUserRemove', actions: 'removeUser'},
			},
		},
		pending: {
			on: {
				'persona.update': {actions: 'updatePersona'},
				'displayTag.update': {actions: 'updateDisplayTag'},
				'fetch.pending': {target: 'pending', actions: 'startFetch'},
				'fetch.success': {guard: 'isFetchResultCurrent', target: 'success', actions: 'applyFetchSuccess'},
				'fetch.error': {guard: 'isFetchResultCurrent', target: 'error', actions: 'applyFetchError'},
				'user.add': {guard: 'shouldApplyUserAdd', actions: 'addUser'},
				'user.remove': {guard: 'shouldApplyUserRemove', actions: 'removeUser'},
			},
		},
		success: {
			on: {
				'persona.update': {actions: 'updatePersona'},
				'displayTag.update': {actions: 'updateDisplayTag'},
				'fetch.pending': {target: 'pending', actions: 'startFetch'},
				'fetch.success': {guard: 'isFetchResultCurrent', target: 'success', actions: 'applyFetchSuccess'},
				'fetch.error': {guard: 'isFetchResultCurrent', target: 'error', actions: 'applyFetchError'},
				'user.add': {guard: 'shouldApplyUserAdd', actions: 'addUser'},
				'user.remove': {guard: 'shouldApplyUserRemove', actions: 'removeUser'},
			},
		},
		error: {
			on: {
				'persona.update': {actions: 'updatePersona'},
				'displayTag.update': {actions: 'updateDisplayTag'},
				'fetch.pending': {target: 'pending', actions: 'startFetch'},
				'fetch.success': {guard: 'isFetchResultCurrent', target: 'success', actions: 'applyFetchSuccess'},
				'fetch.error': {guard: 'isFetchResultCurrent', target: 'error', actions: 'applyFetchError'},
				'user.add': {guard: 'shouldApplyUserAdd', actions: 'addUser'},
				'user.remove': {guard: 'shouldApplyUserRemove', actions: 'removeUser'},
			},
		},
	},
});

export type ReactionUsersMachineSnapshot = SnapshotFrom<typeof reactionUsersStateMachine>;

export function createReactionUsersSnapshot(requestSerial = 0): ReactionUsersMachineSnapshot {
	return initialTransition(reactionUsersStateMachine, {requestSerial})[0];
}

export function transitionReactionUsersSnapshot(
	snapshot: ReactionUsersMachineSnapshot,
	event: ReactionUsersMachineEvent,
): ReactionUsersMachineSnapshot {
	return transition(reactionUsersStateMachine, snapshot, event)[0] as ReactionUsersMachineSnapshot;
}

export function getReactionUsersFetchStatus(snapshot: ReactionUsersMachineSnapshot): FetchStatus {
	return typeof snapshot.value === 'string' ? (snapshot.value as FetchStatus) : 'idle';
}
