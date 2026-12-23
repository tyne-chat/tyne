// SPDX-License-Identifier: AGPL-3.0-or-later

// Fork: settings with unsaved edits are not closed over without asking (tyne-chat/tyne#1271).
//
// A page that refuses to unload from `beforeunload` gets no dialog in Electron: the window just does
// not close, and a refused quit leaves the app half shut down, with its watchdog about to kill it. So
// the page never refuses. It reports whether it holds unsaved edits, and what a person can ask for
// (quit, close, reload, restart, "Restart now" for an update) comes here before it starts. The window
// with the edits shows the app's own "Discard unsaved changes?", and on Discard the same action runs
// again and finds the edits given up.
//
// Never asked: a crashed or hung page, windows upstream closes for an update already under way, and a
// system that is shutting down.

import {createChildLogger} from '@electron/common/Logger';
import {FORK_UNSAVED_EDITS_CHANNELS} from '@fluxer/desktop_ipc/src/ForkUnsavedEditsContract';
import {app, BrowserWindow, powerMonitor, type WebContents} from 'electron';

const logger = createChildLogger('ForkUnsavedEdits');

// A quit takes several rounds (upstream puts the first one off while it saves the boot state), so the
// edits stay given up for a while. Not for ever: the action may still come to nothing.
const GIVEN_UP_MS = 30_000;
const SHOWN_TIMEOUT_MS = 3000;

interface Holder {
	readonly contents: WebContents;
	unsaved: boolean;
	givenUpUntil: number;
}

interface Question {
	readonly id: number;
	readonly contentsId: number;
	proceed: () => void;
	onKeep: (() => void) | undefined;
	shownTimer: NodeJS.Timeout | null;
}

const holders = new Map<number, Holder>();
let question: Question | null = null;
let lastQuestionId = 0;
let quitting = false;
let systemShuttingDown = false;

function endQuestion(): Question | null {
	const ended = question;
	question = null;
	if (ended?.shownTimer != null) clearTimeout(ended.shownTimer);
	return ended;
}

// The page went away, or cannot answer: there is nothing left to ask about in it.
function forgetEdits(contentsId: number): void {
	const holder = holders.get(contentsId);
	if (holder !== undefined) holder.unsaved = false;
	if (question?.contentsId === contentsId) endQuestion()?.proceed();
}

function holderOf(contents: WebContents): Holder {
	const known = holders.get(contents.id);
	if (known !== undefined) return known;
	const contentsId = contents.id;
	const holder: Holder = {contents, unsaved: false, givenUpUntil: 0};
	holders.set(contentsId, holder);
	contents.on('did-navigate', () => forgetEdits(contentsId));
	contents.on('render-process-gone', () => forgetEdits(contentsId));
	contents.once('destroyed', () => {
		forgetEdits(contentsId);
		holders.delete(contentsId);
	});
	return holder;
}

function bringForward(contents: WebContents): void {
	const window = BrowserWindow.fromWebContents(contents);
	if (window === null || window.isDestroyed()) return;
	if (window.isMinimized()) window.restore();
	window.show();
	window.focus();
}

/**
 * True when a window has to be asked first: the caller must stop, and `proceed` runs if the person
 * gives the edits up. It should do the same thing again, which asks the next window with edits or goes
 * through. `only` limits the question to one page, for an action that leaves the others alone.
 */
export function forkAsksAboutUnsavedEdits(proceed: () => void, only?: WebContents, onKeep?: () => void): boolean {
	if (quitting || systemShuttingDown) return false;
	const now = Date.now();
	const holder = [...holders.values()].find(
		({contents, unsaved, givenUpUntil}) =>
			unsaved && givenUpUntil <= now && !contents.isDestroyed() && (only ?? contents) === contents,
	);
	if (holder === undefined) return false;
	const {contents} = holder;
	bringForward(contents);
	if (question?.contentsId === contents.id) {
		// Asked again while the question is on screen: one question, about the latest request.
		const replaced = question.onKeep;
		question.proceed = proceed;
		question.onKeep = onKeep;
		replaced?.();
		return true;
	}
	endQuestion()?.onKeep?.();
	lastQuestionId += 1;
	const id = lastQuestionId;
	question = {
		id,
		contentsId: contents.id,
		proceed,
		onKeep,
		shownTimer: setTimeout(() => {
			logger.warn('A window with unsaved edits did not show the question, going on without it');
			forgetEdits(contents.id);
		}, SHOWN_TIMEOUT_MS),
	};
	contents.send(FORK_UNSAVED_EDITS_CHANNELS.ask, id);
	return true;
}

/** Resolves true once no window holds unsaved edits that the person wants to keep. */
export function forkMayLoseUnsavedEdits(): Promise<boolean> {
	return new Promise((resolve) => {
		const next = (): void => {
			if (!forkAsksAboutUnsavedEdits(next, undefined, () => resolve(false))) resolve(true);
		};
		next();
	});
}

// What a page sends. Window.ts receives it, and only from the app's own windows.
export function forkUnsavedEditsReported(contents: WebContents, unsaved: boolean): void {
	const holder = holderOf(contents);
	holder.unsaved = unsaved;
	holder.givenUpUntil = 0;
}

function questionTo(contents: WebContents, questionId: unknown): Question | null {
	return question !== null && question.id === questionId && question.contentsId === contents.id ? question : null;
}

export function forkUnsavedEditsQuestionShown(contents: WebContents, questionId: unknown): void {
	const asked = questionTo(contents, questionId);
	if (asked === null || asked.shownTimer === null) return;
	clearTimeout(asked.shownTimer);
	asked.shownTimer = null;
}

export function forkUnsavedEditsAnswered(contents: WebContents, questionId: unknown, discard: boolean): void {
	const answered = questionTo(contents, questionId);
	if (answered === null) return;
	endQuestion();
	if (discard) {
		const holder = holders.get(contents.id);
		if (holder !== undefined) holder.givenUpUntil = Date.now() + GIVEN_UP_MS;
		answered.proceed();
		return;
	}
	// Nothing closes after all, so a window that gave its edits up on the way still has them.
	for (const holder of holders.values()) holder.givenUpUntil = 0;
	answered.onKeep?.();
}

/**
 * Asks before the app quits, however that was requested. Upstream's own `before-quit` listeners start
 * shutting parts of the app down and do not start them again, so a quit that has to wait must not reach
 * them: it is held back where Electron emits the event.
 */
export function installForkQuitQuestion(): void {
	const emit = app.emit.bind(app) as (name: string | symbol, ...args: Array<unknown>) => boolean;
	const emitUnlessAsking = (name: string | symbol, ...args: Array<unknown>): boolean => {
		if (name === 'before-quit') {
			if (forkAsksAboutUnsavedEdits(() => app.quit())) {
				(args[0] as Electron.Event).preventDefault();
				return true;
			}
			quitting = true;
		}
		return emit(name, ...args);
	};
	app.emit = emitUnlessAsking as typeof app.emit;
	powerMonitor.on('shutdown', () => {
		systemShuttingDown = true;
	});
}
