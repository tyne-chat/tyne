import {deflateSync} from 'node:zlib';
import {FluxerApiClient} from '../../api-helpers/client.js';
import {loginAs} from '../support/auth.js';
import {expect, type Page, test} from '../support/watched-test.js';

// Fork: a picture, a song or a video is stored without what it says about the person who made it, whichever way it
// comes in, and one that this cannot be done to is refused with its name (tyne-chat/tyne#322). Here the API, the media
// proxy and the storage are the real ones; each file below says PLANTED where a real one has a place or a name.
const PLANTED = 'PLANTED-PLACE-AND-NAME';

interface TestFile {
	name: string;
	type: string;
	data: Buffer;
}

function pngChunk(kind: string, data: Buffer): Buffer {
	const head = Buffer.alloc(8);
	head.writeUInt32BE(data.length, 0);
	head.write(kind, 4, 'latin1');
	return Buffer.concat([head, data, crc32(Buffer.concat([head.subarray(4), data]))]);
}

function crc32(data: Buffer): Buffer {
	let crc = 0xffffffff;
	for (const byte of data) {
		crc ^= byte;
		for (let bit = 0; bit < 8; bit++) crc = crc & 1 ? (crc >>> 1) ^ 0xedb88320 : crc >>> 1;
	}
	const out = Buffer.alloc(4);
	out.writeUInt32BE((crc ^ 0xffffffff) >>> 0, 0);
	return out;
}

/** A picture with a comment in it. `shade` makes another picture, for a file that is not there yet. */
function picture(name: string, shade: number): TestFile {
	const size = 64;
	const header = Buffer.alloc(13);
	header.writeUInt32BE(size, 0);
	header.writeUInt32BE(size, 4);
	header.set([8, 2, 0, 0, 0], 8);
	const rows = Buffer.alloc(size * (1 + size * 3), shade);
	for (let row = 0; row < size; row++) rows[row * (1 + size * 3)] = 0;
	const data = Buffer.concat([
		Buffer.from('\x89PNG\r\n\x1a\n', 'latin1'),
		pngChunk('IHDR', header),
		pngChunk('tEXt', Buffer.from(`Comment\0${PLANTED}`, 'latin1')),
		pngChunk('IDAT', deflateSync(rows)),
		pngChunk('IEND', Buffer.alloc(0)),
	]);
	return {name, type: 'image/png', data};
}

/** A second of a tone, with a comment in it. */
function song(name: string): TestFile {
	const riff = (kind: string, data: Buffer) => {
		const head = Buffer.alloc(8);
		head.write(kind, 0, 'latin1');
		head.writeUInt32LE(data.length, 4);
		return Buffer.concat([head, data, Buffer.alloc(data.length % 2)]);
	};
	const rate = 16_000;
	const format = Buffer.alloc(16);
	format.writeUInt16LE(1, 0);
	format.writeUInt16LE(1, 2);
	format.writeUInt32LE(rate, 4);
	format.writeUInt32LE(rate * 2, 8);
	format.writeUInt16LE(2, 12);
	format.writeUInt16LE(16, 14);
	const tone = Buffer.alloc(rate * 2);
	for (let i = 0; i < rate; i++) tone.writeInt16LE(Math.round(8_000 * Math.sin(i / 6)), i * 2);
	const comment = Buffer.concat([Buffer.from('INFO'), riff('ICMT', Buffer.from(`${PLANTED}\0`))]);
	const parts = [Buffer.from('WAVE'), riff('fmt ', format), riff('LIST', comment), riff('data', tone)];
	return {name, type: 'audio/wav', data: riff('RIFF', Buffer.concat(parts))};
}

/** A GIF whose comment goes on past the end of the file: it can be shown, but not rewritten without the comment. */
function damagedPicture(name: string): TestFile {
	const whole = Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7', 'base64');
	const openComment = Buffer.concat([Buffer.from([0x21, 0xfe, 0xff]), Buffer.from(PLANTED)]);
	return {name, type: 'image/gif', data: Buffer.concat([whole.subarray(0, -1), openComment])};
}

