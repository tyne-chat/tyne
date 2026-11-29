// SPDX-License-Identifier: AGPL-3.0-or-later
// @vitest-environment happy-dom

import Guilds from '@app/features/guild/state/Guilds';
import type {FormInputs} from '@app/features/guild/utils/guild_tabs/GuildOverviewTabUtils';
import {GuildFeatures, GuildSplashCardAlignment} from '@fluxer/constants/src/GuildConstants';
import {MessageNotifications} from '@fluxer/constants/src/NotificationConstants';
import type {Guild as WireGuild} from '@fluxer/schema/src/domains/guild/GuildResponseSchemas';
import type React from 'react';
import {act} from 'react';
import {createRoot, type Root} from 'react-dom/client';
import {useForm} from 'react-hook-form';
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

vi.mock('@app/features/theme/fonts/ScriptFontLoader', () => ({
	noteText: () => {},
}));

vi.mock('@app/features/app/state/RuntimeConfig', () => ({
	default: {
		localInstanceDomain: 'test.local',
		limits: {},
	},
}));

vi.mock('@app/features/navigation/utils/RouterUtils', () => ({
	getHistory: () => null,
	transitionTo: () => {},
}));

vi.mock(
	'@app/features/guild/components/modals/guild_tabs/guild_overview_tab/components/GuildOverviewTabSettingsSection',
	() => ({
		SettingsSection: ({children}: {children: React.ReactNode}) => (
			<section data-flx="guild.default-notifications-section.observer-test.section">{children}</section>
		),
	}),
);

vi.mock('@app/features/ui/warning_alert/WarningAlert', () => ({
	WarningAlert: ({children, 'data-flx': dataFlx}: {children: React.ReactNode; 'data-flx'?: string}) => (
		<div
			data-testid="large-guild-warning"
			data-flx={dataFlx ?? 'guild.default-notifications-section.observer-test.warning'}
		>
			{children}
		</div>
	),
}));

vi.mock('@app/features/user/components/modals/tabs/components/CompactComboboxRow', () => ({
	CompactComboboxRow: ({
		value,
		disabled,
		dataFlx,
	}: {
		value: string | number | null;
		disabled?: boolean;
		dataFlx: string;
	}) => (
		<div
			data-testid="default-notifications-row"
			data-value={String(value)}
			data-disabled={disabled ? 'true' : 'false'}
			data-flx={dataFlx}
		/>
	),
}));

const {DefaultNotificationsSection} = await import(
	'@app/features/guild/components/modals/guild_tabs/guild_overview_tab/sections/DefaultNotificationsSection'
);

function buildWireGuild(overrides: Partial<WireGuild> = {}): WireGuild {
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
		features: [],
		vanity_url_code: null,
		owner_id: 'owner-1',
		system_channel_id: null,
		system_channel_flags: 0,
		rules_channel_id: null,
		afk_channel_id: null,
		afk_timeout: 300,
		verification_level: 0,
		mfa_level: 0,
		nsfw_level: 0,
		nsfw: false,
		explicit_content_filter: 0,
		default_message_notifications: MessageNotifications.ALL_MESSAGES,
		disabled_operations: 0,
		message_history_cutoff: null,
		member_count: 250,
		roles: [],
		...overrides,
	};
}

let harnessRenderCount = 0;

const SectionHarness: React.FC = () => {
	harnessRenderCount++;
	const form = useForm<FormInputs>({
		defaultValues: {
			splash_card_alignment: GuildSplashCardAlignment.CENTER,
			name: 'Test Guild',
			afk_channel_id: null,
			afk_timeout: 300,
			system_channel_id: null,
			suppress_join_notifications: false,
			default_message_notifications: MessageNotifications.ALL_MESSAGES,
			message_history_cutoff: null,
			text_channel_flexible_names: false,
			detached_banner: false,
			hide_owner_crown: false,
		},
	});
	return (
		<DefaultNotificationsSection
			form={form}
			canManageGuild={true}
			guildId="g-1"
			data-flx="guild.default-notifications-section.observer-test.harness"
		/>
	);
};

describe('DefaultNotificationsSection MobX reactivity', () => {
	let container: HTMLDivElement;
	let root: Root;

	beforeEach(() => {
		harnessRenderCount = 0;
		Guilds.handleGuildCreate({
			id: 'g-1',
			properties: buildWireGuild({member_count: 250, features: []}),
			roles: [],
			channels: [],
			members: [],
			member_count: 250,
			emojis: [],
			stickers: [],
			joined_at: '2026-01-01T00:00:00.000Z',
			unavailable: false,
		});
		container = document.createElement('div');
		document.body.appendChild(container);
		root = createRoot(container);
	});

	afterEach(() => {
		act(() => root.unmount());
		Guilds.handleGuildDelete({guildId: 'g-1', unavailable: true});
		container.remove();
	});

	it('updates warning banner and locked combobox via real Guilds.handleGuildUpdate without parent re-renders', () => {
		act(() => {
			root.render(<SectionHarness data-flx="guild.default-notifications-section.observer-test.root" />);
		});

		const readState = () => {
			const row = container.querySelector('[data-testid="default-notifications-row"]');
			return {
				warningShown: container.querySelector('[data-testid="large-guild-warning"]') !== null,
				value: row?.getAttribute('data-value'),
				disabled: row?.getAttribute('data-disabled'),
			};
		};

		const initialHarnessRenders = harnessRenderCount;
		expect(readState()).toEqual({
			warningShown: false,
			value: String(MessageNotifications.ALL_MESSAGES),
			disabled: 'false',
		});

		act(() => {
			Guilds.handleGuildUpdate(buildWireGuild({member_count: 251, features: []}));
		});

		expect(harnessRenderCount).toBe(initialHarnessRenders);
		expect(readState()).toEqual({
			warningShown: true,
			value: String(MessageNotifications.ONLY_MENTIONS),
			disabled: 'true',
		});

		act(() => {
			Guilds.handleGuildUpdate(buildWireGuild({member_count: 250, features: [GuildFeatures.LARGE_GUILD_OVERRIDE]}));
		});

		expect(harnessRenderCount).toBe(initialHarnessRenders);
		expect(readState()).toEqual({
			warningShown: true,
			value: String(MessageNotifications.ONLY_MENTIONS),
			disabled: 'true',
		});

		act(() => {
			Guilds.handleGuildUpdate(buildWireGuild({member_count: 250, features: []}));
		});

		expect(harnessRenderCount).toBe(initialHarnessRenders);
		expect(readState()).toEqual({
			warningShown: false,
			value: String(MessageNotifications.ALL_MESSAGES),
			disabled: 'false',
		});
	});
});
