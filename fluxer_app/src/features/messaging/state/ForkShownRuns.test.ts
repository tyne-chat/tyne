// SPDX-License-Identifier: AGPL-3.0-or-later
// @vitest-environment happy-dom

// One message, in random orders of everything that can happen to it (tyne-chat/tyne#1405): once nothing is on its way
// any more, the app must show what the server has. The server is played here, by the rules of formal/tla/Shown.tla;
// the event handlers, the commands (send, edit, load), the send queue and the message store are the real ones.
//
// With SHOWN_OUT=<folder> it also writes down every step, as <folder>/web.tla, for `formal/run.sh runs`, which says
// whether the model allows what the app did. SHOWN_RUNS and SHOWN_SEED choose how many runs, and which.
// tyne-mobile has the same for the phone: chat_view_model_shown_runs_fork_test.dart.

import {mkdirSync, writeFileSync} from 'node:fs';
import {expect, it, vi} from 'vitest';

interface Call {
	body: Record<string, unknown> | undefined;
	answer: (body: unknown) => void;
	refuse: () => void;
}

const net = vi.hoisted(() => ({calls: [] as Array<unknown>, selected: ''}));

vi.mock('@app/app/I18n', () => ({default: {_: (d: {message?: string}) => d.message ?? '', locale: 'en'}}));
vi.mock('@lingui/core/macro', () => {
	const descriptor = (value: unknown): unknown => (typeof value === 'string' ? {message: value} : value);
	return {msg: descriptor, t: descriptor, plural: () => '', select: () => '', selectOrdinal: () => ''};
});
vi.mock('@lingui/react/macro', () => ({
	Trans: () => null,
	useLingui: () => ({i18n: {_: (d: {message?: string}) => d.message ?? '', locale: 'en'}}),
}));
vi.mock('@app/features/platform/transport/RestTransport', () => {
	const request = (_url: string, options?: {body?: Record<string, unknown>}) =>
		new Promise((resolve, reject) => {
			net.calls.push({
				body: options?.body,
				answer: (body: unknown) => resolve({ok: true, status: 200, body}),
				refuse: () => reject(new Error('refused')),
			});
		});
	return {http: {get: request, post: request, patch: request, delete: request, put: request, configure: vi.fn()}};
});
vi.mock('@app/features/gateway/transport/GatewaySessionPool', () => ({
	default: {foregroundConnection: {isReady: true, isConnected: true, connectionEpoch: 1, socket: null}, sessions: []},
}));
vi.mock('@app/features/navigation/state/SelectedChannel', () => ({
	default: {
		get currentChannelId() {
			return net.selected;
		},
		selectedChannelIds: new Map<string, string>(),
	},
}));
vi.mock('@app/features/channel/state/Channels', () => ({
	default: {
		getChannel: (id: string) => ({
			id,
			guildId: null,
			lastMessageId: null,
			isPrivate: () => true,
			isGuildText: () => false,
			rateLimitPerUser: 0,
		}),
		getPrivateChannels: () => [],
		handleMessageCreate: vi.fn(),
		handleThreadMessageDelete: vi.fn(),
	},
}));
vi.mock('@app/features/app/state/RuntimeConfig', () => ({
	default: {
		localInstanceDomain: 'local',
		isSelfHosted: () => false,
		inviteUrlBase: 'https://invite.test',
		getSnapshotOrNull: () => null,
	},
}));
vi.mock('@app/features/auth/state/Authentication', () => ({default: {currentUserId: '1546500000000000005'}}));
vi.mock('@app/features/relationship/state/Relationships', () => ({default: {isBlocked: () => false}}));
vi.mock('@app/features/user/state/Users', () => ({
	default: {cacheUsers: () => {}, getUser: () => null, getCurrentUser: () => null, currentUser: null},
}));
vi.mock('@app/features/messaging/state/MessageReactions', () => ({
	default: {
		hydrateMessageReactions: () => {},
		replaceMessageReactions: () => {},
		getMessageReactions: () => [],
		handleMessageDelete: () => {},
	},
}));
// Stores that the events tell too, and that have no part in what the list shows.
const deaf = vi.hoisted(() => () => ({default: new Proxy({}, {get: () => () => undefined})}));
vi.mock('@app/features/guild/state/GuildReadState', deaf);
vi.mock('@app/features/notification/state/MentionFeed', deaf);
vi.mock('@app/features/read_state/state/ReadStates', deaf);
vi.mock('@app/features/threads/state/ChannelThreads', deaf);
vi.mock('@app/features/ui/state/Notification', deaf);
vi.mock('@app/features/voice/state/CallState', deaf);
vi.mock('@app/features/voice/utils/VoiceTtsUtils', deaf);
vi.mock('@app/features/forum/state/ForumPosts', deaf);
vi.mock('@app/features/channel/state/ChannelPins', deaf);
vi.mock('@app/features/favorites/commands/BookmarkCommands', () => ({markMessagesGone: () => {}}));

