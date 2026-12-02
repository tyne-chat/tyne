// SPDX-License-Identifier: AGPL-3.0-or-later

import {MessageContentService} from '@app/api/channel/services/message/MessageContentService';
import type {GuildRepository} from '@app/api/guild/repositories/GuildRepository';
import type {LimitConfigService} from '@app/api/limits/LimitConfigService';
import type {Channel} from '@app/api/models/Channel';
import type {UserRepository} from '@app/api/user/repositories/UserRepository';
import {ChannelTypes} from '@fluxer/constants/src/ChannelConstants';
import {
	type GuildExplicitContentFilterType,
	GuildExplicitContentFilterTypes,
	GuildFeatures,
	GuildNSFWLevel,
} from '@fluxer/constants/src/GuildConstants';
import type {GuildMemberResponse} from '@fluxer/schema/src/domains/guild/GuildMemberSchemas';
import type {GuildResponse} from '@fluxer/schema/src/domains/guild/GuildResponseSchemas';
import {describe, expect, it} from 'vitest';

// A community listed in Explore keeps the content filter its admins chose (tyne-chat/tyne#1049).
// Upstream forces "Filter everyone" on every listed community.

const service = new MessageContentService({} as UserRepository, {} as GuildRepository, {} as LimitConfigService);

const textChannel = {
	type: ChannelTypes.GUILD_TEXT,
	isNsfw: false,
	nsfwOverride: null,
	contentWarningLevel: 0,
	contentWarningText: null,
} as unknown as Channel;

function listedGuild(explicitContentFilter: GuildExplicitContentFilterType): GuildResponse {
	return {
		features: [GuildFeatures.DISCOVERABLE],
		nsfw_level: GuildNSFWLevel.SAFE,
		explicit_content_filter: explicitContentFilter,
	} as unknown as GuildResponse;
}

function member(roles: Array<string>): GuildMemberResponse {
	return {roles} as unknown as GuildMemberResponse;
}

describe('content filtering in a community listed in Explore', () => {
	it('lets uploads through when the filter is off', () => {
		const guild = listedGuild(GuildExplicitContentFilterTypes.DISABLED);
		expect(service.attachmentNsfwMode({channel: textChannel, guild, member: member([])})).toBe('flag');
	});

	it('checks only members without roles when set to', () => {
		const guild = listedGuild(GuildExplicitContentFilterTypes.MEMBERS_WITHOUT_ROLES);
		expect(service.attachmentNsfwMode({channel: textChannel, guild, member: member(['1'])})).toBe('flag');
		expect(service.attachmentNsfwMode({channel: textChannel, guild, member: member([])})).toBe('block');
	});

	it('checks everyone when set to', () => {
		const guild = listedGuild(GuildExplicitContentFilterTypes.ALL_MEMBERS);
		expect(service.attachmentNsfwMode({channel: textChannel, guild, member: member(['1'])})).toBe('block');
	});
});
