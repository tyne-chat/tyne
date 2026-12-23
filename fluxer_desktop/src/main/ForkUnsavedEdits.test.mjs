// SPDX-License-Identifier: AGPL-3.0-or-later

// Fork: the question before a quit, close, reload or restart that would lose unsaved settings
// (tyne-chat/tyne#1271), with Electron stubbed out. How the windows use it is in
// ForkExtraAppWindows.test.mjs.

import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {afterEach, beforeEach, describe, mock, test} from 'node:test';
import {installElectronStub} from './ForkLocalAppTestSupport.test.mjs';

const {FORK_UNSAVED_EDITS_CHANNELS: CHANNELS} = await import('@fluxer/desktop_ipc/src/ForkUnsavedEditsContract');

let caseNumber = 0;
let nextContentsId = 1;

function createPage(windows) {
	const contents = Object.assign(new EventEmitter(), {
		id: nextContentsId++,
		asked: [],
		destroyed: false,
		isDestroyed: () => contents.destroyed,
		send: (channel, id) => {
			assert.equal(channel, CHANNELS.ask);
			contents.asked.push(id);
		},
	});
	const window = {webContents: contents, shown: 0, isDestroyed: () => false, isMinimized: () => false, focus() {}};
	window.show = () => (window.shown += 1);
	windows.push(window);
	return {contents, window};
}

