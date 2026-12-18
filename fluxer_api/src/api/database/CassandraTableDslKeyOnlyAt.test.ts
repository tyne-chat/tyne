// SPDX-License-Identifier: AGPL-3.0-or-later

// Fork: a table with only key columns, written at a set timestamp, as the Favorites backfill writes
// `favorites_sources`. Upstream's `upsertAllAt` refused such a table until fluxerapp/fluxer#4777, and
// on Tyne that locked out the users whose favourites point at attachments (tyne-chat/tyne#1282).

import {createAttachmentID, createFavoriteItemID, createUserID} from '@app/api/BrandedTypes';
import {defineTable} from '@app/api/database/CassandraTableDsl';
import {FavoritesSources} from '@app/api/Tables';
import {describe, expect, it} from 'vitest';

interface KeyOnlyTestRow {
	owner: string;
	member: string;
}

const KeyOnlyTestRows = defineTable<KeyOnlyTestRow, 'owner' | 'member'>({
	name: 'key_only_test_rows',
	columns: ['owner', 'member'],
	primaryKey: ['owner', 'member'],
});

describe('CassandraTableDsl upsertAllAt on a table with only key columns', () => {
	it('inserts the key at the given timestamp instead of refusing', () => {
		const query = KeyOnlyTestRows.upsertAllAt({owner: 'a', member: 'b'}, 1_700_000_000_000_000n, 0);
		expect(query.cql).toMatch(
			/^INSERT INTO key_only_test_rows \(owner, member\) VALUES \(:owner, :member\) USING TIMESTAMP :\w+ AND TTL :\w+;$/,
		);
		expect(Object.values(query.params)).toContain(1_700_000_000_000_000n);
		expect(query.params.owner).toBe('a');
		expect(query.params.member).toBe('b');
	});

	it('writes a Favorites source ref, which has only key columns', () => {
		expect(FavoritesSources.columns.every((column) => FavoritesSources.primaryKey.includes(column))).toBe(true);
		const query = FavoritesSources.upsertAllAt(
			{attachment_id: createAttachmentID(1n), user_id: createUserID(2n), item_id: createFavoriteItemID(3n)},
			1_700_000_000_000_000n,
			0,
		);
		expect(query.cql).toMatch(/^INSERT INTO favorites_sources /);
	});
});
