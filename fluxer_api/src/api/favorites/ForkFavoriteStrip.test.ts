// SPDX-License-Identifier: AGPL-3.0-or-later

import {createHash} from 'node:crypto';
import fs from 'node:fs';
import {createTestAccount, type TestAccount} from '@app/api/auth/tests/AuthTestUtils';
import {Config} from '@app/api/Config';
import {createChannel, createGuild, sendMessageWithAttachments} from '@app/api/channel/tests/AttachmentTestUtils';
import {MediaNotStrippedError} from '@app/api/infrastructure/ForkMediaProxyUploads';
import type {MediaProxyMetadataRequest, MediaProxyStorageObject} from '@app/api/infrastructure/IMediaService';
import {ensureSessionStarted} from '@app/api/message/tests/MessageTestUtils';
import {setInjectedMediaService} from '@app/api/middleware/ServiceRegistry';
import {type ApiTestHarness, createApiTestHarness} from '@app/api/test/ApiTestHarness';
import {TestMediaService} from '@app/api/test/TestMediaService';
import {APIErrorCodes} from '@fluxer/constants/src/ApiErrorCodes';
import {MediaProcessingBusyError} from '@fluxer/errors/src/domains/core/ForkMediaProcessingErrors';
import type {FavoriteItemResponse} from '@fluxer/schema/src/domains/favorites/FavoritesSchemas';
import {afterAll, beforeAll, beforeEach, describe, expect, it} from 'vitest';

type Strip = 'strips' | 'cannot' | 'nothing strips it' | 'busy';

const PLACE = ';GPS 51.5N';
const SHOWN = 'a cat on a chair';
/** What the media proxy makes of a file is written at its start, as its place is at the end. */
const file = (strip: Strip) => Buffer.from(`${strip};${SHOWN}${PLACE}`);
const hashOf = (data: Uint8Array) => createHash('sha256').update(data).digest('hex');

/** Answers as the real service does: a strip that fails throws, and `null` is a format nothing strips. */
class ScriptedMediaService extends TestMediaService {
	/** Nothing was stripped once: what came was stored. */
	storesWhatComes = false;

	constructor(private readonly storage: ApiTestHarness['storageService']) {
		super(storage);
	}

	override async getMetadata(request: MediaProxyMetadataRequest) {
		// A file of a deleted message is not there for anybody.
		if (request.type === 'external') return null;
		const metadata = await super.getMetadata(request);
		if (!metadata || request.type === 'base64') return metadata;
		const [bucket, key] =
			request.type === 's3' ? [request.bucket, request.key] : [Config.s3.buckets.uploads, request.upload_filename];
		return {...metadata, content_hash: hashOf(await this.storage.readObject(bucket, key))};
	}

	override async stripObjectMetadata(source: MediaProxyStorageObject, contentType: string, outputPath: string) {
		const data = Buffer.from(await this.storage.readObject(source.bucket, source.key)).toString();
		const strip = data.split(';')[0] as Strip;
		if (strip === 'busy') throw new MediaProcessingBusyError();
		if (strip === 'cannot') throw new MediaNotStrippedError();
		if (strip === 'nothing strips it' || this.storesWhatComes) return null;
		await fs.promises.writeFile(outputPath, data.replace(PLACE, ''));
		return {contentType, width: 30, height: 20};
	}
}

