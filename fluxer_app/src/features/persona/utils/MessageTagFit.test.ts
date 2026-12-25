// SPDX-License-Identifier: AGPL-3.0-or-later

import {fitMessageTag} from '@app/features/persona/utils/MessageTagFit';
import {describe, expect, it} from 'vitest';

describe('fitMessageTag', () => {
	const widths = {tag: 90, icon: 24, originalPoster: 30};

	it.each([
		[120, 'all'],
		[119, 'tag'],
		[90, 'tag'],
		[89, 'icon'],
		[24, 'icon'],
		[23, 'none'],
		[-40, 'none'],
	])('with %i px beside the name shows %s', (room, fit) => {
		expect(fitMessageTag({...widths, room})).toBe(fit);
	});

	it('leaves out a tag without an icon that does not fit', () => {
		expect(fitMessageTag({room: 89, tag: 90, icon: null, originalPoster: 0})).toBe('none');
	});
});
