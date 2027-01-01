// SPDX-License-Identifier: AGPL-3.0-or-later

// Fork: an upload to Favorites that the API refused because of the file itself says which file and what helps
// (`ForkFileNotSentText.ts`), in place of upstream's "Try again", which never helps with the same file.

import {forkFavoriteNotAddedText} from '@app/features/messaging/utils/ForkFileNotSentText';
import * as ToastCommands from '@app/features/ui/commands/ToastCommands';
import {i18n} from '@lingui/core';

/** Shows why the file was refused. False for every other error, which upstream's code reports. */
export function forkToastFavoriteNotAdded(error: unknown): boolean {
	const text = forkFavoriteNotAddedText(i18n, error);
	if (text === null) return false;
	ToastCommands.error(text);
	return true;
}
