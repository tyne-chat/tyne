// SPDX-License-Identifier: AGPL-3.0-or-later
// @vitest-environment happy-dom

import {forkChannelNameElements} from '@app/features/app/components/layout/ForkChannelNameElements';
import {describe, expect, it, vi} from 'vitest';

// Named as the build names them, with a dot (tyne-chat/tyne#1372).
const classes = vi.hoisted(() => ({
	name: 'ChannelItem.module__channelName___RUdBc1',
	threads: 'SidebarThreadList.module__threadList___a1B2c3',
}));
vi.mock('@app/features/app/components/layout/ChannelItem.module.css', () => ({default: {channelName: classes.name}}));
vi.mock('@app/features/threads/components/SidebarThreadList.module.css', () => ({
	default: {threadList: classes.threads},
}));

function channelList(): HTMLElement {
	const container = document.createElement('div');
	const name = (text: string) => `<div><span class="${classes.name} other">${text}</span></div>`;
	container.innerHTML = [
		name('general'),
		`<div class="${classes.threads}">${name('a thread')}${name('another')}</div>`,
		name('art'),
		name('Voice'),
	].join('');
	return container;
}

describe('forkChannelNameElements', () => {
	it('gives the channels’ names in order, without the threads between them (tyne-chat/tyne#1374)', () => {
		const names = forkChannelNameElements(channelList());
		expect([0, 1, 2, 3].map((index) => names.item(index)?.textContent)).toEqual(['general', 'art', 'Voice', undefined]);
	});

	it('gives nothing before the list is there', () => {
		expect(forkChannelNameElements(null).item(0)).toBeNull();
	});
});
