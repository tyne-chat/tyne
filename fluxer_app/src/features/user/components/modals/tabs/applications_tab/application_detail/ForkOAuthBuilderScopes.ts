// SPDX-License-Identifier: AGPL-3.0-or-later

import {get} from 'react-hook-form';

// The OAuth2 URL builder's scope checkboxes are react-hook-form fields named `builderScopes.<scope>`,
// and react-hook-form reads a dot in a field name as a path. So the checkbox of the fork's
// `personas.read` scope keeps its value inside an object, `builderScopes.personas.read`, not under the
// key `personas.read`: listing the keys of `builderScopes` gave `personas`, which is not a scope, and a
// builder with only `bot` ticked then asked for a redirect URI (tyne-chat/tyne#1054).
//
// This gives each scope's value under its full name, read with react-hook-form's own `get`, as the
// scope's checkbox reads it.
export function builderScopesByName(
	builderScopes: Record<string, unknown>,
	scopes: ReadonlyArray<string>,
): Record<string, boolean> {
	return Object.fromEntries(scopes.map((scope) => [scope, Boolean(get(builderScopes, scope))]));
}
