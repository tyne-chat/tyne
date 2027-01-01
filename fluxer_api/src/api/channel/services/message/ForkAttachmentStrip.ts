// SPDX-License-Identifier: AGPL-3.0-or-later

/**
 * Fork: an attachment whose metadata cannot be removed is not sent.
 *
 * Upstream sends the file as it came. Here the message is refused, with the name of the file: the
 * media proxy is busy (`MediaProcessingBusyError`), or this file can never be stripped
 * (`AttachmentCannotBeProcessedError`). The uploads stay, so that sending again needs no new upload.
 *
 * Two kinds of files are still sent as they came: SVG and BMP, which nothing strips yet, and a file
 * that neither its name nor the media proxy knows as a picture, video or song.
 */

import fs from 'node:fs';
import type {MessageAttachment} from '@app/api/database/types/MessageTypes';
import {MediaNotStrippedError} from '@app/api/infrastructure/ForkMediaProxyUploads';
import type {IMediaService} from '@app/api/infrastructure/IMediaService';
import type {IStorageService} from '@app/api/infrastructure/IStorageService';
import {Logger} from '@app/api/Logger';
import {
	AttachmentCannotBeProcessedError,
	type ForkUnprocessedFile,
	MediaProcessingBusyError,
} from '@fluxer/errors/src/domains/core/ForkMediaProcessingErrors';
import {getContentTypeFromFilename} from '@pkgs/mime_utils/src/ContentTypeUtils';
import {temporaryFile} from 'tempy';

/** Whether the message is refused because of this error, whatever else could be tried with the file. */
export function forkRefusesAttachment(error: unknown): boolean {
	return (
		error instanceof MediaProcessingBusyError ||
		error instanceof AttachmentCannotBeProcessedError ||
		error instanceof MediaNotStrippedError
	);
}

/** For `catch`: the same error, and if it is about this file, with the file's name for the person. */
export function forkNameFile(
	attachment: Pick<MessageAttachment, 'filename'> & {content_type?: string},
): (error: unknown) => never {
	return (error) => {
		if (error instanceof MediaProcessingBusyError) throw new MediaProcessingBusyError(describe(attachment));
		if (error instanceof MediaNotStrippedError) throw new AttachmentCannotBeProcessedError(describe(attachment));
		throw error;
	};
}

function describe({filename, content_type}: {filename: string; content_type?: string}): ForkUnprocessedFile {
	const kind = (content_type ?? getContentTypeFromFilename(filename)).split('/')[0];
	return {filename, media_type: kind === 'image' || kind === 'video' || kind === 'audio' ? kind : null};
}

/**
 * An attachment whose metadata could not be read, with what its stripped file is. It has no width and
 * height, so that the apps show it as a file: nothing can make a preview of it.
 */
export function forkWithStoredFile(
	attachment: MessageAttachment,
	stored: {contentType: string; contentLength: number; contentHash: string},
): MessageAttachment {
	return {
		...attachment,
		content_type: stored.contentType,
		content_hash: stored.contentHash,
		size: BigInt(stored.contentLength),
	};
}

/**
 * Strips the upload at `bucket`/`key` in place if it looks like a picture, though its name does not
 * say so and the media proxy cannot read it: a photo of an enormous size without an extension. Any
 * file can look like one by accident, so one that cannot be stripped stays as it is. So do a TIFF,
 * which the raw photos of cameras look like, and anything that looks like a video or song: both are
 * written anew, without what was not understood.
 *
 * Returns the new size, or null if the file is as it was.
 */
export async function forkStripUnnamedPicture(upload: {
	sniffedContentType: string;
	bucket: string;
	key: string;
	contentType: string;
	mediaService: Pick<IMediaService, 'stripObjectMetadata'>;
	storageService: Pick<IStorageService, 'uploadObjectFromFile'>;
}): Promise<number | null> {
	const {sniffedContentType, bucket, key, contentType, mediaService, storageService} = upload;
	if (!sniffedContentType.startsWith('image/') || sniffedContentType === 'image/tiff') return null;
	const filePath = temporaryFile();
	try {
		const stripped = await mediaService.stripObjectMetadata({bucket, key}, sniffedContentType, filePath);
		if (!stripped) return null;
		const {size} = await fs.promises.stat(filePath);
		// safety-lint-ignore[api-file-store]: the stripped file, over the one that came.
		await storageService.uploadObjectFromFile({bucket, key, filePath, contentType, contentLength: size});
		return size;
	} catch (error) {
		if (!(error instanceof MediaNotStrippedError)) throw error;
		Logger.warn({bucket, key, sniffedContentType}, 'A file that looks like a picture cannot be stripped, and is kept');
		return null;
	} finally {
		await fs.promises.rm(filePath, {force: true});
	}
}
