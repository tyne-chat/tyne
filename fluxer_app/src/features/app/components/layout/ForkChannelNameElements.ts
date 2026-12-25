// SPDX-License-Identifier: AGPL-3.0-or-later

// Fork: the names in the channel list that its loading placeholder is measured from (tyne-chat/tyne#1374).

import channelItemStyles from '@app/features/app/components/layout/ChannelItem.module.css';
import threadListStyles from '@app/features/threads/components/SidebarThreadList.module.css';

/**
 * The channels' own names, in the order of the list. A thread's name has the same class and stands between
 * the channels, and the widths are paired with the channels by position, so threads are left out.
 */
export function forkChannelNameElements(container: HTMLElement | null): {item: (index: number) => Element | null} {
	const names = [...(container?.querySelectorAll(`.${CSS.escape(channelItemStyles.channelName)}`) ?? [])].filter(
		(name) => !isInThreadList(name, container),
	);
	return {item: (index) => names[index] ?? null};
}

function isInThreadList(name: Element, container: HTMLElement | null): boolean {
	for (let element = name.parentElement; element && element !== container; element = element.parentElement) {
		if (element.classList.contains(threadListStyles.threadList)) return true;
	}
	return false;
}
