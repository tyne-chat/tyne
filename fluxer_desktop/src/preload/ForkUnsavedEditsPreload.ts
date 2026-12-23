// SPDX-License-Identifier: AGPL-3.0-or-later

import {FORK_UNSAVED_EDITS_CHANNELS, type ForkUnsavedEditsAPI} from '@fluxer/desktop_ipc/src/ForkUnsavedEditsContract';

interface ForkUnsavedEditsInvoker {
	send(channel: string, ...args: Array<unknown>): void;
	on(channel: string, listener: (event: unknown, ...args: Array<unknown>) => void): unknown;
	removeListener(channel: string, listener: (event: unknown, ...args: Array<unknown>) => void): unknown;
}

export function createForkUnsavedEditsPreloadAPI(renderer: ForkUnsavedEditsInvoker): {
	unsavedEdits: ForkUnsavedEditsAPI;
} {
	return {
		unsavedEdits: Object.freeze({
			report: (unsaved: boolean): void => {
				renderer.send(FORK_UNSAVED_EDITS_CHANNELS.report, unsaved);
			},
			onAsk: (listener: (questionId: number) => void): (() => void) => {
				const receive = (_event: unknown, questionId: unknown): void => listener(questionId as number);
				renderer.on(FORK_UNSAVED_EDITS_CHANNELS.ask, receive);
				return () => {
					renderer.removeListener(FORK_UNSAVED_EDITS_CHANNELS.ask, receive);
				};
			},
			shown: (questionId: number): void => {
				renderer.send(FORK_UNSAVED_EDITS_CHANNELS.shown, questionId);
			},
			answer: (questionId: number, discard: boolean): void => {
				renderer.send(FORK_UNSAVED_EDITS_CHANNELS.answer, questionId, discard);
			},
		}),
	};
}
