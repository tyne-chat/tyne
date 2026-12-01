// SPDX-License-Identifier: AGPL-3.0-or-later

import {DOWNLOAD_PREFIX} from '@app/api/download/DownloadRedirects';
import type {HonoApp} from '@app/api/types/HonoEnv';

// Fork: upstream's DownloadController.ts redirects /dl/* to its own package host, so Tyne's API would
// send anyone who follows such a link to Fluxer's desktop builds. Nothing in Tyne links there (its
// desktop app updates from GitHub releases), so Tyne answers the whole prefix with the API's 404
// (tyne-chat/tyne#1037). registerForkControllers runs before upstream's controllers, so this route
// answers first and upstream's redirects are never reached.
export function ForkDownloadController(routes: HonoApp): void {
	routes.on(['GET', 'HEAD'], `${DOWNLOAD_PREFIX}/*`, (ctx) => ctx.notFound());
}
