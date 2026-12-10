// SPDX-License-Identifier: AGPL-3.0-or-later

import {createTestAccount} from '@app/api/auth/tests/AuthTestUtils';
import {createGuildID} from '@app/api/BrandedTypes';
import {Config} from '@app/api/Config';
import {createMessageResponseDataService} from '@app/api/channel/services/message/MessageResponseDataService';
import {createDmChannel, createFriendship, setupTestGuildWithMembers} from '@app/api/channel/tests/ChannelTestUtils';
import {
	acceptInvite,
	addMemberRole,
	createChannelInvite,
	createGuild,
	createRole,
	getChannel,
	updateRole,
} from '@app/api/guild/tests/GuildTestUtils';
import {GuildCommandRepository} from '@app/api/guild_command/GuildCommandRepository';
import {resetForkGuildCommandUseCache} from '@app/api/guild_command/GuildCommandUses';
import {backfillUseExternalCommands} from '@app/api/guild_command/UseExternalCommandsBackfill';
import {getGatewayService} from '@app/api/middleware/ServiceRegistry';
import {getGuildRepository, getInstanceConfigRepository} from '@app/api/middleware/ServiceSingletons';
import {type ApiTestHarness, createApiTestHarness} from '@app/api/test/ApiTestHarness';
import {NoopGatewayService} from '@app/api/test/NoopGatewayService';
import {createBuilder} from '@app/api/test/TestRequestBuilder';
import {DEFAULT_PERMISSIONS, Permissions} from '@fluxer/constants/src/ChannelConstants';
import type {
	GuildCommandPreviewResponse,
	GuildCommandResponse,
} from '@fluxer/schema/src/domains/guild_command/GuildCommandSchemas';
import type {MessageResponse} from '@fluxer/schema/src/domains/message/MessageResponseSchemas';
import {afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi} from 'vitest';

