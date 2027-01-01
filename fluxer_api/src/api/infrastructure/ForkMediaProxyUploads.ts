// SPDX-License-Identifier: AGPL-3.0-or-later

/**
 * Fork: the media proxy's steps for a file that somebody uploads.
 *
 * Upstream's `makeRequest` answers every failure with `null`, and its callers then store the file as
 * it came, with the place a photo was taken or the name of who made it. Here a failure is told apart:
 *
 * - **Busy, or not there** (503, no answer): asked again for a while, then `MediaProcessingBusyError`.
 *   The proxy waits for its turn itself, so that an answer can take a quarter of a minute, and comes
 *   back from a deploy within seconds.
 * - **The file cannot be stripped**: `MediaNotStrippedError`, and the caller does not store it.
 * - **Nothing strips this format** (SVG and BMP, 415), or the file cannot be read by a step that is
 *   not the strip: `null`, as from upstream's function.
 *
 * At most one request at a time for each step of a file, and a new one only after a pause.
 */

import {Config} from '@app/api/Config';
import {Logger} from '@app/api/Logger';
import * as FetchUtils from '@app/api/utils/FetchUtils';
import {MediaProcessingBusyError} from '@fluxer/errors/src/domains/core/ForkMediaProcessingErrors';
import {ms} from 'itty-time';

/** No new request once this long has passed since the first. */
const KEEP_ASKING_MS = ms('20 seconds');
const DEFAULT_PAUSE_MS = ms('2 seconds');
const LONGEST_PAUSE_MS = ms('5 seconds');
const ERROR_MAX_BYTES = 16 * 1024;

const NOTHING_STRIPS_IT = 415;
/** What the proxy says about the file, not about itself. The last is for one that took too long. */
const ABOUT_THE_FILE = new Set([400, 413, NOTHING_STRIPS_IT, 422, 504]);

/** The file was tried, and its metadata cannot be removed. */
export class MediaNotStrippedError extends Error {
	constructor() {
		super('The file cannot be stripped');
		this.name = 'MediaNotStrippedError';
	}
}

interface UploadStep {
	endpoint: string;
	body: {type: string};
	timeoutMs: number;
}

/** Whether what becomes of an uploaded file depends on this request. */
export function forkIsUploadStep({endpoint, body}: UploadStep): boolean {
	switch (endpoint) {
		case '/_ingest':
		case '/_sniff':
		case '/_strip':
			return true;
		case '/_metadata':
			return body.type === 'upload' || body.type === 'base64';
		default:
			return false;
	}
}

export async function forkRequestUploadStep(step: UploadStep): Promise<Response | null> {
	const startedAt = Date.now();
	for (let attempt = 1; ; attempt++) {
		const response = await ask(step);
		if (response?.ok) return response;
		const status = response?.status ?? null;
		const pauseMs = pauseBeforeNext(response);
		const reason = response ? await readReason(response) : 'no answer';
		Logger.warn(
			{endpoint: step.endpoint, type: step.body.type, status, reason, attempt},
			'Media proxy refused an upload',
		);
		if (status !== null && ABOUT_THE_FILE.has(status)) {
			if (step.endpoint === '/_strip' && status !== NOTHING_STRIPS_IT) throw new MediaNotStrippedError();
			return null;
		}
		if (Date.now() - startedAt + pauseMs >= KEEP_ASKING_MS) throw new MediaProcessingBusyError();
		await new Promise((resolve) => setTimeout(resolve, pauseMs));
	}
}

async function ask({endpoint, body, timeoutMs}: UploadStep): Promise<Response | null> {
	try {
		return await fetch(`http://${Config.mediaProxy.host}:${Config.mediaProxy.port}${endpoint}`, {
			method: 'POST',
			body: JSON.stringify(body),
			headers: {
				'Content-Type': 'application/json',
				Authorization: `Bearer ${Config.mediaProxy.internalKey}`,
			},
			signal: AbortSignal.timeout(timeoutMs),
		});
	} catch (error) {
		Logger.error({error, endpoint}, 'Failed to make media proxy request');
		return null;
	}
}

function pauseBeforeNext(response: Response | null): number {
	const seconds = Number(response?.headers.get('retry-after') ?? Number.NaN);
	return Number.isFinite(seconds) && seconds > 0 ? Math.min(seconds * 1000, LONGEST_PAUSE_MS) : DEFAULT_PAUSE_MS;
}

async function readReason(response: Response): Promise<string> {
	try {
		return await FetchUtils.streamToStringWithLimit(response.body, {
			maxBytes: ERROR_MAX_BYTES,
			headers: response.headers,
			description: 'Media proxy error response',
		});
	} catch {
		return 'Could not read error body';
	}
}
