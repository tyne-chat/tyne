// SPDX-License-Identifier: AGPL-3.0-or-later

// Fork: a multi-picture message drawn as justified rows whose tiles keep the pictures' shapes
// (tyne-chat/tyne#1145, layout in ForkMosaicLayout.ts). Each tile grows in proportion to its shape and
// keeps that shape with `aspect-ratio`, so every row lines up at one height at any width, with no
// breakpoint.

import {AttachmentGridItem} from '@app/features/channel/components/embeds/attachments/AttachmentGridItem';
import styles from '@app/features/channel/components/embeds/attachments/ForkAttachmentMosaicRows.module.css';
import {forkMosaicLayoutFor} from '@app/features/channel/components/embeds/attachments/ForkMosaicLayout';
import {ForkTileBoxContext} from '@app/features/channel/components/embeds/attachments/ForkMosaicTileBox';
import type {Message} from '@app/features/messaging/models/MessagingMessage';
import {remFromPx} from '@app/features/theme/layout/RemFromPx';
import type {MessageAttachment} from '@fluxer/schema/src/domains/message/MessageResponseSchemas';
import type {ReactElement} from 'react';

interface ForkMosaicProps {
	/** Every picture of the message, for the media viewer. */
	attachments: ReadonlyArray<MessageAttachment>;
	/** The pictures drawn as tiles (upstream's `MAX_MOSAIC_TILES`); the last one shows how many more there are. */
	tiles: ReadonlyArray<MessageAttachment>;
	message?: Message;
	isPreview?: boolean;
	snapshotIndex?: number;
	/** The gallery's maximum width in px (`MediaDimensionConfig`), which image requests are sized for. */
	mosaicWidth: number;
}

/** The gallery as justified rows, or null to leave it to upstream's grid. */
export function renderForkMosaic({
	attachments,
	tiles,
	message,
	isPreview,
	snapshotIndex,
	mosaicWidth,
}: ForkMosaicProps): ReactElement | null {
	if (tiles.length < 2) return null;
	const layout = forkMosaicLayoutFor(tiles, mosaicWidth);
	const hiddenCount = attachments.length - tiles.length;
	if (!layout) return null;
	return (
		<div
			className={styles.rows}
			style={layout.maxWidth ? {maxWidth: remFromPx(layout.maxWidth)} : undefined}
			data-flx="channel.embeds.attachments.fork-attachment-mosaic-rows.render-fork-mosaic.rows"
		>
			{layout.rows.map((row) => (
				<div
					key={row.tiles[0].index}
					className={styles.row}
					data-flx="channel.embeds.attachments.fork-attachment-mosaic-rows.render-fork-mosaic.row"
				>
					{row.tiles.map((tile) => {
						const attachment = tiles[tile.index];
						return (
							<div
								key={attachment.id}
								className={styles.tile}
								style={{flexGrow: tile.aspect}}
								data-flx="channel.embeds.attachments.fork-attachment-mosaic-rows.render-fork-mosaic.tile"
							>
								<ForkTileBoxContext.Provider value={{width: tile.width, height: tile.height}}>
									<AttachmentGridItem
										attachment={attachment}
										targetAspectRatio={String(tile.shownAspect)}
										message={message}
										mediaAttachments={attachments}
										isPreview={isPreview}
										snapshotIndex={snapshotIndex}
										overflowCount={tile.index === tiles.length - 1 ? hiddenCount : 0}
										data-flx="channel.embeds.attachments.fork-attachment-mosaic-rows.render-fork-mosaic.attachment-grid-item"
									/>
								</ForkTileBoxContext.Provider>
							</div>
						);
					})}
				</div>
			))}
		</div>
	);
}
