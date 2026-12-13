// SPDX-License-Identifier: AGPL-3.0-or-later
// @vitest-environment happy-dom

import {act} from 'react';
import {createRoot, type Root} from 'react-dom/client';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

const wire = vi.hoisted(() => ({
	id: '1054',
	name: 'Support bot',
	redirect_uris: [] as Array<string>,
	bot_public: true,
	bot_require_code_grant: false,
	bot: {id: '1055', username: 'support', discriminator: '0000', avatar: null},
}));

vi.mock('@app/features/platform/transport/RestTransport', () => ({
	http: {
		get: vi.fn(async () => ({ok: true, status: 200, body: wire})),
		post: vi.fn(async () => ({ok: true, status: 200, body: {}})),
		patch: vi.fn(async () => ({ok: true, status: 200, body: {}})),
		delete: vi.fn(async () => ({ok: true, status: 200, body: {}})),
		configure: vi.fn(),
	},
}));
// The runtime snapshot below names Fluxer's API, and GeoIP would look the client up there.
vi.mock('@app/features/app/state/GeoIP', () => ({default: {latitude: null, longitude: null}}));

const {ApplicationDetail} = await import(
	'@app/features/user/components/modals/tabs/applications_tab/ApplicationDetail'
);
const {default: ApplicationsTabState} = await import(
	'@app/features/user/components/modals/tabs/applications_tab/ApplicationsTabState'
);
const {builderScopesByName} = await import(
	'@app/features/user/components/modals/tabs/applications_tab/application_detail/ForkOAuthBuilderScopes'
);
const {DeveloperApplication} = await import('@app/features/devtools/models/DeveloperApplication');
const {default: RuntimeConfig} = await import('@app/features/app/state/RuntimeConfig');
const {runtimeSnapshotFromDiscovery} = await import('@app/features/app/state/InstanceSnapshotStore');
const {DEPLOYED_OFFICIAL_DOCUMENT} = await import('@fluxer/instance_bootstrap/src/__tests__/DiscoveryFixtures');
const {parseInstanceDiscoveryDocument} = await import('@fluxer/instance_bootstrap/src/Discovery');

const REDIRECT_REQUIRED = 'Redirect URI is required when not using only the bot scope.';
const URL_PLACEHOLDER = 'Select scopes (and redirect URI if required)';

describe('builderScopesByName (tyne-chat/tyne#1054)', () => {
	it('reads a dotted scope where react-hook-form keeps it, and never lists the first segment', () => {
		const scopes = ['identify', 'bot', 'personas.read', 'personas.write'];
		// After ticking `bot` and `personas.read`: react-hook-form wrote the dotted name as a path.
		const ticked = {identify: false, bot: true, personas: {read: true, write: false}};

		expect(builderScopesByName(ticked, scopes)).toEqual({
			identify: false,
			bot: true,
			'personas.read': true,
			'personas.write': false,
		});
	});

	it('reads the defaults, which hold the dotted names as plain keys', () => {
		const defaults = {identify: false, bot: false, 'personas.read': false, 'personas.write': false};

		expect(builderScopesByName(defaults, ['bot', 'personas.read'])).toEqual({bot: false, 'personas.read': false});
	});
});

describe('OAuth2 URL builder with only the bot scope (tyne-chat/tyne#1054)', () => {
	let container: HTMLDivElement;
	let root: Root;

	beforeEach(async () => {
		vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
		RuntimeConfig.applySnapshot(
			runtimeSnapshotFromDiscovery(parseInstanceDiscoveryDocument(DEPLOYED_OFFICIAL_DOCUMENT)),
		);
		ApplicationsTabState.reset();
		container = document.createElement('div');
		document.body.appendChild(container);
		root = createRoot(container);
		await act(async () => {
			root.render(
				<ApplicationDetail
					applicationId={wire.id}
					onBack={() => {}}
					initialApplication={DeveloperApplication.from(wire)}
					data-flx="user.applications-tab.application-detail.fork-o-auth-builder-scopes-test.application-detail"
				/>,
			);
		});
		await vi.waitFor(() => expect(scopeCheckbox('bot')).toBeTruthy());
	});

	afterEach(() => {
		act(() => root.unmount());
		container.remove();
		ApplicationsTabState.reset();
		vi.unstubAllGlobals();
	});

	function scopeCheckbox(scope: string): HTMLElement {
		const label = Array.from(container.querySelectorAll('label')).find(
			(candidate) => candidate.textContent?.trim() === scope,
		);
		const checkbox = label?.querySelector<HTMLElement>('[role="checkbox"]');
		if (!checkbox) throw new Error(`no checkbox for the scope ${scope}`);
		return checkbox;
	}

	function toggle(scope: string): void {
		act(() => scopeCheckbox(scope).click());
	}

	function authorizeUrl(): string {
		const input = container.querySelector<HTMLInputElement>(`input[placeholder="${URL_PLACEHOLDER}"]`);
		if (!input) throw new Error('no Authorize URL field');
		return input.value;
	}

	it('builds the URL without a redirect URI', () => {
		toggle('bot');

		expect(scopeCheckbox('bot').getAttribute('aria-checked')).toBe('true');
		expect(container.textContent).not.toContain(REDIRECT_REQUIRED);
		const url = new URL(authorizeUrl());
		expect(url.pathname).toBe('/oauth2/authorize');
		expect(url.searchParams.get('client_id')).toBe(wire.id);
		expect(url.searchParams.get('scope')).toBe('bot');
		expect(url.searchParams.has('redirect_uri')).toBe(false);
	});

	it('asks for a redirect URI once a persona scope is ticked too, and not after it is unticked', () => {
		toggle('bot');
		toggle('personas.read');

		expect(container.textContent).toContain(REDIRECT_REQUIRED);
		expect(authorizeUrl()).toBe('');

		toggle('personas.read');

		expect(container.textContent).not.toContain(REDIRECT_REQUIRED);
		expect(new URL(authorizeUrl()).searchParams.get('scope')).toBe('bot');
	});
});
