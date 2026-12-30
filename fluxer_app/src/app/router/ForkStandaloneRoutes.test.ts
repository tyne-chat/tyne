// SPDX-License-Identifier: AGPL-3.0-or-later

// Fork: the download page opens without the gateway, signed in or not (StandaloneRoutes.ts).

import {isStandaloneRoutePath} from '@app/app/router/StandaloneRoutes';
import {APP_DOWNLOAD_PAGE_PATH} from '@app/features/app_download/utils/AppDownloadPlatform';
import {describe, expect, test} from 'vitest';

describe("isStandaloneRoutePath with the fork's pages", () => {
	test('the download page is one', () => {
		expect(isStandaloneRoutePath(APP_DOWNLOAD_PAGE_PATH)).toBe(true);
	});

	test('the app itself is not', () => {
		expect(isStandaloneRoutePath('/channels/@me')).toBe(false);
	});
});
