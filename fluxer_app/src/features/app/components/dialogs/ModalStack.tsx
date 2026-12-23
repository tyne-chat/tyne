// SPDX-License-Identifier: AGPL-3.0-or-later

import {PortalHostContext} from '@app/features/ui/overlay/PortalHostContext';
import Modal from '@app/features/ui/state/Modal';
import {ModalStackContext} from '@app/features/ui/utils/ModalStackContext';
import {LinguiContext} from '@lingui/react';
import {AnimatePresence} from 'framer-motion';
import {observer} from 'mobx-react-lite';
import {useContext} from 'react';

// Fork imports.

import {startForkLeaveGuard} from '@app/features/ui/unsaved_changes/ForkLeaveGuard';
import {forkShowModalUnderQuestion} from '@app/features/ui/unsaved_changes/ForkModalStackVisibility';

interface ModalStackProps {
	ownerDocument?: Document;
}

export const ModalStack = observer(({ownerDocument = document}: ModalStackProps) => {
	useContext(LinguiContext);
	// Fork: the dialog under "Discard unsaved changes?" stays in view (tyne-chat/tyne#1258).
	const orderedModals = forkShowModalUnderQuestion(Modal.getOrderedModals(ownerDocument));
	return (
		<AnimatePresence data-flx="app.modal-stack.animate-presence">
			{orderedModals.map(
				({key, modal, stackIndex, isVisible, needsBackdrop, isTopmost, restoreFocusOnClose, portalHost}) => (
					<ModalStackContext.Provider
						key={key}
						value={{
							stackIndex,
							isVisible,
							needsBackdrop,
							isTopmost,
							restoreFocusOnClose,
							focusReturnHandledByStack: true,
						}}
					>
						<PortalHostContext.Provider value={portalHost}>{modal()}</PortalHostContext.Provider>
					</ModalStackContext.Provider>
				),
			)}
		</AnimatePresence>
	);
});

// Fork: ask before the page goes while a settings tab has unsaved edits (tyne-chat/tyne#1271). Started
// here because the settings, and the desktop app's question about them, are shown by this stack.
startForkLeaveGuard();
