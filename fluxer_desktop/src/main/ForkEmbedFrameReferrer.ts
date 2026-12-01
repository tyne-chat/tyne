// SPDX-License-Identifier: AGPL-3.0-or-later

import {FORK_WEBSITE_URL} from '@electron/common/ForkLinks';

// Fork: YouTube refuses to play an embed whose frame request carries no Referer (player error
// 153), and the bundled app's fluxer-app:// origin is not one it accepts, so upstream's
// DesktopRuntimeSecurity.ts names a web origin in that header: its own web app,
// https://web.fluxer.app. Tyne's builds name Tyne's website instead, so YouTube does not count
// Tyne's plays as Fluxer's (tyne-chat/tyne#1015). Builds with upstream's identity
// (FLUXER_FORK_IDENTITY=0) keep upstream's Referer: this returns null and the caller uses its own.
export function forkEmbedFrameReferrer(): string | null {
	if (process.env.FLUXER_FORK_IDENTITY !== '1') {
		return null;
	}
	return `${new URL(FORK_WEBSITE_URL).origin}/`;
}
