// SPDX-License-Identifier: AGPL-3.0-or-later

// Fork: what to say when the API refuses a message, post or edit because of one of its files. Every picture, video and
// song has its hidden details removed before it is stored, and a file they cannot be removed from is not sent. The API
// names the file (`fluxer_common/js/fluxer-errors/src/domains/core/ForkMediaProcessingErrors.ts`). An upload to Favorites
// is refused the same way.

import {APIErrorCodes} from '@fluxer/constants/src/ApiErrorCodes';
import type {I18n, MessageDescriptor} from '@lingui/core';
import {msg} from '@lingui/core/macro';

const BUSY_DESCRIPTOR = msg({
	message: "Tyne is busy and couldn't get {filename} ready. Try again in a moment.",
	comment: 'Why a message with files was not sent. {filename} is the file, such as photo.jpg. Trying again may work.',
});
const PICTURE_DESCRIPTOR = msg({
	message:
		"{filename} couldn't be sent. Tyne removes hidden details such as location from photos and videos, and couldn't do that for this file. Try saving a new copy as PNG or JPEG.",
	comment:
		'Why a message with a picture was not sent. {filename} is the file, such as photo.jpg. Trying again with the same file will not work.',
});
const RECORDING_DESCRIPTOR = msg({
	message:
		"{filename} couldn't be sent. Tyne removes hidden details such as location from photos and videos, and couldn't do that for this file. Try converting it to another format.",
	comment:
		'Why a message with a video or audio file was not sent. {filename} is the file, such as clip.mp4. Trying again with the same file will not work.',
});
const FAVORITE_PICTURE_DESCRIPTOR = msg({
	message:
		"{filename} can't be added to Favorites. Tyne removes hidden details such as location from photos and videos, and couldn't do that for this file. Try saving a new copy as PNG or JPEG.",
	comment:
		'Toast when a picture chosen for Favorites was refused. {filename} is the file, such as photo.jpg. Trying again with the same file will not work.',
});
const FAVORITE_RECORDING_DESCRIPTOR = msg({
	message:
		"{filename} can't be added to Favorites. Tyne removes hidden details such as location from photos and videos, and couldn't do that for this file. Try converting it to another format.",
	comment:
		'Toast when a video or audio file chosen for Favorites was refused. {filename} is the file, such as clip.mp4. Trying again with the same file will not work.',
});

interface RefusedFileBody {
	readonly code?: unknown;
	readonly filename?: unknown;
	readonly media_type?: unknown;
}

function refusedFileBody(error: unknown): RefusedFileBody | null {
	if (!error || typeof error !== 'object' || !('body' in error)) return null;
	const {body} = error;
	return body && typeof body === 'object' ? body : null;
}

function refusedFileText(
	i18n: I18n,
	error: unknown,
	refused: {picture: MessageDescriptor; recording: MessageDescriptor},
): string | null {
	const body = refusedFileBody(error);
	if (!body || typeof body.filename !== 'string' || body.filename === '') return null;
	const {filename} = body;
	switch (body.code) {
		case APIErrorCodes.MEDIA_PROCESSING_BUSY:
			return i18n._(BUSY_DESCRIPTOR, {filename});
		case APIErrorCodes.ATTACHMENT_CANNOT_BE_PROCESSED: {
			const recording = body.media_type === 'video' || body.media_type === 'audio';
			return i18n._(recording ? refused.recording : refused.picture, {filename});
		}
		default:
			return null;
	}
}

/** The text for an error that names a file, or null for every other error. */
export function forkFileNotSentText(i18n: I18n, error: unknown): string | null {
	return refusedFileText(i18n, error, {picture: PICTURE_DESCRIPTOR, recording: RECORDING_DESCRIPTOR});
}

/** The same for an upload to Favorites. */
export function forkFavoriteNotAddedText(i18n: I18n, error: unknown): string | null {
	return refusedFileText(i18n, error, {
		picture: FAVORITE_PICTURE_DESCRIPTOR,
		recording: FAVORITE_RECORDING_DESCRIPTOR,
	});
}
