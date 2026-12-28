// SPDX-License-Identifier: AGPL-3.0-or-later

import {pinMessage} from '@app/api/channel/tests/ChannelTestUtils';
import {
	type AnnouncementWorld,
	createAnnouncementWorld,
	editMessage,
	postMessage,
	readMessageRow,
} from '@app/api/channel/tests/CrosspostTestUtils';
import type {MessageEmbed} from '@app/api/database/types/MessageTypes';
import {EmbedService} from '@app/api/infrastructure/EmbedService';
import {getSnowflakeService} from '@app/api/middleware/ServiceRegistry';
import {Embed} from '@app/api/models/Embed';
import {type ApiTestHarness, createApiTestHarness} from '@app/api/test/ApiTestHarness';
import {NoopGatewayService} from '@app/api/test/NoopGatewayService';
import {createTestWorkerHelpers} from '@app/api/test/SyncTaskWorkerService';
import {createBuilder} from '@app/api/test/TestRequestBuilder';
import extractEmbeds from '@app/api/worker/tasks/ExtractEmbeds';
import {clearWorkerDependencies, setWorkerDependencies} from '@app/api/worker/WorkerContext';
import {initializeWorkerDependencies} from '@app/api/worker/WorkerDependencies';
import type {MessageResponse} from '@fluxer/schema/src/domains/message/MessageResponseSchemas';
import {afterAll, afterEach, beforeAll, beforeEach, describe, expect, test, vi} from 'vitest';

// Fork: every copy of a message says which version of it it is, so an app that gets an older copy after
// a newer one can tell (tyne-chat/tyne#1404). That only works if every change raises the number.
describe('The version of a message', () => {
	let harness: ApiTestHarness;
	let world: AnnouncementWorld;
	let announced: Array<MessageResponse>;

	beforeAll(async () => {
		harness = await createApiTestHarness();
	});

	beforeEach(async () => {
		await harness.reset();
		world = await createAnnouncementWorld(harness);
		announced = [];
		vi.spyOn(NoopGatewayService.prototype, 'dispatchGuild').mockImplementation(async ({event, data}) => {
			if (event === 'MESSAGE_CREATE' || event === 'MESSAGE_UPDATE') announced.push(data as MessageResponse);
		});
	});

	afterEach(() => {
		clearWorkerDependencies();
		vi.restoreAllMocks();
	});

	afterAll(async () => {
		await harness?.shutdown();
	});

	async function loadPage(channelId: string): Promise<Array<MessageResponse>> {
		return createBuilder<Array<MessageResponse>>(harness, world.owner.token)
			.get(`/channels/${channelId}/messages`)
			.expect(200)
			.execute();
	}

	const announcedVersions = (messageId: string) =>
		announced.filter((message) => message.id === messageId).map((message) => message.version);

	test('a send, an edit and a pin each raise it, in the answer, the announcement and the page', async () => {
		const channelId = world.text.id;
		const sent = await postMessage(harness, world.author.token, channelId, 'First');
		expect(sent.version).toBeGreaterThan(0);

		const edited = (await editMessage(harness, world.author.token, channelId, sent.id, {content: 'Second'})
			.expect(200)
			.execute()) as MessageResponse;
		expect(edited.version).toBeGreaterThan(sent.version!);

		await pinMessage(harness, world.owner.token, channelId, sent.id);
		const page = await loadPage(channelId);
		const pinned = page.find((message) => message.id === sent.id)!;
		expect(pinned.version).toBeGreaterThan(edited.version!);

		expect(announcedVersions(sent.id)).toEqual([sent.version, edited.version, pinned.version]);
	});

	test('a reply names the version of the message it answers', async () => {
		const channelId = world.text.id;
		const sent = await postMessage(harness, world.author.token, channelId, 'Question');
		await createBuilder(harness, world.author.token)
			.post(`/channels/${channelId}/messages`)
			.body({content: 'Answer', message_reference: {message_id: sent.id, channel_id: channelId, type: 0}})
			.expect(200)
			.execute();

		const reply = (await loadPage(channelId)).find((message) => message.content === 'Answer')!;
		expect(reply.referenced_message?.version).toBe(sent.version);
	});

	test("a link's embed raises it, in the database and in the announcement", async () => {
		const channelId = world.text.id;
		const sent = await postMessage(harness, world.author.token, channelId, 'See https://example.com/page');
		const before = (await readMessageRow(channelId, sent.id))!;
		announced = [];

		setWorkerDependencies(await initializeWorkerDependencies(getSnowflakeService()));
		const page = {type: 'link', url: 'https://example.com/page', title: 'A page'} as MessageEmbed;
		vi.spyOn(EmbedService.prototype, 'processUrlWithCachePolicy').mockResolvedValue({
			embeds: [new Embed(page)],
		} as Awaited<ReturnType<EmbedService['processUrlWithCachePolicy']>>);
		await extractEmbeds({channelId, messageId: sent.id, guildId: world.guild.id}, createTestWorkerHelpers());

		const after = (await readMessageRow(channelId, sent.id))!;
		expect(after.embeds.map((embed) => embed.title)).toEqual(['A page']);
		expect(after.version).toBeGreaterThan(before.version);
		expect(announced.map(({id, version}) => ({id, version}))).toEqual([{id: sent.id, version: after.version}]);
	});
});
