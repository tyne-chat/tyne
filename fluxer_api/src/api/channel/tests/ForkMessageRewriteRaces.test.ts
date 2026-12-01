// SPDX-License-Identifier: AGPL-3.0-or-later

import {createChannelID, createMessageID} from '@app/api/BrandedTypes';
import {ChannelRepository} from '@app/api/channel/ChannelRepository';
import {MessagePinService} from '@app/api/channel/services/interaction/MessagePinService';
import {MessageMentionService} from '@app/api/channel/services/message/MessageMentionService';
import {MessageProcessingService} from '@app/api/channel/services/message/MessageProcessingService';
import {pinMessage} from '@app/api/channel/tests/ChannelTestUtils';
import {
	type AnnouncementWorld,
	createAnnouncementWorld,
	editMessage,
	postMessage,
	RecordingWorkerService,
	readMessageRow,
	writeMessageRow,
} from '@app/api/channel/tests/CrosspostTestUtils';
import type {IGatewayService} from '@app/api/infrastructure/IGatewayService';
import {setInjectedWorkerService} from '@app/api/middleware/ServiceRegistry';
import {type ApiTestHarness, createApiTestHarness} from '@app/api/test/ApiTestHarness';
import {NoopWorkerService} from '@app/api/test/NoopWorkerService';
import {createBuilder} from '@app/api/test/TestRequestBuilder';
import {ThreadMentionScope} from '@app/api/worker/tasks/ThreadMentionScope';
import {MessageFlags} from '@fluxer/constants/src/ChannelConstants';
import {ServerMessageFlags} from '@fluxer/constants/src/ThreadConstants';
import type {ChannelPinsResponse} from '@fluxer/schema/src/domains/message/MessageResponseSchemas';
import {afterAll, afterEach, beforeAll, beforeEach, describe, expect, test, vi} from 'vitest';

/**
 * Holds the first call of `method` on `target` until `release()`, so another request can run to
 * the end in between: `when: 'after'` holds it once the original call has read what it reads,
 * `when: 'before'` before it starts.
 */
function holdFirstCall(target: object, method: string, when: 'before' | 'after') {
	let reached!: () => void;
	const reachedPromise = new Promise<void>((resolve) => {
		reached = resolve;
	});
	let release!: () => void;
	const released = new Promise<void>((resolve) => {
		release = resolve;
	});
	const original = (target as Record<string, (...args: Array<unknown>) => Promise<unknown>>)[method];
	let armed = true;
	const spy = vi
		.spyOn(target as Record<string, (...args: Array<unknown>) => Promise<unknown>>, method)
		.mockImplementation(async function (this: unknown, ...args: Array<unknown>) {
			const hold = armed;
			armed = false;
			if (hold && when === 'before') {
				reached();
				await released;
			}
			const result = await original.apply(this, args);
			if (hold && when === 'after') {
				reached();
				await released;
			}
			return result;
		});
	return {reached: reachedPromise, release, restore: () => spy.mockRestore()};
}

