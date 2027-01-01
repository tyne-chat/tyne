// SPDX-License-Identifier: AGPL-3.0-or-later

import {Config} from '@app/api/Config';
import {AvatarService} from '@app/api/infrastructure/AvatarService';
import {MediaNotStrippedError} from '@app/api/infrastructure/ForkMediaProxyUploads';
import type {IStorageService} from '@app/api/infrastructure/IStorageService';
import {MediaService} from '@app/api/infrastructure/MediaService';
import {server} from '@app/api/test/msw/server';
import {MediaProcessingBusyError} from '@fluxer/errors/src/domains/core/ForkMediaProcessingErrors';
import {InputValidationError} from '@fluxer/errors/src/domains/core/InputValidationError';
import {HttpResponse, http} from 'msw';
import {temporaryFile} from 'tempy';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

const OBJECT = {bucket: 'uploads', key: 'photo'};
const METADATA = {
	format: 'png',
	content_type: 'image/png',
	content_hash: 'hash',
	size: 4,
	width: 2,
	height: 2,
	nsfw: false,
};

/** The media proxy gives these answers in turn, and the last one from then on. Returns when it was asked. */
function answers(endpoint: string, ...replies: Array<() => Response>): Array<number> {
	const asked: Array<number> = [];
	server.use(
		http.post(`http://${Config.mediaProxy.host}:${Config.mediaProxy.port}${endpoint}`, () => {
			const reply = replies[Math.min(asked.length, replies.length - 1)]!;
			asked.push(Date.now());
			return reply();
		}),
	);
	return asked;
}

/** The end of `work`, with the clock put forward whenever it waits for the time. */
async function end<T>(work: Promise<T>): Promise<T> {
	let ended = false;
	const note = () => {
		ended = true;
	};
	work.then(note, note);
	while (!ended) {
		await new Promise((resolve) => setImmediate(resolve));
		if (!ended && vi.getTimerCount() > 0) await vi.advanceTimersToNextTimerAsync();
	}
	return work;
}

const status = (code: number, headers?: Record<string, string>) => () =>
	new HttpResponse('reason', {status: code, headers});
const busy = status(503, {'Retry-After': '2'});
const gone = () => HttpResponse.error();
const bytes = (data: string) => () => new HttpResponse(Buffer.from(data), {headers: {'Content-Type': 'image/png'}});

describe('The media proxy and an upload', () => {
	let media: MediaService;

	beforeEach(() => {
		vi.useFakeTimers({toFake: ['Date', 'setTimeout', 'clearTimeout']});
		media = new MediaService();
	});

	afterEach(() => {
		vi.useRealTimers();
	});

	const strip = () => end(media.stripObjectMetadata(OBJECT, 'image/png', temporaryFile()));

	it('asks a busy or absent one again, after the pause it names', async () => {
		const asked = answers('/_strip', busy, gone, bytes('stripped'));
		await expect(strip()).resolves.toMatchObject({contentType: 'image/png'});
		expect(asked).toHaveLength(3);
		expect(asked[1]! - asked[0]!).toBeGreaterThanOrEqual(2000);
	});

	it.each([
		['busy', busy],
		['absent', gone],
		['broken', status(500)],
	])('gives up on one that stays %s, with few requests', async (_name, reply) => {
		const asked = answers('/_strip', reply);
		await expect(strip()).rejects.toBeInstanceOf(MediaProcessingBusyError);
		expect(asked.length).toBeGreaterThan(5);
		expect(asked.length).toBeLessThanOrEqual(10);
		expect(asked.at(-1)! - asked[0]!).toBeLessThan(20_000);
	});

	it.each([400, 413, 504])('does not ask again about a file that cannot be stripped (%i)', async (code) => {
		const asked = answers('/_strip', status(code));
		await expect(strip()).rejects.toBeInstanceOf(MediaNotStrippedError);
		await expect(media.stripImageMetadata(Buffer.from('file'))).rejects.toBeInstanceOf(MediaNotStrippedError);
		expect(asked).toHaveLength(2);
	});

	it('answers null for a format that nothing strips', async () => {
		const asked = answers('/_strip', status(415));
		await expect(strip()).resolves.toBeNull();
		await expect(media.stripImageMetadata(Buffer.from('file'))).resolves.toBeNull();
		expect(asked).toHaveLength(2);
	});

	it('answers null for an upload that another step cannot read, and the strip decides', async () => {
		const upload = {type: 'upload', upload_filename: 'photo', filename: 'photo.png', nsfw: 'allow'} as const;
		const ingested = answers('/_ingest', status(504), status(400));
		const read = answers('/_metadata', status(400));
		await expect(media.ingestUpload(upload, temporaryFile())).resolves.toBeNull();
		await expect(media.ingestUpload(upload, temporaryFile())).resolves.toBeNull();
		await expect(media.getMetadata(upload)).resolves.toBeNull();
		expect([ingested.length, read.length]).toEqual([2, 1]);
	});

	it('waits for its type and its size too, for an upload', async () => {
		const sniffed = answers('/_sniff', busy, () => HttpResponse.json({content_type: 'image/png'}));
		const read = answers('/_metadata', busy, () => HttpResponse.json(METADATA));
		await expect(end(media.sniffUpload('photo'))).resolves.toEqual({content_type: 'image/png'});
		const picture = media.getMetadata({type: 'base64', base64: 'AAAA', nsfw: 'allow'});
		await expect(end(picture)).resolves.toMatchObject({size: 4});
		expect([sniffed.length, read.length]).toEqual([2, 2]);
	});

	it('asks once about a link or a stored file, as upstream does', async () => {
		const read = answers('/_metadata', busy);
		await expect(
			media.getMetadata({type: 'external', url: 'https://example.com/a.png', with_base64: false, nsfw: 'allow'}),
		).resolves.toBeNull();
		await expect(media.getMetadata({type: 's3', ...OBJECT, nsfw: 'allow'})).resolves.toBeNull();
		expect(read).toHaveLength(2);
	});

	describe('for a sticker', () => {
		const stored: Array<Uint8Array> = [];
		const storage = {
			uploadAvatar: async ({body}: {body: Uint8Array}) => void stored.push(body),
		} as unknown as IStorageService;
		const upload = () =>
			end(
				new AvatarService(storage, media, {getConfigSnapshot: () => ({}) as never}).uploadSticker({
					prefix: 'stickers',
					stickerId: 1n,
					imageBuffer: Buffer.from('with its place'),
					format: 'png',
				}),
			);

		beforeEach(() => {
			stored.length = 0;
		});

		it('stores what the strip returns, or a format that nothing strips', async () => {
			answers('/_strip', bytes('without it'), status(415));
			await upload();
			await upload();
			expect(stored.map(String)).toEqual([String(new Uint8Array(Buffer.from('without it'))), 'with its place']);
		});

		it('stores nothing that cannot be stripped', async () => {
			answers('/_strip', status(400));
			await expect(upload()).rejects.toBeInstanceOf(InputValidationError);
			answers('/_strip', busy);
			await expect(upload()).rejects.toBeInstanceOf(MediaProcessingBusyError);
			expect(stored).toEqual([]);
		});
	});
});
