// SPDX-License-Identifier: AGPL-3.0-or-later
// @vitest-environment happy-dom

// Fork: Fluxer's domains are trusted (no "you are leaving" warning) only on Fluxer's own instance.
// On a self-hosted one such as Tyne's they are another service's links; the instance's own hosts
// stay trusted (tyne-chat/tyne#1028).

import {runtimeSnapshotFromDiscovery} from '@app/features/app/state/InstanceSnapshotStore';
import RuntimeConfig from '@app/features/app/state/RuntimeConfig';
import TrustedDomain from '@app/features/trusted_domain/state/TrustedDomain';
import {
	DEPLOYED_OFFICIAL_DOCUMENT,
	SELF_HOSTED_API_TOPOLOGY_DOCUMENT,
} from '@fluxer/instance_bootstrap/src/__tests__/DiscoveryFixtures';
import {parseInstanceDiscoveryDocument} from '@fluxer/instance_bootstrap/src/Discovery';
import {describe, expect, it} from 'vitest';

const FLUXER_HOSTS = ['fluxer.app', 'web.fluxer.app', 'fluxer.com', 'fluxer.dev', 'fluxerstatus.com', 'fluxer.gg'];

function activate(document: unknown): void {
	RuntimeConfig.applySnapshot(runtimeSnapshotFromDiscovery(parseInstanceDiscoveryDocument(document)));
}

describe('built-in trusted domains (tyne-chat/tyne#1028)', () => {
	it('does not trust Fluxer`s domains on a self-hosted instance, but trusts its own host', () => {
		activate(SELF_HOSTED_API_TOPOLOGY_DOCUMENT);
		expect(RuntimeConfig.isSelfHosted()).toBe(true);
		for (const host of FLUXER_HOSTS) expect(TrustedDomain.isTrustedDomain(host), host).toBe(false);
		expect(TrustedDomain.isTrustedDomain('chat.example.test')).toBe(true);
	});

	it('trusts them on Fluxer`s own instance, as upstream does', () => {
		activate(DEPLOYED_OFFICIAL_DOCUMENT);
		expect(RuntimeConfig.isSelfHosted()).toBe(false);
		for (const host of FLUXER_HOSTS) expect(TrustedDomain.isTrustedDomain(host), host).toBe(true);
	});
});
