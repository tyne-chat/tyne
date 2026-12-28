// SPDX-License-Identifier: AGPL-3.0-or-later
// @vitest-environment happy-dom

// A channel's history, in random orders of everything that can happen to it (tyne-chat/tyne#1405): whatever happens,
// no message may be missing between two that are shown, or be out of order, or come back after its deletion. The server
// is played here; the event handlers, the commands and the message store are the real ones, with small pages so that a
// few messages are a long channel.
//
// With HISTORY_OUT=<file> it also writes down every step and what the window looks like after it, for
// `formal/history/run.sh runs`, which says whether the model that is proved there allows what the app did.
// HISTORY_RUNS and HISTORY_SEED choose how many runs, and which.

import {mkdirSync, writeFileSync} from 'node:fs';
import {dirname} from 'node:path';
import {
	type Call,
	ChannelMessages,
	calls,
	connection,
	hearCreate,
	hearDelete,
	ME,
	MessageCommands,
	Messages,
	setLastMessageId,
	settle,
	startOver,
	wireMessage,
} from '@app/features/messaging/state/__fixtures__/MessageListTestBootstrap';
import {newLocalMessageId} from '@app/features/messaging/utils/ForkLocalMessageId';
import Dimension from '@app/features/ui/state/Dimension';
import type {MessageId} from '@fluxer/schema/src/branded/WireIds';
import {fromTimestamp} from '@fluxer/snowflake/src/SnowflakeUtils';
import {afterEach, expect, it, vi} from 'vitest';

const sizes = vi.hoisted(() => ({
	MAX_MESSAGES_PER_CHANNEL: 4,
	MAX_LOADED_MESSAGES: 8,
	TRUNCATED_MESSAGE_VIEW_SIZE: 5,
	MAX_MESSAGE_CACHE_SIZE: 5,
}));
vi.mock('@fluxer/constants/src/LimitConstants', async (original) => ({...(await original<object>()), ...sizes}));

const RUNS = Number(process.env.HISTORY_RUNS ?? 1000);
const SEED = Number(process.env.HISTORY_SEED ?? 1);
const OUT = process.env.HISTORY_OUT;
const STEPS = 60;
/** The messages of a run are numbered in the order of their ids, as in the model. */
const MESSAGES = 16;
/** How many requests for pages can be out at once. */
const REQUESTS = 3;
const PAGE = sizes.MAX_MESSAGES_PER_CHANNEL;
const T0 = Date.parse('2026-12-28T20:00:00.000Z');

interface Page {
	number: number;
	call: Call;
	/** What the server read, the newest first; null as long as it has not. */
	read: Array<number> | null;
}

interface Send {
	nonce: string;
	call: Call;
	/** The message that the server made of it; null as long as it has not. */
	stored: number | null;
	/** The session that it was made in. */
	session: number;
}

/** News on its way to the app: a message was created, by a send with this nonce, or deleted. */
interface News {
	number: number;
	deleted: boolean;
	nonce: string | null;
}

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

type Window = InstanceType<typeof ChannelMessages>;

/** The two buffers beside the window, which are nobody else's business. */
interface Buffers {
	beforeBuffer: {messages: Array<{id: string}>; isBoundary: boolean};
	afterBuffer: {messages: Array<{id: string}>; isBoundary: boolean};
}

