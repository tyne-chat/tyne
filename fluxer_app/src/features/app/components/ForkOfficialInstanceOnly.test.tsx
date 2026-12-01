// SPDX-License-Identifier: AGPL-3.0-or-later
// @vitest-environment happy-dom

// Fork: Settings > Applications' link to Fluxer's API docs (tyne-chat/tyne#1030) and the Language
// tab's notice pointing at Fluxer's Weblate (tyne-chat/tyne#1033) show only on Fluxer's instance.

import {act} from 'react';
import {createRoot, type Root} from 'react-dom/client';
import {afterEach, beforeEach, describe, expect, it} from 'vitest';

const {OfficialInstanceOnlyDiv, OfficialInstanceOnlyLink} = await import(
	'@app/features/app/components/ForkOfficialInstanceOnly'
);
const {runtimeSnapshotFromDiscovery} = await import('@app/features/app/state/InstanceSnapshotStore');
const {default: RuntimeConfig} = await import('@app/features/app/state/RuntimeConfig');
const {DEPLOYED_OFFICIAL_DOCUMENT, SELF_HOSTED_API_TOPOLOGY_DOCUMENT} = await import(
	'@fluxer/instance_bootstrap/src/__tests__/DiscoveryFixtures'
);
const {parseInstanceDiscoveryDocument} = await import('@fluxer/instance_bootstrap/src/Discovery');

let container: HTMLDivElement;
let root: Root;

function activate(document: unknown): void {
	act(() => RuntimeConfig.applySnapshot(runtimeSnapshotFromDiscovery(parseInstanceDiscoveryDocument(document))));
}

function renderBoth(): void {
	act(() =>
		root.render(
			<>
				<OfficialInstanceOnlyLink href="https://fluxer.dev" className="docs" data-flx="docs">
					docs
				</OfficialInstanceOnlyLink>
				<OfficialInstanceOnlyDiv className="notice" data-flx="notice">
					<p data-flx="app.fork-official-instance-only-test.render-both.p">translate</p>
				</OfficialInstanceOnlyDiv>
			</>,
		),
	);
}

beforeEach(() => {
	container = document.createElement('div');
	document.body.appendChild(container);
	root = createRoot(container);
});

afterEach(() => {
	act(() => root.unmount());
	container.remove();
});

describe('elements shown only on Fluxer`s instance (tyne-chat/tyne#1030, #1033)', () => {
	it('renders nothing on a self-hosted instance', () => {
		activate(SELF_HOSTED_API_TOPOLOGY_DOCUMENT);
		renderBoth();
		expect(container.innerHTML).toBe('');
	});

	it('renders the element with its props on Fluxer`s instance, and follows a change of instance', () => {
		activate(DEPLOYED_OFFICIAL_DOCUMENT);
		renderBoth();
		const link = container.querySelector('a');
		expect(link?.getAttribute('href')).toBe('https://fluxer.dev');
		expect(link?.className).toBe('docs');
		expect(link?.getAttribute('data-flx')).toBe('docs');
		expect(container.querySelector('div.notice > p')?.textContent).toBe('translate');

		activate(SELF_HOSTED_API_TOPOLOGY_DOCUMENT);
		expect(container.innerHTML).toBe('');
	});
});
