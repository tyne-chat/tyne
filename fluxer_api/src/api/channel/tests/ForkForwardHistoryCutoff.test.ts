// SPDX-License-Identifier: AGPL-3.0-or-later

import {
	createChannel,
	createPermissionOverwrite,
	sendChannelMessage,
	setupTestGuildWithMembers,
	updateGuild,
} from '@app/api/channel/tests/ChannelTestUtils';
import {ensureSessionStarted} from '@app/api/message/tests/MessageTestUtils';
import {type ApiTestHarness, createApiTestHarness} from '@app/api/test/ApiTestHarness';
import {HTTP_STATUS} from '@app/api/test/TestConstants';
import {createBuilder} from '@app/api/test/TestRequestBuilder';
import {MessageReferenceTypes, Permissions} from '@fluxer/constants/src/ChannelConstants';
import type {MessageResponse} from '@fluxer/schema/src/domains/message/MessageResponseSchemas';
import {extractTimestamp} from '@fluxer/snowflake/src/SnowflakeUtils';
import {afterAll, beforeAll, beforeEach, describe, expect, it} from 'vitest';

// Fork: a forward follows the same history cutoff as reading the message. Upstream's own test
// (MessageForwardPermissions.test.ts) covers a message after the cutoff only.
describe('Fork: forwards and the message history cutoff', () => {
	let harness: ApiTestHarness;

	beforeAll(async () => {
		harness = await createApiTestHarness();
	});

	beforeEach(async () => {
		await harness.reset();
	});

	afterAll(async () => {
		await harness?.shutdown();
	});

	async function setUpSource() {
		const {owner, members, guild, systemChannel} = await setupTestGuildWithMembers(harness, 1);
		const member = members[0]!;
		const destination = await createChannel(harness, owner.token, guild.id, 'forward-destination');
		await createPermissionOverwrite(harness, owner.token, systemChannel.id, member.userId, {
			type: 1,
			allow: Permissions.VIEW_CHANNEL.toString(),
			deny: Permissions.READ_MESSAGE_HISTORY.toString(),
		});
		await ensureSessionStarted(harness, member.token);
		const message = await sendChannelMessage(harness, owner.token, systemChannel.id, 'forward me');
		const setCutoff = (timestamp: number) =>
			updateGuild(harness, owner.token, guild.id, {message_history_cutoff: new Date(timestamp).toISOString()});
		const forward = (token: string) =>
			createBuilder<MessageResponse>(harness, token)
				.post(`/channels/${destination.id}/messages`)
				.body({
					message_reference: {
						message_id: message.id,
						channel_id: systemChannel.id,
						guild_id: guild.id,
						type: MessageReferenceTypes.FORWARD,
					},
				});
		return {owner, member, message, setCutoff, forward};
	}

	it('refuses a message from before the cutoff to a member without Read Message History', async () => {
		const {owner, member, message, setCutoff, forward} = await setUpSource();
		await setCutoff(extractTimestamp(message.id) + 1);

		await forward(member.token).expect(HTTP_STATUS.NOT_FOUND, 'UNKNOWN_MESSAGE').execute();
		const forwarded = await forward(owner.token).expect(HTTP_STATUS.OK).execute();
		expect(forwarded.message_snapshots?.[0]?.content).toBe('forward me');
	});

	it('refuses it in a server without a cutoff', async () => {
		const {member, forward} = await setUpSource();

		await forward(member.token).expect(HTTP_STATUS.NOT_FOUND, 'UNKNOWN_MESSAGE').execute();
	});
});
