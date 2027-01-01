// SPDX-License-Identifier: AGPL-3.0-or-later
// Fork: a picture of an export without its metadata, or the run stops and names the file. A dry run reads every
// picture too, so that it is found before anything is written. SVG and BMP, which nothing strips, stay as they are.
import {MediaNotStrippedError} from '@app/api/infrastructure/ForkMediaProxyUploads';
import type {IMediaService} from '@app/api/infrastructure/IMediaService';

export async function stripExportedPicture(
	media: Pick<IMediaService, 'stripImageMetadata'>,
	body: Uint8Array,
	path: string,
): Promise<Uint8Array> {
	try {
		return (await media.stripImageMetadata(body)) ?? body;
	} catch (error) {
		if (!(error instanceof MediaNotStrippedError)) throw error;
		throw new Error(`the metadata of ${path} cannot be removed: save a new copy of it, or leave it out of the plan`);
	}
}
