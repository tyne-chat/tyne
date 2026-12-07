// SPDX-License-Identifier: AGPL-3.0-or-later

// Fork: a multi-picture message drawn as justified rows whose tiles keep the pictures' shapes
// (tyne-chat/tyne#1145, layout in ForkMosaicLayout.ts). Each tile grows in proportion to its shape and
// keeps that shape with `aspect-ratio`, so every row lines up at one height at any width, with no
// breakpoint.

import {AttachmentGridItem} from '@app/features/channel/components/embeds/attachments/AttachmentGridItem';
import styles from '@app/features/channel/components/embeds/attachments/ForkAttachmentMosaicRows.module.css';
import {forkMosaicLayoutFor} from '@app/features/channel/components/embeds/attachments/ForkMosaicLayout';
import type {Message} from '@app/features/messaging/models/MessagingMessage';
import {remFromPx} from '@app/features/theme/layout/RemFromPx';
import type {MessageAttachment} from '@fluxer/schema/src/domains/message/MessageResponseSchemas';
import type {ReactElement} from 'react';

interface ForkMosaicProps {
	attachments: ReadonlyArray<MessageAttachment>;
	message?: Message;
	isPreview?: boolean;
	snapshotIndex?: number;
	/** The gallery's maximum width in px (`MediaDimensionConfig`), which image requests are sized for. */
	mosaicWidth: number;
}

/** The gallery as justified rows, or null to leave it to upstream's grid. */
export function renderForkMosaic({
	attachments,
	message,
	isPreview,
	snapshotIndex,
	mosaicWidth,
}: ForkMosaicProps): ReactElement | null {
	if (attachments.length < 2) return null;
	const layout = forkMosaicLayoutFor(attachments, mosaicWidth);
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
						const attachment = attachments[tile.index];
						return (
							<div
								key={attachment.id}
								className={styles.tile}
								style={{flexGrow: tile.aspect}}
								data-flx="channel.embeds.attachments.fork-attachment-mosaic-rows.render-fork-mosaic.tile"
							>
								<AttachmentGridItem
									attachment={attachment}
									targetAspectRatio={String(tile.shownAspect)}
									forkTileBox={{width: tile.width, height: tile.height}}
									message={message}
									mediaAttachments={attachments}
									isPreview={isPreview}
									snapshotIndex={snapshotIndex}
									data-flx="channel.embeds.attachments.fork-attachment-mosaic-rows.render-fork-mosaic.attachment-grid-item"
								/>
							</div>
						);
					})}
				</div>
			))}
		</div>
	);
}
