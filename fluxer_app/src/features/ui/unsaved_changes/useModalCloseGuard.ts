// SPDX-License-Identifier: AGPL-3.0-or-later

// Fork: registers the calling dialog's close guard under its own stack key (tyne-chat/tyne#1259).
// See ForkModalCloseGuards.ts.

import {usePortalHost} from '@app/features/ui/overlay/PortalHostContext';
import Modal from '@app/features/ui/state/Modal';
import {registerModalCloseGuard} from '@app/features/ui/unsaved_changes/ForkModalCloseGuards';
import {ModalStackContext, UNSTACKED_MODAL_CONTEXT} from '@app/features/ui/utils/ModalStackContext';
import {useContext, useLayoutEffect, useRef} from 'react';

/**
 * `refuse` runs when something would close this dialog as "the dialog on top": it returns true to
 * keep the dialog open (after flashing its unsaved-changes bar), false to let it close.
 */
export function useModalCloseGuard(refuse: () => boolean): void {
	const stackPlacement = useContext(ModalStackContext);
	const portalHost = usePortalHost();
	const ownerDocument = portalHost?.ownerDocument ?? document;
	const refuseRef = useRef(refuse);
	useLayoutEffect(() => {
		refuseRef.current = refuse;
	});
	useLayoutEffect(() => {
		// A dialog rendered outside the modal stack (a test, an inline preview) has no key to guard.
		if (stackPlacement === UNSTACKED_MODAL_CONTEXT) return;
		const key = Modal.getKeyAtStackIndex(stackPlacement.stackIndex, ownerDocument);
		if (key == null) return;
		return registerModalCloseGuard(key, () => refuseRef.current());
	}, [ownerDocument, stackPlacement]);
}
