// SPDX-License-Identifier: AGPL-3.0-or-later

import {
	FORK_APP_WINDOW_CHANNELS,
	FORK_EXTRA_APP_WINDOW_ARG,
	type ForkAppWindowAPI,
	type ForkTabMoveOutcome,
	type ForkTabMoveRequest,
	type ForkWindowTabSet,
} from '@fluxer/desktop_ipc/src/ForkAppWindowContract';

interface ForkAppWindowInvoker {
	invoke(channel: string, ...args: Array<unknown>): Promise<unknown>;
	send(channel: string, ...args: Array<unknown>): void;
	on(channel: string, listener: (event: unknown, ...args: Array<unknown>) => void): unknown;
	removeListener(channel: string, listener: (event: unknown, ...args: Array<unknown>) => void): unknown;
}

export function createForkAppWindowPreloadAPI(renderer: ForkAppWindowInvoker): {appWindows: ForkAppWindowAPI} {
	return {
		appWindows: Object.freeze({
			isExtraWindow: process.argv.includes(FORK_EXTRA_APP_WINDOW_ARG),
			open: (route: string): Promise<boolean> =>
				renderer.invoke(FORK_APP_WINDOW_CHANNELS.open, route) as Promise<boolean>,
			claimNotification: (key: string, channelId: string | null): Promise<boolean> =>
				renderer.invoke(FORK_APP_WINDOW_CHANNELS.claimNotification, key, channelId) as Promise<boolean>,
			reportViewedChannel: (channelId: string | null): void => {
				renderer.send(FORK_APP_WINDOW_CHANNELS.viewedChannel, channelId);
			},
			reportAccount: (accountKey: string | null): void => {
				renderer.send(FORK_APP_WINDOW_CHANNELS.account, accountKey);
			},
			startTabs: (): Promise<ForkWindowTabSet | null> =>
				renderer.invoke(FORK_APP_WINDOW_CHANNELS.startTabs) as Promise<ForkWindowTabSet | null>,
			reportTabs: (count: number, tabs: ForkWindowTabSet | null): void => {
				renderer.send(FORK_APP_WINDOW_CHANNELS.reportTabs, count, tabs);
			},
			moveTabs: (request: ForkTabMoveRequest): Promise<ForkTabMoveOutcome> =>
				renderer.invoke(FORK_APP_WINDOW_CHANNELS.moveTabs, request) as Promise<ForkTabMoveOutcome>,
			onReceiveTabs: (listener: (tabs: ForkWindowTabSet) => void): (() => void) => {
				const receive = (_event: unknown, tabs: unknown): void => listener(tabs as ForkWindowTabSet);
				renderer.on(FORK_APP_WINDOW_CHANNELS.receiveTabs, receive);
				return () => {
					renderer.removeListener(FORK_APP_WINDOW_CHANNELS.receiveTabs, receive);
				};
			},
		}),
	};
}
