// SPDX-License-Identifier: AGPL-3.0-or-later

import fs from 'node:fs';
import {createTestAccount} from '@app/api/auth/tests/AuthTestUtils';
import {Config} from '@app/api/Config';
import {makeAttachmentCdnKey} from '@app/api/channel/services/message/MessageHelpers';
import {createChannel, createGuild, sendMessageWithAttachments} from '@app/api/channel/tests/AttachmentTestUtils';
import {MediaNotStrippedError} from '@app/api/infrastructure/ForkMediaProxyUploads';
import type {
	MediaProxyIngestedObject,
	MediaProxyMetadataRequest,
	MediaProxyMetadataUploadRequest,
	MediaProxyStorageObject,
} from '@app/api/infrastructure/IMediaService';
import {setInjectedMediaService} from '@app/api/middleware/ServiceRegistry';
import {type ApiTestHarness, createApiTestHarness} from '@app/api/test/ApiTestHarness';
import {TestMediaService} from '@app/api/test/TestMediaService';
import {APIErrorCodes} from '@fluxer/constants/src/ApiErrorCodes';
import {MediaProcessingBusyError} from '@fluxer/errors/src/domains/core/ForkMediaProcessingErrors';
import {afterAll, beforeAll, beforeEach, describe, expect, it} from 'vitest';

type Strip = 'strips' | 'cannot' | 'nothing strips it' | 'busy';

/** What the media proxy makes of a file is written at its start. */
const file = (strip: Strip, reads: 'readable' | 'unreadable' = 'readable') =>
	Buffer.from(`${strip};${reads};GPS 51.5N`);
const STRIPPED = Buffer.from('without its place');

/** Answers as the real service does: a strip that fails throws, and `null` is a format nothing strips. */
class ScriptedMediaService extends TestMediaService {
	sniffedAs: string | null = null;
	readonly strips: Array<string> = [];

	constructor(private readonly storage: ApiTestHarness['storageService']) {
		super(storage);
	}

	private async script(bucket: string, key: string): Promise<[Strip, string]> {
		const [strip, reads] = Buffer.from(await this.storage.readObject(bucket, key))
			.toString()
			.split(';');
		return [strip as Strip, reads!];
	}

	override async getMetadata(request: MediaProxyMetadataRequest) {
		if (request.type !== 'upload') return super.getMetadata(request);
		const [, reads] = await this.script(Config.s3.buckets.uploads, request.upload_filename);
		if (reads === 'unreadable') return null;
		const metadata = await super.getMetadata(request);
		return metadata && {...metadata, format: 'png', content_type: 'image/png'};
	}

	override async sniffUpload() {
		return {content_type: this.sniffedAs};
	}

	override async stripObjectMetadata(source: MediaProxyStorageObject, contentType: string, outputPath: string) {
		const [strip] = await this.script(source.bucket, source.key);
		this.strips.push(contentType);
		if (strip === 'busy') throw new MediaProcessingBusyError();
		if (strip === 'cannot') throw new MediaNotStrippedError();
		if (strip === 'nothing strips it') return null;
		await fs.promises.writeFile(outputPath, STRIPPED);
		return {contentType};
	}

	override async ingestUpload(
		request: MediaProxyMetadataUploadRequest,
		outputPath: string,
	): Promise<MediaProxyIngestedObject | null> {
		try {
			return await super.ingestUpload(request, outputPath);
		} catch (error) {
			if (error instanceof MediaNotStrippedError) return null;
			throw error;
		}
	}
}

