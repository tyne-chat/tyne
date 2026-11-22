// SPDX-License-Identifier: AGPL-3.0-or-later

/**
 * Uploads that a fork step changes or reads keep upstream's snapshot path (tyne-chat/tyne#1073).
 *
 * When no virus scanner runs, upstream's `AttachmentProcessingService.processWithoutSnapshot`
 * (fluxerapp/fluxer#4360) has the media proxy ingest an upload straight from the uploads bucket and
 * builds the attachment from that. The fork's steps sit in `processFromSnapshot`: an animated AVIF
 * becomes an animated WebP before anything reads the file (tyne-chat/tyne#854), and audio gets the
 * audio player's cover and waveform once its attachment is built (tyne-chat/tyne#873). Returning null from
 * the direct path is upstream's own way to fall back to the snapshot path, so an upload of a type
 * named here takes it, at the cost of upstream's faster ingest for that upload.
 */

const SNAPSHOT_PATH_CONTENT_TYPES = new Set(['image/avif']);
const SNAPSHOT_PATH_MEDIA_KINDS = ['audio/'];

/** Whether an upload of `contentType` (declared, or sniffed from the file) has to take the snapshot path. */
export function forkNeedsSnapshotPath(contentType: string | null | undefined): boolean {
	if (!contentType) return false;
	const mediaType = contentType.split(';', 1)[0]!.trim().toLowerCase();
	return (
		SNAPSHOT_PATH_CONTENT_TYPES.has(mediaType) || SNAPSHOT_PATH_MEDIA_KINDS.some((kind) => mediaType.startsWith(kind))
	);
}
