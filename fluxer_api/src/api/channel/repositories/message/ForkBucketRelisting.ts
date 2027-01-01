// SPDX-License-Identifier: AGPL-3.0-or-later

import type {ChannelID} from '@app/api/BrandedTypes';
import {BatchBuilder, fetchOne} from '@app/api/database/CassandraQueryExecution';
import {ChannelEmptyBuckets, ChannelMessageBuckets, Messages} from '@app/api/Tables';

const NEWEST_MESSAGE_IN_BUCKET = Messages.select({
	columns: ['message_id'],
	where: [Messages.where.eq('channel_id'), Messages.where.eq('bucket')],
	orderBy: {col: 'message_id', direction: 'DESC'},
	limit: 1,
});

/**
 * To be called after a bucket that was found empty has been taken out of the index. A message sent between the two
 * has indexed the bucket before it was taken out, and fluxer_messages lists only the buckets that the index names, so
 * the message would be missing from the history. Looking again is enough: a send stores the message before it indexes
 * its bucket, so one that is not seen here indexes the bucket after this (tyne-chat/tyne#881, tyne-chat/tyne#1347).
 */
export async function relistBucketIfUsed(channelId: ChannelID, bucket: number): Promise<void> {
	const key = {channel_id: channelId, bucket};
	if ((await fetchOne(NEWEST_MESSAGE_IN_BUCKET.bind(key))) === null) return;
	const batch = new BatchBuilder();
	batch.addPrepared(ChannelMessageBuckets.upsertAll({...key, updated_at: new Date()}));
	batch.addPrepared(ChannelEmptyBuckets.deleteByPk(key));
	await batch.execute(false);
}
