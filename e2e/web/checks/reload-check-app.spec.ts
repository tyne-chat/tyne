// SPDX-License-Identifier: AGPL-3.0-or-later

// Does the reload check still see the app's own messages (tyne-chat/tyne#1518)? It finds them by attributes, and would
// have nothing to compare, and nothing to say, if upstream renamed those.

import {FluxerApiClient} from '../../api-helpers/client.js';
import {loginAs} from '../support/auth.js';
import {compareWithReload, readMessageLists} from '../support/reload-check.js';
import {expect, test} from '../support/watched-test.js';

test('reads what the app shows, and notices when a reload changes it', async ({page}) => {
	const stamp = Date.now().toString().slice(-8);
	const email = `reload_${stamp}@test.local`;
	const client = new FluxerApiClient(process.env.E2E_BASE_URL || 'http://localhost:9188');
	await client.register({username: `reload_${stamp}`, email, password: 'TestPassword123!', global_name: 'Ada'});
	const guild = await client.createGuild(`Reload ${stamp}`);
	const channel = (await client.getGuildChannels(guild.id)).find(({type}) => type === 0)!;

	await loginAs(page, email);
	await page.goto(`/channels/${guild.id}/${channel.id}`);
	await expect(page.locator('[data-flx="channel.messages.scroller-inner"]')).toBeVisible({timeout: 20_000});
	const {id} = await client.sendMessage(channel.id, `as it was ${stamp}`);
	await client.editMessage(channel.id, id, `as it is ${stamp}`);
	await client.addReaction(channel.id, id, '👍');

	const row = page.locator(`[role="article"][data-flx-message-id="${id}"]`);
	await expect(row.getByRole('button', {name: /1/})).toBeVisible();
	await expect(row).toContainText(`as it is ${stamp}`);
	const [list, ...others] = await readMessageLists(page);
	expect(others).toEqual([]);
	expect(list).toMatchObject({place: 'channel', isAtPresent: true});
	expect(list.rows.at(-1)).toMatchObject({
		id,
		isLocal: false,
		shown: {
			author: 'Ada',
			text: expect.stringContaining(`as it is ${stamp}`),
			reactions: expect.stringMatching(/1 \(mine\)$/),
			edited: 'true',
		},
	});

	await row.getByText(`as it is ${stamp}`).evaluate((element) => {
		element.textContent = 'something else';
	});
	expect(await compareWithReload(page, () => true)).toEqual([
		expect.stringMatching(
			new RegExp(`^in the channel: ${id}, text: "something else.*, and after a reload "as it is ${stamp}`),
		),
	]);
});