test.describe('Files are stored without their hidden details', () => {
	const baseURL = process.env.E2E_BASE_URL || 'http://localhost:9188';
	let account: {client: FluxerApiClient; email: string; password: string; guildId: string; channelId: string};

	test.beforeAll(async () => {
		const name = `details_${Date.now().toString().slice(-6)}`;
		const email = `${name}@test.local`;
		const password = 'TestPassword123!';
		const client = new FluxerApiClient(baseURL);
		await client.register({username: name, email, password, global_name: name});
		const guild = await client.createGuild(`Details ${Date.now()}`).catch(async (error: Error) => {
			if (!error.message.includes('SINGLE_COMMUNITY_CANNOT_CREATE_GUILDS')) throw error;
			return (await client.getMyGuilds())[0];
		});
		const channels = await client.getGuildChannels(guild.id);
		const channel = channels.find((c) => c.type === 0) || channels[0];
		await client.ensureGatewaySession();
		account = {client, email, password, guildId: guild.id, channelId: channel.id};
	});

	function post(path: string, body: FormData | Blob | string, headers: Record<string, string> = {}) {
		return fetch(`${baseURL}/api/v1${path}`, {
			method: 'POST',
			headers: {Authorization: account.client.getToken()!, ...headers},
			body,
		});
	}

	function send(file: TestFile) {
		const form = new FormData();
		form.append('payload_json', JSON.stringify({attachments: [{id: '0', filename: file.name}]}));
		form.append('files[0]', new Blob([new Uint8Array(file.data)], {type: file.type}), file.name);
		return post(`/channels/${account.channelId}/messages`, form);
	}

	function addToFavorites(file: TestFile) {
		return post('/users/@me/favorites/upload', new Blob([new Uint8Array(file.data)]), {
			'Content-Type': file.type,
			'X-Filename': encodeURIComponent(file.name),
		});
	}

	async function expectCleaned(url: string, file: TestFile) {
		expect(file.data.includes(PLANTED)).toBe(true);
		const response = await fetch(url);
		expect(response.status, url).toBe(200);
		const stored = Buffer.from(await response.arrayBuffer());
		// The same kind of file, with nearly all of it there.
		expect(stored.subarray(0, 4)).toEqual(file.data.subarray(0, 4));
		expect(stored.length).toBeGreaterThan(file.data.length - 200);
		expect(stored.includes(PLANTED)).toBe(false);
	}

	test('in a message', async () => {
		for (const file of [picture('sent.png', 10), song('sent.wav')]) {
			const response = await send(file);
			const message = (await response.json()) as {attachments: Array<{url: string}>};
			expect(response.status, JSON.stringify(message)).toBe(200);
			await expectCleaned(message.attachments[0].url, file);
		}
	});

	test('in Favorites, where the same file again is the same favorite', async () => {
		for (const file of [picture('kept.png', 20), song('kept.wav')]) {
			const response = await addToFavorites(file);
			const favorite = (await response.json()) as {id: string; url: string; size: number};
			expect(response.status, JSON.stringify(favorite)).toBe(201);
			await expectCleaned(favorite.url, file);
			expect(favorite.size).toBeLessThan(file.data.length);

			const again = await addToFavorites(file);
			expect(again.status).toBe(200);
			expect(((await again.json()) as {id: string}).id).toBe(favorite.id);
		}
	});

	test('as an entrance sound', async () => {
		const file = song('hello.wav');
		const body = JSON.stringify({name: 'Hello', audio: file.data.toString('base64')});
		const response = await post('/users/@me/entrance-sounds', body, {'Content-Type': 'application/json'});
		const sound = (await response.json()) as {url: string};
		expect(response.status, JSON.stringify(sound)).toBe(201);
		await expectCleaned(sound.url, file);
	});

	test('a file that they cannot be removed from is refused by name', async () => {
		const file = damagedPicture('broken.gif');
		for (const response of [await send(file), await addToFavorites(file)]) {
			expect(response.status).toBe(400);
			expect(await response.json()).toMatchObject({
				code: 'ATTACHMENT_CANNOT_BE_PROCESSED',
				filename: 'broken.gif',
				media_type: 'image',
			});
		}
	});

	async function chooseForFavorites(page: Page, file: TestFile) {
		await page.getByRole('button', {name: 'Favorites options'}).click();
		const chooser = page.waitForEvent('filechooser');
		await page.getByRole('menuitem', {name: 'Upload files'}).click();
		await (await chooser).setFiles({name: file.name, mimeType: file.type, buffer: file.data});
	}

	test('the web app says which file Favorites refused, and what helps', async ({page}) => {
		await loginAs(page, account.email, account.password);
		await page.goto(`/channels/${account.guildId}/${account.channelId}`);
		await page.locator('[data-expression-picker-tab="memes"]').first().click({timeout: 20_000});
		await chooseForFavorites(page, damagedPicture('broken.gif'));
		await expect(
			page.getByText("broken.gif can't be added to Favorites. Tyne removes hidden details such as location").first(),
		).toBeVisible();

		await chooseForFavorites(page, picture('from-the-app.png', 30));
		await expect(page.getByText('Added 1 file to Favorites').first()).toBeVisible();
	});
});
