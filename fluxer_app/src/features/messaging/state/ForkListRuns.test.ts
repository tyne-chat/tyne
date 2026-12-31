// SPDX-License-Identifier: AGPL-3.0-or-later
// @vitest-environment happy-dom

// One message and a list that asks for it by itself, a channel's pins or my mentions, in random orders of everything that can
// happen to them (tyne-chat/tyne#1412): once nothing is on its way any more, the list must have what the server has. The server
// is played here, by the rules of formal/tla/Lists.tla; the event handlers, the commands and the lists are the real ones.
//
// With SHOWN_OUT=<folder> it also writes down every step, as <folder>/web-pins.tla and web-mentions.tla, for
// `formal/run.sh runs`. SHOWN_RUNS and SHOWN_SEED choose how many runs, and which. ForkShownRuns.test.ts has the same for
// the channel itself.

import {mkdirSync, writeFileSync} from 'node:fs';
import {
	type Call,
	CHANNEL,
	ChannelPins,
	ChannelPinsCommands,
	FOX,
	forkForgetDeletedMessages,
	handleChannelPinsUpdate,
	handleMessageCreate,
	handleMessageDelete,
	handleMessageDeleteBulk,
	handleMessageUpdate,
	ME,
	MentionFeed,
	net,
	newSession,
	RecentMentionCommands,
	settle,
	wireMessage,
} from '@app/features/messaging/state/__fixtures__/AnsweredListsTestBootstrap';

import {MAX_MESSAGES_PER_CHANNEL} from '@fluxer/constants/src/LimitConstants';
import type {Message as WireMessage} from '@fluxer/schema/src/domains/message/MessageResponseSchemas';
import {fromTimestamp, extractTimestamp as sentAt} from '@fluxer/snowflake/src/SnowflakeUtils';
import {expect, it} from 'vitest';

const RUNS = Number(process.env.SHOWN_RUNS ?? 2000);
const SEED = Number(process.env.SHOWN_SEED ?? 1);
const OUT = process.env.SHOWN_OUT;
// As in formal/tla/trace-web-pins.cfg: how often the message changes.
const CHANGES = 5;
/** A run has forty steps at most, unless the app keeps on asking. */
const LONGEST = 200;
const T0 = Date.parse('2026-12-27T20:00:00.000Z');
const HOUR = 3_600_000;

type List = 'pins' | 'mentions';
type Kind = 'send' | 'edit' | 'embed' | 'pin' | 'delete';
/** What is further down than the list is loaded: nothing, other messages, or the message too. */
type Beyond = 'nothing' | 'others' | 'it';

/** The message after `v` changes, of which number `text` last touched its text. */
interface Copy {
	v: number;
	text: number;
	there: boolean;
	pinned: boolean;
}

/** A change that is stored and not announced yet: the version it made, and the copy it will announce. */
interface Due {
	kind: Kind;
	made: Copy;
	copy: Copy;
	/** The message was read again, or the pins were announced. */
	read: boolean;
	unpins: boolean;
}

type News = 'pins' | {copy: Copy; bulk: boolean};

interface Request {
	call: Call;
	more: boolean;
	answer: {copy: Copy; next: Beyond} | null;
}

const NOTHING: Copy = {v: 0, text: 0, there: false, pinned: false};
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

/** The list as the app has it, and the view that asks for it as `ChannelPinsContent` and `RecentMentionsPage` do. */
const APPS = {
	pins: {
		entries: () => ChannelPins.getPins(CHANNEL).map((pin) => pin.message),
		loaded: () => ChannelPins.isFetched(CHANNEL),
		/** The view's effect runs when one of these has changed. */
		watches: () => `${ChannelPins.isFetched(CHANNEL)} ${ChannelPins.getIsLoading(CHANNEL)}`,
		asks: () => !ChannelPins.isFetched(CHANNEL) && !ChannelPins.getIsLoading(CHANNEL),
		fetch: () => ChannelPinsCommands.fetch(CHANNEL),
		loadMore: () => ChannelPinsCommands.loadMore(CHANNEL),
		page: (messages: Array<WireMessage>, hasMore: boolean): unknown => ({
			items: messages.map((message) => ({message, pinned_at: new Date(sentAt(message.id)).toISOString()})),
			has_more: hasMore,
		}),
	},
	mentions: {
		entries: () => MentionFeed.recentMentions,
		loaded: () => MentionFeed.fetched,
		watches: () => `${MentionFeed.fetched}`,
		asks: () => !MentionFeed.fetched,
		fetch: () => RecentMentionCommands.fetch(),
		loadMore: () => RecentMentionCommands.loadMore(),
		page: (messages: Array<WireMessage>): unknown => messages,
	},
} as const;

const tla = (value: boolean): string => (value ? 'TRUE' : 'FALSE');

