// SPDX-License-Identifier: AGPL-3.0-or-later

// Fork: a single picture or video is never cropped (tyne-chat/tyne#1144). The sizing code fits it into
// --attachment-media-max-height; upstream's narrow-window rule lowered the container's height cap below
// that, and the container's overflow cut off the bottom. The fork's block at the end of the stylesheet
// must keep winning over every such rule.

import {readFileSync} from 'node:fs';
import path from 'node:path';
import postcss, {type Rule} from 'postcss';
import {describe, expect, it} from 'vitest';

const STYLESHEET = path.join(process.cwd(), 'src/features/theme/styles/AttachmentSingleMedia.module.css');

/** `max-height` declarations for a class, in file order, with whether they sit in a media query. */
function maxHeights(className: string) {
	const root = postcss.parse(readFileSync(STYLESHEET, 'utf8'));
	const found: Array<{value: string; inMedia: boolean}> = [];
	root.walkRules((rule: Rule) => {
		if (!rule.selectors.some((selector) => selector.trim() === `.${className}`)) return;
		rule.walkDecls('max-height', (decl) => {
			found.push({value: decl.value, inMedia: rule.parent?.type === 'atrule'});
		});
	});
	return found;
}

describe('single media is never cropped (tyne-chat/tyne#1144)', () => {
	it('ends with a rule outside any media query that keeps the sizing code height cap', () => {
		const container = maxHeights('singleMediaContainer');
		expect(container.some((entry) => entry.inMedia)).toBe(true);
		expect(container.at(-1)).toEqual({value: 'var(--attachment-media-max-height, 25rem)', inMedia: false});

		const wrapper = maxHeights('relativeWrapper');
		expect(wrapper.at(-1)).toEqual({value: 'none', inMedia: false});
	});
});
