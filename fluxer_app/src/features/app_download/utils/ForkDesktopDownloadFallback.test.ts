// SPDX-License-Identifier: AGPL-3.0-or-later
// @vitest-environment node

// Fork: upstream's `DESKTOP_DOWNLOAD_URL` (the Linux update prompt, the corrupted-install nagbar) is
// read once, when the module loads. The desktop app's bundled web app has no web origin then
// (`fluxer-app://app`), and upstream's fallback there is Fluxer's download page; Tyne's is its
// desktop releases (tyne-chat/tyne#1032).

import {afterEach, describe, expect, it, vi} from 'vitest';

const TYNE_RELEASES = 'https://github.com/tyne-chat/tyne/releases/latest';

async function loadWithOrigin(origin: string) {
	vi.resetModules();
	vi.stubGlobal('window', {location: {origin}});
	const {DESKTOP_DOWNLOAD_URL} = await import('@app/features/app/config/I18nDisplayConstants');
	const {forkAppDownloadPageUrl} = await import('@app/features/app_download/utils/AppDownloadPlatform');
	return {DESKTOP_DOWNLOAD_URL, pageUrl: forkAppDownloadPageUrl()};
}

afterEach(() => {
	vi.unstubAllGlobals();
});

describe('desktop download link (tyne-chat/tyne#1032)', () => {
	it.each(['fluxer-app://app', 'null'])('is Tyne`s releases where the page origin is %s', async (origin) => {
		const {DESKTOP_DOWNLOAD_URL, pageUrl} = await loadWithOrigin(origin);
		expect(pageUrl).toBe(TYNE_RELEASES);
		expect(DESKTOP_DOWNLOAD_URL).toBe(TYNE_RELEASES);
	});

	it('is this instance`s download page in the web app', async () => {
		const {DESKTOP_DOWNLOAD_URL, pageUrl} = await loadWithOrigin('https://chat.example.test');
		expect(pageUrl).toBe('https://chat.example.test/download');
		expect(DESKTOP_DOWNLOAD_URL).toBe('https://chat.example.test/download');
	});
});
