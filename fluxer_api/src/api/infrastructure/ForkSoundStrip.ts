// SPDX-License-Identifier: AGPL-3.0-or-later

/**
 * Fork: an entrance sound or a soundboard sound is stored without its metadata, as attachments are.
 * Upstream stores what it was sent. The web app makes a new file before it uploads one, the phone app
 * sends the file that somebody picked.
 */

import {forkRequestUploadStep, MediaNotStrippedError} from '@app/api/infrastructure/ForkMediaProxyUploads';
import type {IMediaService} from '@app/api/infrastructure/IMediaService';
import {Logger} from '@app/api/Logger';
import * as FetchUtils from '@app/api/utils/FetchUtils';
import type {ValidationErrorCode} from '@fluxer/constants/src/ValidationErrorCodes';
import {MediaProcessingBusyError} from '@fluxer/errors/src/domains/core/ForkMediaProcessingErrors';
import {InputValidationError} from '@fluxer/errors/src/domains/core/InputValidationError';
import {ms} from 'itty-time';

const TIMEOUT_MS = ms('30 seconds');
/** Several times what either kind of sound may be. */
const STRIPPED_MAX_BYTES = 16 * 1024 * 1024;

/** The media proxy's part, for `MediaService`: null if nothing strips this format. */
export async function forkRequestStrippedSound(sound: Uint8Array, contentType: string): Promise<Uint8Array | null> {
	const body = {type: 'base64', base64: Buffer.from(sound).toString('base64'), content_type: contentType};
	const response = await forkRequestUploadStep({endpoint: '/_strip', body, timeoutMs: TIMEOUT_MS});
	if (!response) return null;
	try {
		return await FetchUtils.streamToBufferWithLimit(response.body, {
			maxBytes: STRIPPED_MAX_BYTES,
			headers: response.headers,
			description: 'Media proxy strip response',
		});
	} catch (error) {
		Logger.error({error}, 'Failed to read a stripped sound from the media proxy');
		throw new MediaProcessingBusyError();
	}
}

/** What to store of `sound`. One that cannot be stripped is refused, with what the person is told about the field. */
export async function forkSoundWithoutMetadata(
	media: Pick<IMediaService, 'forkStripSound'>,
	sound: Buffer,
	contentType: string,
	refusal: {path: string; code: ValidationErrorCode},
): Promise<Buffer> {
	const stripped = await media.forkStripSound(sound, contentType).catch((error: unknown) => {
		if (error instanceof MediaNotStrippedError) return null;
		throw error;
	});
	if (!stripped || stripped.length === 0) throw InputValidationError.fromCode(refusal.path, refusal.code);
	return Buffer.from(stripped);
}
