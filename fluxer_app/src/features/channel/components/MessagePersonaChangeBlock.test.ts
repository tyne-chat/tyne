// SPDX-License-Identifier: AGPL-3.0-or-later
// @vitest-environment happy-dom

// Fork: which threads refuse "Change persona" (tyne-chat/tyne#1264), from the thread itself, as the server decides it.

import {APIErrorCodes} from '@fluxer/constants/src/ApiErrorCodes';
import {ChannelTypes} from '@fluxer/constants/src/ChannelConstants';
import {describe, expect, it, vi} from 'vitest';

vi.mock('@lingui/core/macro', () => {
	const descriptor = (value: unknown): unknown => (typeof value === 'string' ? {message: value} : value);
	return {msg: descriptor, t: descriptor, plural: () => '', select: () => '', selectOrdinal: () => ''};
});
vi.mock('@lingui/react/macro', () => ({
	Trans: ({children}: {children?: unknown}) => children ?? null,
	useLingui: () => ({i18n: {_: (descriptor: {message?: string}) => descriptor.message ?? '', locale: 'en'}}),
}));
vi.mock('@app/features/channel/state/Channels', () => {
	const parent = {id: 'parent', type: 0, guildId: 'g', isThread: () => false};
	return {default: {getChannel: (id: string) => (id === 'parent' ? parent : undefined), channels: []}};
});

const {getPersonaChangeBlock} = await import('./MessageActionUtils');

function thread(metadata: {archived: boolean; locked: boolean}): Parameters<typeof getPersonaChangeBlock>[0] {
	return {
		id: 'thread',
		type: ChannelTypes.PUBLIC_THREAD,
		guildId: 'g',
		parentId: 'parent',
		threadMetadata: metadata,
		isThread: () => true,
	} as never;
}

describe('getPersonaChangeBlock', () => {
	it('names why a closed or locked thread refuses it', () => {
		expect(getPersonaChangeBlock(thread({archived: true, locked: false}))).toBe(APIErrorCodes.THREAD_ARCHIVED);
		expect(getPersonaChangeBlock(thread({archived: false, locked: true}))).toBe(APIErrorCodes.THREAD_LOCKED);
		expect(getPersonaChangeBlock(thread({archived: true, locked: true}))).toBe(APIErrorCodes.THREAD_LOCKED);
	});

	it('lets an open thread and a channel take it', () => {
		expect(getPersonaChangeBlock(thread({archived: false, locked: false}))).toBeNull();
		expect(
			getPersonaChangeBlock({id: 'parent', type: ChannelTypes.GUILD_TEXT, isThread: () => false} as never),
		).toBeNull();
	});
});
