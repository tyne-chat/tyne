// SPDX-License-Identifier: AGPL-3.0-or-later

// Fork: phone or desktop design follows the device, never the window width (tyne-chat/tyne#1143,
// scripts/build/postcss/fork-device-media.mjs).

import postcss from 'postcss';
import postcssPresetEnv from 'postcss-preset-env';
import {describe, expect, it} from 'vitest';
import {
	deviceMediaCatalogueFromJson,
	FORK_DEVICE_MEDIA_APP_ROOT,
	forkDeviceMedia,
	rewriteSelectorForDevice,
} from '../../scripts/build/postcss/fork-device-media.mjs';

type Entry = {
	media: string;
	selector: string;
	kind: 'device' | 'window';
	on?: 'mobile' | 'desktop';
	properties?: Array<string>;
};

function run(
	css: string,
	entries: Array<Entry>,
	file = 'src/x/Thing.module.css',
	extra: Array<postcss.AcceptedPlugin> = [],
) {
	const catalogue = deviceMediaCatalogueFromJson({files: {[file]: entries}});
	return postcss([forkDeviceMedia({catalogue}), ...extra]).process(css, {
		from: `${FORK_DEVICE_MEDIA_APP_ROOT}/${file}`,
	});
}

// Whitespace in the output is PostCSS's to choose: compare the CSS with it collapsed around braces.
const squash = (css: string) =>
	css
		.replace(/\s+/g, ' ')
		.replace(/\s*([{};])\s*/g, '$1 ')
		.trim();

