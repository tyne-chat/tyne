// SPDX-License-Identifier: AGPL-3.0-or-later

/**
 * Fork (tyne-chat/tyne#879): an audio favourite shows its cover art, or else its waveform, in place of
 * upstream's music note (one line in `FavoritesGrid.tsx`'s `TileMedia`).
 *
 * - With a cover: the cover fills the tile, with the name, length and format on top of it.
 * - Without one: upstream's glyph card, the waveform where the music note was, the name, length and
 *   format under it.
 *
 * A favourite does not say whether it has either, so the tile asks the media proxy: the cover from
 * the file's own URL with `cover=1` (`forkCoverURL`), and only when there is none, the waveform with
 * `waveform=1` (`ForkLinkedWaveform.ts`, once per file, a failure not repeated). The file is the
 * favourite's stored copy, or else the attachment it was favourited from; the API keeps the cover and
 * waveform next to either (`ForkAudioExtras.ts`). A missing cover is remembered until the page
 * reloads, so each file costs at most one cover request and one waveform request, to the media proxy,
 * not the API.
 */

import {forkCoverURL} from '@app/features/channel/components/embeds/media/fork_audio/ForkAudioCover';
import {
	decodeForkWaveform,
	resampleForkWaveform,
} from '@app/features/channel/components/embeds/media/fork_audio/ForkAudioWaveformUtils';
import {useForkLinkedWaveform} from '@app/features/channel/components/embeds/media/fork_audio/ForkLinkedWaveform';
import {formatDuration} from '@app/features/channel/components/pickers/memes/MediaFormat';
import styles from '@app/features/favorites/components/FavoritesPicker.module.css';
import forkStyles from '@app/features/favorites/components/ForkFavoriteAudioTile.module.css';
import type {FavoriteItem} from '@app/features/favorites/models/FavoriteItem';
import {Tooltip} from '@app/features/ui/tooltip/Tooltip';
import {getFormattingLocale} from '@app/features/user/utils/LocaleUtils';
import {clsx} from 'clsx';
import {useMemo, useState} from 'react';

/** The cover is fetched this wide in CSS pixels (a tile is at most about this wide). */
const COVER_SIZE = 256;
const WAVEFORM_BARS = 32;

const missingCovers = new Set<string>();

function fileKey(url: string): string {
	try {
		const parsed = new URL(url);
		return `${parsed.origin}${parsed.pathname}`;
	} catch {
		return url;
	}
}

/** Whether the file at `url` was found to have no cover since the page loaded. */
export function forkFavoriteAudioCoverMissing(url: string): boolean {
	return missingCovers.has(fileKey(url));
}

/** Remembers that the file at `url` has no cover, so it is not asked for again. */
export function forkMarkFavoriteAudioCoverMissing(url: string): void {
	missingCovers.add(fileKey(url));
}

/** For tests: forgets the covers found missing. */
export function forgetMissingFavoriteAudioCovers(): void {
	missingCovers.clear();
}

/** The format badge: the file's extension, or else its content type's subtype. */
export function forkAudioFormatLabel(filename: string, contentType: string): string {
	const extension = filename.includes('.') ? filename.split('.').pop()?.toUpperCase() : undefined;
	if (extension && extension.length <= 4) return extension;
	const typeMatch = contentType.match(/\/([^;]+)/);
	return typeMatch?.[1]?.toUpperCase() || 'FILE';
}

interface ForkFavoriteAudioTileProps {
	item: Pick<FavoriteItem, 'name' | 'filename' | 'contentType' | 'duration'>;
	/** The file's URL, signed; empty until it is, or while the tile should load nothing. */
	fileUrl: string;
	/** Upstream's tile media class, which sizes the tile. */
	className?: string;
}

export function ForkFavoriteAudioTile({item, fileUrl, className}: ForkFavoriteAudioTileProps) {
	const [coverFailed, setCoverFailed] = useState(false);
	const showCover = Boolean(fileUrl) && !coverFailed && !forkFavoriteAudioCoverMissing(fileUrl);
	const waveform = useForkLinkedWaveform(fileUrl, Boolean(fileUrl) && !showCover);
	const bars = useMemo(() => resampleForkWaveform(decodeForkWaveform(waveform), WAVEFORM_BARS), [waveform]);
	const coverUrl = useMemo(() => (showCover ? forkCoverURL(fileUrl, COVER_SIZE) : ''), [showCover, fileUrl]);
	const duration = item.duration ? formatDuration(item.duration, getFormattingLocale()) : null;
	const format = forkAudioFormatLabel(item.filename, item.contentType);

	if (showCover && coverUrl) {
		return (
			<div className={clsx(className, forkStyles.coverTile)} data-flx="favorites.fork-favorite-audio-tile.cover-tile">
				<img
					src={coverUrl}
					alt=""
					className={forkStyles.cover}
					draggable={false}
					onError={() => {
						forkMarkFavoriteAudioCoverMissing(fileUrl);
						setCoverFailed(true);
					}}
					data-flx="favorites.fork-favorite-audio-tile.cover"
				/>
				<div className={forkStyles.coverDetails} data-flx="favorites.fork-favorite-audio-tile.cover-details">
					<Tooltip text={item.name} data-flx="favorites.fork-favorite-audio-tile.cover-name-tooltip">
						<div className={forkStyles.coverName} data-flx="favorites.fork-favorite-audio-tile.cover-name">
							{item.name}
						</div>
					</Tooltip>
					<div className={forkStyles.coverRow} data-flx="favorites.fork-favorite-audio-tile.cover-row">
						{duration && (
							<span className={forkStyles.coverDuration} data-flx="favorites.fork-favorite-audio-tile.cover-duration">
								{duration}
							</span>
						)}
						<span className={forkStyles.coverBadge} data-flx="favorites.fork-favorite-audio-tile.cover-badge">
							{format}
						</span>
					</div>
				</div>
			</div>
		);
	}

	return (
		<div className={className} data-flx="favorites.fork-favorite-audio-tile.audio-card">
			<div className={styles.glyphCard} data-flx="favorites.fork-favorite-audio-tile.glyph-card">
				<div className={forkStyles.waveform} aria-hidden="true" data-flx="favorites.fork-favorite-audio-tile.waveform">
					{bars.length > 0 ? (
						bars.map((height, index) => (
							<span
								key={index}
								className={forkStyles.bar}
								style={{height: `${Math.round(height * 100)}%`}}
								data-flx="favorites.fork-favorite-audio-tile.bar"
							/>
						))
					) : (
						<span className={forkStyles.line} data-flx="favorites.fork-favorite-audio-tile.line" />
					)}
				</div>
				<Tooltip text={item.name} data-flx="favorites.fork-favorite-audio-tile.name-tooltip">
					<span className={styles.glyphCardName} data-flx="favorites.fork-favorite-audio-tile.glyph-card-name">
						{item.name}
					</span>
				</Tooltip>
				<div className={forkStyles.meta} data-flx="favorites.fork-favorite-audio-tile.audio-meta">
					{duration && (
						<span className={forkStyles.duration} data-flx="favorites.fork-favorite-audio-tile.audio-duration">
							{duration}
						</span>
					)}
					<span className={forkStyles.badge} data-flx="favorites.fork-favorite-audio-tile.audio-badge">
						{format}
					</span>
				</div>
			</div>
		</div>
	);
}