const {default: Messages} = await import('@app/features/messaging/state/MessagingMessages');
const {default: MessageQueue} = await import('@app/features/messaging/state/MessageQueue');
const {ChannelMessages} = await import('@app/features/messaging/state/ChannelMessages');
const MessageCommands = await import('@app/features/messaging/commands/MessageCommands');
const {newLocalMessageId} = await import('@app/features/messaging/utils/ForkLocalMessageId');
const {handleMessageCreate} = await import('@app/features/messaging/events/MessageCreate');
const {handleMessageUpdate} = await import('@app/features/messaging/events/MessageUpdate');
const {handleMessageDelete} = await import('@app/features/messaging/events/MessageDelete');

import {fromTimestamp} from '@fluxer/snowflake/src/SnowflakeUtils';

const RUNS = Number(process.env.SHOWN_RUNS ?? 2000);
const SEED = Number(process.env.SHOWN_SEED ?? 1);
const OUT = process.env.SHOWN_OUT;
// As in formal/tla/trace-web.cfg: how often the message changes, and how many requests the app makes.
const CHANGES = 5;
const REQUESTS = 5;
const T0 = Date.parse('2026-12-27T20:00:00.000Z');

type Kind = 'send' | 'edit' | 'embed' | 'pin' | 'delete';

/** The message after `v` changes, of which number `text` last touched its text. */
interface Copy {
	v: number;
	text: number;
	there: boolean;
	pinned: boolean;
	nonce: string | null;
}

/** A change that is stored and not announced yet: the version it made, and the copy it will announce. */
interface Due {
	made: Copy;
	copy: Copy;
	by: Request | null;
	read: boolean;
}

interface Request {
	number: number;
	kind: 'page' | 'send' | 'edit';
	stage: 'asked' | 'stored' | 'answered' | 'done';
	copy: Copy;
	call: Call;
	done: Promise<unknown>;
}

const NOTHING: Copy = {v: 0, text: 0, there: false, pinned: false, nonce: null};
const context = {} as never;

