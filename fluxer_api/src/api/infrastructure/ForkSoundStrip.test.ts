// SPDX-License-Identifier: AGPL-3.0-or-later

import {createTestAccount, type TestAccount} from '@app/api/auth/tests/AuthTestUtils';
import {Config} from '@app/api/Config';
import {createGuild} from '@app/api/guild/tests/GuildTestUtils';
import {MediaNotStrippedError} from '@app/api/infrastructure/ForkMediaProxyUploads';
import type {MediaProxyMetadataRequest} from '@app/api/infrastructure/IMediaService';
import {MediaService} from '@app/api/infrastructure/MediaService';
import {ensureSessionStarted} from '@app/api/message/tests/MessageTestUtils';
import {setInjectedMediaService} from '@app/api/middleware/ServiceRegistry';
import {getInstanceConfigRepository} from '@app/api/middleware/ServiceSingletons';
import {type ApiTestHarness, createApiTestHarness} from '@app/api/test/ApiTestHarness';
import {server} from '@app/api/test/msw/server';
import {TestMediaService} from '@app/api/test/TestMediaService';
import {APIErrorCodes} from '@fluxer/constants/src/ApiErrorCodes';
import {ValidationErrorCodes} from '@fluxer/constants/src/ValidationErrorCodes';
import {MediaProcessingBusyError} from '@fluxer/errors/src/domains/core/ForkMediaProcessingErrors';
import {HttpResponse, http} from 'msw';
import {afterAll, beforeAll, beforeEach, describe, expect, it} from 'vitest';

const TITLE = Buffer.from('LIST: recorded by somebody');
const SECOND = 8000;

/** One second of silence. */
function wav(): Buffer {
	const header = Buffer.alloc(44);
	header.write('RIFF', 0, 'latin1');
	header.writeUInt32LE(36 + SECOND, 4);
	header.write('WAVEfmt ', 8, 'latin1');
	header.writeUInt32LE(16, 16);
	header.writeUInt16LE(1, 20);
	header.writeUInt16LE(1, 22);
	header.writeUInt32LE(SECOND, 24);
	header.writeUInt32LE(SECOND, 28);
	header.writeUInt16LE(1, 32);
	header.writeUInt16LE(8, 34);
	header.write('data', 36, 'latin1');
	header.writeUInt32LE(SECOND, 40);
	return Buffer.concat([header, Buffer.alloc(SECOND, 0x80)]);
}

class SoundMediaService extends TestMediaService {
	format = 'wav';
	strip: 'strips' | 'cannot' | 'nothing strips it' | 'busy' = 'strips';
	readonly asked: Array<string> = [];

	override async getMetadata(request: MediaProxyMetadataRequest) {
		const metadata = await super.getMetadata(request);
		return metadata && {...metadata, format: this.format, content_type: `audio/${this.format}`};
	}

	override async forkStripSound(sound: Uint8Array, contentType = '') {
		this.asked.push(contentType);
		if (this.strip === 'busy') throw new MediaProcessingBusyError();
		if (this.strip === 'cannot') throw new MediaNotStrippedError();
		if (this.strip === 'nothing strips it') return null;
		return sound.subarray(0, sound.length - TITLE.length);
	}
}

