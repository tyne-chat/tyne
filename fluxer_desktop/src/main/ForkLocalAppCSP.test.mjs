// SPDX-License-Identifier: AGPL-3.0-or-later

// Fork: the bundled app's CSP names no Fluxer host under the fork identity (the fork block at the end
// of LocalAppCSP.ts, tyne-chat/tyne#1035).

import assert from 'node:assert/strict';
import {afterEach, describe, test} from 'node:test';

const {buildLocalAppCSP} = await import('./LocalAppCSP.ts');

const ORIGINAL_IDENTITY = process.env.FLUXER_FORK_IDENTITY;
const INSTANCE_ORIGINS = ['https://temple.hypersystem.xyz', 'http://127.0.0.1:8088'];

afterEach(() => {
	if (ORIGINAL_IDENTITY === undefined) {
		delete process.env.FLUXER_FORK_IDENTITY;
	} else {
		process.env.FLUXER_FORK_IDENTITY = ORIGINAL_IDENTITY;
	}
});

function directives(csp) {
	return new Map(
		csp.split('; ').map((directive) => {
			const [name, ...sources] = directive.split(' ');
			return [name, sources];
		}),
	);
}

function fluxerSources(csp) {
	return csp.split(/[; ]+/u).filter((source) => /fluxer/iu.test(source));
}

describe("the bundled app's Content-Security-Policy", () => {
	test('names no Fluxer host under the fork identity', () => {
		process.env.FLUXER_FORK_IDENTITY = '1';
		const csp = buildLocalAppCSP({nonce: 'n0nce', instanceOrigins: INSTANCE_ORIGINS});
		assert.deepEqual(fluxerSources(csp), []);
	});

	test('keeps every other source, the instances and the ceilings under the fork identity', () => {
		delete process.env.FLUXER_FORK_IDENTITY;
		const upstream = directives(buildLocalAppCSP({nonce: 'n0nce', instanceOrigins: INSTANCE_ORIGINS}));
		process.env.FLUXER_FORK_IDENTITY = '1';
		const fork = directives(buildLocalAppCSP({nonce: 'n0nce', instanceOrigins: INSTANCE_ORIGINS}));
		assert.deepEqual([...fork.keys()], [...upstream.keys()]);
		for (const [name, sources] of upstream) {
			assert.deepEqual(
				fork.get(name),
				sources.filter((source) => !/fluxer/iu.test(source)),
				name,
			);
		}
		assert.ok(fork.get('style-src').includes('https://temple.hypersystem.xyz'));
		assert.ok(fork.get('connect-src').includes('https:'));
		assert.ok(fork.get('connect-src').includes('wss:'));
		assert.ok(fork.get('frame-src').includes('https://www.youtube.com/embed/'));
	});

	test('keeps an instance on a Fluxer host', () => {
		process.env.FLUXER_FORK_IDENTITY = '1';
		const instance = 'https://web.fluxer.app';
		const csp = directives(buildLocalAppCSP({nonce: 'n0nce', instanceOrigins: [instance]}));
		assert.ok(csp.get('style-src').includes(instance));
		assert.ok(csp.get('font-src').includes(instance));
		assert.ok(!csp.get('script-src').some((source) => /fluxer/iu.test(source)));
	});

	test("keeps upstream's Fluxer hosts with upstream's identity", () => {
		delete process.env.FLUXER_FORK_IDENTITY;
		const csp = directives(buildLocalAppCSP({nonce: 'n0nce'}));
		for (const name of ['script-src', 'style-src', 'font-src', 'worker-src', 'manifest-src']) {
			assert.ok(
				csp.get(name).some((source) => /fluxer/iu.test(source)),
				name,
			);
		}
	});
});