describe('Attachments that cannot be stripped', () => {
	let harness: ApiTestHarness;
	let media: ScriptedMediaService;

	beforeAll(async () => {
		harness = await createApiTestHarness();
	});

	afterAll(async () => {
		await harness?.shutdown();
	});

	beforeEach(async () => {
		await harness.reset();
		media = new ScriptedMediaService(harness.storageService);
		setInjectedMediaService(media);
	});

	async function send(files: Record<string, Buffer>) {
		const account = await createTestAccount(harness);
		const guild = await createGuild(harness, account.token, 'Strip Guild');
		const channel = await createChannel(harness, account.token, guild.id, 'photos');
		const entries = Object.entries(files);
		const sent = await sendMessageWithAttachments(
			harness,
			account.token,
			channel.id,
			{content: 'look', attachments: entries.map(([filename], id) => ({id, filename}))},
			entries.map(([filename, data], index) => ({index, filename, data})),
		);
		return {
			status: sent.response.status,
			body: JSON.parse(sent.text) as Record<string, unknown>,
			attachments: sent.json.attachments ?? [],
			stored: async (index: number) => {
				const {id, filename} = sent.json.attachments![index]!;
				const key = makeAttachmentCdnKey(BigInt(channel.id) as never, BigInt(id), filename);
				return Buffer.from(await harness.storageService.readObject(Config.s3.buckets.cdn, key));
			},
		};
	}

	const storedAttachments = async () =>
		(await harness.storageService.listObjects({bucket: Config.s3.buckets.cdn, prefix: 'attachments/'})).length;

	it('refuses the message, names the file, and stores none of them', async () => {
		const sent = await send({'a.png': file('strips'), 'holiday.png': file('cannot'), 'c.png': file('strips')});
		expect(sent.status).toBe(400);
		expect(sent.body).toMatchObject({
			code: APIErrorCodes.ATTACHMENT_CANNOT_BE_PROCESSED,
			filename: 'holiday.png',
			media_type: 'image',
		});
		await expect.poll(storedAttachments).toBe(0);
	});

	it('says that a video is one', async () => {
		const sent = await send({'party.mp4': file('cannot', 'unreadable')});
		expect(sent.body).toMatchObject({filename: 'party.mp4', media_type: 'video'});
	});

	it('refuses the message for now if the media proxy is busy', async () => {
		const sent = await send({'a.png': file('strips'), 'holiday.png': file('busy')});
		expect(sent.status).toBe(503);
		expect(sent.body).toMatchObject({code: APIErrorCodes.MEDIA_PROCESSING_BUSY, filename: 'holiday.png'});
		await expect.poll(storedAttachments).toBe(0);
	});

	it('sends a picture that is stripped but cannot be read as a file without a preview', async () => {
		const sent = await send({'huge.png': file('strips', 'unreadable')});
		expect(sent.status).toBe(200);
		expect(sent.attachments[0]).toMatchObject({content_type: 'image/png', size: STRIPPED.length});
		expect(sent.attachments[0]!.width ?? null).toBeNull();
		expect(sent.attachments[0]!.content_hash).toMatch(/^[0-9a-f]{64}$/u);
		expect(await sent.stored(0)).toEqual(STRIPPED);
	});

	it('sends a format that nothing strips as it is', async () => {
		const logo = file('nothing strips it', 'unreadable');
		const sent = await send({'logo.svg': logo});
		expect(sent.status).toBe(200);
		expect(await sent.stored(0)).toEqual(logo);
	});

	it('strips an unreadable picture whose name does not say that it is one', async () => {
		media.sniffedAs = 'image/jpeg';
		const sent = await send({photo: file('strips', 'unreadable')});
		expect(sent.status).toBe(200);
		expect(sent.attachments[0]).toMatchObject({filename: 'photo', size: STRIPPED.length});
		expect(await sent.stored(0)).toEqual(STRIPPED);
	});

	it.each([
		['image/jpeg', 'cannot', 1],
		['image/tiff', 'cannot', 0],
		['video/mp4', 'cannot', 0],
	] as const)('sends any other file that looks like %s as it is', async (sniffed, strip, asked) => {
		media.sniffedAs = sniffed;
		const data = file(strip, 'unreadable');
		const sent = await send({'save.dat': data});
		expect(sent.status).toBe(200);
		expect(await sent.stored(0)).toEqual(data);
		expect(media.strips).toHaveLength(asked);
	});

	it('does not send it as it is only because the media proxy is busy', async () => {
		media.sniffedAs = 'image/jpeg';
		const sent = await send({photo: file('busy', 'unreadable')});
		expect(sent.body).toMatchObject({code: APIErrorCodes.MEDIA_PROCESSING_BUSY, filename: 'photo', media_type: null});
	});
});