describe('A sound that somebody uploads', () => {
	let harness: ApiTestHarness;
	let account: TestAccount;
	let media: SoundMediaService;

	beforeAll(async () => {
		harness = await createApiTestHarness();
		// The services are made once, with the media service of that moment.
		media = new SoundMediaService(harness.storageService);
		setInjectedMediaService(media);
	});

	afterAll(async () => {
		await harness?.shutdown();
	});

	beforeEach(async () => {
		await harness.reset();
		harness.storageService.reset();
		media.strip = 'strips';
		media.asked.length = 0;
		account = await createTestAccount(harness);
		await ensureSessionStarted(harness, account.token);
	});

	async function post(path: string, body: Record<string, unknown>) {
		const response = await harness.requestJson({
			path,
			method: 'POST',
			body,
			headers: {Authorization: account.token},
		});
		return {status: response.status, body: (await response.json()) as Record<string, unknown>};
	}

	async function stored(prefix: string): Promise<Array<Buffer>> {
		const {cdn} = Config.s3.buckets;
		const objects = await harness.storageService.listObjects({bucket: cdn, prefix});
		return Promise.all(objects.map(async ({key}) => Buffer.from(await harness.storageService.readObject(cdn, key))));
	}

	const kinds = [
		{
			kind: 'an entrance sound',
			format: 'wav',
			contentType: 'audio/wav',
			prefix: 'entrance-sounds/',
			made: 201,
			invalid: ValidationErrorCodes.ENTRANCE_SOUND_INVALID_FORMAT,
			upload: (audio: string) => post('/users/@me/entrance-sounds', {name: 'doorbell', audio}),
		},
		{
			kind: 'a soundboard sound',
			format: 'ogg',
			contentType: 'audio/ogg',
			prefix: 'soundboard-sounds/',
			made: 200,
			invalid: ValidationErrorCodes.SOUNDBOARD_SOUND_INVALID_FORMAT,
			upload: async (sound: string) => {
				const guild = await createGuild(harness, account.token, 'Sound Guild');
				// Soundboards are only for guilds whose calls are on the Fluxer voice server.
				await getInstanceConfigRepository().updateFluxerVoiceConfig((current) => ({
					...current,
					enabled: true,
					soundboard_enabled: true,
					scope_guild_voice: true,
					forced_guild_ids: [guild.id],
				}));
				return post(`/guilds/${guild.id}/soundboard-sounds`, {name: 'doorbell', sound});
			},
		},
	];

	describe.each(kinds)('as $kind', ({format, contentType, prefix, made, invalid, upload}) => {
		const sound = Buffer.concat([wav(), TITLE]).toString('base64');

		beforeEach(() => {
			media.format = format;
		});

		it('is stored without its metadata', async () => {
			expect((await upload(sound)).status).toBe(made);
			expect(media.asked).toEqual([contentType]);
			const [file, ...others] = await stored(prefix);
			expect(others).toEqual([]);
			expect(file?.equals(wav())).toBe(true);
		});

		it.each(['cannot', 'nothing strips it'] as const)('is refused if it cannot be stripped (%s)', async (strip) => {
			media.strip = strip;
			const {status, body} = await upload(sound);
			expect(status).toBe(400);
			expect(JSON.stringify(body)).toContain(invalid);
			expect(await stored(prefix)).toEqual([]);
		});

		it('is not stored while the media proxy is busy', async () => {
			media.strip = 'busy';
			const {status, body} = await upload(sound);
			expect(status).toBe(503);
			expect(body).toMatchObject({code: APIErrorCodes.MEDIA_PROCESSING_BUSY});
			expect(await stored(prefix)).toEqual([]);
		});
	});

	describe('at the media proxy', () => {
		function answer(reply: () => Response): Array<unknown> {
			const requests: Array<unknown> = [];
			server.use(
				http.post(`http://${Config.mediaProxy.host}:${Config.mediaProxy.port}/_strip`, async ({request}) => {
					requests.push(await request.json());
					return reply();
				}),
			);
			return requests;
		}
		const strip = () => new MediaService().forkStripSound(Buffer.from('a song'), 'audio/mpeg');

		it('goes with its type, which the name of a format decides', async () => {
			const requests = answer(() => new HttpResponse(Buffer.from('song')));
			expect(Buffer.from((await strip())!).toString()).toBe('song');
			expect(requests).toEqual([
				{type: 'base64', base64: Buffer.from('a song').toString('base64'), content_type: 'audio/mpeg'},
			]);
		});

		it('is told apart from a format that nothing strips', async () => {
			answer(() => new HttpResponse('reason', {status: 400}));
			await expect(strip()).rejects.toBeInstanceOf(MediaNotStrippedError);
			answer(() => new HttpResponse('reason', {status: 415}));
			expect(await strip()).toBeNull();
		});
	});
});
