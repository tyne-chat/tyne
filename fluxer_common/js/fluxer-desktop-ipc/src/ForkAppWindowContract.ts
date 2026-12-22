// SPDX-License-Identifier: AGPL-3.0-or-later

// Fork: what the app (renderer) can ask of the desktop main process about the extra app windows
// this fork adds. The main process side is the fork block at the end of
// fluxer_desktop/src/main/Window.ts; the app side is fluxer_app's ForkAppWindows.ts.

export const FORK_APP_WINDOW_CHANNELS = Object.freeze({
	open: 'fork-app-window:open',
	claimNotification: 'fork-app-window:claim-notification',
	viewedChannel: 'fork-app-window:viewed-channel',
	account: 'fork-app-window:account',
	startTabs: 'fork-app-window:start-tabs',
	reportTabs: 'fork-app-window:report-tabs',
	moveTabs: 'fork-app-window:move-tabs',
	receiveTabs: 'fork-app-window:receive-tabs',
} as const);

// Tells the preload script of a window that it is one of the extra ones.
export const FORK_EXTRA_APP_WINDOW_ARG = '--fork-extra-app-window';

// The place tabs of one window, or some of them on their way to another window. The main process
// carries them without looking inside: `state` is JSON that the app writes and checks (ForkWindowTabs.ts
// in fluxer_app).
export interface ForkWindowTabSet {
	// The account the tabs were open on; a window on another account starts without them.
	readonly account: string;
	readonly count: number;
	readonly state: string;
}

export interface ForkTabMoveRequest {
	readonly tabs: ForkWindowTabSet;
	// The route a new window opens on: that of the active tab among those moved.
	readonly route: string;
	// These are all the tabs their window has.
	readonly isWholeWindow: boolean;
	// Dropped with the pointer, so where it is decides the window. Otherwise a new window opens.
	readonly byPointer: boolean;
}

// Only the first two take the tabs; after any other the window they came from keeps them.
export type ForkTabMoveOutcome = 'new_window' | 'other_window' | 'cap_reached' | 'refused';

export interface ForkAppWindowAPI {
	// Whether this is an extra window, not the main one.
	readonly isExtraWindow: boolean;
	// Opens another app window on an in-app route such as /channels/1/2. Resolves false if it could not.
	open: (route: string) => Promise<boolean>;
	// Every window hears about the same new message. Resolves true for the one window that
	// should notify and play a sound for it.
	claimNotification: (key: string, channelId: string | null) => Promise<boolean>;
	// The channel this window is showing while it has focus, or null.
	reportViewedChannel: (channelId: string | null) => void;
	// The account this window is signed in to, or null. When it changes, the other windows reload.
	reportAccount: (accountKey: string | null) => void;
	// The tabs this window starts with, if not its own from the app's storage. The main window keeps
	// its tabs there. An extra window has no place of its own there, so the main process keeps them
	// for it, with the window's place on screen.
	startTabs: () => Promise<ForkWindowTabSet | null>;
	// How many tabs this window shows (0 with tabs off) and, from an extra window, which.
	reportTabs: (count: number, tabs: ForkWindowTabSet | null) => void;
	// Moves tabs to the window under the pointer, or to a new one.
	moveTabs: (request: ForkTabMoveRequest) => Promise<ForkTabMoveOutcome>;
	// Tabs moved here from another window.
	onReceiveTabs: (listener: (tabs: ForkWindowTabSet) => void) => () => void;
}
