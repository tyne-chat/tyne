// SPDX-License-Identifier: AGPL-3.0-or-later

// Fork: an upload that is not stored, because what hides in it could not be removed.

import {APIErrorCodes} from '@fluxer/constants/src/ApiErrorCodes';
import {BadRequestError} from '@fluxer/errors/src/domains/core/BadRequestError';
import {ServiceUnavailableError} from '@fluxer/errors/src/domains/core/ServiceUnavailableError';

/** The file the apps name to the person, and what it is, for what to try instead. */
export interface ForkUnprocessedFile extends Record<string, unknown> {
	filename: string;
	media_type: 'image' | 'video' | 'audio' | null;
}

/** Nobody has tried yet: the same request may well work in a moment. */
export class MediaProcessingBusyError extends ServiceUnavailableError {
	constructor(file?: ForkUnprocessedFile) {
		super({code: APIErrorCodes.MEDIA_PROCESSING_BUSY, data: file, headers: {'Retry-After': '5'}});
	}
}

/** The file itself is the reason: it will not work the next time either. */
export class AttachmentCannotBeProcessedError extends BadRequestError {
	constructor(file: ForkUnprocessedFile) {
		super({code: APIErrorCodes.ATTACHMENT_CANNOT_BE_PROCESSED, data: file});
	}
}
