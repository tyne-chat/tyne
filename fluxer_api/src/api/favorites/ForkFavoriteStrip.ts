// SPDX-License-Identifier: AGPL-3.0-or-later

/**
 * Fork: a file that somebody uploads to their favorites is stored without its metadata, as attachments
 * are: sending the favorite gives the others a copy of the stored file. Upstream stores it as it came.
 *
 * Its hash is the stripped file's, as it is for attachments, so a file that is in a message and in an
 * upload is one favorite. SVG and BMP, which nothing strips, still are stored as they came.
 */

import fs from 'node:fs';
import {Config} from '@app/api/Config';
import {forkNameFile} from '@app/api/channel/services/message/ForkAttachmentStrip';
import {contentModerationService, type ModerationContext} from '@app/api/infrastructure/ContentModerationService';
import type {IMediaService, MediaProxyMetadataResponse} from '@app/api/infrastructure/IMediaService';
import type {IStorageService} from '@app/api/infrastructure/IStorageService';
import {hashFileSha256} from '@app/api/infrastructure/StorageObjectHelpers';
import {temporaryFile} from 'tempy';

/** Strips the upload at `key` in place and returns what it is then. If it cannot be stripped, it is deleted. */
export async function forkStripFavoriteUpload(upload: {
	key: string;
	filename: string;
	metadata: MediaProxyMetadataResponse;
	moderation: ModerationContext;
	media: Pick<IMediaService, 'stripObjectMetadata'>;
	storage: Pick<IStorageService, 'uploadObjectFromFile' | 'deleteObject'>;
}): Promise<MediaProxyMetadataResponse> {
	const {key, filename, metadata, moderation, media, storage} = upload;
	const bucket = Config.s3.buckets.cdn;
	const filePath = temporaryFile();
	try {
		const stripped = await media
			.stripObjectMetadata({bucket, key}, metadata.content_type, filePath)
			.catch(forkNameFile({filename, content_type: metadata.content_type}));
		if (!stripped) return metadata;
		const {contentType, ...dimensions} = stripped;
		const [contentHash, {size}] = await Promise.all([hashFileSha256(filePath), fs.promises.stat(filePath)]);
		contentModerationService.scanSha256(contentHash, moderation);
		// safety-lint-ignore[api-file-store]: the stripped file, over the one that came.
		await storage.uploadObjectFromFile({bucket, key, filePath, contentType, contentLength: size});
		return {...metadata, ...dimensions, content_type: contentType, content_hash: contentHash, size};
	} catch (error) {
		await storage.deleteObject(bucket, key).catch(() => undefined);
		throw error;
	} finally {
		await fs.promises.rm(filePath, {force: true});
	}
}
