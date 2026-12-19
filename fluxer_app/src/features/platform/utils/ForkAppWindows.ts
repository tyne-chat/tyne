// SPDX-License-Identifier: AGPL-3.0-or-later

// Fork: the desktop app can have several app windows open at once (see the fork block at the end
// of fluxer_desktop/src/main/Window.ts). These are the calls the app makes because of that. In a
// browser, and in a desktop build without the feature, each one falls back to what a single
// window would do.

import {isDesktopTabsView} from '@app/features/desktop_tabs/state/DesktopTabsMode';
import {Logger} from '@app/features/platform/utils/AppLogger';
import {getElectronAPI} from '@app/features/ui/utils/NativeUtils';

const logger = new Logger('ForkAppWindows');

// Whether to offer "Open in new window". With desktop tabs on, the app has one window for now
// (tyne-chat/tyne#792).
export function canOpenRouteInNewWindow(): boolean {
	return !isDesktopTabsView();
}

// Opens an in-app route such as Routes.guildChannel(...) in another window (a new tab on the web).
export function openRouteInNewWindow(route: string): void {
	const appWindows = getElectronAPI()?.appWindows;
	if (appWindows == null) {
		window.open(route, '_blank');
		return;
	}
	appWindows.open(route).catch((error: unknown) => {
		logger.warn('Failed to open another app window', error);
	});
}

// Every open window hears about the same new message. Resolves true in the one window that
// should notify and play a sound for it, and always true where there is only one window.
export async function claimNotificationAcrossWindows(key: string, channelId: string | null = null): Promise<boolean> {
	const appWindows = getElectronAPI()?.appWindows;
	if (appWindows == null) return true;
	try {
		return await appWindows.claimNotification(key, channelId);
	} catch (error) {
		logger.warn('Failed to ask the other windows about a notification', error);
		return true;
	}
}
