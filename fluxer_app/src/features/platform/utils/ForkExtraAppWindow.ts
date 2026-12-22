// SPDX-License-Identifier: AGPL-3.0-or-later

import {getElectronAPI} from '@app/features/ui/utils/NativeUtils';

// Fork: whether this is one of the desktop app's extra windows (ForkAppWindows.ts), not the main one.
// What the app stores about "where the app is" belongs to the main window; the main process keeps an
// extra window's place and tabs. In a file of its own so that stores can use it without an import cycle.
export function isForkExtraAppWindow(): boolean {
	return getElectronAPI()?.appWindows?.isExtraWindow === true;
}