// Fork: a message is rewritten only under its write lock, from a fresh read (api/channel/AGENTS.md,
// tyne-chat/tyne#1010). Each test lets a second writer finish between the first one's read and its
// write.
describe('Message rewrites that race another writer', () => {
	let harness: ApiTestHarness;
	let world: AnnouncementWorld;
	const holds: Array<{restore: () => void}> = [];

	beforeAll(async () => {
		harness = await createApiTestHarness();
	});

	beforeEach(async () => {
		await harness.reset();
		setInjectedWorkerService(new RecordingWorkerService());
		world = await createAnnouncementWorld(harness);
	});

	afterEach(() => {
		for (const hold of holds.splice(0)) hold.restore();
		setInjectedWorkerService(new NoopWorkerService());
	});

	afterAll(async () => {
		await harness?.shutdown();
	});

	async function listPinnedIds(channelId: string): Promise<Array<string>> {
		const pins = await createBuilder<ChannelPinsResponse>(harness, world.owner.token)
			.get(`/channels/${channelId}/messages/pins`)
			.expect(200)
			.execute();
		return pins.items.map((item) => item.message.id);
	}

	test('two pins at once list the message once', async () => {
		const channelId = world.announcement.id;
		const message = await postMessage(harness, world.author.token, channelId, 'Pin me twice');
		const hold = holdFirstCall(MessagePinService.prototype, 'loadPinnableMessage', 'after');
		holds.push(hold);

		const first = pinMessage(harness, world.owner.token, channelId, message.id);
		await hold.reached;
		await pinMessage(harness, world.owner.token, channelId, message.id);
		hold.release();
		await first;

		expect(await listPinnedIds(channelId)).toEqual([message.id]);
	});

	test("an edit's mentions do not replace those of a newer edit", async () => {
		const channelId = world.announcement.id;
		const message = await postMessage(harness, world.author.token, channelId, 'No one yet');
		const hold = holdFirstCall(MessageProcessingService.prototype, 'handleMentions', 'before');
		holds.push(hold);

		const older = editMessage(harness, world.author.token, channelId, message.id, {
			content: `<@${world.member.userId}>`,
		})
			.expect(200)
			.execute();
		await hold.reached;
		await editMessage(harness, world.author.token, channelId, message.id, {content: `<@${world.mod.userId}>`})
			.expect(200)
			.execute();
		hold.release();
		await older;

		const row = await readMessageRow(channelId, message.id);
		expect(row!.content).toBe(`<@${world.mod.userId}>`);
		expect([...row!.mentionedUserIds].map(String)).toEqual([world.mod.userId]);
	});

	test('a read-time mention repair does not undo an edit that landed meanwhile', async () => {
		const channelId = world.announcement.id;
		const message = await postMessage(harness, world.author.token, channelId, `See <#${world.text.id}>`);
		// The stored row lacks the channel mention, so reading it repairs the mentions.
		await writeMessageRow((await readMessageRow(channelId, message.id))!, {mention_channels: null});
		const hold = holdFirstCall(MessageMentionService.prototype, 'buildReadRepairMentionData', 'after');
		holds.push(hold);

		// Saving a message reads it through MessageRetrievalService.getMessage, which repairs.
		const read = createBuilder(harness, world.author.token)
			.post('/users/@me/saved-messages')
			.body({channel_id: channelId, message_id: message.id})
			.expect(204)
			.execute();
		await hold.reached;
		await editMessage(harness, world.author.token, channelId, message.id, {content: 'No channel here'})
			.expect(200)
			.execute();
		hold.release();
		await read;

		const row = await readMessageRow(channelId, message.id);
		expect(row!.content).toBe('No channel here');
		expect([...row!.mentionedChannelIds]).toEqual([]);
	});

	test("the worker's role-cap flag keeps flags set meanwhile", async () => {
		const channelId = world.text.id;
		const message = await postMessage(harness, world.author.token, channelId, 'Too many role members');
		const repository = new ChannelRepository();
		const channel = (await repository.channelData.findUnique(createChannelID(BigInt(channelId))))!;
		const gatewayService = new Proxy({}, {get: () => async () => {}}) as IGatewayService;
		// The scope's constructor is private; finish() only needs to know the role cap was hit.
		const scope = new (ThreadMentionScope as unknown as new (...args: Array<unknown>) => ThreadMentionScope)(
			{channelRepository: repository, gatewayService},
			channel,
			null,
			createMessageID(BigInt(message.id)),
		);
		(scope as unknown as {roleCapped: boolean}).roleCapped = true;
		const hold = holdFirstCall(repository.messages, 'getMessage', 'after');
		holds.push(hold);

		const finish = scope.finish();
		await hold.reached;
		await editMessage(harness, world.author.token, channelId, message.id, {flags: MessageFlags.SUPPRESS_EMBEDS})
			.expect(200)
			.execute();
		hold.release();
		await finish;

		const row = await readMessageRow(channelId, message.id);
		expect((row!.flags & MessageFlags.SUPPRESS_EMBEDS) !== 0, 'embeds suppressed').toBe(true);
		expect((row!.flags & ServerMessageFlags.FAILED_TO_MENTION_SOME_ROLES_IN_THREAD) !== 0, 'role cap').toBe(true);
	});
});
