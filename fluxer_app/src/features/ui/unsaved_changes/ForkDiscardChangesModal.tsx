// SPDX-License-Identifier: AGPL-3.0-or-later

// Fork: Reset asks before it throws unsaved changes away (tyne-chat/tyne#1258), and the question is
// hard to answer "discard" by accident:
//
// - "Keep editing" has the focus, so a second Space or Enter meant for Reset keeps the changes.
// - Discard does nothing for its first moments, so a double click on Reset, or a quick Tab and
//   Space, cannot reach it.
// - A held Enter or Space repeats, and the repeats belong to the press that opened the dialog: they
//   do nothing here.
// - Escape and a click outside keep the changes, as for any dialog. There is no Shift shortcut that
//   skips the question.
//
// Upstream's ConfirmModal focuses its primary button, so two Spaces go straight through it.

import * as Modal from '@app/features/app/components/dialogs/Modal';
import {Button} from '@app/features/ui/button/Button';
import * as ModalCommands from '@app/features/ui/commands/ModalCommands';
import {modal} from '@app/features/ui/commands/ModalCommands';
import {usePortalHost} from '@app/features/ui/overlay/PortalHostContext';
import type {TabData} from '@app/features/ui/state/UnsavedChanges';
import {forkQuestionAboutModalBelowKey} from '@app/features/ui/unsaved_changes/ForkModalStackVisibility';
import {usePopOwningModal} from '@app/features/ui/utils/ModalUtils';
import {msg} from '@lingui/core/macro';
import {useLingui} from '@lingui/react/macro';
import {useCallback, useEffect, useRef, useState} from 'react';

/** How long Discard ignores presses after the dialog opens. */
export const DISCARD_ARM_DELAY_MS = 600;

const DISCARD_TITLE_DESCRIPTOR = msg({
	message: 'Discard unsaved changes?',
	comment: 'Title of the confirmation shown when someone presses Reset on settings or a persona with unsaved changes.',
});
const DISCARD_DESCRIPTION_DESCRIPTOR = msg({
	message: "Your changes haven't been saved. Once discarded, they can't be brought back.",
	comment: 'Body of the confirmation shown when someone presses Reset on settings or a persona with unsaved changes.',
});
const KEEP_EDITING_DESCRIPTOR = msg({
	message: 'Keep editing',
	comment: 'Button in the discard confirmation that closes it and keeps the unsaved changes. It has the focus.',
});
const DISCARD_CHANGES_DESCRIPTOR = msg({
	message: 'Discard changes',
	comment: 'Red button in the discard confirmation that throws the unsaved changes away.',
});

function isActivationKey(event: KeyboardEvent): boolean {
	return event.key === 'Enter' || event.key === ' ';
}

interface ForkDiscardChangesModalProps {
	onDiscard: () => void;
}

export function ForkDiscardChangesModal({onDiscard}: ForkDiscardChangesModalProps) {
	const {i18n} = useLingui();
	const close = usePopOwningModal();
	const portalHost = usePortalHost();
	const ownerDocument = portalHost?.ownerDocument ?? document;
	const keepEditingRef = useRef<HTMLButtonElement | null>(null);
	const [armed, setArmed] = useState(false);
	useEffect(() => {
		const timer = window.setTimeout(() => setArmed(true), DISCARD_ARM_DELAY_MS);
		return () => window.clearTimeout(timer);
	}, []);
	useEffect(() => {
		const ignoreRepeats = (event: KeyboardEvent) => {
			if (!event.repeat || !isActivationKey(event)) return;
			event.preventDefault();
			event.stopPropagation();
		};
		ownerDocument.addEventListener('keydown', ignoreRepeats, {capture: true});
		return () => ownerDocument.removeEventListener('keydown', ignoreRepeats, {capture: true});
	}, [ownerDocument]);
	const handleDiscard = useCallback(() => {
		if (!armed) return;
		close();
		onDiscard();
	}, [armed, close, onDiscard]);
	return (
		<Modal.Root
			size="small"
			initialFocusRef={keepEditingRef}
			centered
			data-flx="ui.unsaved-changes.fork-discard-changes-modal.modal-root"
		>
			<Modal.Header
				title={i18n._(DISCARD_TITLE_DESCRIPTOR)}
				data-flx="ui.unsaved-changes.fork-discard-changes-modal.modal-header"
			/>
			<Modal.Content data-flx="ui.unsaved-changes.fork-discard-changes-modal.modal-content">
				<Modal.ContentLayout data-flx="ui.unsaved-changes.fork-discard-changes-modal.modal-content-layout">
					<Modal.Description data-flx="ui.unsaved-changes.fork-discard-changes-modal.modal-description">
						{i18n._(DISCARD_DESCRIPTION_DESCRIPTOR)}
					</Modal.Description>
				</Modal.ContentLayout>
			</Modal.Content>
			<Modal.Footer data-flx="ui.unsaved-changes.fork-discard-changes-modal.modal-footer">
				<Button
					variant="secondary"
					onClick={close}
					ref={keepEditingRef}
					data-flx="ui.unsaved-changes.fork-discard-changes-modal.button.keep-editing"
				>
					{i18n._(KEEP_EDITING_DESCRIPTOR)}
				</Button>
				<Button
					variant="danger"
					onClick={handleDiscard}
					aria-disabled={!armed}
					data-flx="ui.unsaved-changes.fork-discard-changes-modal.button.discard"
				>
					{i18n._(DISCARD_CHANGES_DESCRIPTOR)}
				</Button>
			</Modal.Footer>
		</Modal.Root>
	);
}

/** Asks whether to throw unsaved changes away; `onDiscard` runs only on a deliberate "Discard changes". */
export function confirmDiscardChanges(onDiscard: () => void): void {
	ModalCommands.pushWithKey(
		modal(() => (
			<ForkDiscardChangesModal
				onDiscard={onDiscard}
				data-flx="ui.unsaved-changes.fork-discard-changes-modal.confirm-discard-changes.fork-discard-changes-modal"
			/>
		)),
		forkQuestionAboutModalBelowKey(),
	);
}

/**
 * The settings bar's Reset, asking first. A bar that renames Reset (Authorized apps' "Clear
 * selection") is not throwing edits away, and is not asked about.
 */
export function forkConfirmedReset(tabData: TabData): (() => void) | undefined {
	const {onReset, resetLabel} = tabData;
	if (onReset == null || resetLabel != null) return onReset;
	return () => confirmDiscardChanges(onReset);
}
