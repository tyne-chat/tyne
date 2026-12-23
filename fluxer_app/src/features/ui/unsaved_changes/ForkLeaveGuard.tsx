// SPDX-License-Identifier: AGPL-3.0-or-later

// Fork: a reload, a closed tab or window, a quit or a restart for an update asks first while a
// settings tab has unsaved edits (tyne-chat/tyne#1271).
//
// In a browser only the browser can ask, in its own words, from `beforeunload`. The desktop app shows
// nothing for a page that refuses to unload, so there the main process asks this page before it closes,
// reloads or restarts anything (ForkUnsavedEdits.ts in fluxer_desktop), and the question is the one
// Reset asks.

import * as ModalCommands from '@app/features/ui/commands/ModalCommands';
import {modal} from '@app/features/ui/commands/ModalCommands';
import {ForkDiscardChangesModal} from '@app/features/ui/unsaved_changes/ForkDiscardChangesModal';
import {forkQuestionAboutModalBelowKey} from '@app/features/ui/unsaved_changes/ForkModalStackVisibility';
import {forkPageHoldsUnsavedEdits} from '@app/features/ui/unsaved_changes/ForkUnsavedTab';
import {isElectron} from '@app/features/ui/utils/ElectronRuntime';
import {getElectronAPI} from '@app/features/ui/utils/NativeUtils';
import type {ForkUnsavedEditsAPI} from '@fluxer/desktop_ipc/src/ForkUnsavedEditsContract';
import {reaction} from 'mobx';
import {useEffect, useRef} from 'react';

interface ForkLeaveQuestionProps {
	onShown: () => void;
	onAnswer: (discard: boolean) => void;
}

// Whatever closes the question without Discard (Keep editing, Escape, a click outside, another dialog
// clearing the stack) keeps the edits.
export function ForkLeaveQuestion({onShown, onAnswer}: ForkLeaveQuestionProps) {
	const answeredRef = useRef(false);
	const callbacksRef = useRef({onShown, onAnswer});
	useEffect(() => {
		callbacksRef.current.onShown();
		return () => {
			if (!answeredRef.current) callbacksRef.current.onAnswer(false);
		};
	}, []);
	return (
		<ForkDiscardChangesModal
			onDiscard={() => {
				answeredRef.current = true;
				onAnswer(true);
			}}
			data-flx="ui.unsaved-changes.fork-leave-guard.fork-leave-question.fork-discard-changes-modal"
		/>
	);
}

function askBrowserToConfirm(event: BeforeUnloadEvent): void {
	if (!forkPageHoldsUnsavedEdits()) return;
	event.preventDefault();
	// Browsers from before 2024 ask only when this is set.
	event.returnValue = true;
}

function answerDesktopApp(desktop: ForkUnsavedEditsAPI): void {
	reaction(forkPageHoldsUnsavedEdits, (unsaved) => desktop.report(unsaved));
	desktop.onAsk((questionId) => {
		ModalCommands.pushWithKey(
			modal(() => (
				<ForkLeaveQuestion
					onShown={() => desktop.shown(questionId)}
					onAnswer={(discard) => desktop.answer(questionId, discard)}
					data-flx="ui.unsaved-changes.fork-leave-guard.answer-desktop-app.fork-leave-question"
				/>
			)),
			forkQuestionAboutModalBelowKey(),
		);
	});
}

let started = false;

export function startForkLeaveGuard(): void {
	if (started || typeof window === 'undefined') return;
	started = true;
	if (!isElectron()) {
		window.addEventListener('beforeunload', askBrowserToConfirm);
		return;
	}
	const desktop = getElectronAPI()?.unsavedEdits;
	if (desktop != null) answerDesktopApp(desktop);
}
