// SPDX-License-Identifier: AGPL-3.0-or-later

// Fork: the Referer that YouTube embed frames carry (ForkEmbedFrameReferrer.ts, tyne-chat/tyne#1015),
// through upstream's DesktopRuntimeSecurity listener.

import assert from 'node:assert/strict';
import {afterEach, describe, test} from 'node:test';
import {installElectronStub} from './ForkLocalAppTestSupport.test.mjs';

installElectronStub();
const {DesktopRuntimeSecurity} = await import('@electron/main/DesktopRuntimeSecurity');
const {STABLE_APP_URL} = await import('@electron/common/Constants');

const ORIGINAL_IDENTITY = process.env.FLUXER_FORK_IDENTITY;

afterEach(() => {
	if (ORIGINAL_IDENTITY === undefined) {
		delete process.env.FLUXER_FORK_IDENTITY;
	} else {
		process.env.FLUXER_FORK_IDENTITY = ORIGINAL_IDENTITY;
	}
});

function embedFrameRequestHeaders(requestHeaders) {
	let listener = null;
	const session = {webRequest: {onBeforeSendHeaders: (_filter, callback) => (listener = callback)}};
	new DesktopRuntimeSecurity({logger: {error: () => undefined}}).install(session);
	assert.notEqual(listener, null);
	let settlement = null;
	listener(
		{resourceType: 'subFrame', url: 'https://www.youtube.com/embed/dQw4w9WgXcQ', requestHeaders},
		(value) => (settlement = value),
	);
	return settlement.requestHeaders;
}

describe('the Referer of a YouTube embed frame', () => {
	test("names Tyne's website, not Fluxer's web app, under the fork identity", () => {
		process.env.FLUXER_FORK_IDENTITY = '1';
		const headers = embedFrameRequestHeaders({'User-Agent': 'test', referer: 'fluxer-app://app/'});
		assert.deepEqual({...headers}, {'User-Agent': 'test', Referer: 'https://tyne.chat/'});
	});

	test("keeps upstream's web app with upstream's identity", () => {
		delete process.env.FLUXER_FORK_IDENTITY;
		assert.equal(embedFrameRequestHeaders({}).Referer, `${STABLE_APP_URL}/`);
	});
});
