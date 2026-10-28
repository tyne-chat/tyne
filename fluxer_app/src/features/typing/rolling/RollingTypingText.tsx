// SPDX-License-Identifier: AGPL-3.0-or-later

import styles from '@app/features/channel/components/TypingUsers.module.css';
import type {Channel} from '@app/features/channel/models/Channel';
import GuildMembers from '@app/features/member/state/GuildMembers';
import {TYPING_ROLLING_MAX_NAMES} from '@app/features/typing/rolling/TypingSendThrottle';
import {getTypingTierText} from '@app/features/typing/utils/TypingTierText';
import type {User} from '@app/features/user/models/User';
import * as NicknameUtils from '@app/features/user/utils/NicknameUtils';
import type {I18n} from '@lingui/core';
import {msg} from '@lingui/core/macro';
import {Trans} from '@lingui/react/macro';
import type {ReactNode} from 'react';

// Fork imports.

import {personaColor} from '@app/features/persona/utils/PersonaColor';
import * as ColorUtils from '@app/features/theme/utils/ColorUtils';
import type {MessageSubprofileResponse} from '@fluxer/schema/src/domains/persona/PersonaSchemas';

const ONE_TYPIST_DESCRIPTOR = msg({
	message: '{a} is typing...',
	comment: 'Screen reader announcement in the composer when one person is typing. {a} is their display name.',
});
const TWO_TYPISTS_DESCRIPTOR = msg({
	message: '{a} and {b} are typing...',
	comment:
		'Screen reader announcement in the composer when two people are typing. {a} and {b} are their display names.',
});
const THREE_TYPISTS_DESCRIPTOR = msg({
	message: '{a}, {b} and {c} are typing...',
	comment:
		'Screen reader announcement in the composer when three people are typing. {a}, {b} and {c} are their display names.',
});
const PEOPLE_TYPING_COUNT_DESCRIPTOR = msg({
	message: '{count, plural, one {# person is typing...} other {# people are typing...}}',
	comment:
		'Short label in the composer typing row when the names of the people typing do not fit. count is how many people are typing. Keep it as short as possible.',
});

export interface TypistEntry {
	user: User;
	subprofile?: MessageSubprofileResponse | null;
}

export type Typist = User | TypistEntry;

function isTypistEntry(item: Typist): item is TypistEntry {
	return 'user' in item;
}

export function getTypistName(item: Typist, channel: Channel): string {
	if (isTypistEntry(item)) {
		if (item.subprofile?.name) {
			return item.subprofile.name;
		}
		return NicknameUtils.getNickname(item.user, channel.guildId ?? null);
	}
	return NicknameUtils.getNickname(item, channel.guildId ?? null);
}

function getTypistColor(item: Typist, channel: Channel): string | undefined {
	if (isTypistEntry(item)) {
		const color = personaColor(item.subprofile);
		if (color != null) {
			return ColorUtils.int2hex(color);
		}
		return GuildMembers.getMember(channel.guildId ?? '', item.user.id)?.getColorString();
	}
	return GuildMembers.getMember(channel.guildId ?? '', item.id)?.getColorString();
}

function getTypingNames(
	typingUsers: ReadonlyArray<Typist>,
	channel: Channel,
	displayNames: ReadonlyArray<string> | null,
): ReactNode {
	const [a, b, c] = typingUsers.slice(0, TYPING_ROLLING_MAX_NAMES).map((typist, index) => {
		const user = isTypistEntry(typist) ? typist.user : typist;
		return (
			<span
				key={user.id}
				className={styles.username}
				style={{color: getTypistColor(typist, channel)}}
				data-flx="channel.typing-users.get-typing-text.username"
			>
				{displayNames?.[index] ?? getTypistName(typist, channel)}
			</span>
		);
	});
	if (typingUsers.length === 1) {
		return <Trans>{a} is typing...</Trans>;
	}
	if (typingUsers.length === 2) {
		return (
			<Trans>
				{a} and {b} are typing...
			</Trans>
		);
	}
	return (
		<Trans>
			{a}, {b} and {c} are typing...
		</Trans>
	);
}

function getRollingTypingCountText(i18n: I18n, typingUserCount: number): string {
	return i18n._(PEOPLE_TYPING_COUNT_DESCRIPTOR, {count: typingUserCount});
}

export function getRollingTypingText(
	i18n: I18n,
	typingUsers: ReadonlyArray<Typist>,
	channel: Channel,
	overflowing: boolean,
	displayNames: ReadonlyArray<string> | null = null,
): ReactNode {
	if (typingUsers.length === 0) {
		return null;
	}
	if (overflowing) {
		return getRollingTypingCountText(i18n, typingUsers.length);
	}
	if (typingUsers.length > TYPING_ROLLING_MAX_NAMES) {
		return getTypingTierText(i18n, typingUsers.length);
	}
	return getTypingNames(typingUsers, channel, displayNames);
}

export function getRollingTypingAnnouncement(i18n: I18n, typingUsers: ReadonlyArray<Typist>, channel: Channel): string {
	if (typingUsers.length === 0) {
		return '';
	}
	if (typingUsers.length > TYPING_ROLLING_MAX_NAMES) {
		return getTypingTierText(i18n, typingUsers.length);
	}
	const [a, b, c] = typingUsers.map((typist) => getTypistName(typist, channel));
	if (typingUsers.length === 1) {
		return i18n._(ONE_TYPIST_DESCRIPTOR, {a});
	}
	if (typingUsers.length === 2) {
		return i18n._(TWO_TYPISTS_DESCRIPTOR, {a, b});
	}
	return i18n._(THREE_TYPISTS_DESCRIPTOR, {a, b, c});
}
