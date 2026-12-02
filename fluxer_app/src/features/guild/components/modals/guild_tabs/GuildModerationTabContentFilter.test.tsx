// SPDX-License-Identifier: AGPL-3.0-or-later
// @vitest-environment happy-dom

// Content filtering in a community's moderation settings (tyne-chat/tyne#1049): a community listed in
// Explore chooses its own filter, where upstream shows "Filter everyone", locked, whatever the
// community stored; and the section is hidden on an instance whose uploads no classifier checks.

import Guilds from '@app/features/guild/state/Guilds';
import {
	GuildExplicitContentFilterTypes,
	GuildFeatures,
	GuildSplashCardAlignment,
} from '@fluxer/constants/src/GuildConstants';
import {MessageNotifications} from '@fluxer/constants/src/NotificationConstants';
import type {Guild as WireGuild} from '@fluxer/schema/src/domains/guild/GuildResponseSchemas';
import {act} from 'react';
import {createRoot, type Root} from 'react-dom/client';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

(globalThis as {IS_REACT_ACT_ENVIRONMENT?: boolean}).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('@lingui/core/macro', () => {
	const descriptor = (value: unknown): unknown => (typeof value === 'string' ? {message: value} : value);
	return {msg: descriptor, t: descriptor, plural: () => '', select: () => '', selectOrdinal: () => ''};
});

vi.mock('@lingui/react/macro', () => ({
	Trans: ({children}: {children?: unknown}) => children ?? null,
	useLingui: () => ({
		i18n: {
			_: (descriptor: {message?: string}) => descriptor.message ?? '',
			locale: 'en',
		},
	}),
}));

const runtimeConfig = vi.hoisted(() => ({
	getSnapshotOrNull: () => null,
	isSelfHosted: () => true,
	usesUsernameSignIn: false,
	localInstanceDomain: 'test.local',
	limits: {},
	nsfwClassifierEnabled: true,
}));

vi.mock('@app/features/app/state/RuntimeConfig', () => ({default: runtimeConfig}));

vi.mock('@app/features/permissions/state/Permission', () => ({
	default: {can: () => true},
}));

vi.mock('@app/features/ui/radio_group/RadioGroup', () => ({
	RadioGroup: ({
		value,
		disabled,
		'aria-label': ariaLabel,
	}: {
		value: number;
		disabled?: boolean;
		'aria-label'?: string;
	}) => (
		<div
			data-testid="radio-group"
			data-label={ariaLabel}
			data-value={String(value)}
			data-disabled={disabled ? 'true' : 'false'}
			data-flx="guild.guild-moderation-tab.content-filter-test.radio-group"
		/>
	),
}));

const {default: GuildModerationTab} = await import(
	'@app/features/guild/components/modals/guild_tabs/GuildModerationTab'
);

const EXPLORE_NOTE = 'Communities listed in Explore must check images and videos from all members';

function buildWireGuild(explicitContentFilter: number): WireGuild {
	return {
		id: 'g-1',
		name: 'Test Guild',
		icon: null,
		banner: null,
		banner_width: null,
		banner_height: null,
		splash: null,
		splash_width: null,
		splash_height: null,
		splash_card_alignment: GuildSplashCardAlignment.CENTER,
		embed_splash: null,
		embed_splash_width: null,
		embed_splash_height: null,
		features: [GuildFeatures.DISCOVERABLE],
		vanity_url_code: null,
		owner_id: 'owner-1',
		system_channel_id: null,
		system_channel_flags: 0,
		rules_channel_id: null,
		afk_channel_id: null,
		afk_timeout: 300,
		verification_level: 2,
		mfa_level: 0,
		nsfw_level: 0,
		nsfw: false,
		explicit_content_filter: explicitContentFilter,
		default_message_notifications: MessageNotifications.ALL_MESSAGES,
		disabled_operations: 0,
		message_history_cutoff: null,
		member_count: 10,
		roles: [],
	};
}

describe('content filtering in community moderation settings', () => {
	let container: HTMLDivElement;
	let root: Root;

	function renderListedGuild(explicitContentFilter: number): void {
		Guilds.handleGuildCreate({
			id: 'g-1',
			properties: buildWireGuild(explicitContentFilter),
			roles: [],
			channels: [],
			members: [],
			member_count: 10,
			emojis: [],
			stickers: [],
			joined_at: '2026-01-01T00:00:00.000Z',
			unavailable: false,
		});
		act(() => {
			root.render(<GuildModerationTab guildId="g-1" data-flx="guild.guild-moderation-tab.content-filter-test.tab" />);
		});
	}

	function contentFilterGroup(): Element | null {
		return container.querySelector('[data-testid="radio-group"][data-label="Explicit content filter setting"]');
	}

	function contentFilterSection(): Element | null {
		return contentFilterGroup()?.closest('[data-flx="guild.guild-tabs.guild-moderation-tab.section--2"]') ?? null;
	}

	beforeEach(() => {
		runtimeConfig.nsfwClassifierEnabled = true;
		container = document.createElement('div');
		document.body.appendChild(container);
		root = createRoot(container);
	});

	afterEach(() => {
		act(() => root.unmount());
		Guilds.handleGuildDelete({guildId: 'g-1', unavailable: true});
		container.remove();
	});

	it('shows the stored setting and lets the admins change it', () => {
		renderListedGuild(GuildExplicitContentFilterTypes.DISABLED);
		const group = contentFilterGroup();
		expect(group?.getAttribute('data-value')).toBe(String(GuildExplicitContentFilterTypes.DISABLED));
		expect(group?.getAttribute('data-disabled')).toBe('false');
	});

	it('shows no note saying the setting is locked', () => {
		renderListedGuild(GuildExplicitContentFilterTypes.MEMBERS_WITHOUT_ROLES);
		expect(container.textContent).not.toContain(EXPLORE_NOTE);
		expect(contentFilterGroup()?.getAttribute('data-value')).toBe(
			String(GuildExplicitContentFilterTypes.MEMBERS_WITHOUT_ROLES),
		);
	});

	it('hides the section on an instance with no classifier', () => {
		runtimeConfig.nsfwClassifierEnabled = false;
		renderListedGuild(GuildExplicitContentFilterTypes.ALL_MEMBERS);
		expect(contentFilterSection()?.hasAttribute('hidden')).toBe(true);
	});

	it('shows the section on an instance with a classifier', () => {
		renderListedGuild(GuildExplicitContentFilterTypes.ALL_MEMBERS);
		expect(contentFilterSection()).not.toBeNull();
		expect(contentFilterSection()?.hasAttribute('hidden')).toBe(false);
	});
});
