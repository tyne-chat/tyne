// SPDX-License-Identifier: AGPL-3.0-or-later

import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {generateKeyPairSync, sign} from 'node:crypto';
import {once} from 'node:events';
import {mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {after, before, beforeEach, describe, test} from 'node:test';
import {fileURLToPath} from 'node:url';

// The release workflow's check of the published checksums (tyne-chat/tyne#1384): adding the macOS
// build replaces the list and its signature, and GitHub hands out the old files for a moment.
const SCRIPT = fileURLToPath(new URL('../../scripts/fork-check-published-signature.sh', import.meta.url));

const {publicKey, privateKey} = generateKeyPairSync('ed25519');
const signed = (text) => ({list: text, signature: sign(null, Buffer.from(text), privateKey)});
const WITHOUT_MAC = signed('aa  Tyne-linux.deb\ncc  Tyne-win.exe\n');
const WITH_MAC = signed('aa  Tyne-linux.deb\nbb  Tyne-mac.dmg\ncc  Tyne-win.exe\n');
const MISSING = {list: null, signature: null};

let folder;
let server;
let address;
// What each attempt finds; the last one stays.
let answers = [];
let listRequests = 0;

function run(args, attempts = answers.length) {
	const env = {...process.env, FORK_CHECK_ATTEMPTS: String(attempts), FORK_CHECK_PAUSE: '0'};
	return new Promise((resolve) => {
		execFile('bash', [SCRIPT, ...args], {env}, (error, stdout, stderr) => {
			resolve({code: error ? error.code : 0, output: stdout + stderr});
		});
	});
}

describe('fork-check-published-signature.sh', () => {
	const keys = () => path.join(folder, 'keys.pem');
	const expected = () => path.join(folder, 'expected.txt');

	before(async () => {
		folder = mkdtempSync(path.join(tmpdir(), 'tyne-published-signature-'));
		writeFileSync(keys(), publicKey.export({type: 'spki', format: 'pem'}));
		writeFileSync(expected(), WITH_MAC.list);
		server = createServer((request, response) => {
			if (request.url === '/SHA256SUMS.txt') listRequests += 1;
			const answer = answers[Math.min(Math.max(listRequests, 1), answers.length) - 1];
			const body = request.url.endsWith('.sig') ? answer.signature : answer.list;
			response.writeHead(body == null ? 404 : 200);
			response.end(body ?? 'Not Found');
		});
		server.listen(0, '127.0.0.1');
		await once(server, 'listening');
		address = `http://127.0.0.1:${server.address().port}`;
	});

	after(() => {
		server.close();
		rmSync(folder, {recursive: true, force: true});
	});

	beforeEach(() => {
		answers = [];
		listRequests = 0;
	});

	test('accepts the new list at once', async () => {
		answers = [WITH_MAC];
		const {code, output} = await run([address, keys(), expected()]);
		assert.equal(code, 0, output);
		assert.equal(listRequests, 1);
	});

	test('waits while the old list, no file or a mixed pair is handed out', async () => {
		answers = [WITHOUT_MAC, MISSING, {list: WITH_MAC.list, signature: WITHOUT_MAC.signature}, WITH_MAC];
		const {code, output} = await run([address, keys(), expected()]);
		assert.equal(code, 0, output);
		assert.equal(listRequests, 4);
	});

	test('fails when the list stays the old one, although its signature is right', async () => {
		answers = [WITHOUT_MAC];
		const {code, output} = await run([address, keys(), expected()], 3);
		assert.equal(code, 1, output);
		assert.match(output, /::error::/);
		assert.equal(listRequests, 3);
	});

	test('fails when no key made the signature', async () => {
		const other = generateKeyPairSync('ed25519').privateKey;
		answers = [{list: WITH_MAC.list, signature: sign(null, Buffer.from(WITH_MAC.list), other)}];
		const {code, output} = await run([address, keys(), expected()], 2);
		assert.equal(code, 1, output);
	});

	test('without an expected list, checks only that the pair belongs together', async () => {
		answers = [{list: WITH_MAC.list, signature: WITHOUT_MAC.signature}, WITHOUT_MAC];
		const {code, output} = await run([address, keys()]);
		assert.equal(code, 0, output);
		assert.equal(listRequests, 2);
	});

	test('stops at once when the expected list is not there', async () => {
		answers = [WITH_MAC];
		const {code} = await run([address, keys(), path.join(folder, 'nowhere.txt')]);
		assert.equal(code, 2);
		assert.equal(listRequests, 0);
	});
});
