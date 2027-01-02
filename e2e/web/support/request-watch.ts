// SPDX-License-Identifier: AGPL-3.0-or-later

// What a window asks of the server, and what it gets back (tyne-chat/tyne#1518).

import type {BrowserContext, Request} from '@playwright/test';

/** What the API allows an account in a second (`getGlobalRateLimit`). The E2E stack runs with its limits off. */
const REQUESTS_PER_SECOND = 50;
/** How often one request may be refused in a test before asking again counts as not giving up. */
const REFUSALS_OF_ONE_REQUEST = 5;

function describe(request: Request): string {
	const {pathname, search} = new URL(request.url());
	return `${request.method()} ${pathname}${search}`;
}

function countByText(texts: ReadonlyArray<string>): Array<[text: string, count: number]> {
	const counts = new Map<string, number>();
	for (const text of texts) counts.set(text, (counts.get(text) ?? 0) + 1);
	return [...counts].sort((a, b) => b[1] - a[1]);
}

interface SentRequest {
	text: string;
	startedAt: number;
}

/** The most requests that started within one second, and which they were. */
export function busiestSecond(requests: ReadonlyArray<SentRequest>): ReadonlyArray<SentRequest> {
	const inOrder = [...requests].sort((a, b) => a.startedAt - b.startedAt);
	let busiest: ReadonlyArray<SentRequest> = [];
	let first = 0;
	for (let last = 0; last < inOrder.length; last += 1) {
		while (inOrder[last].startedAt - inOrder[first].startedAt >= 1000) first += 1;
		if (last - first + 1 > busiest.length) busiest = inOrder.slice(first, last + 1);
	}
	return busiest;
}

/** Follows the API requests of one context, which is one account however many windows it has. */
export class RequestWatch {
	private readonly sent: Array<SentRequest> = [];
	private readonly serverErrors: Array<string> = [];
	private readonly refusals = new Map<string, {text: string; statuses: Array<number>}>();
	private readonly unanswered = new Set<Request>();

	constructor(context: BrowserContext) {
		context.on('request', (request) => {
			if (isApiRequest(request)) this.unanswered.add(request);
		});
		context.on('requestfinished', (request) => this.unanswered.delete(request));
		context.on('requestfailed', (request) => this.unanswered.delete(request));
		context.on('response', (response) => {
			const request = response.request();
			const status = response.status();
			if (status >= 500) this.serverErrors.push(`${status} for ${describe(request)}`);
			if (!isApiRequest(request)) return;
			// The browser's own clock: the events can reach this process in bunches.
			this.sent.push({text: describe(request), startedAt: request.timing().startTime});
			if (status < 400) return;
			const key = `${describe(request)}\n${request.postData() ?? ''}`;
			const refusal = this.refusals.get(key) ?? {text: describe(request), statuses: []};
			refusal.statuses.push(status);
			this.refusals.set(key, refusal);
		});
	}

	get isIdle(): boolean {
		return this.unanswered.size === 0;
	}

	/** Answers of 5xx, from any service behind the edge. */
	findServerErrors(): Array<string> {
		return countByText(this.serverErrors).map(([text, count]) => (count > 1 ? `${text} (${count} times)` : text));
	}

	findFloods(): Array<string> {
		const found: Array<string> = [];
		const busiest = busiestSecond(this.sent);
		if (busiest.length > REQUESTS_PER_SECOND) {
			const most = countByText(busiest.map((request) => request.text)).slice(0, 10);
			found.push(
				`${busiest.length} API requests within a second, and the API refuses an account more than ${REQUESTS_PER_SECOND}:\n` +
					most.map(([text, count]) => `  ${count} × ${text}`).join('\n'),
			);
		}
		for (const {text, statuses} of this.refusals.values()) {
			if (statuses.length > REFUSALS_OF_ONE_REQUEST) {
				found.push(
					`${text} was refused ${statuses.length} times (${[...new Set(statuses)].join(', ')}) and sent again`,
				);
			}
		}
		return found;
	}
}

function isApiRequest(request: Request): boolean {
	return new URL(request.url()).pathname.startsWith('/api/');
}
