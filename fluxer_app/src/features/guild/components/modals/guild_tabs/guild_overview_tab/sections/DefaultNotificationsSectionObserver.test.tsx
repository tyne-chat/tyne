// SPDX-License-Identifier: AGPL-3.0-or-later
// @vitest-environment happy-dom

import type {FormInputs} from '@app/features/guild/utils/guild_tabs/GuildOverviewTabUtils';
import {GuildSplashCardAlignment} from '@fluxer/constants/src/GuildConstants';
import {MessageNotifications} from '@fluxer/constants/src/NotificationConstants';
import {runInAction} from 'mobx';
import type React from 'react';
import {act} from 'react';
import {createRoot, type Root} from 'react-dom/client';
import {useForm} from 'react-hook-form';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

(globalThis as {IS_REACT_ACT_ENVIRONMENT?: boolean}).IS_REACT_ACT_ENVIRONMENT = true;

const state = await vi.hoisted(async () => {
	const {observable} = await import('mobx');
	return {
		guild: observable({
			isLargeGuild: false,
		}),
	};
});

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

vi.mock('@app/features/guild/state/Guilds', () => ({
	default: {
		getGuild: () => state.guild,
	},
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

const SectionHarness: React.FC = () => {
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
		runInAction(() => {
			state.guild.isLargeGuild = false;
		});
		container = document.createElement('div');
		document.body.appendChild(container);
		root = createRoot(container);
	});

	afterEach(() => {
		act(() => root.unmount());
		container.remove();
	});

	it('updates warning banner and locked combobox when guild crosses the large-guild threshold', () => {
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

		expect(readState()).toEqual({
			warningShown: false,
			value: String(MessageNotifications.ALL_MESSAGES),
			disabled: 'false',
		});

		act(() => {
			runInAction(() => {
				state.guild.isLargeGuild = true;
			});
		});

		expect(readState()).toEqual({
			warningShown: true,
			value: String(MessageNotifications.ONLY_MENTIONS),
			disabled: 'true',
		});

		act(() => {
			runInAction(() => {
				state.guild.isLargeGuild = false;
			});
		});

		expect(readState()).toEqual({
			warningShown: false,
			value: String(MessageNotifications.ALL_MESSAGES),
			disabled: 'false',
		});
	});
});
