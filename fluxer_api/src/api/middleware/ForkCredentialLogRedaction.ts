// SPDX-License-Identifier: AGPL-3.0-or-later

import {normalizeRequestPath} from '@app/api/utils/RequestPathUtils';

/**
 * Response validation logs the whole body when a response fails its schema, and validation can be on outside
 * development. On these routes a response can carry secrets shown only once (new backup codes, a recovery key)
 * or tickets and tokens, so the body is left out of that log. The path is normalised because the routes are
 * mounted with and without a version prefix.
 */
const CREDENTIAL_ROUTE_PREFIXES = ['/users/@me/mfa/', '/auth/', '/users/@me/recovery-kit'];

export const OMITTED_CREDENTIAL_BODY = '[omitted: credential route]';

export function isCredentialRoute(path: string): boolean {
	const normalized = normalizeRequestPath(path);
	return CREDENTIAL_ROUTE_PREFIXES.some(
		(prefix) => normalized === prefix.replace(/\/$/, '') || normalized.startsWith(prefix),
	);
}

export function responseBodyForValidationLog(path: string, body: unknown): unknown {
	return isCredentialRoute(path) ? OMITTED_CREDENTIAL_BODY : body;
}
