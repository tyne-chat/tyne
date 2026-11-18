// SPDX-License-Identifier: AGPL-3.0-or-later

import {Routes} from '@app/app/Routes';
import type {Channel} from '@app/features/channel/models/Channel';
import * as NavigationCommands from '@app/features/navigation/commands/NavigationCommands';
import Navigation from '@app/features/navigation/state/Navigation';
import * as RouterUtils from '@app/features/navigation/utils/RouterUtils';
import ThreadPanel from '@app/features/threads/state/ThreadPanel';
import MobileLayout from '@app/features/ui/state/MobileLayout';

// Fork imports.

import {dmThreadRouteGuildId} from '@app/features/threads/fork/ForkDmThreads';

export interface ThreadOpenEvent {
	readonly shiftKey: boolean;
}

export function threadRoute(thread: Channel, messageId?: string): string | null {
	// Fork: a DM thread opens under ME, as its DM does (tyne-chat/tyne#699).
	const guildId = thread.guildId ?? dmThreadRouteGuildId(thread);
	if (!guildId || !thread.parentId) return null;
	return Routes.threadPanel(guildId, thread.parentId, thread.id, messageId);
}

export function openThread(thread: Channel, messageId?: string): void {
	// Fork: a DM thread opens under ME, as its DM does (tyne-chat/tyne#699).
	const guildId = thread.guildId ?? dmThreadRouteGuildId(thread);
	const path = threadRoute(thread, messageId);
	if (!guildId || path === null) return;
	ThreadPanel.closeCreate();
	if (MobileLayout.enabled) {
		NavigationCommands.selectChannel(guildId, thread.id, messageId);
		return;
	}
	if (Navigation.threadId != null && Navigation.channelId === thread.parentId) {
		RouterUtils.replaceWith(path);
	} else {
		RouterUtils.transitionTo(path);
	}
}

export function openThreadFullView(thread: Channel, messageId?: string): void {
	// Fork: a DM thread opens under ME, as its DM does (tyne-chat/tyne#699).
	const guildId = thread.guildId ?? dmThreadRouteGuildId(thread);
	if (!guildId) return;
	ThreadPanel.closeCreate();
	NavigationCommands.selectChannel(guildId, thread.id, messageId);
}

export function openThreadFromEvent(thread: Channel, event: ThreadOpenEvent): void {
	if (event.shiftKey) {
		openThreadFullView(thread);
		return;
	}
	openThread(thread);
}

export function preventShiftSelection(event: {readonly shiftKey: boolean; preventDefault(): void}): void {
	if (event.shiftKey) event.preventDefault();
}

export function closeThreadPanel(): void {
	ThreadPanel.closeCreate();
	const guildId = Navigation.guildId;
	const channelId = Navigation.channelId;
	if (!guildId || !channelId || Navigation.threadId == null) return;
	RouterUtils.replaceWith(Routes.guildChannel(guildId, channelId));
}

export function openCreateThread(parent: Channel, messageId: string | null): void {
	// Fork: a DM opens under ME (tyne-chat/tyne#699).
	const guildId = parent.guildId ?? dmThreadRouteGuildId(parent);
	if (!guildId) return;
	ThreadPanel.openCreate(parent.id, messageId);
	if (Navigation.channelId !== parent.id || Navigation.threadId != null) {
		RouterUtils.transitionTo(Routes.guildChannel(guildId, parent.id));
	}
}
