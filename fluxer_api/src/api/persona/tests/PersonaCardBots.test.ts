// SPDX-License-Identifier: AGPL-3.0-or-later

// Bots read a persona's profile card as a member does by clicking its avatar, and no more
// (tyne-chat/tyne#1050): same profile-access rule, private personas refused, other persona routes
// still user-only.

import {Permissions} from '@fluxer/constants/src/ChannelConstants';
import type {PersonaResponse, PublicPersonaResponse} from '@fluxer/schema/src/domains/persona/PersonaApiSchemas';
import {beforeEach, describe, expect, test} from 'vitest';
import {createTestAccount, type TestAccount} from '../../auth/tests/AuthTestUtils';
import {authorizeBot, createTestBotAccount} from '../../bot/tests/BotTestUtils';
import {createTestGuild} from '../../emoji/tests/EmojiTestUtils';
import {type ApiTestHarness, createApiTestHarness} from '../../test/ApiTestHarness';
import {HTTP_STATUS} from '../../test/TestConstants';
import {createBuilder} from '../../test/TestRequestBuilder';

describe('persona profile card for bots', () => {
	let harness: ApiTestHarness;
	let owner: TestAccount;
	let bot: Awaited<ReturnType<typeof createTestBotAccount>>;
	let botAuth: string;

	beforeEach(async () => {
		harness = await createApiTestHarness();
		owner = await createTestAccount(harness);
		bot = await createTestBotAccount(harness);
		botAuth = `Bot ${bot.botToken}`;
	});

	const createPersona = (visibility: 'public' | 'unlisted' | 'private') =>
		createBuilder<PersonaResponse>(harness, owner.token)
			.post('/users/@me/personas')
			.body({name: `Delta ${visibility}`, visibility, pronouns: 'she/they', bio: `Bio ${visibility}`})
			.expect(HTTP_STATUS.CREATED)
			.execute();

	const shareCommunity = async () => {
		const guild = await createTestGuild(harness, owner.token);
		await authorizeBot(harness, owner.token, bot.appId, ['bot'], guild.id, Permissions.VIEW_CHANNEL.toString());
	};

	test('a bot in a shared community reads public and unlisted cards, pronouns and bio included', async () => {
		await shareCommunity();
		for (const visibility of ['public', 'unlisted'] as const) {
			const persona = await createPersona(visibility);
			const card = await createBuilder<PublicPersonaResponse>(harness, botAuth)
				.get(`/users/${owner.userId}/personas/${persona.id}`)
				.expect(HTTP_STATUS.OK)
				.execute();
			expect(card.name).toBe(`Delta ${visibility}`);
			expect(card.pronouns).toBe('she/they');
			expect(card.bio).toBe(`Bio ${visibility}`);
		}
	});

	test('a private persona stays refused, as for members', async () => {
		await shareCommunity();
		const persona = await createPersona('private');
		await createBuilder(harness, botAuth)
			.get(`/users/${owner.userId}/personas/${persona.id}`)
			.expect(HTTP_STATUS.FORBIDDEN, 'PRIVATE_PERSONA')
			.execute();
	});

	test('a bot sharing no community with the owner is refused, as a member would be', async () => {
		const persona = await createPersona('public');
		await createBuilder(harness, botAuth)
			.get(`/users/${owner.userId}/personas/${persona.id}`)
			.expect(HTTP_STATUS.FORBIDDEN, 'MISSING_ACCESS')
			.execute();
	});

	test('the other persona routes stay closed to bots', async () => {
		await shareCommunity();
		const persona = await createPersona('public');
		await createBuilder(harness, botAuth)
			.get(`/users/${owner.userId}/personas`)
			.expect(HTTP_STATUS.FORBIDDEN, 'ACCESS_DENIED')
			.execute();
		await createBuilder(harness, botAuth)
			.post('/personas/lookup')
			.body({personas: [{user_id: owner.userId, persona_id: persona.id}]})
			.expect(HTTP_STATUS.FORBIDDEN, 'ACCESS_DENIED')
			.execute();
		await createBuilder(harness, botAuth)
			.get('/users/@me/personas')
			.expect(HTTP_STATUS.FORBIDDEN, 'ACCESS_DENIED')
			.execute();
	});

	test('an OAuth2 bearer token is still refused on the card', async () => {
		await shareCommunity();
		const persona = await createPersona('public');
		const viewer = await createTestAccount(harness);
		const {token} = await createBuilder<{token: string}>(harness, '')
			.post('/test/oauth2/access-token')
			.body({user_id: viewer.userId, scopes: ['identify', 'personas.read']})
			.execute();
		await createBuilder(harness, `Bearer ${token}`)
			.get(`/users/${owner.userId}/personas/${persona.id}`)
			.expect(HTTP_STATUS.FORBIDDEN, 'ACCESS_DENIED')
			.execute();
	});
});
