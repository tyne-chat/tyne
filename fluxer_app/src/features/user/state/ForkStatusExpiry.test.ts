// SPDX-License-Identifier: AGPL-3.0-or-later
// @vitest-environment happy-dom

// Fork: a timed status is ended only while the server still holds it, and a reset that fails is not
// sent again at once (tyne-chat/tyne#1331).

import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

await vi.hoisted(async () => {
	const {installVoiceMenuTestBootstrap} = await import(
		'@app/features/ui/action_menu/items/__fixtures__/VoiceMenuTestBootstrap'
	);
	installVoiceMenuTestBootstrap();
});

vi.mock('@lingui/core/macro', () => {
	const descriptor = (value: unknown): unknown => (typeof value === 'string' ? {message: value} : value);
	return {msg: descriptor, t: descriptor, plural: () => '', select: () => '', selectOrdinal: () => ''};
});

type UserSettingsStore = typeof import('@app/features/user/state/UserSettings').default;
type StatusExpiryStore = typeof import('@app/features/user/state/StatusExpiry').default;

const HOUR = 3_600_000;
const NOW = Date.parse('2026-12-06T06:00:00.000Z');

function settings(status: string, resetsAt: number | null): Record<string, unknown> {
	// A whole settings object, as READY, USER_SETTINGS_UPDATE and the API carry.
	return {
		status,
		status_resets_at: resetsAt === null ? null : new Date(resetsAt).toISOString(),
		status_resets_to: resetsAt === null ? null : 'online',
		theme: 'dark',
		locale: 'en-US',
		synced_preferences: '',
		render_embeds: true,
		restricted_guilds: [],
		bot_restricted_guilds: [],
		inline_attachment_media: true,
		inline_embed_media: true,
		gif_auto_play: true,
		render_reactions: true,
		animate_emoji: true,
		animate_stickers: 0,
		render_spoilers: 0,
		guild_folders: [],
		afk_timeout: 600,
		time_format: 0,
		developer_mode: false,
		trusted_domains: [],
		staff_dm_access_user_ids: [],
	};
}

describe('ending a timed status', () => {
	let UserSettings: UserSettingsStore;
	let StatusExpiry: StatusExpiryStore;
	let server: Record<string, unknown>;
	let reachable: boolean;
	let resetFails: boolean;
	let serverClockBehindMs: number;
	let gets: number;
	let resets: number;

	beforeEach(async () => {
		vi.useFakeTimers({now: NOW});
		vi.resetModules();
		reachable = true;
		resetFails = false;
		serverClockBehindMs = 0;
		gets = 0;
		resets = 0;
		const {http} = await import('@app/features/platform/transport/RestTransport');
		vi.spyOn(http, 'get').mockImplementation(async () => {
			gets += 1;
			if (!reachable) throw new Error('offline');
			const date = new Date(Date.now() - serverClockBehindMs).toUTCString();
			return {ok: true, status: 200, statusText: '', headers: {date}, body: {...server}} as never;
		});
		vi.spyOn(http, 'patch').mockImplementation(async (_path, options) => {
			const {body} = options as {body: Record<string, unknown>};
			// The store saves its synced preferences through the same endpoint.
			if ('status' in body) {
				resets += 1;
				if (!reachable || resetFails) throw new Error('refused');
				Object.assign(server, body);
			}
			return {ok: true, status: 200, statusText: '', headers: {}, body: {}} as never;
		});
		UserSettings = (await import('@app/features/user/state/UserSettings')).default;
		StatusExpiry = (await import('@app/features/user/state/StatusExpiry')).default;
		await vi.advanceTimersByTimeAsync(0);
	});

	afterEach(() => {
		StatusExpiry.clearStatusExpiry();
		vi.useRealTimers();
		vi.restoreAllMocks();
	});

	// What the gateway brings: the server's settings.
	const receive = (): void => UserSettings.updateUserSettings({...server});

	it('ends the status the server still holds, with one question and one reset', async () => {
		server = settings('invisible', NOW + HOUR);
		receive();
		await vi.advanceTimersByTimeAsync(HOUR + 60_000);
		expect(server).toMatchObject({status: 'online', status_resets_at: null});
		expect(UserSettings.status).toBe('online');
		expect({gets, resets}).toEqual({gets: 1, resets: 1});
	});

	it('keeps the status another device has set since', async () => {
		server = settings('invisible', NOW + HOUR);
		receive();
		// This device sleeps: it hears nothing of the new status.
		server = settings('invisible', NOW + 9 * HOUR);
		await vi.advanceTimersByTimeAsync(2 * HOUR);
		expect(server).toMatchObject({status: 'invisible', status_resets_at: new Date(NOW + 9 * HOUR).toISOString()});
		expect({gets, resets}).toEqual({gets: 1, resets: 0});
		// The gateway is back. The new status ends when its own time comes.
		receive();
		await vi.advanceTimersByTimeAsync(6 * HOUR);
		expect(server.status).toBe('invisible');
		await vi.advanceTimersByTimeAsync(2 * HOUR);
		expect(server.status).toBe('online');
	});

	it('asks again later while the server cannot be reached', async () => {
		server = settings('invisible', NOW + 1000);
		receive();
		reachable = false;
		await vi.advanceTimersByTimeAsync(HOUR);
		expect(resets).toBe(0);
		expect(gets).toBeGreaterThan(5);
		expect(gets).toBeLessThan(25);
		reachable = true;
		await vi.advanceTimersByTimeAsync(5 * 60_000);
		expect(server.status).toBe('online');
		expect(resets).toBe(1);
	});

	it('does not send a reset that fails again at once', async () => {
		server = settings('invisible', NOW + 1000);
		receive();
		resetFails = true;
		await vi.advanceTimersByTimeAsync(60_000);
		expect(resets).toBeGreaterThan(1);
		expect(resets).toBeLessThan(8);
		resetFails = false;
		await vi.advanceTimersByTimeAsync(5 * 60_000);
		expect(server.status).toBe('online');
	});

	it('leaves a status alone that is chosen while the server is asked', async () => {
		server = settings('invisible', NOW + 1000);
		receive();
		reachable = false;
		await vi.advanceTimersByTimeAsync(10_000);
		server = settings('dnd', null);
		reachable = true;
		receive();
		await vi.advanceTimersByTimeAsync(HOUR);
		expect(server.status).toBe('dnd');
		expect(resets).toBe(0);
	});

	it('does not end a status early on a device whose clock is ahead', async () => {
		serverClockBehindMs = 8 * HOUR;
		server = settings('invisible', NOW - HOUR);
		receive();
		await vi.advanceTimersByTimeAsync(6 * HOUR);
		expect(server.status).toBe('invisible');
		await vi.advanceTimersByTimeAsync(2 * HOUR);
		expect(server.status).toBe('online');
	});
});