describe('server commands', () => {
	let harness: ApiTestHarness;

	beforeAll(async () => {
		harness = await createApiTestHarness();
	});

	beforeEach(async () => {
		await harness.reset();
		resetForkGuildCommandUseCache();
	});

	afterEach(() => {
		vi.restoreAllMocks();
	});

	afterAll(async () => {
		await harness?.shutdown();
	});

	const TUCK = {
		name: 'tuck',
		description: 'Tuck someone in to sleep',
		template: '# **{{ person }} tucks {{ input }} in to sleep! Goodnight!**',
		input_mode: 'required',
	};

	const createCommand = (token: string, guildId: string, body: Record<string, unknown> = TUCK) =>
		createBuilder<GuildCommandResponse>(harness, token).post(`/guilds/${guildId}/commands`).body(body);

	/** The name templates print for an account with no nickname. */
	const nameOf = async (token: string) => {
		const me = await createBuilder<{global_name: string | null; username: string}>(harness, token)
			.get('/users/@me')
			.execute();
		const [name] = await createMessageResponseDataService().escapeMarkdown([me.global_name ?? me.username]);
		return name!;
	};

	const runCommand = (token: string, channelId: string, commandId: string, body: Record<string, unknown>) =>
		createBuilder<MessageResponse>(harness, token)
			.post(`/channels/${channelId}/commands/${commandId}`)
			.body({nonce: `${Date.now()}${Math.floor(Math.random() * 1000)}`, ...body});

	it('lets the owner create a command and shows templates only to editors', async () => {
		const {owner, members, guild} = await setupTestGuildWithMembers(harness, 1);
		const created = await createCommand(owner.token, guild.id).execute();
		expect(created).toMatchObject({name: 'tuck', kind: 'basic', input_mode: 'required', template: TUCK.template});

		const forOwner = await createBuilder<Array<GuildCommandResponse>>(harness, owner.token)
			.get(`/guilds/${guild.id}/commands`)
			.execute();
		expect(forOwner[0]?.template).toBe(TUCK.template);

		const forMember = await createBuilder<Array<GuildCommandResponse>>(harness, members[0]!.token)
			.get(`/guilds/${guild.id}/commands`)
			.execute();
		expect(forMember).toHaveLength(1);
		expect(forMember[0]?.template).toBeUndefined();
	});

	it('refuses members without Create Commands, and announces changes', async () => {
		const {owner, members, guild} = await setupTestGuildWithMembers(harness, 1);
		await createCommand(members[0]!.token, guild.id).expect(403).execute();

		const dispatch = vi.spyOn(NoopGatewayService.prototype, 'dispatchGuild');
		await createCommand(owner.token, guild.id).execute();
		expect(dispatch).toHaveBeenCalledWith(
			expect.objectContaining({event: 'GUILD_COMMANDS_UPDATE', data: {guild_id: guild.id}}),
		);
	});

	it('refuses built-in names, taken names and templates with a problem', async () => {
		const {owner, guild} = await setupTestGuildWithMembers(harness, 0);
		await createCommand(owner.token, guild.id, {...TUCK, name: 'me'})
			.expect(400, 'GUILD_COMMAND_NAME_TAKEN')
			.execute();
		await createCommand(owner.token, guild.id).execute();
		await createCommand(owner.token, guild.id).expect(400, 'GUILD_COMMAND_NAME_TAKEN').execute();
		await createCommand(owner.token, guild.id, {...TUCK, name: 'open', template: '{% if target %}x'})
			.expect(400, 'GUILD_COMMAND_TEMPLATE_INVALID')
			.execute();
		await createCommand(owner.token, guild.id, {...TUCK, name: 'loop', template: '{% for i in (1..3) %}{% endfor %}'})
			.expect(400, 'GUILD_COMMAND_TEMPLATE_INVALID')
			.execute();
		await createCommand(owner.token, guild.id, {...TUCK, name: 'Tuck'})
			.expect(400)
			.execute();
	});

	it('keeps the description optional, and lets it be cleared', async () => {
		const {owner, guild} = await setupTestGuildWithMembers(harness, 0);
		const command = await createCommand(owner.token, guild.id, {...TUCK, description: ''}).execute();
		expect(command.description).toBe('');
		const missing = await createCommand(owner.token, guild.id, {
			name: 'plain',
			template: 'x',
			input_mode: 'none',
		}).execute();
		expect(missing.description).toBe('');
		const path = `/guilds/${guild.id}/commands/${command.id}`;
		const patch = (body: Record<string, unknown>) =>
			createBuilder<GuildCommandResponse>(harness, owner.token).patch(path).body(body).execute();
		expect((await patch({description: 'Tuck someone in'})).description).toBe('Tuck someone in');
		expect((await patch({name: 'tuck2'})).description).toBe('Tuck someone in');
		expect((await patch({description: ''})).description).toBe('');
	});

	it('says what is wrong with a template that cannot be saved', async () => {
		const {owner, guild} = await setupTestGuildWithMembers(harness, 0);
		const {json} = await createCommand(owner.token, guild.id, {...TUCK, template: 'ok\n{% nosuch %}'})
			.expect(400, 'GUILD_COMMAND_TEMPLATE_INVALID')
			.executeRaw();
		expect(json).toMatchObject({template_issue: {code: 'unknown_tag', line: 2, column: 1, name: 'nosuch'}});
	});

	it('saves a script as a script, and as basic once the logic is gone', async () => {
		const {owner, guild} = await setupTestGuildWithMembers(harness, 0);
		const template = '{% if target %}{{ person }} hugs {{ target }}{% else %}{{ person }} hugs the air{% endif %}';
		const command = await createCommand(owner.token, guild.id, {...TUCK, template}).execute();
		expect(command.kind).toBe('script');
		const path = `/guilds/${guild.id}/commands/${command.id}`;
		const edited = await createBuilder<GuildCommandResponse>(harness, owner.token)
			.patch(path)
			.body({template: '{{ person }} hugs {{ input }}'})
			.execute();
		expect(edited.kind).toBe('basic');
	});

	it('runs a script, with the first mention as the target', async () => {
		const {owner, members, guild} = await setupTestGuildWithMembers(harness, 1);
		const friend = members[0]!;
		const template = `{% assign size = input | size %}
{% if target %}
{{ person }} hugs {{ target }}, {{ target.name }}!
{% else %}
{{ person }} hugs {{ size | ordinal }} {{ size | plural: "thing", "things" }} in {{ channel.name }}
{% endif %}`;
		const command = await createCommand(owner.token, guild.id, {...TUCK, template}).execute();
		const hugged = await runCommand(owner.token, guild.system_channel_id!, command.id, {
			input: `<@${friend.userId}>`,
		}).execute();
		expect(hugged.content).toBe(`<@${owner.userId}> hugs <@${friend.userId}>, ${await nameOf(friend.token)}!`);
		expect(hugged.command?.id).toBe(command.id);
		const empty = await runCommand(owner.token, guild.system_channel_id!, command.id, {input: 'ab'}).execute();
		expect(empty.content).toBe(`<@${owner.userId}> hugs 2nd things in general`);
	});

	describe('what a script sees', () => {
		const SHOW = {name: 'show', template: '{{ target }}|{{ target.name }}', input_mode: 'required'};
		const createPersona = (token: string, name: string) =>
			createBuilder<{id: string}>(harness, token).post('/users/@me/personas').body({name}).expect(201).execute();

		it("takes a mentioned persona's name when the persona is that person's", async () => {
			const {owner, members, guild} = await setupTestGuildWithMembers(harness, 1);
			const friend = members[0]!;
			const persona = await createPersona(friend.token, 'Yami');
			const command = await createCommand(owner.token, guild.id, SHOW).execute();

			const message = await runCommand(owner.token, guild.system_channel_id!, command.id, {
				input: `<@${friend.userId}:${persona.id}>`,
			}).execute();

			expect(message.content).toBe(`<@${friend.userId}:${persona.id}>|Yami`);
		});

		it("does not let a hand-written mention borrow someone else's persona", async () => {
			const {owner, members, guild} = await setupTestGuildWithMembers(harness, 2);
			const [friend, stranger] = [members[0]!, members[1]!];
			const persona = await createPersona(stranger.token, 'Borrowed');
			const command = await createCommand(owner.token, guild.id, SHOW).execute();

			const message = await runCommand(owner.token, guild.system_channel_id!, command.id, {
				input: `<@${friend.userId}:${persona.id}>`,
			}).execute();

			expect(message.content).toBe(`<@${friend.userId}>|${await nameOf(friend.token)}`);
		});

		it('takes the first mention the message shows, not one in code or escaped', async () => {
			const {owner, members, guild} = await setupTestGuildWithMembers(harness, 2);
			const [friend, other] = [members[0]!, members[1]!];
			const command = await createCommand(owner.token, guild.id, SHOW).execute();

			const message = await runCommand(owner.token, guild.system_channel_id!, command.id, {
				input: `\`<@${other.userId}>\` \\<@${other.userId}> <@!${friend.userId}> <@${other.userId}>`,
			}).execute();

			expect(message.content).toBe(`<@${friend.userId}>|${await nameOf(friend.token)}`);
		});

		it('has no target when the only mention is in code', async () => {
			const {owner, members, guild} = await setupTestGuildWithMembers(harness, 1);
			const command = await createCommand(owner.token, guild.id, SHOW).execute();

			const message = await runCommand(owner.token, guild.system_channel_id!, command.id, {
				input: `look: \`<@${members[0]!.userId}>\``,
			}).execute();

			expect(message.content).toBe('|');
		});

		it('sees an empty channel in a DM, and its own community still', async () => {
			const {owner, guild} = await setupTestGuildWithMembers(harness, 0);
			const command = await createCommand(owner.token, guild.id, {
				name: 'where',
				template: '[{{ channel }}][{{ channel.community.name }}]{{ community.name }}',
				input_mode: 'none',
			}).execute();
			const friend = await createTestAccount(harness);
			await createFriendship(harness, owner, friend);
			const dm = await createDmChannel(harness, owner.token, friend.userId);

			const message = await runCommand(owner.token, dm.id, command.id, {}).execute();

			expect(message.content).toBe(`[][]${guild.name}`);
		});

		it("tells the channel's community from the command's own in another community", async () => {
			const {owner, guild} = await setupTestGuildWithMembers(harness, 0);
			const command = await createCommand(owner.token, guild.id, {
				name: 'where',
				template: '{{ channel.community.name }}/{{ community.name }}',
				input_mode: 'none',
			}).execute();
			const other = await createGuild(harness, owner.token, 'Somewhere else');

			const message = await runCommand(owner.token, other.system_channel_id!, command.id, {}).execute();

			expect(message.content).toBe(`Somewhere else/${guild.name}`);
		});

		it('gives @everyone only to those allowed to use it', async () => {
			const {owner, members, guild} = await setupTestGuildWithMembers(harness, 1);
			const command = await createCommand(owner.token, guild.id, {
				name: 'all',
				template: '@everyone listen',
				input_mode: 'none',
			}).execute();

			const byOwner = await runCommand(owner.token, guild.system_channel_id!, command.id, {}).execute();
			const byMember = await runCommand(members[0]!.token, guild.system_channel_id!, command.id, {}).execute();

			expect(byOwner.mention_everyone).toBe(true);
			expect(byMember.mention_everyone).toBe(false);
		});

		it('prints a name as typed, escaped by the markdown parser, and never as a mention', async () => {
			// tyne-chat/tyne#1200: names go through the parser's escape_markdown, so what the parser reads
			// as syntax is what gets escaped (a list number, an emoji shortcode, a link's brackets), and a
			// URL stays whole.
			const {owner, guild} = await setupTestGuildWithMembers(harness, 0);
			const channelId = guild.system_channel_id!;
			const command = await createCommand(owner.token, guild.id, {
				name: 'whoami',
				template: '{{ person.name }}/{{ community.name }}',
				input_mode: 'none',
			}).execute();
			await createBuilder(harness, owner.token).patch(`/guilds/${guild.id}`).body({name: ':fox: (club)'}).execute();
			const runAs = async (nick: string) => {
				await createBuilder(harness, owner.token).patch(`/guilds/${guild.id}/members/@me`).body({nick}).execute();
				return runCommand(owner.token, channelId, command.id, {}).execute();
			};

			expect((await runAs('1. Ann')).content).toBe('1\\. Ann/\\:fox\\: \\(club\\)');
			expect((await runAs('a_b*c ||x|| `y`')).content).toBe('a\\_b\\*c \\|\\|x\\|\\| \\`y\\`/\\:fox\\: \\(club\\)');
			expect((await runAs('# Big')).content).toBe('\\# Big/\\:fox\\: \\(club\\)');
			expect((await runAs('see https://x.example/a_b')).content).toBe('see https://x.example/a_b/\\:fox\\: \\(club\\)');
			const everyone = await runAs('@everyone <@1>');
			expect(everyone.content).toBe('\\@everyone \\<\\@1\\>/\\:fox\\: \\(club\\)');
			expect(everyone.mention_everyone).toBe(false);
			expect(everyone.mentions).toEqual([]);
		});
	});

	it('refuses a message too long for the person running it, and posts nothing', async () => {
		const {owner, guild} = await setupTestGuildWithMembers(harness, 0);
		const command = await createCommand(owner.token, guild.id, {
			name: 'twice',
			template: '{{ input }}{{ input }}',
			input_mode: 'required',
		}).execute();

		await runCommand(owner.token, guild.system_channel_id!, command.id, {input: 'x'.repeat(2500)})
			.expect(400)
			.execute();

		const messages = await createBuilder<Array<MessageResponse>>(harness, owner.token)
			.get(`/channels/${guild.system_channel_id}/messages`)
			.execute();
		expect(messages.some((message) => message.command)).toBe(false);
	});

	it('stops at 500 commands in a community', async () => {
		const {owner, guild} = await setupTestGuildWithMembers(harness, 0);
		const list = vi.spyOn(GuildCommandRepository.prototype, 'listByGuild').mockResolvedValue(new Array(499).fill({}));

		await createCommand(owner.token, guild.id).expect(200).execute();
		list.mockResolvedValue(new Array(500).fill({}));
		await createCommand(owner.token, guild.id, {...TUCK, name: 'another'})
			.expect(400, 'GUILD_COMMAND_LIMIT_REACHED')
			.execute();
	});

	it('tells someone running a broken command only that it is broken', async () => {
		const {owner, guild} = await setupTestGuildWithMembers(harness, 0);
		const broken = await createCommand(owner.token, guild.id, {
			...TUCK,
			template: '{{ person.constructor }}',
		}).execute();
		const {json} = await runCommand(owner.token, guild.system_channel_id!, broken.id, {input: 'x'})
			.expect(400, 'GUILD_COMMAND_TEMPLATE_INVALID')
			.executeRaw();
		expect(json).not.toHaveProperty('template_issue');
		const silent = await createCommand(owner.token, guild.id, {
			...TUCK,
			name: 'silent',
			template: '{% if false %}never{% endif %}',
		}).execute();
		await runCommand(owner.token, guild.system_channel_id!, silent.id, {input: 'x'})
			.expect(400, 'GUILD_COMMAND_TEMPLATE_INVALID')
			.execute();
	});

	describe('preview', () => {
		const preview = (token: string, guildId: string, body: Record<string, unknown>) =>
			createBuilder<GuildCommandPreviewResponse>(harness, token).post(`/guilds/${guildId}/commands/preview`).body(body);

		it('fills in a template without posting it', async () => {
			const {owner, guild} = await setupTestGuildWithMembers(harness, 0);
			const channelId = guild.system_channel_id!;
			const messages = () =>
				createBuilder<Array<MessageResponse>>(harness, owner.token)
					.get(`/channels/${channelId}/messages?limit=10`)
					.execute();
			const before = await messages();
			const result = await preview(owner.token, guild.id, {
				template: '{{ person.name }} in {{ channel }}: {{ input | upcase }}',
				input: 'hello',
				channel_id: channelId,
			}).execute();
			expect(result).toEqual({content: `${await nameOf(owner.token)} in <#${channelId}>: HELLO`, issue: null});
			expect(await messages()).toHaveLength(before.length);
		});

		it('answers with the problem, not a failed request', async () => {
			const {owner, guild} = await setupTestGuildWithMembers(harness, 0);
			const result = await preview(owner.token, guild.id, {template: 'one\ntwo {{ input | nosuch }}'}).execute();
			expect(result).toEqual({
				content: null,
				issue: {code: 'unknown_filter', line: 2, column: 5, name: 'nosuch'},
			});
		});

		it('slows down a flood of previews without signing anyone out', async () => {
			const {owner, guild} = await setupTestGuildWithMembers(harness, 0);
			const previous = {testMode: Config.dev.testModeEnabled, disabled: Config.dev.disableRateLimits};
			Config.dev.testModeEnabled = false;
			Config.dev.disableRateLimits = false;
			try {
				const preview = () =>
					createBuilder(harness, owner.token)
						.post(`/guilds/${guild.id}/commands/preview`)
						.header('x-forwarded-for', '198.51.100.41')
						.body({template: '{{ person.name }}'});
				for (let request = 0; request < 30; request++) await preview().expect(200).execute();

				await preview().expect(429).execute();
			} finally {
				Config.dev.testModeEnabled = previous.testMode;
				Config.dev.disableRateLimits = previous.disabled;
			}
			await createBuilder(harness, owner.token).get('/users/@me').expect(200).execute();
		});

		it('needs Create Commands or Manage Commands', async () => {
			const {owner, members, guild} = await setupTestGuildWithMembers(harness, 2);
			const [creator, manager] = members as [(typeof members)[0], (typeof members)[0]];
			await preview(creator.token, guild.id, {template: 'x'}).expect(403).execute();
			const give = async (userId: string, permission: bigint) => {
				const role = await createRole(harness, owner.token, guild.id, {
					name: 'editor',
					permissions: permission.toString(),
				});
				await addMemberRole(harness, owner.token, guild.id, userId, role.id);
			};
			await give(creator.userId, Permissions.CREATE_COMMANDS);
			await give(manager.userId, Permissions.MANAGE_COMMANDS);
			await preview(creator.token, guild.id, {template: 'x'}).execute();
			await preview(manager.token, guild.id, {template: 'x'}).execute();
			const outsider = await createTestAccount(harness);
			await preview(outsider.token, guild.id, {template: 'x'}).expect(403).execute();
		});

		it('fills in only a channel of this community that the member can see', async () => {
			const {owner, guild} = await setupTestGuildWithMembers(harness, 0);
			const other = await createGuild(harness, owner.token, 'Elsewhere');
			const template = '[{{ channel }}]';
			const elsewhere = await preview(owner.token, guild.id, {
				template,
				channel_id: other.system_channel_id,
			}).execute();
			expect(elsewhere.content).toBe('[]');
			vi.spyOn(getGatewayService(), 'checkPermission').mockImplementation(
				async ({permission}) => permission !== Permissions.VIEW_CHANNEL,
			);
			const hidden = await preview(owner.token, guild.id, {
				template,
				channel_id: guild.system_channel_id,
			}).execute();
			expect(hidden.content).toBe('[]');
		});
	});

	it('lets a creator edit their own command, and only Manage Commands edit others', async () => {
		const {owner, members, guild} = await setupTestGuildWithMembers(harness, 2);
		const [creator, other] = members as [(typeof members)[0], (typeof members)[0]];
		const createRoleWith = async (permissions: bigint) => {
			const role = await createRole(harness, owner.token, guild.id, {name: 'r', permissions: permissions.toString()});
			return role.id;
		};
		const creatorRole = await createRoleWith(Permissions.CREATE_COMMANDS);
		await addMemberRole(harness, owner.token, guild.id, creator.userId, creatorRole);
		await addMemberRole(harness, owner.token, guild.id, other.userId, creatorRole);

		const command = await createCommand(creator.token, guild.id).execute();
		const path = `/guilds/${guild.id}/commands/${command.id}`;
		await createBuilder(harness, creator.token).patch(path).body({description: 'mine'}).execute();
		await createBuilder(harness, other.token).patch(path).body({description: 'theirs'}).expect(403).execute();

		const managerRole = await createRoleWith(Permissions.MANAGE_COMMANDS);
		await addMemberRole(harness, owner.token, guild.id, other.userId, managerRole);
		await createBuilder(harness, other.token).patch(path).body({description: 'managed'}).execute();
		await createBuilder(harness, other.token).delete(path).expect(204).execute();
	});

	it('posts the filled-in message with the command on it, and an edit removes it', async () => {
		const {owner, members, guild, systemChannel} = await setupTestGuildWithMembers(harness, 1);
		const member = members[0]!;
		const command = await createCommand(owner.token, guild.id).execute();

		const message = await runCommand(member.token, systemChannel.id, command.id, {
			input: `<@${owner.userId}>`,
		}).execute();
		expect(message.content).toBe(`# **<@${member.userId}> tucks <@${owner.userId}> in to sleep! Goodnight!**`);
		expect(message.author.id).toBe(member.userId);
		expect(message.command).toEqual({id: command.id, guild_id: guild.id, name: 'tuck'});

		const listed = await createBuilder<Array<MessageResponse>>(harness, member.token)
			.get(`/channels/${systemChannel.id}/messages?limit=5`)
			.execute();
		expect(listed.find((m) => m.id === message.id)?.command?.name).toBe('tuck');

		const edited = await createBuilder<MessageResponse>(harness, member.token)
			.patch(`/channels/${systemChannel.id}/messages/${message.id}`)
			.body({content: 'something else'})
			.execute();
		expect(edited.command ?? null).toBeNull();
	});

	it("posts as the member's persona, and refuses someone else's", async () => {
		const {owner, members, guild, systemChannel} = await setupTestGuildWithMembers(harness, 1);
		const command = await createCommand(owner.token, guild.id).execute();
		const persona = await createBuilder<{id: string}>(harness, owner.token)
			.post('/users/@me/personas')
			.body({name: 'Yami'})
			.expect(201)
			.execute();

		const message = await runCommand(owner.token, systemChannel.id, command.id, {
			input: 'everyone',
			persona_id: persona.id,
		}).execute();
		expect(message.content?.startsWith(`# **<@${owner.userId}:${persona.id}> tucks`)).toBe(true);
		expect(message.subprofile?.id).toBe(persona.id);

		await runCommand(members[0]!.token, systemChannel.id, command.id, {input: 'x', persona_id: persona.id})
			.expect(404)
			.execute();
	});

	it('checks the input against the command', async () => {
		const {owner, guild, systemChannel} = await setupTestGuildWithMembers(harness, 0);
		const required = await createCommand(owner.token, guild.id).execute();
		const none = await createCommand(owner.token, guild.id, {...TUCK, name: 'vanish', input_mode: 'none'}).execute();
		await runCommand(owner.token, systemChannel.id, required.id, {})
			.expect(400, 'GUILD_COMMAND_INPUT_INVALID')
			.execute();
		await runCommand(owner.token, systemChannel.id, none.id, {input: 'x'})
			.expect(400, 'GUILD_COMMAND_INPUT_INVALID')
			.execute();
		await runCommand(owner.token, systemChannel.id, required.id, {input: 'two\nlines'}).expect(400).execute();
	});

	it("works in another community's channel, unless Use External Commands is off there", async () => {
		const {owner, members, guild} = await setupTestGuildWithMembers(harness, 1);
		const member = members[0]!;
		const command = await createCommand(owner.token, guild.id).execute();

		const other = await createGuild(harness, member.token, 'Elsewhere');
		const otherChannel = await getChannel(harness, member.token, other.system_channel_id!);
		const outsider = await createTestAccount(harness);
		await acceptInvite(
			harness,
			outsider.token,
			(await createChannelInvite(harness, member.token, otherChannel.id)).code,
		);

		const message = await runCommand(member.token, otherChannel.id, command.id, {input: 'everyone'}).execute();
		expect(message.command?.guild_id).toBe(guild.id);

		await updateRole(harness, member.token, other.id, other.id, {
			permissions: (DEFAULT_PERMISSIONS & ~Permissions.USE_EXTERNAL_COMMANDS).toString(),
		});
		await acceptInvite(harness, owner.token, (await createChannelInvite(harness, member.token, otherChannel.id)).code);
		await runCommand(owner.token, otherChannel.id, command.id, {input: 'x'}).expect(403).execute();
	});

	it('works in a DM with someone who shares no community, but not for non-members', async () => {
		const {owner, guild} = await setupTestGuildWithMembers(harness, 0);
		const command = await createCommand(owner.token, guild.id).execute();
		const friend = await createTestAccount(harness);
		await createFriendship(harness, owner, friend);
		const dm = await createDmChannel(harness, owner.token, friend.userId);

		const message = await runCommand(owner.token, dm.id, command.id, {input: `<@${friend.userId}>`}).execute();
		expect(message.command?.name).toBe('tuck');

		await runCommand(friend.token, dm.id, command.id, {input: 'x'}).expect(404, 'UNKNOWN_GUILD_COMMAND').execute();
	});

	it("lists the commands of all of a user's communities, without templates", async () => {
		const {owner, guild} = await setupTestGuildWithMembers(harness, 0);
		const second = await createGuild(harness, owner.token, 'Second');
		await createCommand(owner.token, guild.id).execute();
		await createCommand(owner.token, second.id, {...TUCK, name: 'hug'}).execute();
		const outsider = await createTestAccount(harness);

		const mine = await createBuilder<Array<GuildCommandResponse>>(harness, owner.token)
			.get('/users/@me/guild-commands')
			.execute();
		expect(mine.map((command) => command.name).sort()).toEqual(['hug', 'tuck']);
		expect(mine.every((command) => command.template === undefined)).toBe(true);

		const theirs = await createBuilder<Array<GuildCommandResponse>>(harness, outsider.token)
			.get('/users/@me/guild-commands')
			.execute();
		expect(theirs).toEqual([]);
	});

	it('turns Use External Commands on once for existing @everyone roles', async () => {
		const {owner, guild} = await setupTestGuildWithMembers(harness, 0);
		const without = (DEFAULT_PERMISSIONS & ~Permissions.USE_EXTERNAL_COMMANDS).toString();
		await updateRole(harness, owner.token, guild.id, guild.id, {permissions: without});
		const deps = {
			guildRepository: getGuildRepository(),
			gatewayService: getGatewayService(),
			instanceConfigRepository: getInstanceConfigRepository(),
		};
		const everyone = async () =>
			(await getGuildRepository().listRoles(createGuildID(BigInt(guild.id)))).find(
				(role) => role.id.toString() === guild.id,
			);

		const dispatch = vi.spyOn(NoopGatewayService.prototype, 'dispatchGuild');
		expect(await backfillUseExternalCommands(deps)).toEqual({ran: true, updated: 1});
		expect((await everyone())!.permissions & Permissions.USE_EXTERNAL_COMMANDS).toBe(Permissions.USE_EXTERNAL_COMMANDS);
		expect(dispatch).toHaveBeenCalledWith(expect.objectContaining({event: 'GUILD_ROLE_UPDATE'}));

		await updateRole(harness, owner.token, guild.id, guild.id, {permissions: without});
		expect(await backfillUseExternalCommands(deps)).toEqual({ran: false, updated: 0});
		expect((await everyone())!.permissions & Permissions.USE_EXTERNAL_COMMANDS).toBe(0n);
	});

	it('defaults Use External Commands on for @everyone, and Manage Commands is elevated', () => {
		expect(DEFAULT_PERMISSIONS & Permissions.USE_EXTERNAL_COMMANDS).toBe(Permissions.USE_EXTERNAL_COMMANDS);
		expect(DEFAULT_PERMISSIONS & Permissions.CREATE_COMMANDS).toBe(0n);
	});
});
