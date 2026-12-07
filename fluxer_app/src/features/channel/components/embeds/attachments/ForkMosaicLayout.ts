// SPDX-License-Identifier: AGPL-3.0-or-later

// Fork: gallery tiles take the pictures' shapes (tyne-chat/tyne#1145).
//
// Upstream gives each tile of a multi-picture message a fixed shape chosen by how many pictures there
// are, crops every picture to it, and below 640px makes every tile square. Here the pictures are split
// into rows, in order, so that each row fills the gallery's width at one height and every tile keeps
// its picture's shape: a "justified" layout. The split aims each row at a target height, which shrinks
// as a gallery holds more pictures so a large one stays compact. A picture is cropped only when its
// shape is extreme (clamped to 1:2 .. 5:2) or its row would be taller than a single picture may be.

/** Space between tiles, as upstream's mosaic has it (0.25rem). */
export const FORK_MOSAIC_GAP_PX = 4;
/** Shapes beyond these (a long screenshot, a panorama) are cropped to them. */
export const FORK_MOSAIC_MIN_ASPECT = 0.5;
export const FORK_MOSAIC_MAX_ASPECT = 2.5;
export const FORK_MOSAIC_MAX_TILES_PER_ROW = 4;
/** No row is taller than a single picture may be (`MediaDimensionConfig`: 350px in a 550px column). */
const MAX_ROW_HEIGHT_RATIO = 350 / 550;
/** Cropping costs more than missing the target height: a row is cropped only when nothing else fits. */
const CROP_WEIGHT = 4;

export interface ForkMosaicTile {
	/** Position of the picture in the message. */
	index: number;
	/** The picture's shape (width / height), clamped. */
	aspect: number;
	/** The tile's shape: the picture's, or wider when its row had to be capped in height. */
	shownAspect: number;
	/** Size at the layout width, in px: for choosing the image size to request. */
	width: number;
	height: number;
}

export interface ForkMosaicRow {
	tiles: Array<ForkMosaicTile>;
	height: number;
}

export interface ForkMosaicLayout {
	rows: Array<ForkMosaicRow>;
	/**
	 * For a gallery of one row that would be taller than a single picture: the width (px) at which it
	 * reaches that height. The row is drawn at most this wide instead of cropping its pictures.
	 */
	maxWidth: number | null;
}

/** The layout for pictures of these sizes, or null when one has no size (upstream's grid draws those). */
export function forkMosaicLayoutFor(
	pictures: ReadonlyArray<{width?: number | null; height?: number | null}>,
	width: number,
): ForkMosaicLayout | null {
	const aspects: Array<number> = [];
	for (const picture of pictures) {
		const aspect = forkMosaicAspect(picture.width, picture.height);
		if (aspect === null) return null;
		aspects.push(aspect);
	}
	return layoutForkMosaic(aspects, width);
}

/** A picture's shape for the layout, or null when its size is unknown. */
export function forkMosaicAspect(width: number | null | undefined, height: number | null | undefined): number | null {
	if (typeof width !== 'number' || typeof height !== 'number' || !(width > 0) || !(height > 0)) return null;
	return Math.min(FORK_MOSAIC_MAX_ASPECT, Math.max(FORK_MOSAIC_MIN_ASPECT, width / height));
}

/** The height a row aims for, as a share of the width: more pictures, shorter rows. */
function targetRowHeightRatio(count: number): number {
	if (count <= 4) return 0.5;
	if (count <= 6) return 0.4;
	return 0.33;
}

function sumAspects(aspects: ReadonlyArray<number>, start: number, end: number): number {
	let sum = 0;
	for (let i = start; i < end; i++) sum += aspects[i];
	return sum;
}

/** Height of a row that fills `width` with every tile at its picture's shape. */
function naturalRowHeight(aspects: ReadonlyArray<number>, start: number, end: number, width: number): number {
	return (width - FORK_MOSAIC_GAP_PX * (end - start - 1)) / sumAspects(aspects, start, end);
}

/**
 * Splits pictures of the given shapes (width / height, already clamped by `forkMosaicAspect`) into
 * rows for a gallery `width` px wide.
 */
export function layoutForkMosaic(aspects: ReadonlyArray<number>, width: number): ForkMosaicLayout {
	const count = aspects.length;
	if (count === 0 || !(width > 0)) return {rows: [], maxWidth: null};
	const target = width * targetRowHeightRatio(count);
	const cap = width * MAX_ROW_HEIGHT_RATIO;
	const rowCost = (start: number, end: number): number => {
		const natural = naturalRowHeight(aspects, start, end, width);
		const height = Math.min(natural, cap);
		return ((height - target) / target) ** 2 + CROP_WEIGHT * ((natural - height) / target) ** 2;
	};
	// Cheapest split of the first `end` pictures, by dynamic programming over where the last row starts.
	const best = new Array<number>(count + 1).fill(Number.POSITIVE_INFINITY);
	const rowStart = new Array<number>(count + 1).fill(0);
	best[0] = 0;
	for (let end = 1; end <= count; end++) {
		for (let start = Math.max(0, end - FORK_MOSAIC_MAX_TILES_PER_ROW); start < end; start++) {
			const cost = best[start] + rowCost(start, end);
			// Strictly cheaper only: of equal splits, the one with fewer pictures in earlier rows wins,
			// so bigger tiles come first.
			if (cost < best[end] - 1e-9) {
				best[end] = cost;
				rowStart[end] = start;
			}
		}
	}
	const bounds: Array<[number, number]> = [];
	for (let end = count; end > 0; end = rowStart[end]) bounds.unshift([rowStart[end], end]);

	if (bounds.length === 1) {
		// One row: never crop to fit the height cap; draw the row narrower instead, like a single picture.
		const natural = naturalRowHeight(aspects, 0, count, width);
		const height = Math.min(natural, cap);
		const sum = sumAspects(aspects, 0, count);
		const rowWidth = height * sum + FORK_MOSAIC_GAP_PX * (count - 1);
		return {
			rows: [
				{
					height,
					tiles: aspects.map((aspect, index) => ({index, aspect, shownAspect: aspect, width: height * aspect, height})),
				},
			],
			maxWidth: natural > cap ? rowWidth : null,
		};
	}

	const rows = bounds.map(([start, end]) => {
		const natural = naturalRowHeight(aspects, start, end, width);
		const height = Math.min(natural, cap);
		// A capped row keeps its width, so its tiles are wider than their pictures by this factor.
		const stretch = natural / height;
		const inner = width - FORK_MOSAIC_GAP_PX * (end - start - 1);
		const sum = sumAspects(aspects, start, end);
		const tiles: Array<ForkMosaicTile> = [];
		for (let index = start; index < end; index++) {
			const aspect = aspects[index];
			tiles.push({index, aspect, shownAspect: aspect * stretch, width: (inner * aspect) / sum, height});
		}
		return {tiles, height};
	});
	return {rows, maxWidth: null};
}
