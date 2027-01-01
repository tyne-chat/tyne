// SPDX-License-Identifier: AGPL-3.0-or-later

/**
 * Fork: a profile picture, emoji, sticker or other image that cannot be stripped is not stored.
 * Upstream stores it as it came. SVG and BMP, which nothing strips, still are.
 */

import {MediaNotStrippedError} from '@app/api/infrastructure/ForkMediaProxyUploads';
import {ValidationErrorCodes} from '@fluxer/constants/src/ValidationErrorCodes';
import {InputValidationError} from '@fluxer/errors/src/domains/core/InputValidationError';

/** For the `catch` around the strip: what the person is told, about the field of the form it came from. */
export function forkImageNotStripped(error: unknown, errorPath: string): unknown {
	if (!(error instanceof MediaNotStrippedError)) return error;
	return InputValidationError.fromCode(errorPath, ValidationErrorCodes.FAILED_TO_UPLOAD_IMAGE);
}