describe('fork device media', () => {
	it('moves phone-design rules under the device class and keeps fitting rules in the query, in order', async () => {
		const css = `
@media (max-width: 768px) {
	.markup h1 { font-size: 1.25em; }
	.markup h2 { font-size: 1.125em; }
	.markup .tableContainer { max-width: 100%; }
	.markup .alert { padding-block: 0.375rem; }
	.markup .codeContainer { max-width: 100%; }
}`;
		const out = await run(css, [
			{media: '(max-width: 768px)', selector: '.markup h1', kind: 'device', on: 'mobile'},
			{media: '(max-width:  768px)', selector: '.markup  h2', kind: 'device', on: 'mobile'},
			{media: '(max-width: 768px)', selector: '.markup .tableContainer', kind: 'window'},
			{media: '(max-width: 768px)', selector: '.markup .alert', kind: 'device', on: 'mobile'},
		]);
		expect(squash(out.css)).toBe(
			squash(`
:where(:root:global(.mobile-layout)) .markup h1 { font-size: 1.25em; }
:where(:root:global(.mobile-layout)) .markup h2 { font-size: 1.125em; }
@media (max-width: 768px) { .markup .tableContainer { max-width: 100%; } }
:where(:root:global(.mobile-layout)) .markup .alert { padding-block: 0.375rem; }
@media (max-width: 768px) { .markup .codeContainer { max-width: 100%; } }`),
		);
	});

	it('moves only the listed properties of a rule and leaves the rest in the query', async () => {
		const css = `@media (max-width: 640px) {
	.navbar { grid-template-columns: 1fr 10rem; height: 4rem; min-height: 4rem; }
	.search { width: 10rem; }
}`;
		const out = await run(css, [
			{
				media: '(max-width: 640px)',
				selector: '.navbar',
				kind: 'device',
				on: 'mobile',
				properties: ['height', 'min-height'],
			},
			{media: '(max-width: 640px)', selector: '.search', kind: 'window'},
		]);
		expect(squash(out.css)).toBe(
			squash(`@media (max-width: 640px) { .navbar { grid-template-columns: 1fr 10rem; } }
:where(:root:global(.mobile-layout)) .navbar { height: 4rem; min-height: 4rem; }
@media (max-width: 640px) { .search { width: 10rem; } }`),
		);
		await expect(
			run('.a { @media (max-width: 640px) { height: 4rem; } }', [
				{media: '(max-width: 640px)', selector: '.a', kind: 'device', on: 'mobile', properties: ['height']},
			]),
		).rejects.toThrow(/only supported for rules inside a query/);
	});

	it('puts a desktop-only rule under "not the device class"', async () => {
		const out = await run('@media (min-width: 640px) { .bar { display: flex; } }', [
			{media: '(min-width: 640px)', selector: '.bar', kind: 'device', on: 'desktop'},
		]);
		expect(squash(out.css)).toBe(squash(':where(:root:not(:global(.mobile-layout))) .bar { display: flex; }'));
	});

	it('conditions each selector of a list, and the root itself when a selector starts with it', () => {
		expect(rewriteSelectorForDevice('.a .b', 'mobile', true)).toBe(':where(:root:global(.mobile-layout)) .a .b');
		expect(rewriteSelectorForDevice(':root', 'mobile', true)).toBe(':root:where(:global(.mobile-layout))');
		expect(rewriteSelectorForDevice('html body .x', 'desktop', false)).toBe('html:where(:not(.mobile-layout)) body .x');
		expect(rewriteSelectorForDevice(':root-ish', 'mobile', false)).toBe(':where(:root.mobile-layout) :root-ish');
	});

	it('handles a selector list', async () => {
		const out = await run('@media (max-width: 640px) { .a, :root .b { color: red; } }', [
			{media: '(max-width: 640px)', selector: '.a, :root .b', kind: 'device', on: 'mobile'},
		]);
		expect(squash(out.css)).toBe(
			squash(':where(:root:global(.mobile-layout)) .a, :root:where(:global(.mobile-layout)) .b { color: red; }'),
		);
	});

	it('turns a query nested in a rule into a nested device rule that the nesting plugin flattens', async () => {
		const css = '.card { padding: 1rem; @media (max-width: 640px) { padding: 0.5rem; } }';
		const entries: Array<Entry> = [{media: '(max-width: 640px)', selector: '.card', kind: 'device', on: 'mobile'}];
		const nestedOnly = await run(css, entries);
		expect(squash(nestedOnly.css)).toBe(
			squash('.card { padding: 1rem; :where(:root:global(.mobile-layout)) & { padding: 0.5rem; } }'),
		);
		const flattened = await run(css, entries, undefined, [
			postcssPresetEnv({stage: 3, features: {'nesting-rules': true}}),
		]);
		expect(squash(flattened.css)).toContain(squash(':where(:root:global(.mobile-layout)) .card { padding: 0.5rem; }'));
		expect(squash(flattened.css)).not.toContain('@media');
	});

	it('reads a container query on the window (app-viewport) as a media query, and leaves other containers', async () => {
		// Upstream asks for the window's size in rem on the root's container since fluxerapp/fluxer#4835.
		const css = `@container app-viewport (max-width: 47.9375rem) {
	.a { color: red; }
	.b { color: blue; }
}
@container sidebar (max-width: 20rem) { .c { color: green; } }
.d { padding: 1rem; @container app-viewport (max-width: 40rem) { padding: 0.5rem; } }`;
		const out = await run(css, [
			{media: 'app-viewport (max-width: 47.9375rem)', selector: '.a', kind: 'device', on: 'mobile'},
			{media: 'app-viewport  (max-width: 47.9375rem)', selector: '.b', kind: 'window'},
			{media: 'sidebar (max-width: 20rem)', selector: '.c', kind: 'device', on: 'mobile'},
			{media: 'app-viewport (max-width: 40rem)', selector: '.d', kind: 'device', on: 'mobile'},
		]);
		expect(squash(out.css)).toBe(
			squash(`:where(:root:global(.mobile-layout)) .a { color: red; }
@container app-viewport (max-width: 47.9375rem) { .b { color: blue; } }
@container sidebar (max-width: 20rem) { .c { color: green; } }
.d { padding: 1rem; :where(:root:global(.mobile-layout)) & { padding: 0.5rem; } }`),
		);
	});

	it('leaves a global stylesheet without :global()', async () => {
		const out = await run(
			'@media (max-width: 768px) { .x { color: red; } }',
			[{media: '(max-width: 768px)', selector: '.x', kind: 'device', on: 'mobile'}],
			'src/app/global.css',
		);
		expect(squash(out.css)).toBe(squash(':where(:root.mobile-layout) .x { color: red; }'));
	});

	it('leaves queries, rules and files the catalogue does not list as they are', async () => {
		const css = '@media (max-width: 768px) { .x { color: red; } .y { color: blue; } }';
		const listed = await run(css, [{media: '(max-width: 768px)', selector: '.x', kind: 'window'}]);
		expect(listed.css).toBe(css);
		const otherQuery = await run(css, [{media: '(max-width: 640px)', selector: '.x', kind: 'device', on: 'mobile'}]);
		expect(otherQuery.css).toBe(css);
		const otherFile = await run(css, [], 'src/other.module.css');
		expect(otherFile.css).toBe(css);
	});

	it('refuses a rule it cannot place safely', async () => {
		await expect(
			run('@media (max-width: 768px) { :global(.theme-dark) .x { color: red; } }', [
				{media: '(max-width: 768px)', selector: ':global(.theme-dark) .x', kind: 'device', on: 'mobile'},
			]),
		).rejects.toThrow(/fork-device-media/);
		expect(() =>
			deviceMediaCatalogueFromJson({files: {'a.css': [{media: '(max-width: 1px)', selector: '.a', kind: 'device'}]}}),
		).toThrow(/"on"/);
	});

	it('makes every stylesheet depend on the catalogue, so a dev server rebuilds it when it changes', async () => {
		const out = await postcss([forkDeviceMedia()]).process('.x { color: red; }', {
			from: `${FORK_DEVICE_MEDIA_APP_ROOT}/src/not-listed.module.css`,
		});
		expect(out.messages).toContainEqual(
			expect.objectContaining({type: 'dependency', file: expect.stringMatching(/fork-device-media\.json$/)}),
		);
	});
});
