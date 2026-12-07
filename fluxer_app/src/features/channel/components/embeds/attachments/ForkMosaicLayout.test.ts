// SPDX-License-Identifier: AGPL-3.0-or-later

// Fork: gallery tiles take the pictures' shapes (tyne-chat/tyne#1145).

import {describe, expect, it} from 'vitest';
import {
	FORK_MOSAIC_GAP_PX,
	FORK_MOSAIC_MAX_TILES_PER_ROW,
	type ForkMosaicLayout,
	forkMosaicAspect,
	forkMosaicLayoutFor,
	layoutForkMosaic,
} from './ForkMosaicLayout';

const WIDTH = 550;
const CAP = 350;

const shape = (layout: ForkMosaicLayout) => layout.rows.map((row) => row.tiles.length);
const totalHeight = (layout: ForkMosaicLayout) =>
	layout.rows.reduce((sum, row) => sum + row.height, 0) + FORK_MOSAIC_GAP_PX * (layout.rows.length - 1);

function expectRowsFillTheWidth(layout: ForkMosaicLayout) {
	for (const row of layout.rows) {
		const width = row.tiles.reduce((sum, tile) => sum + tile.width, 0) + FORK_MOSAIC_GAP_PX * (row.tiles.length - 1);
		expect(width).toBeCloseTo(WIDTH, 6);
		for (const tile of row.tiles) {
			expect(tile.height).toBe(row.height);
			expect(tile.width / tile.height).toBeCloseTo(tile.shownAspect, 6);
		}
	}
}

describe('fork mosaic layout', () => {
	it('clamps extreme shapes and refuses unknown sizes', () => {
		expect(forkMosaicAspect(1200, 800)).toBeCloseTo(1.5);
		expect(forkMosaicAspect(2400, 700)).toBe(2.5);
		expect(forkMosaicAspect(540, 1170)).toBe(0.5);
		expect(forkMosaicAspect(0, 100)).toBeNull();
		expect(forkMosaicAspect(undefined, 100)).toBeNull();
		expect(
			forkMosaicLayoutFor(
				[
					{width: 100, height: 100},
					{width: null, height: 100},
				],
				WIDTH,
			),
		).toBeNull();
	});

	it('keeps square pictures square at any count, with bigger tiles first', () => {
		const squares = (n: number) => layoutForkMosaic(new Array(n).fill(1), WIDTH);
		expect(shape(squares(2))).toEqual([2]);
		expect(shape(squares(4))).toEqual([2, 2]);
		expect(shape(squares(5))).toEqual([2, 3]);
		expect(shape(squares(6))).toEqual([3, 3]);
		for (const n of [2, 4, 5, 6, 7, 8, 9, 10]) {
			for (const row of squares(n).rows) {
				for (const tile of row.tiles) expect(tile.shownAspect).toBe(1);
			}
		}
		// Chiara's example: upstream cut the first two of five square pictures to 3:2.
		expect(squares(5).rows[0].tiles[0].width).toBeCloseTo(273, 0);
	});

	it('gives every tile its own picture shape and lines each row up at one height', () => {
		const aspects = [1.5, 2 / 3, 1, 2.5, 0.5];
		const layout = layoutForkMosaic(aspects, WIDTH);
		expectRowsFillTheWidth(layout);
		const tiles = layout.rows.flatMap((row) => row.tiles);
		expect(tiles.map((tile) => tile.index)).toEqual([0, 1, 2, 3, 4]);
		for (const tile of tiles) expect(tile.shownAspect).toBeCloseTo(aspects[tile.index], 6);
		expect(layout.maxWidth).toBeNull();
	});

	it('draws one tall row narrower instead of cropping it', () => {
		const layout = layoutForkMosaic([2 / 3, 0.5], WIDTH);
		expect(shape(layout)).toEqual([2]);
		expect(layout.rows[0].height).toBeCloseTo(CAP, 6);
		for (const tile of layout.rows[0].tiles) expect(tile.shownAspect).toBe(tile.aspect);
		expect(layout.maxWidth).toBeCloseTo(CAP * (2 / 3 + 0.5) + FORK_MOSAIC_GAP_PX, 6);
		expect(layout.maxWidth).toBeLessThan(WIDTH);
	});

	it('crops a too-tall row of a larger gallery evenly, only by what the height cap takes', () => {
		const layout = layoutForkMosaic([2.5, 2.5, 0.5, 0.5], WIDTH);
		expectRowsFillTheWidth(layout);
		for (const row of layout.rows) {
			expect(row.height).toBeLessThanOrEqual(CAP + 1e-9);
			const stretches = row.tiles.map((tile) => tile.shownAspect / tile.aspect);
			for (const stretch of stretches) {
				expect(stretch).toBeGreaterThanOrEqual(1 - 1e-9);
				expect(stretch).toBeCloseTo(stretches[0], 9);
			}
		}
	});

	it('keeps large galleries compact: at most four per row, shorter than upstream ten-picture mosaic', () => {
		const layout = layoutForkMosaic(new Array(10).fill(1), WIDTH);
		for (const row of layout.rows) expect(row.tiles.length).toBeLessThanOrEqual(FORK_MOSAIC_MAX_TILES_PER_ROW);
		expectRowsFillTheWidth(layout);
		// Upstream: a 16:9 hero (309px) over three rows of 181px squares.
		expect(totalHeight(layout)).toBeLessThan(309 + 3 * 181 + 3 * FORK_MOSAIC_GAP_PX);
	});

	it('handles nothing to lay out', () => {
		expect(layoutForkMosaic([], WIDTH)).toEqual({rows: [], maxWidth: null});
		expect(layoutForkMosaic([1, 1], 0)).toEqual({rows: [], maxWidth: null});
	});
});
