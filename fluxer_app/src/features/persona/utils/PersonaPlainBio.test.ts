// SPDX-License-Identifier: AGPL-3.0-or-later
// @vitest-environment happy-dom

import {describe, expect, it, vi} from 'vitest';

vi.mock('@lingui/core/macro', () => ({
	msg: (descriptor: unknown) => descriptor,
}));
vi.mock('@app/features/expressions/utils/EmojiUtils', () => ({
	getEmojiURL: () => null,
}));
vi.mock('@app/features/user/state/Users', () => ({
	default: {getUser: () => null},
}));
vi.mock('@app/features/messaging/state/MessagingMessages', () => ({
	default: {getCachedMessages: () => null},
}));
vi.mock('@app/features/channel/state/Channels', () => ({
	default: {getChannel: () => null},
}));

const {plainBio} = await import('@app/features/persona/utils/PersonaPlainBio');

const i18n = {_: (descriptor: {message?: string}) => descriptor.message ?? '', locale: 'en-US'} as never;

describe('plainBio', () => {
	it('turns a bio into one line of plain text', () => {
		expect(plainBio('**Bold** and ||spoiler|| with a [link](https://example.com) and <:fox:123>\n\n_more_', i18n)).toBe(
			'Bold and █████ with a link and :fox: more',
		);
		expect(plainBio(null, i18n)).toBe('');
		expect(plainBio('', i18n)).toBe('');
	});

	it('hides a spoiler, inline or a block, as a notification does', () => {
		expect(plainBio('My secret: ||the twist ending|| ok', i18n)).toBe('My secret: █████ ok');
		expect(plainBio('before\n||\nhidden line\n||\nafter', i18n)).toBe('before █████ after');
		expect(plainBio('||**bold** in a spoiler||', i18n)).not.toContain('bold');
	});

	it('shows what the profile shows: lists as bullets, code and escapes as their text', () => {
		expect(plainBio('- one\n- two', i18n)).toBe('• one • two');
		expect(plainBio('`code` and a\\*b', i18n)).toBe('code and a*b');
	});

	it('keeps syntax a bio does not render, as the profile does', () => {
		expect(plainBio('# About me', i18n)).toBe('# About me');
		expect(plainBio('```\nblock\n```', i18n)).toBe('``` block ```');
	});
});