describe('asking before unsaved settings are lost', () => {
	let app;
	let powerMonitor;
	let windows;
	let edits;
	let quits;

	const report = (page, unsaved) => edits.forkUnsavedEditsReported(page.contents, unsaved);
	const shown = (page) => edits.forkUnsavedEditsQuestionShown(page.contents, page.contents.asked.at(-1));
	const answer = (page, discard, id = page.contents.asked.at(-1)) =>
		edits.forkUnsavedEditsAnswered(page.contents, id, discard);

	beforeEach(async () => {
		mock.timers.enable({apis: ['setTimeout', 'Date']});
		windows = [];
		quits = 0;
		powerMonitor = new EventEmitter();
		app = new EventEmitter();
		// As Electron does: every quit goes through `before-quit`, looked up on the app object.
		app.quit = () => {
			let prevented = false;
			app.emit('before-quit', {preventDefault: () => (prevented = true)});
			if (!prevented) quits += 1;
		};
		installElectronStub({
			app,
			powerMonitor,
			BrowserWindow: {fromWebContents: (contents) => windows.find((w) => w.webContents === contents) ?? null},
		});
		caseNumber += 1;
		edits = await import(`./ForkUnsavedEdits.ts?case=${caseNumber}`);
	});

	afterEach(() => mock.timers.reset());

	test('nothing is asked while nothing is unsaved', () => {
		const page = createPage(windows);
		const proceed = mock.fn();
		assert.equal(edits.forkAsksAboutUnsavedEdits(proceed), false);
		report(page, true);
		report(page, false);
		assert.equal(edits.forkAsksAboutUnsavedEdits(proceed), false);
		assert.equal(proceed.mock.callCount(), 0);
		assert.deepEqual(page.contents.asked, []);
	});

	test('the window with the edits comes forward and asks, and Discard lets the action through', () => {
		const page = createPage(windows);
		report(page, true);
		const proceed = mock.fn(() => assert.equal(edits.forkAsksAboutUnsavedEdits(proceed), false));
		assert.equal(edits.forkAsksAboutUnsavedEdits(proceed), true);
		assert.equal(page.window.shown, 1);
		shown(page);
		assert.equal(proceed.mock.callCount(), 0);
		answer(page, true);
		assert.equal(proceed.mock.callCount(), 1);
	});

	test('edits given up are asked about again when the action came to nothing', () => {
		const page = createPage(windows);
		report(page, true);
		edits.forkAsksAboutUnsavedEdits(() => {});
		answer(page, true);
		assert.equal(
			edits.forkAsksAboutUnsavedEdits(() => {}),
			false,
		);
		mock.timers.tick(30_000);
		assert.equal(
			edits.forkAsksAboutUnsavedEdits(() => {}),
			true,
		);
	});

	test('every window with edits is asked in turn, and keeping them in one keeps them in all', () => {
		const first = createPage(windows);
		const second = createPage(windows);
		report(first, true);
		report(second, true);
		const done = mock.fn();
		const quit = () => edits.forkAsksAboutUnsavedEdits(quit) || done();
		quit();
		answer(first, true);
		assert.equal(second.contents.asked.length, 1);
		answer(second, false);
		assert.equal(done.mock.callCount(), 0);
		quit();
		assert.equal(first.contents.asked.length, 2);
	});

	test('an action on one window leaves the others out', () => {
		const first = createPage(windows);
		const second = createPage(windows);
		report(first, true);
		assert.equal(
			edits.forkAsksAboutUnsavedEdits(() => {}, second.contents),
			false,
		);
		assert.equal(
			edits.forkAsksAboutUnsavedEdits(() => {}, first.contents),
			true,
		);
	});

	test('asking twice shows one question, about the latest request', () => {
		const page = createPage(windows);
		report(page, true);
		const close = mock.fn();
		const quit = mock.fn();
		edits.forkAsksAboutUnsavedEdits(close);
		edits.forkAsksAboutUnsavedEdits(quit);
		assert.equal(page.contents.asked.length, 1);
		answer(page, true);
		assert.equal(close.mock.callCount(), 0);
		assert.equal(quit.mock.callCount(), 1);
	});

	test('a page that cannot show the question does not hold the action up', () => {
		const hung = createPage(windows);
		report(hung, true);
		const proceed = mock.fn();
		edits.forkAsksAboutUnsavedEdits(proceed);
		mock.timers.tick(2999);
		assert.equal(proceed.mock.callCount(), 0);
		mock.timers.tick(1);
		assert.equal(proceed.mock.callCount(), 1);
	});

	test('a question on screen waits as long as it takes', () => {
		const page = createPage(windows);
		report(page, true);
		const proceed = mock.fn();
		edits.forkAsksAboutUnsavedEdits(proceed);
		shown(page);
		mock.timers.tick(3_600_000);
		assert.equal(proceed.mock.callCount(), 0);
	});

	for (const event of ['render-process-gone', 'destroyed', 'did-navigate']) {
		test(`a page lost to ${event} has nothing left to ask about`, () => {
			const page = createPage(windows);
			report(page, true);
			const proceed = mock.fn();
			edits.forkAsksAboutUnsavedEdits(proceed);
			shown(page);
			page.contents.emit(event);
			assert.equal(proceed.mock.callCount(), 1);
			assert.equal(
				edits.forkAsksAboutUnsavedEdits(() => {}),
				false,
			);
		});
	}

	test('only the page that was asked can answer, and only the question on screen', () => {
		const page = createPage(windows);
		const other = createPage(windows);
		report(page, true);
		const proceed = mock.fn();
		edits.forkAsksAboutUnsavedEdits(proceed);
		answer(other, true, page.contents.asked[0]);
		answer(page, true, page.contents.asked[0] + 1);
		assert.equal(proceed.mock.callCount(), 0);
	});

	test('an update waits for the answer', async () => {
		assert.equal(await edits.forkMayLoseUnsavedEdits(), true);
		const page = createPage(windows);
		report(page, true);
		const kept = edits.forkMayLoseUnsavedEdits();
		answer(page, false);
		assert.equal(await kept, false);
		const discarded = edits.forkMayLoseUnsavedEdits();
		answer(page, true);
		assert.equal(await discarded, true);
	});

	test('an update asked about while a quit is requested is put off', async () => {
		const page = createPage(windows);
		report(page, true);
		const update = edits.forkMayLoseUnsavedEdits();
		edits.forkAsksAboutUnsavedEdits(() => {});
		assert.equal(await update, false);
	});

	describe('quitting', () => {
		let heard;

		beforeEach(() => {
			heard = 0;
			app.on('before-quit', () => (heard += 1));
			edits.installForkQuitQuestion();
		});

		test("a quit that has to wait does not reach upstream's listeners, and goes on after Discard", () => {
			const page = createPage(windows);
			report(page, true);
			app.quit();
			assert.deepEqual([heard, quits], [0, 0]);
			answer(page, false);
			assert.deepEqual([heard, quits], [0, 0]);
			app.quit();
			answer(page, true);
			assert.deepEqual([heard, quits], [1, 1]);
		});

		test('a quit under way is not asked about again', () => {
			const page = createPage(windows);
			app.quit();
			report(page, true);
			app.quit();
			assert.deepEqual([heard, quits], [2, 2]);
			assert.deepEqual(page.contents.asked, []);
		});

		test('a system that shuts down is not held up', () => {
			const page = createPage(windows);
			report(page, true);
			powerMonitor.emit('shutdown');
			app.quit();
			assert.deepEqual([heard, quits], [1, 1]);
		});

		test('other app events pass through', () => {
			const activated = mock.fn();
			app.on('activate', activated);
			assert.equal(app.emit('activate', 'event', true), true);
			assert.deepEqual(activated.mock.calls[0].arguments, ['event', true]);
		});
	});
});
