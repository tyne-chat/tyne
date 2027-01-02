import {FluxerApiClient} from '../../api-helpers/client.js';
import {loginAs} from '../support/auth.js';
import {expect, type Locator, type Page, test} from '../support/watched-test.js';

// Fork (tyne-chat/tyne#1058): a click in the empty space right of a line's text puts the caret at
// the end of that line, also when the line holds a mention pill. Lexical measures an inline decorator
// by the range over its contents when that range is taller than the decorator's element, and takes a
// press past the middle of it for a press beyond it (`$moveMouseDragFocus` in lexical's
// LexicalEvents.ts). A range's rects ignore `clip` and `overflow`, so the visually hidden "Full user
// tag" text node inside a user mention made the pill measure some 300px wider than it is drawn, and
// such a click put the caret right after the mention. The fix draws that text as generated content
// (ComposerScreenReaderText.tsx). Only a browser with layout shows the bug, so it is tested here.
//
// Each line is kept short enough not to wrap in this window. On a second line the bug did not show
// here (the hidden text lined up with the pill, so Lexical measured the pill itself), so it is not
// tested.

test.describe('Clicking right of a line that holds a mention', () => {
	const baseURL = process.env.E2E_BASE_URL || 'http://localhost:9188';
	const password = 'TestPassword123!';

	async function openChannel(page: Page) {
		const stamp = Date.now().toString().slice(-8);
		const client = new FluxerApiClient(baseURL);
		const username = `caret_${stamp}`;
		const email = `${username}@test.local`;
		await client.register({username, email, password, global_name: 'Caret Tester'});
		const userId = (await client.getMe()).id;
		const guild = await client.createGuild(`Caret Guild ${stamp}`);
		const channels = await client.getGuildChannels(guild.id);
		const channel = channels.find((c) => c.type === 0) ?? channels[0]!;

		await loginAs(page, email, password);
		await page.goto(`/channels/${guild.id}/${channel.id}`);
		const composer = page
			.locator(
				'flx-channel-textarea-composer [contenteditable="true"], [data-flx*="flx-channel-textarea-composer"] [contenteditable="true"]',
			)
			.first();
		await expect(composer).toBeVisible({timeout: 20_000});
		await composer.click();
		return {client, channelId: channel.id, composer, username, userId};
	}

	/** Types `@` and the start of the username, and picks the account from the autocomplete. */
	async function insertMention(page: Page, composer: Locator, username: string) {
		await page.keyboard.type(`@${username.slice(0, 10)}`);
		const option = page.locator('[data-flx*="autocomplete-mention"]').filter({hasText: 'Caret Tester'}).first();
		await expect(option).toBeVisible({timeout: 10_000});
		await option.click();
		await expect(composer.locator('[data-lexical-mention-type="user"]')).toContainText('@Caret Tester');
	}

	/**
	 * Clicks on the composer's first line, `dx` pixels right of where its text ends, or, with `dx`
	 * 'edge', just inside the composer's right edge. Checks that the text is on one line and that the
	 * point is in the empty space after it.
	 */
	async function clickRightOfLine(page: Page, composer: Locator, dx: number | 'edge') {
		const point = await composer.evaluate((editable, dx) => {
			const rects = [...editable.querySelectorAll('[data-lexical-text="true"]')]
				.flatMap((text) => [...text.getClientRects()])
				.filter((rect) => rect.width > 0);
			const last = rects[rects.length - 1]!;
			const bounds = editable.getBoundingClientRect();
			const x = dx === 'edge' ? bounds.right - 8 : last.right + dx;
			return {
				x,
				y: (last.top + last.bottom) / 2,
				oneLine: rects.every((rect) => Math.abs(rect.top - last.top) < rect.height / 2),
				inEmptySpace: x > last.right && x < bounds.right - 2,
			};
		}, dx);
		expect(point.oneLine, 'the text is on one line').toBe(true);
		expect(point.inEmptySpace, `${dx} is between the end of the text and the composer's edge`).toBe(true);
		await page.mouse.click(point.x, point.y);
	}

	/** Sends the message and returns its text as the server stored it. */
	async function sendAndRead(page: Page, client: FluxerApiClient, channelId: string) {
		await page.keyboard.press('Enter');
		await expect(page.locator('[class*="messageSent"]', {hasText: 'hello world'})).toBeVisible({timeout: 15_000});
		const [sent] = await client.getMessages(channelId, 1);
		return sent.content as string;
	}

	test('with the mention in the middle of the line, clicks after the text type at its end', async ({page}) => {
		const {client, channelId, composer, username, userId} = await openChannel(page);
		await page.keyboard.type('before ');
		await insertMention(page, composer, username);
		await page.keyboard.type(' hello world one');

		// Screen readers still get the full tag, which the fix draws without a text node.
		const cdp = await page.context().newCDPSession(page);
		const {nodes} = await cdp.send('Accessibility.getFullAXTree');
		expect(
			nodes.some(
				(node) =>
					node.role?.value === 'StaticText' &&
					!node.ignored &&
					String(node.name?.value ?? '').startsWith(`Full user tag: @${username}`),
			),
		).toBe(true);

		await clickRightOfLine(page, composer, 1);
		await page.keyboard.type('A');
		await clickRightOfLine(page, composer, 'edge');
		await page.keyboard.type('B');

		expect(await sendAndRead(page, client, channelId)).toMatch(
			new RegExp(`^before <@${userId}>\\s+hello world oneAB$`),
		);
	});

	test('with the mention at the start of the line, a click after the text types at its end', async ({page}) => {
		const {client, channelId, composer, username, userId} = await openChannel(page);
		await insertMention(page, composer, username);
		await page.keyboard.type(' hello world one two');

		await clickRightOfLine(page, composer, 'edge');
		await page.keyboard.type('END');

		expect(await sendAndRead(page, client, channelId)).toMatch(new RegExp(`^<@${userId}>\\s+hello world one twoEND$`));
	});
});
