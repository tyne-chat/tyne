// SPDX-License-Identifier: AGPL-3.0-or-later
// @vitest-environment happy-dom

import type {BookmarkItem} from '@app/features/favorites/state/Bookmarks';
import type {I18n} from '@lingui/core';
import {describe, expect, it, vi} from 'vitest';

const {mockAsk, mockRemove} = vi.hoisted(() => ({
	mockAsk: vi.fn(() => true as const),
	mockRemove: vi.fn(async () => {}),
}));

vi.mock('@app/features/messaging/commands/ForkBookmarkRemoval', () => ({requestRemoveBookmarkItem: mockAsk}));
vi.mock('@app/features/favorites/commands/BookmarkCommands', async (importOriginal) => ({
	...(await importOriginal<typeof import('@app/features/favorites/commands/BookmarkCommands')>()),
	remove: mockRemove,
}));

const {runBookmarkAction} = await import('@app/features/favorites/components/BookmarkCard');

const i18n = {_: (descriptor: {message?: string}) => descriptor.message ?? ''} as unknown as I18n;

describe("Favorites' bookmark card asks before it removes a bookmark (tyne-chat/tyne#742)", () => {
	it("hands its × and its menu's Remove to the question instead of removing at once", () => {
		const item = {id: '1569810913161117698', snapshot: 'none'} as unknown as BookmarkItem;

		runBookmarkAction(i18n, item, 'remove');

		expect(mockAsk).toHaveBeenCalledTimes(1);
		expect(mockAsk).toHaveBeenCalledWith(i18n, item, null);
		expect(mockRemove).not.toHaveBeenCalled();
	});
});