/** Mulberry32: the same numbers for the same seed. */
function random(seed: number): () => number {
	let state = seed >>> 0;
	return () => {
		state = (state + 0x6d2b79f5) >>> 0;
		let t = state;
		t = Math.imul(t ^ (t >>> 15), t | 1);
		t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
}

/** The request that the app makes now, which takes it a few promises. */
async function nextCall(kind: string): Promise<Call> {
	for (let turn = 0; turn < 1000 && net.calls.length === 0; turn++) await Promise.resolve();
	const call = net.calls.shift();
	if (!call) throw new Error(`the app never asked for the ${kind}`);
	return call as Call;
}

/** Lets the promises that hang on an answer run. */
async function settle(): Promise<void> {
	for (let turn = 0; turn < 50; turn++) await Promise.resolve();
}

interface Run {
	lines: Array<string>;
	/** Nothing was on its way any more, and the channel was open. */
	rested: boolean;
	/** What was wrong on the screen then. */
	wrong: string | null;
}

async function play(number: number, lines: Array<string>): Promise<Omit<Run, 'lines'>> {
	const next = random(SEED * 100_000 + number);
	const channel = fromTimestamp(T0 + number * 1000);
	const id = fromTimestamp(T0 + 5_000_000_000 + number * 1000);
	// A long loss of the connection, and sends that carry a file, which take another way through the app.
	const mayBreak = next() < 0.4;
	const withFile = next() < 0.25;

	let row = NOTHING;
	let due: Array<Due> = [];
	let live: Array<Copy> = [];
	let online = true;
	let breaks = 0;
	const requests: Array<Request> = [];

	const wire = (copy: Copy): Record<string, unknown> => ({
		id,
		channel_id: channel,
		author: {
			id: '1546500000000000005',
			username: 'me',
			discriminator: '0001',
			global_name: null,
			avatar: null,
			avatar_color: null,
			flags: 0,
		},
		type: 0,
		flags: 0,
		pinned: copy.pinned,
		mention_everyone: false,
		tts: false,
		content: `text ${copy.text}`,
		timestamp: new Date(T0).toISOString(),
		edited_timestamp: copy.text > 1 ? new Date(T0 + copy.text * 1000).toISOString() : null,
		mentions: [],
		mention_roles: [],
		attachments: [],
		// Says which copy it is, and has to come and go with the rest of the message.
		embeds: [{type: 'rich', title: `v${copy.v}`}],
		nonce: copy.nonce,
		version: copy.v,
	});
	const earlier = {...wire(NOTHING), id: fromTimestamp(T0 - 60_000), content: 'earlier', embeds: []};

	const possible = (kind: Kind): boolean => {
		if (row.v >= CHANGES) return false;
		if (kind === 'send') return row.v === 0;
		if (!row.there || due.some((change) => change.made.v === 1)) return false;
		return kind !== 'embed' || !due.some((change) => change.made.v === row.text);
	};
	const store = (kind: Kind, by: Request | null, nonce: string | null = null): void => {
		row = {
			v: row.v + 1,
			text: kind === 'send' || kind === 'edit' ? row.v + 1 : row.text,
			there: kind !== 'delete',
			pinned: kind === 'pin' ? !row.pinned : row.pinned,
			nonce: nonce ?? row.nonce,
		};
		if (kind !== 'embed') due.push({made: row, copy: row, by, read: false});
		else if (online) live.push(row);
	};

	const screen = (): {open: boolean; copy: Copy; pending: boolean} => {
		const messages = ChannelMessages.get(channel);
		if (!messages?.ready) return {open: false, copy: NOTHING, pending: false};
		const pending = messages.toArray().some((message) => message.id !== id && message.content !== 'earlier');
		const message = messages.get(id);
		if (!message) return {open: true, copy: NOTHING, pending};
		const v = Number(message.embeds[0]?.title?.slice(1));
		return {open: true, copy: {...NOTHING, v, text: Number(message.content.slice(5)), there: true}, pending};
	};
	const line = (step: string, detail = ''): void => {
		const {open, copy} = screen();
		const seen = `[v |-> ${copy.v}, text |-> ${copy.text}, there |-> ${tla(copy.there)}]`;
		lines.push(`[o |-> "${step}"${detail}, open |-> ${tla(open)}, seen |-> ${seen}]`);
	};
	const ask = async (kind: Request['kind'], start: () => unknown): Promise<void> => {
		const done = Promise.resolve(start());
		const call = await nextCall(kind);
		requests.push({number: requests.length + 1, kind, stage: 'asked', copy: NOTHING, call, done});
	};

	Messages.handleSessionInvalidated();
	net.calls.length = 0;
	net.selected = channel;

	for (;;) {
		const out = requests.filter((request) => request.stage !== 'done');
		const isOut = (kind: Request['kind']) => out.some((request) => request.kind === kind);
		// One request stays free for the page that the app asks for after a loss of the connection.
		const room = requests.length < REQUESTS - (mayBreak && breaks === 0 ? 1 : 0) - (online ? 0 : 1);
		const now = screen();
		const acts: Array<() => Promise<void> | void> = [];

		for (const kind of ['send', 'edit', 'embed', 'pin', 'delete'] as const) {
			if (!possible(kind) || (kind === 'send' && isOut('send')) || (kind === 'delete' && next() > 0.4)) continue;
			acts.push(() => {
				store(kind, null);
				line('change', `, k |-> "${kind}"`);
			});
		}
		for (const change of due) {
			// A send and an edit read the message again before they announce it, and other changes may come in between.
			if (!change.read && change.made.there && change.made.v === change.made.text) {
				acts.push(() => {
					change.read = true;
					if (row.there) change.copy = row;
					if (change.by) change.by.copy = change.copy;
					line('reread', `, v |-> ${change.made.v}`);
				});
			} else {
				acts.push(() => {
					due = due.filter((other) => other !== change);
					if (online) live.push(change.copy);
					if (change.by) change.by.stage = 'answered';
					line('announce', `, v |-> ${change.made.v}`);
				});
			}
		}
		if (room && online && !isOut('page')) {
			acts.push(async () => {
				await ask('page', () => MessageCommands.fetchMessages(channel, null, null, 50));
				line('ask', ', k |-> "page"');
			});
		}
		if (room && now.open && row.v === 0 && !isOut('send')) {
			acts.push(async () => {
				const nonce = newLocalMessageId();
				const pending = {...wire(NOTHING), id: nonce, nonce, content: 'text 1', embeds: [], state: 'SENDING'};
				MessageCommands.createOptimistic(channel, pending as never);
				const params = {content: 'text 1', nonce, hasAttachments: withFile} as never;
				await ask('send', () => MessageCommands.send(channel, params));
				line('ask', ', k |-> "send"');
			});
		}
		if (room && now.copy.there && row.v < CHANGES) {
			acts.push(async () => {
				await ask('edit', () => MessageCommands.edit(channel, id, 'new text'));
				line('ask', ', k |-> "edit"');
			});
		}
		for (const request of out) {
			const which = `, r |-> ${request.number}`;
			const {kind, call, done} = request;
			if (request.stage === 'asked' && kind === 'page') {
				acts.push(() => {
					Object.assign(request, {copy: row, stage: 'answered'});
					line('serve', which);
				});
			} else if (request.stage === 'asked' && kind !== 'page' && possible(kind)) {
				acts.push(() => {
					store(kind, request, kind === 'send' ? String(call.body?.nonce) : null);
					Object.assign(request, {copy: row, stage: 'stored'});
					line('serve', which);
				});
			}
			if (request.stage === 'asked' && kind === 'edit' && (!possible('edit') || next() < 0.15)) {
				acts.push(async () => {
					call.refuse();
					await done;
					await settle();
					request.stage = 'done';
					line('refuse', which);
				});
			}
			if (request.stage === 'answered') {
				acts.push(async () => {
					const message = request.copy.there ? [wire(request.copy)] : [];
					call.answer(kind === 'page' ? [...message, earlier] : message[0]);
					await done;
					await settle();
					request.stage = 'done';
					line('answer', which);
				});
			}
		}
		if (live.length > 0) {
			acts.push(() => {
				const copy = live.shift()!;
				if (!copy.there) handleMessageDelete({id, channel_id: channel}, context);
				else if (copy.v === 1) handleMessageCreate(wire(copy) as never, context);
				else handleMessageUpdate(wire(copy) as never, context);
				line('hear');
			});
		}
		if (mayBreak && online && breaks === 0 && next() < 0.15) {
			acts.push(() => {
				online = false;
				breaks += 1;
				live = [];
				line('break');
			});
		}
		if (!online) {
			acts.push(async () => {
				online = true;
				// What GatewayReady.ts does for a new session. A page that was asked for before is given up.
				for (const request of out) if (request.kind === 'page') request.stage = 'done';
				await ask('page', () => {
					Messages.handleSessionInvalidated();
					Messages.handleGatewayReady();
				});
				line('reconnect');
			});
		}

		if (acts.length === 0) {
			const right =
				now.copy.there === row.there && (!row.there || (now.copy.v === row.v && now.copy.text === row.text));
			let wrong: string | null = null;
			if (!right) {
				wrong = `shows v${now.copy.v} (${now.copy.there}), the server has v${row.v} (${row.there})`;
			} else if (now.pending) {
				wrong = 'still shows the pending copy';
			}
			return {rested: now.open, wrong: now.open ? wrong : null};
		}
		await acts[Math.floor(next() * acts.length)]!();
	}
}

const tla = (value: boolean): string => (value ? 'TRUE' : 'FALSE');

it('shows what the server has once nothing is on its way, in any order', async () => {
	vi.spyOn(console, 'error').mockImplementation(() => {});
	// The runs send more often than a person may, and have uploaded their files already.
	vi.spyOn(MessageQueue, 'consumeLocalSendReservation').mockReturnValue(true);
	vi.spyOn(MessageQueue, 'prepareAttachmentsForSend').mockResolvedValue({attachments: [], files: []} as never);

	const runs: Array<Run> = [];
	for (let number = 1; number <= RUNS; number++) {
		const lines: Array<string> = [];
		try {
			runs.push({lines, ...(await play(number, lines))});
		} catch (error) {
			// Its requests are still out and would get in the way of the next runs.
			runs.push({lines, rested: false, wrong: `${(error as Error).message}; the runs after it did not take place`});
			break;
		}
	}

	if (OUT) {
		const traces = runs.map((run) => `<<\n  ${run.lines.join(',\n  ')}>>`).join(',\n');
		mkdirSync(OUT, {recursive: true});
		writeFileSync(
			`${OUT}/web.tla`,
			`---- MODULE Traces ----\n\\* model: web\nEXTENDS Naturals\nTraces == <<\n${traces}\n>>\n====\n`,
		);
	}
	const wrong = runs.flatMap((run, index) => (run.wrong ? [`run ${index + 1} of seed ${SEED}: ${run.wrong}`] : []));
	expect(wrong).toEqual([]);
	expect(runs.filter((run) => run.rested).length, 'runs that opened the channel').toBeGreaterThan(RUNS / 2);
}, 600_000);