async function play(run: number, lines: Array<string>): Promise<string | null> {
	const next = random(SEED * 100_000 + run);
	const pick = <T>(list: ReadonlyArray<T>): T => list[Math.floor(next() * list.length)]!;
	const channel = fromTimestamp(T0 + run * 1000);
	const id = (number: number) => fromTimestamp(T0 + 5_000_000_000 + (run * MESSAGES + number) * 1000) as MessageId;
	const numbers = new Map(Array.from({length: MESSAGES}, (_, number) => [id(number) as string, number]));

	const used = new Set<number>();
	const server = new Set<number>();
	/** The deletions that the app has heard of. */
	const gone = new Set<number>();
	let live: Array<News> = [];
	const pages: Array<Page | null> = Array.from({length: REQUESTS}, () => null);
	/** The sends that are out. */
	let sends: Array<Send> = [];
	let lastTold = -1;

	const wire = (number: number, nonce: string | null = null) =>
		wireMessage(channel, id(number), nonce === null ? {} : {nonce, author: {...author, id: ME}});
	const channelMessages = () => ChannelMessages.get(channel);
	const numbersOf = (list: ReadonlyArray<{id: string}>) => list.flatMap((message) => numbers.get(message.id) ?? []);
	const shown = () => numbersOf(channelMessages()?.toArray() ?? []);

	/** The model does not know unsent messages in the buffers, where they take the place of others. */
	let isBeyondModel = false;
	const cut = (messages: ReadonlyArray<{id: string}>): void => {
		if (messages.some((message) => !numbers.has(message.id))) isBeyondModel = true;
	};
	/** One line: the model's steps, then the window's flags, what it shows, and its buffers. */
	const line = (...steps: Array<string>): void => {
		if (isBeyondModel) return;
		const window = channelMessages();
		const {beforeBuffer, afterBuffer} = (window ?? {
			beforeBuffer: {messages: [], isBoundary: false},
			afterBuffer: {messages: [], isBoundary: false},
		}) as unknown as Buffers;
		const flags = [
			window?.ready && 'ready',
			(window?.hasMoreBefore ?? true) && 'moreAbove',
			window?.hasMoreAfter && 'moreBelow',
			beforeBuffer.messages.length > 0 && beforeBuffer.isBoundary && 'aboveStart',
			afterBuffer.messages.length > 0 && afterBuffer.isBoundary && 'belowEnd',
		].filter(Boolean);
		const [above, below] = [numbersOf(beforeBuffer.messages), numbersOf(afterBuffer.messages)];
		lines.push([steps.join(', '), flags.join(' '), shown().join(' '), above.join(' '), below.join(' ')].join(' | '));
	};

	/** What is wrong with the window now: the theorems of the model, asked of the app itself. */
	const wrong = (): string | null => {
		const window = channelMessages();
		if (!window?.ready) return null;
		const list = shown();
		if (list.some((number, index) => index > 0 && number <= list[index - 1]!)) return `out of order: ${list}`;
		const back = list.find((number) => gone.has(number));
		if (back !== undefined) return `${back} was deleted and is shown in ${list}`;
		const first = window.hasMoreBefore ? (list[0] ?? MESSAGES) : 0;
		const last = window.hasMoreAfter ? (list.at(-1) ?? -1) : MESSAGES - 1;
		for (const number of server) {
			const isTold = !live.some((news) => news.number === number && !news.deleted);
			if (isTold && number >= first && number <= last && !list.includes(number))
				return `${number} is missing in ${list}`;
		}
		return null;
	};

	/** Takes the requests that the app has made since. Those for pages are steps of the model. */
	const asked = (): Array<string> =>
		calls.splice(0).flatMap((call) => {
			if (call.method === 'post') {
				sends.push({nonce: String(call.body?.nonce), call, stored: null, session: Messages.cacheGeneration});
				return [];
			}
			const number = pages.indexOf(null);
			if (number === -1) throw new Error('the app asked for a page that nobody expected');
			pages[number] = {number, call, read: null};
			const {before, after} = call.query;
			if (before) return `ask ${number} older ${numbers.get(String(before))}`;
			return after ? `ask ${number} newer ${numbers.get(String(after))}` : `ask ${number} whole 0`;
		});

	/** Does what makes the app ask for a page or look into its buffers, and writes down which it was. */
	const load = async (start: () => unknown): Promise<void> => {
		const [wasShown, wasReady] = [shown(), channelMessages()?.ready ?? false];
		const wasKept = channelMessages() !== undefined && channelMessages()!.length > 0;
		cached.length = 0;
		void start();
		await settle();
		const steps = asked();
		const window = channelMessages();
		const list = shown();
		if (cached.length > 0) line(...cachedStep(cached[0]!, wasShown, list));
		else if (wasKept && window?.length === 0) line('forget', ...steps);
		else if (wasReady && !window?.ready) line('reload', ...steps);
		else line(...steps);
	};
	const cachedStep = (kind: string, before: Array<number>, after: Array<number>): Array<string> => {
		if (kind === 'present') return [`present ${after[0]}`];
		const added = after.filter((number) => !before.includes(number));
		if (kind === 'jump' || added.length === 0) return [];
		return [kind === 'older' ? `drainAbove ${added[0]}` : `drainBelow ${added.at(-1)}`];
	};

	startOver(channel);
	for (const method of ['debug', 'log', 'info', 'warn', 'error'] as const) {
		vi.spyOn(console, method).mockImplementation(() => {});
	}
	/** What the app took from its buffers since `load` looked. */
	const cached: Array<string> = [];
	/** The page that is being answered, and whether the app has taken it. */
	let answering: {number: number; applied: boolean} | null = null;
	/** What a window is about to do; once it is committed, that was one step of the model. */
	let doing: ((before: Array<number>) => void) | null = null;
	const {prototype} = ChannelMessages;
	const {applyLoadedWindow, jumpToLiveEdge, drainBufferedSide, applyIncomingMessage} = prototype;
	const {trimOldest, trimNewest} = prototype;
	vi.spyOn(prototype, 'trimOldest').mockImplementation(function (this: Window, kept, deep) {
		cut(this.toArray().slice(0, Math.max(0, this.length - kept)));
		return trimOldest.call(this, kept, deep);
	});
	vi.spyOn(prototype, 'trimNewest').mockImplementation(function (this: Window, kept, deep) {
		cut(this.toArray().slice(kept));
		return trimNewest.call(this, kept, deep);
	});
	const buffered = (kind: string) => (before: Array<number>) => {
		if (answering === null) cached.push(kind);
		else line(...cachedStep(kind, before, shown()));
	};
	vi.spyOn(prototype, 'jumpToLiveEdge').mockImplementation(function (this: Window, limit) {
		doing = buffered('present');
		cut(this.toArray());
		return jumpToLiveEdge.call(this, limit);
	});
	vi.spyOn(prototype, 'drainBufferedSide').mockImplementation(function (this: Window, before, limit) {
		doing = buffered(before ? 'older' : 'newer');
		return drainBufferedSide.call(this, before, limit);
	});
	vi.spyOn(prototype, 'applyLoadedWindow').mockImplementation(function (this: Window, options) {
		doing = () => {
			answering!.applied = true;
			const added = options.isAfter ? 'Newer' : 'Whole';
			line(`apply${options.isBefore ? 'Older' : added} ${answering!.number}`);
		};
		return applyLoadedWindow.call(this, options);
	});
	vi.spyOn(prototype, 'applyIncomingMessage').mockImplementation(function (this: Window, message, fromTop) {
		const wasKept = this.has(message.id);
		if (answering !== null) doing = () => line(...(wasKept ? [] : [`placeAgain ${numbers.get(message.id)}`]));
		return applyIncomingMessage.call(this, message, fromTop);
	});
	const commit = ChannelMessages.commit;
	vi.spyOn(ChannelMessages, 'commit').mockImplementation((instance) => {
		const [before, now] = [shown(), doing];
		doing = null;
		const committed = commit.call(ChannelMessages, instance);
		now?.(before);
		return committed;
	});
	vi.spyOn(Dimension, 'channelPinnedToEnd').mockImplementation(() => pinned);
	let pinned = true;

	const post = (nonce: string | null = null, own = false): number => {
		const free = Array.from({length: MESSAGES}, (_, number) => number).filter((number) => !used.has(number));
		const later = free.filter((number) => number > Math.max(-1, ...used));
		// Mostly in the order of the ids. A gap is a message that is still being stored.
		const number =
			later.length > 0 && next() < 0.8 ? later[next() < 0.75 ? 0 : Math.min(1, later.length - 1)]! : pick(free);
		used.add(number);
		server.add(number);
		live.push({number, deleted: false, nonce});
		line(`post ${number} ${own}`);
		return number;
	};

	// Some of them are there before the app looks.
	for (let count = Math.floor(next() * 9); count > 0; count--) post();
	for (const {number} of live) lastTold = Math.max(lastTold, number);
	live = [];
	setLastMessageId(lastTold < 0 ? null : id(lastTold));
	line('newSession');

	for (let step = 0; step < STEPS; step++) {
		vi.setSystemTime(Date.now() + Math.floor(next() * 4000));
		pinned = next() < 0.5;
		const window = channelMessages();
		const free = pages.includes(null);
		const [first, last] = [window?.first()?.id, window?.last()?.id];
		const idle = free && window?.ready === true && !window.loadingMore;
		const acts: Array<() => Promise<void> | void> = [];
		const often = (times: number, act: () => Promise<void> | void) => {
			for (let time = 0; time < times; time++) acts.push(act);
		};

		if (used.size + sends.length < MESSAGES) often(2, () => void post());
		if (server.size > 0 && next() < 0.5) {
			acts.push(() => {
				const number = pick([...server]);
				server.delete(number);
				live.push({number, deleted: true, nonce: null});
				line(`delete ${number}`);
			});
		}
		if (live.length > 0 && connection.isConnected) {
			often(5, () => {
				// The gateway does not keep the order in which the messages were stored.
				const news = pick(
					live
						.slice(0, 3)
						.filter((one) => !one.deleted || !live.some((other) => other !== one && other.number === one.number)),
				);
				live = live.filter((other) => other !== news);
				if (news.deleted) {
					hearDelete(channel, id(news.number));
					gone.add(news.number);
					line(`hearDelete ${news.number}`);
					return;
				}
				lastTold = Math.max(lastTold, news.number);
				setLastMessageId(id(lastTold));
				hearCreate(wire(news.number, news.nonce));
				line(`hearCreate ${news.number}`);
			});
		}
		if (free) {
			if (!window?.ready) often(5, () => load(() => MessageCommands.fetchMessages(channel, null, null, PAGE)));
			if (next() < 0.3) acts.push(() => load(() => MessageCommands.fetchMessages(channel, null, null, PAGE)));
			if (next() < 0.5) acts.push(() => load(() => Messages.handleChannelSelect({channelId: channel})));
			if (used.size > 0) {
				const messageId = id(pick([...used]));
				acts.push(() => load(() => MessageCommands.jumpToMessage({channelId: channel, messageId})));
			}
			if (window?.hasMoreAfter) often(2, () => load(() => MessageCommands.jumpToLiveEdge(channel)));
		}
		if (idle && window.hasMoreBefore && first !== undefined && numbers.has(first)) {
			often(8, () => load(() => MessageCommands.fetchMessages(channel, first, null, PAGE)));
		}
		if (idle && window.hasMoreAfter && last !== undefined && numbers.has(last)) {
			often(5, () => load(() => MessageCommands.fetchMessages(channel, null, last, PAGE)));
		}
		for (const page of pages) {
			if (page === null) continue;
			if (page.read === null) {
				often(6, () => {
					const {before, after, around} = page.call.query;
					const all = [...server].sort((a, b) => b - a);
					const [number, limit] = [numbers.get(String(before ?? after ?? around)) ?? -1, Number(page.call.query.limit)];
					const newer = all.filter((other) => other > number);
					const older = all.filter((other) => other < number);
					let read = all.slice(0, limit);
					if (before) read = older.slice(0, limit);
					else if (after) read = newer.slice(-limit);
					else if (around) {
						const half = Math.floor(limit / 2);
						const target = all.filter((other) => other === number);
						read = [...newer.slice(-half), ...target, ...older.slice(0, limit - 1 - half)];
					}
					page.read = read;
					const above = before ? older : all;
					const candidates = after ? newer : above;
					const lowest = read.at(-1) === candidates.at(-1) ? 0 : read.at(-1);
					const highest = read[0] === candidates[0] ? MESSAGES - 1 : read[0];
					line(`read ${page.number} ${lowest} ${highest}`);
				});
			} else {
				often(6, async () => {
					answering = {number: page.number, applied: false};
					page.call.answer(page.read!.map((number) => wire(number)));
					await settle();
					pages[page.number] = null;
					if (!answering.applied) line(`giveUp ${page.number}`);
					answering = null;
					const steps = asked();
					if (steps.length > 0) line(...steps);
				});
			}
			if (next() < 0.1) {
				acts.push(async () => {
					page.call.refuse();
					await settle();
					pages[page.number] = null;
					line(`giveUp ${page.number}`, ...asked());
				});
			}
		}
		if (used.size < MESSAGES && sends.length < 2 && window?.ready && !window.hasMoreAfter) {
			often(2, async () => {
				const nonce = newLocalMessageId();
				const mine = {nonce, content: `mine ${nonce}`, state: 'SENDING', author: {...author, id: ME}};
				MessageCommands.createOptimistic(channel, wireMessage(channel, nonce, mine) as never);
				// With a file, a send does not wait for the ones before it.
				void MessageCommands.send(channel, {content: mine.content, nonce, hasAttachments: true});
				await settle();
				line(...asked());
			});
		}
		for (const send of sends) {
			// The answer to a send of an earlier session changes nothing: this one tells of the message again.
			const isOurs = send.session === Messages.cacheGeneration;
			if (send.stored === null) {
				if (used.size < MESSAGES) often(2, () => void (send.stored = post(send.nonce, isOurs)));
			} else {
				const number = send.stored;
				often(2, async () => {
					send.call.answer(wire(number, send.nonce));
					await settle();
					sends = sends.filter((other) => other !== send);
					line(...(isOurs ? [`hearAnswer ${number}`] : []), ...asked());
				});
			}
		}
		if (next() < 0.1) {
			acts.push(() => {
				if (connection.isConnected) {
					connection.isConnected = false;
				} else {
					Object.assign(connection, {isConnected: true, connectionEpoch: connection.connectionEpoch + 1});
				}
				line();
			});
		}
		if (!connection.isConnected) {
			acts.push(async () => {
				Object.assign(connection, {isConnected: true, connectionEpoch: connection.connectionEpoch + 1});
				live = [];
				lastTold = Math.max(-1, ...server);
				setLastMessageId(lastTold < 0 ? null : id(lastTold));
				// What GatewayReady.ts does for a new session.
				Messages.handleSessionInvalidated();
				if (!free) {
					line('newSession');
					return;
				}
				Messages.handleGatewayReady();
				await settle();
				line('newSession', ...asked());
			});
		}
		if (next() < 0.03) {
			acts.push(() => {
				ChannelMessages.clear(channel);
				line('forget');
			});
		}

		await pick(acts)();
		const problem = wrong();
		if (problem !== null) return `step ${lines.length}: ${problem}`;
	}
	// What is still out would get in the way of the next run.
	for (asked(); sends.length > 0 || pages.some((page) => page !== null); asked()) {
		for (const page of pages.splice(0, REQUESTS, null, null, null)) page?.call.refuse();
		for (const send of sends.splice(0)) {
			send.call.answer(wire(0, send.nonce));
		}
		await settle();
	}
	return null;
}

const {author} = wireMessage('0', '0');

afterEach(() => vi.useRealTimers());

it('never misses a message between two that are shown, in any order', async () => {
	vi.useFakeTimers({toFake: ['Date'], now: T0});
	const problems: Array<string> = [];
	const written: Array<string> = [];
	for (let run = 1; run <= RUNS; run++) {
		const lines: Array<string> = [];
		let problem: string | null;
		try {
			problem = await play(run, lines);
		} catch (error) {
			problem = `${(error as Error).message}, after ${lines.length} steps`;
		}
		vi.restoreAllMocks();
		if (problem !== null) problems.push(`run ${run} of seed ${SEED}: ${problem}`);
		written.push(`run ${run}`, ...lines);
	}
	if (OUT) {
		mkdirSync(dirname(OUT), {recursive: true});
		writeFileSync(OUT, `${written.join('\n')}\n`);
	}
	expect(problems.slice(0, 20), `${problems.length} of ${RUNS} runs`).toEqual([]);
}, 600_000);
