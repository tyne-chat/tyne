// SPDX-License-Identifier: AGPL-3.0-or-later
// @vitest-environment happy-dom

// Fork: a DM thread has no community, so its links go under ME (tyne-chat/tyne#699). Upstream's threadRoute gives
// no route to a thread without one, and openThread and the "open in new tab" handlers stop when there is none.

import type {Channel} from '@app/features/channel/models/Channel';
import {openThread, threadRoute} from '@app/features/threads/commands/ThreadNavigation';
import {beforeEach, describe, expect, it, vi} from 'vitest';

const router = vi.hoisted(() => ({transitionTo: vi.fn(), replaceWith: vi.fn()}));

vi.mock('@app/features/navigation/utils/RouterUtils', () => router);
vi.mock('@app/features/navigation/commands/NavigationCommands', () => ({selectChannel: vi.fn()}));
vi.mock('@app/features/navigation/state/Navigation', () => ({default: {threadId: null, channelId: null}}));
vi.mock('@app/features/threads/state/ThreadPanel', () => ({default: {closeCreate: vi.fn()}}));
vi.mock('@app/features/ui/state/MobileLayout', () => ({default: {enabled: false}}));
vi.mock('@app/features/channel/state/Channels', () => ({default: {getChannel: () => undefined, channels: []}}));

function channel(fields: Partial<Channel>): Channel {
	return {id: '20', type: 11, guildId: undefined, parentId: '10', ...fields} as Channel;
}

describe('the link to a thread', () => {
	beforeEach(() => {
		vi.clearAllMocks();
	});

	it('of a DM goes under ME, and opening the thread follows it', () => {
		const thread = channel({});
		const route = threadRoute(thread, '30');
		expect(route).toContain('/@me/10/');
		expect(route).toContain('20');
		openThread(thread, '30');
		expect(router.transitionTo).toHaveBeenCalledWith(route);
	});

	it('of a community goes under the community', () => {
		expect(threadRoute(channel({guildId: '1'}))).toContain('/1/10/');
	});

	it('needs a parent, and is not given for a DM itself', () => {
		expect(threadRoute(channel({parentId: null}))).toBeNull();
		expect(threadRoute(channel({type: 1, parentId: null}))).toBeNull();
	});
});
