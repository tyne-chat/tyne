// SPDX-License-Identifier: AGPL-3.0-or-later

// Fork: a Fluxer theme link is this instance's theme only on Fluxer's own instance, as with gift and
// invite links. On a self-hosted one such as Tyne's it is an ordinary link, while the instance's own
// theme links still are themes (tyne-chat/tyne#1029).

import {runtimeSnapshotFromDiscovery} from '@app/features/app/state/InstanceSnapshotStore';
import RuntimeConfig from '@app/features/app/state/RuntimeConfig';
import {parseMessageMarkdownRefs} from '@app/features/messaging/utils/markdown/MarkdownRefs';
import {findThemes, findThemeUrl} from '@app/features/theme/utils/ThemeUtils';
import {
	DEPLOYED_OFFICIAL_DOCUMENT,
	SELF_HOSTED_API_TOPOLOGY_DOCUMENT,
} from '@fluxer/instance_bootstrap/src/__tests__/DiscoveryFixtures';
import {parseInstanceDiscoveryDocument} from '@fluxer/instance_bootstrap/src/Discovery';
import {describe, expect, it} from 'vitest';

const FLUXER_THEME_LINKS = [
	'https://fluxer.app/theme/abc123',
	'https://web.fluxer.app/theme/abc123',
	'https://fluxer.com/theme/abc123',
	'https://canary.fluxer.com/theme/abc123',
];

function activate(document: unknown): void {
	RuntimeConfig.applySnapshot(runtimeSnapshotFromDiscovery(parseInstanceDiscoveryDocument(document)));
}

describe('theme links (tyne-chat/tyne#1029)', () => {
	it('reads only the instance`s own theme links on a self-hosted instance', () => {
		activate(SELF_HOSTED_API_TOPOLOGY_DOCUMENT);
		for (const link of FLUXER_THEME_LINKS) {
			expect(findThemeUrl(link), link).toBeNull();
			expect(findThemes(parseMessageMarkdownRefs(`look ${link}`).links), link).toEqual([]);
		}
		expect(findThemeUrl('https://chat.example.test/theme/abc123')).toBe('abc123');
	});

	it('reads Fluxer`s theme links on Fluxer`s own instance, as upstream does', () => {
		activate(DEPLOYED_OFFICIAL_DOCUMENT);
		for (const link of FLUXER_THEME_LINKS) expect(findThemeUrl(link), link).toBe('abc123');
	});
});
