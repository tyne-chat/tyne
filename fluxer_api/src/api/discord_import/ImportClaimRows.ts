// SPDX-License-Identifier: AGPL-3.0-or-later
// Fork: every stored row that names an id, whichever table it is in, for a placeholder's claim (ImportClaim.ts,
// tyne-chat/tyne#1356): the placeholder is deleted only when nothing but its own rows and history names it, so the
// search reads the whole key-value table rather than the tables a claim knows. About three seconds for 1.2 million
// rows (production's masked copy, 2026-12-24); a claim makes two to four such reads, and one for each merged DM.

import type {DbOp, PreparedQuery} from '@app/api/database/CassandraTypes';
import {decodeStoredRow} from '@app/api/database/PostgresKvQueryExecutor';
import {DmSignalBarSettingsTable} from '@app/api/signal_bar/SignalBarSettingsRepository';
import {
	ActiveThreadsByGuild,
	ArchivedThreadsByParent,
	AttachmentDecayByExpiry,
	AttachmentDecayById,
	AttachmentLookup,
	ChannelEmptyBuckets,
	ChannelMessageBuckets,
	ChannelPins,
	ChannelState,
	DmStates,
	FavoriteItems,
	GuildCommandUseChannels,
	MessageReactionCountState,
	MessageReactionCounts,
	MessageReactionEmojis,
	PersonaBlocks,
	PersonaChannelStates,
	PersonaGroups,
	PersonaImageSources,
	PinnedDms,
	PrivateChannels,
	ReadStates,
	RecentMentions,
	RepliesByReferencedMessage,
	SavedMessageItems,
	SavedMessageSnapshots,
	SavedMessages,
	ThreadMembers,
	ThreadMembersByUser,
	ThreadParentConfig,
	ThreadState,
	ThreadsByParent,
	UserDmHistory,
	UserGuildSettings,
	UserPersonaSettings,
	UserSettings,
} from '@app/api/Tables';
import {getDefaultPostgresClient} from '@pkgs/postgres/src/Client';

/** A stored row, its values as the repositories read them (ids as bigints). */
export interface NamedRow {
	table: string;
	row: Record<string, unknown>;
}

/** The rows of every table that name one of `ids` (numbers only) anywhere, in a key, a list or a text. An id inside
 * stored bytes (settings kept as protobuf) is not found. */
export async function rowsNaming(ids: ReadonlyArray<string>): Promise<Array<NamedRow>> {
	if (ids.length === 0) return [];
	if (!ids.every((id) => /^\d+$/.test(id))) throw new Error(`not ids: ${ids.join(', ')}`);
	const postgres = getDefaultPostgresClient();
	const found = await postgres.query<{table_name: string; row_data: unknown}>(
		`SELECT table_name, row_data FROM ${postgres.kvTable()}
		  WHERE row_data::text ~ $1 AND (expires_at IS NULL OR expires_at > now())`,
		[`\\m(${ids.join('|')})\\M`],
	);
	return found.rows.map((r) => ({table: r.table_name, row: decodeStoredRow(r.row_data)}));
}

/** What the claim needs of a table to write or delete a row of it, whatever its columns. */
export interface RowTable {
	name: string;
	primaryKey: ReadonlyArray<string>;
	upsertAll(row: Record<string, unknown>): PreparedQuery;
	patchByPk(pk: Record<string, unknown>, patch: Record<string, DbOp<unknown>>): PreparedQuery;
	deleteByPk(pk: Record<string, unknown>): PreparedQuery;
}

const byName = (tables: ReadonlyArray<unknown>): ReadonlyMap<string, RowTable> =>
	new Map((tables as ReadonlyArray<RowTable>).map((table) => [table.name, table]));

/** A placeholder's own rows, by their `user_id`: they go with it. */
export const OWN_TABLES = byName([
	PersonaBlocks,
	PersonaChannelStates,
	PersonaGroups,
	PersonaImageSources,
	PinnedDms,
	PrivateChannels,
	ReadStates,
	RecentMentions,
	UserDmHistory,
	UserGuildSettings,
	UserPersonaSettings,
	UserSettings,
]);

/** Own rows that code other than a delete by key removes: the account's, its name's and its personas'. */
export const ACCOUNT_TABLES: ReadonlySet<string> = new Set(['users', 'users_by_username', 'personas']);

/** A DM's own rows, by their `channel_id`: they go with a DM that was merged into another. */
export const CHANNEL_TABLES = byName([
	AttachmentLookup,
	ChannelEmptyBuckets,
	ChannelMessageBuckets,
	ChannelPins,
	ChannelState,
	DmSignalBarSettingsTable,
	DmStates,
	GuildCommandUseChannels,
	MessageReactionCounts,
	MessageReactionCountState,
	MessageReactionEmojis,
	PersonaChannelStates,
	PinnedDms,
	PrivateChannels,
	ReadStates,
	RepliesByReferencedMessage,
	ThreadParentConfig,
	UserDmHistory,
]);

/** A thread's rows that say which channel it is in (`parent_id`), its state first: a list drops a row that does not agree
 * with it. Its channel says so too. */
export const PARENT_TABLES = byName([
	ThreadState,
	ThreadMembers,
	ThreadMembersByUser,
	ActiveThreadsByGuild,
	ArchivedThreadsByParent,
	ThreadsByParent,
]);

/** People's rows about a message (bookmarks, favourites, mentions) that say who wrote it or where it is: rewritten. */
export const COPY_TABLES = byName([
	AttachmentDecayByExpiry,
	AttachmentDecayById,
	FavoriteItems,
	RecentMentions,
	SavedMessageItems,
	SavedMessages,
	SavedMessageSnapshots,
]);

/** Records of what happened, which stay as they were written: they may go on naming a deleted placeholder. */
export function isHistory(table: string): boolean {
	return /^(admin_archives_by_|admin_audit_logs$|attachment_upload_traces_by_|guild_audit_logs_v2|jobs_|mention_fanout)/.test(
		table,
	);
}
