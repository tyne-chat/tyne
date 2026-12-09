// SPDX-License-Identifier: AGPL-3.0-or-later

import type {MasterConfig} from '@fluxer/config/src/MasterConfig';

/**
 * Tyne's servers run only in upstream's self-hosted mode, whoever hosts them (tyne-chat/tyne#1186).
 *
 * Upstream's "not self-hosted" (`FLUXER_SELF_HOSTED=false`, the config loader's default) is Fluxer's own service.
 * The server turns on Operator Pass, app-store billing and Fluxer's logo in emails in that mode. The clients
 * read the same setting from `.well-known` and add Fluxer's support address, status page, feedback board, link
 * hosts and artwork. A Tyne instance is never Fluxer's, so the API and worker refuse to start in that mode, and
 * every check upstream gates on it (and every one it adds later) stays off. Upstream's own tests run hosted on
 * purpose (`FLUXER_ENV=test`, `test/Setup.ts`), so the test environment is left alone.
 */
export function forkRequireSelfHostedMode(master: Pick<MasterConfig, 'env' | 'instance'>): void {
	if (master.instance.self_hosted || master.env === 'test') {
		return;
	}
	throw new Error(
		"FLUXER_SELF_HOSTED must be true: Tyne's servers run only in upstream's self-hosted mode, because its hosted mode is Fluxer's own service (tyne-chat/tyne#1186)",
	);
}
