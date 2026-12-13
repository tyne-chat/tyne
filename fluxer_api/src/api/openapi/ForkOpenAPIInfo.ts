// SPDX-License-Identifier: AGPL-3.0-or-later

import {Config} from '@app/api/Config';
import {resolveContactEmails} from '@app/api/instance/ContactEmails';
import {getInstanceProductName} from '@app/api/instance/ProductName';

// Fork: the spec's info.contact names whoever runs this instance, not upstream's company
// (tyne-chat/tyne#1037). The generator (fluxer_common/js/fluxer-openapi) writes upstream's contact into
// openapi.json, which is generated and stays as it is; OpenAPIController.ts swaps the info block when
// it serves the spec. The address is the instance's support address (resolveContactEmails, none on
// a self-hosted instance), else the reply-to address its emails carry (FLUXER_EMAIL_REPLY_TO_EMAIL);
// the name is the instance's product name. Without an address the spec has no contact.
export function forkOpenAPIInfo(info: unknown): Record<string, unknown> {
	const upstream = info !== null && typeof info === 'object' ? Object.entries(info) : [];
	const rest = Object.fromEntries(upstream.filter(([key]) => key !== 'contact'));
	const email = resolveContactEmails().supportEmail ?? (Config.email.replyToEmail.trim() || null);
	return email ? {...rest, contact: {name: getInstanceProductName(), email}} : rest;
}