describe('A file uploaded to the favorites', () => {
	let harness: ApiTestHarness;
	let account: TestAccount;
	let media: ScriptedMediaService;

	beforeAll(async () => {
		harness = await createApiTestHarness();
		// The favorites service is made once, with the media service of that moment.
		media = new ScriptedMediaService(harness.storageService);
		setInjectedMediaService(media);
	});

	afterAll(async () => {
		await harness?.shutdown();
	});

	beforeEach(async () => {
		await harness.reset();
		harness.storageService.reset();
		media.storesWhatComes = false;
		account = await createTestAccount(harness);
		await ensureSessionStarted(harness, account.token);
	});

	async function request(method: string, path: string, body?: Buffer) {
		const response = await harness.app.request(`/users/@me/favorites${path}`, {
			method,
			headers: {
				Authorization: account.token,
				'Content-Type': 'image/png',
				'X-Filename': 'photo.png',
				'x-forwarded-for': '127.0.0.1',
			},
			...(body ? {body: new Uint8Array(body)} : {}),
		});
		const text = await response.text();
		return {status: response.status, body: text ? JSON.parse(text) : null};
	}
	const upload = (data: Buffer) => request('POST', '/upload', data);

	/** The attachments that anybody can get, as text. */
	async function stored(): Promise<Array<string>> {
		const {cdn} = Config.s3.buckets;
		const objects = await harness.storageService.listObjects({bucket: cdn, prefix: 'attachments/'});
		const files = await Promise.all(objects.map(({key}) => harness.storageService.readObject(cdn, key)));
		return files.map((data) => Buffer.from(data).toString());
	}

	it('is stored without its metadata, and the favorite describes what is stored', async () => {
		const {status, body} = await upload(file('strips'));
		expect(status).toBe(201);
		const clean = `strips;${SHOWN}`;
		expect(await stored()).toEqual([clean]);
		expect(body as FavoriteItemResponse).toMatchObject({
			size: clean.length,
			content_hash: hashOf(Buffer.from(clean)),
			width: 30,
			height: 20,
		});
	});

	it('is the same favorite when it is uploaded again', async () => {
		const first = await upload(file('strips'));
		const again = await upload(file('strips'));
		expect(again.status).toBe(200);
		expect(again.body.id).toBe(first.body.id);
		expect(await stored()).toHaveLength(1);
	});

	it('is not stored if it cannot be stripped, and the answer names it', async () => {
		const {status, body} = await upload(file('cannot'));
		expect(status).toBe(400);
		expect(body).toMatchObject({
			code: APIErrorCodes.ATTACHMENT_CANNOT_BE_PROCESSED,
			filename: 'photo.png',
			media_type: 'image',
		});
		expect(await stored()).toEqual([]);
	});

	it('is not stored while the media proxy is busy', async () => {
		const {status, body} = await upload(file('busy'));
		expect(status).toBe(503);
		expect(body).toMatchObject({code: APIErrorCodes.MEDIA_PROCESSING_BUSY, filename: 'photo.png'});
		expect(await stored()).toEqual([]);
	});

	it('stays as it is in a format that nothing strips', async () => {
		const svg = file('nothing strips it');
		expect((await upload(svg)).status).toBe(201);
		expect(await stored()).toEqual([svg.toString()]);
	});

	describe('to bring back the file of one whose message is gone', () => {
		/** A favorite of a message's file, without that file. */
		async function withoutItsFile(data: Buffer): Promise<string> {
			const guild = await createGuild(harness, account.token, 'Strip Guild');
			const channel = await createChannel(harness, account.token, guild.id, 'photos');
			const payload = {content: 'look', attachments: [{id: 0, filename: 'photo.png'}]};
			const files = [{index: 0, filename: 'photo.png', data}];
			const sent = await sendMessageWithAttachments(harness, account.token, channel.id, payload, files);
			const source = {
				type: 'attachment',
				channel_id: channel.id,
				message_id: sent.json.id,
				attachment_id: sent.json.attachments![0]!.id,
			};
			const favorite = await harness.requestJson({
				path: '/users/@me/favorites',
				method: 'POST',
				body: {source},
				headers: {Authorization: account.token},
			});
			expect(favorite.status).toBe(201);
			const {cdn} = Config.s3.buckets;
			for (const {key} of await harness.storageService.listObjects({bucket: cdn, prefix: 'attachments/'})) {
				await harness.storageService.deleteObject(cdn, key);
			}
			return ((await favorite.json()) as FavoriteItemResponse).id;
		}

		it('stores it without its metadata, also if the message had it with that', async () => {
			media.storesWhatComes = true;
			const id = await withoutItsFile(file('strips'));
			media.storesWhatComes = false;
			const {status, body} = await request('PUT', `/${id}/file`, file('strips'));
			expect(status).toBe(200);
			expect(body).toMatchObject({stored: true});
			expect(await stored()).toEqual([`strips;${SHOWN}`]);
		});

		it('takes the file that somebody has, for the one that was stripped', async () => {
			const id = await withoutItsFile(file('strips'));
			expect((await request('PUT', `/${id}/file`, file('strips'))).status).toBe(200);
			expect(await stored()).toEqual([`strips;${SHOWN}`]);
		});

		it('does not call it the wrong file while the media proxy is busy', async () => {
			const id = await withoutItsFile(file('strips'));
			const {status, body} = await request('PUT', `/${id}/file`, file('busy'));
			expect(status).toBe(503);
			expect(body).toMatchObject({code: APIErrorCodes.MEDIA_PROCESSING_BUSY});
			expect(await stored()).toEqual([]);
		});
	});
});
