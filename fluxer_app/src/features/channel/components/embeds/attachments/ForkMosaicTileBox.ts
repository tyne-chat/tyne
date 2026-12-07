// SPDX-License-Identifier: AGPL-3.0-or-later

// Fork: the size of a tile in the fork's gallery rows (tyne-chat/tyne#1145), handed to AttachmentGridItem
// for its image request through context, so upstream's parameter list stays as upstream has it.

import {createContext, useContext} from 'react';

export interface ForkTileBox {
	width: number;
	height: number;
}

export const ForkTileBoxContext = createContext<ForkTileBox | null>(null);

/** The tile's size when it is drawn in the fork's gallery rows, else null. */
export function useForkTileBox(): ForkTileBox | null {
	return useContext(ForkTileBoxContext);
}