/** Plays one run, writes its steps into `lines`, and tells what was wrong with the list at the end. */
async function play(list: List, number: number, lines: Array<string>): Promise<string | null> {
	const next = random(SEED * 100_000 + number);
	const app = APPS[list];
	const sent = T0 + number * 1000;
	const id = fromTimestamp(sent);
	const mayBreak = next() < 0.4;

	let row = NOTHING;
	let due: Array<Due> = [];
	let live: Array<News> = [];
	let online = true;
	let breaks = 0;
	/** The message is on the server's list, as far as that depends on a worker. */
	let filed = list === 'pins';
	let open = false;
	let closes = 0;
	let watched = '';
	let beyond = 'nothing' as Beyond;
	/** The request that counts, and those that do not any more. */
	let request: Request | null = null;
	const overtaken: Array<Request> = [];

	const wire = (copy: Copy): WireMessage =>
		wireMessage(id, {
			content: `text ${copy.text}`,
			edited_timestamp: copy.text > 1 ? new Date(sent + copy.text * 1000).toISOString() : null,
			pinned: copy.pinned,
			mentions: list === 'mentions' ? [{id: ME, username: 'me'}] : [],
			version: copy.v,
			// They say which copy it is, and have to come and go with the rest of the message.
			embeds: [{type: 'rich', title: `v${copy.v}`}],
			...(copy.v % 2 === 1 ? {subprofile: FOX} : {}),
		});
	const others = (count: number, at: (index: number) => number): Array<WireMessage> =>
		Array.from({length: count}, (_, index) => wireMessage(fromTimestamp(at(index)), {pinned: true, version: 1}));
	const onServer = () => row.there && filed && (list === 'mentions' || row.pinned);
	const pageFor = ({more, answer}: Request): unknown => {
		const {copy, next: beyondIt} = answer!;
		const message = copy.there ? [wire(copy)] : [];
		if (more) return app.page([...message, ...others(1, () => sent - 1000 * HOUR)], false);
		// The app takes a page of mentions for the last one unless it is full.
		const length = beyondIt === 'nothing' || list === 'pins' ? 2 : MAX_MESSAGES_PER_CHANNEL;
		const rest =
			beyondIt === 'it'
				? others(length, (index) => sent + (length - index) * HOUR)
				: others(length - message.length, (index) => sent - (index + 1) * HOUR);
		return app.page([...message, ...rest], beyondIt !== 'nothing');
	};

	const seen = (): Copy => {
		const [message, second] = app.entries().filter((entry) => entry.id === id);
		if (second) throw new Error('the list has the message twice');
		if (!message) return NOTHING;
		const v = Number(message.embeds[0]?.title?.slice(1));
		if ((message.subprofile != null) !== (v % 2 === 1)) throw new Error('the list mixes two copies');
		return {...NOTHING, v, text: Number(message.content.slice(5)), there: true};
	};
	/** What React does after every change. */
	const look = (): void => {
		if (!open || app.watches() === watched) return;
		watched = app.watches();
		if (app.asks()) void app.fetch();
	};
	const step = async (name: string, detail: string, act: () => void): Promise<void> => {
		act();
		look();
		await settle();
		look();
		for (const call of net.calls.splice(0)) {
			if (request) overtaken.push(request);
			request = {call, more: name === 'more', answer: null};
		}
		const {v, text, there} = seen();
		lines.push(
			`[o |-> "${name}"${detail}, open |-> ${tla(open)}, loaded |-> ${tla(app.loaded())}, ` +
				`seen |-> [v |-> ${v}, text |-> ${text}, there |-> ${tla(there)}]]`,
		);
	};
	/** The list is empty, and the answer that it waits for does not count any more. */
	const emptied = (): void => {
		beyond = 'nothing';
		if (request) overtaken.push(request);
		request = null;
	};

	const possible = (kind: Kind): boolean => {
		if (row.v >= CHANGES) return false;
		if (kind === 'send') return row.v === 0;
		if (!row.there || due.some((change) => change.kind === 'send')) return false;
		return kind !== 'embed' || !due.some((change) => change.made.v === row.text);
	};
	const store = (kind: Kind): void => {
		const unpins = kind === 'delete' && row.pinned;
		row = {
			v: row.v + 1,
			text: kind === 'send' || kind === 'edit' ? row.v + 1 : row.text,
			there: kind !== 'delete',
			pinned: kind === 'pin' ? !row.pinned : row.pinned,
		};
		if (kind !== 'embed') due.push({kind, made: row, copy: row, read: false, unpins});
		else if (online) live.push({copy: row, bulk: false});
	};
	const tell = (...news: Array<News>): void => {
		if (online) live.push(...news);
	};
	const hear = (news: News): void => {
		if (news === 'pins') {
			emptied();
			handleChannelPinsUpdate({channel_id: CHANNEL, last_pin_timestamp: null}, context);
		} else if (news.copy.v === 1) handleMessageCreate(wire(news.copy), context);
		else if (news.copy.there) handleMessageUpdate(wire(news.copy), context);
		else if (news.bulk) handleMessageDeleteBulk({ids: [id], channel_id: CHANNEL}, context);
		else handleMessageDelete({id, channel_id: CHANNEL}, context);
	};

	newSession();
	forkForgetDeletedMessages();
	net.calls.length = 0;

	for (;;) {
		const acts: Array<() => Promise<void>> = [];
		const may = (name: string, detail: string, act: () => void) => acts.push(() => step(name, detail, act));

		for (const kind of ['send', 'edit', 'embed', 'pin', 'delete'] as const) {
			if (!possible(kind) || (kind === 'delete' && next() > 0.3)) continue;
			may('change', `, k |-> "${kind}"`, () => store(kind));
		}
		if (row.v > 0 && !filed) {
			may('file', '', () => {
				filed = true;
			});
		}
		for (const change of due) {
			const which = `, v |-> ${change.made.v}`;
			const announced = () => {
				due = due.filter((other) => other !== change);
			};
			if (!change.read && (change.kind === 'send' || change.kind === 'edit')) {
				// A send and an edit read the message again before they announce it.
				may('reread', which, () => {
					change.read = true;
					if (row.there) change.copy = row;
				});
			} else if (list === 'pins' && change.kind === 'pin' && !change.read) {
				may('pins', which, () => {
					change.read = true;
					tell('pins');
				});
			} else if (list === 'pins' && change.unpins && next() < 0.7) {
				may('pins', which, () => {
					announced();
					tell({copy: change.copy, bulk: false}, 'pins');
				});
			} else {
				may('announce', which, () => {
					announced();
					tell({copy: change.copy, bulk: change.unpins || next() < 0.3});
				});
			}
		}
		if (live.length > 0) may('hear', '', () => hear(live.shift()!));

		const isFree = !request && (app.loaded() || !open);
		if (online && !open) {
			may('open', '', () => {
				open = true;
				watched = '';
			});
		}
		if (open && closes < 2) {
			may('close', '', () => {
				open = false;
				closes += 1;
			});
		}
		if (online && open && isFree && beyond !== 'nothing') may('more', '', () => void app.loadMore());
		const asked = request as Request | null;
		if (asked && !asked.answer) {
			const isOld =
				!due.some((change) => change.kind === 'send') && !live.some((news) => news !== 'pins' && news.copy.v === 1);
			const mayBeBeyond = onServer() && (list === 'pins' || isOld);
			const choices: Array<Beyond> = asked.more ? ['nothing'] : ['nothing', 'others'];
			if (!asked.more && mayBeBeyond) choices.push('it');
			for (const choice of choices) {
				may('serve', `, next |-> "${choice}"`, () => {
					const has = onServer() && choice !== 'it' && (!asked.more || beyond === 'it');
					asked.answer = {copy: has ? row : NOTHING, next: choice};
				});
			}
		}
		if (asked?.answer) {
			may('answer', '', () => {
				beyond = asked.answer!.next;
				request = null;
				asked.call.answer(pageFor(asked));
			});
		}
		for (const late of overtaken) {
			may('late', '', () => {
				overtaken.splice(overtaken.indexOf(late), 1);
				late.answer ??= {copy: onServer() ? row : NOTHING, next: 'nothing'};
				late.call.answer(pageFor(late));
			});
		}
		if (mayBreak && online && breaks === 0 && next() < 0.15) {
			may('break', '', () => {
				online = false;
				breaks += 1;
				live = [];
			});
		}
		// By the time the app is back, the server has filed what was sent meanwhile.
		if (!online && (row.v === 0 || filed)) {
			may('reconnect', '', () => {
				online = true;
				emptied();
				newSession();
			});
		}

		if (acts.length === 0) {
			if (!app.loaded()) return 'the list waits for nothing';
			const has = seen();
			if (has.there && (has.v !== row.v || !onServer()))
				return `it has v${has.v}, the server v${row.v} (${onServer()})`;
			if (has.there && beyond === 'it') return 'it has the message above its place';
			if (!has.there && onServer() && beyond !== 'it') return `it lacks v${row.v}`;
			return null;
		}
		if (lines.length === LONGEST) return 'it does not come to rest';
		await acts[Math.floor(next() * acts.length)]!();
	}
}

it.each(['pins', 'mentions'] as const)(
	'%s have what the server has once nothing is on its way, in any order',
	async (list) => {
		const wrong: Array<string> = [];
		const runs: Array<Array<string>> = [];
		for (let number = 1; number <= RUNS; number++) {
			const lines: Array<string> = [];
			runs.push(lines);
			const problem = await play(list, number, lines).catch((error: Error) => error.message);
			if (problem) wrong.push(`run ${number} of seed ${SEED}: ${problem}`);
		}
		if (OUT) {
			const traces = runs.map((lines) => `<<\n  ${lines.join(',\n  ')}>>`).join(',\n');
			mkdirSync(OUT, {recursive: true});
			writeFileSync(
				`${OUT}/web-${list}.tla`,
				`---- MODULE Traces ----\n\\* model: web-${list}\nEXTENDS Naturals\nTraces == <<\n${traces}\n>>\n====\n`,
			);
		}
		expect(wrong).toEqual([]);
	},
	600_000,
);
