// SPDX-License-Identifier: AGPL-3.0-or-later

import {GenericErrorModal} from '@app/features/app/components/alerts/GenericErrorModal';
import styles from '@app/features/messaging/components/alerts/ForkFileNotSentModal.module.css';
import {forkFileNotSentText} from '@app/features/messaging/utils/ForkFileNotSentText';
import * as ModalCommands from '@app/features/ui/commands/ModalCommands';
import {modal} from '@app/features/ui/commands/ModalCommands';
import type {I18n} from '@lingui/core';
import {msg} from '@lingui/core/macro';

const YOUR_MESSAGE_DIDN_T_SEND_DESCRIPTOR = msg({
	message: "Your message didn't send",
	comment: 'Label in the message send failed modal.',
});
const YOUR_MESSAGE_DIDN_T_UPDATE_DESCRIPTOR = msg({
	message: "Your message didn't update",
	comment: 'Label in the message edit failed modal.',
});

/**
 * Shows which file stopped a message, when the error names one. Returns false, and shows nothing, for every other
 * error.
 */
export function forkShowFileNotSent(i18n: I18n, error: unknown, doing: 'send' | 'edit'): boolean {
	const message = forkFileNotSentText(i18n, error);
	if (message === null) return false;
	const title = i18n._(doing === 'send' ? YOUR_MESSAGE_DIDN_T_SEND_DESCRIPTOR : YOUR_MESSAGE_DIDN_T_UPDATE_DESCRIPTOR);
	ModalCommands.push(
		modal(() => (
			<GenericErrorModal
				title={title}
				message={
					<span className={styles.message} data-flx="messaging.fork-file-not-sent-modal.message">
						{message}
					</span>
				}
				data-flx="messaging.fork-file-not-sent-modal.generic-error-modal"
			/>
		)),
	);
	return true;
}
