// SPDX-License-Identifier: AGPL-3.0-or-later

import {personaDetailHeaderGeometry} from '@app/features/persona/components/gallery/PersonaDetailHeaderGeometry';
import {PROFILE_MODAL_GEOMETRY} from '@app/features/user/constants/UserProfileSurfaceGeometry';
import {describe, expect, it} from 'vitest';

const vars = (geometry: ReturnType<typeof personaDetailHeaderGeometry>) =>
	geometry.style as Record<string, string | undefined>;
const rem = (value: string | undefined) => Number.parseFloat(value ?? 'NaN') * 16;

describe('personaDetailHeaderGeometry (tyne-chat/tyne#1234)', () => {
	it('sizes the avatar, its border and its inset as the account’s profile window does at a 600-wide banner', () => {
		const geometry = personaDetailHeaderGeometry(600, 1, false);

		expect(geometry.avatarSize).toBe(PROFILE_MODAL_GEOMETRY.avatarSizePx);
		expect(rem(vars(geometry)['--persona-detail-avatar-border'])).toBeCloseTo(PROFILE_MODAL_GEOMETRY.avatarBorderPx, 3);
		expect(rem(vars(geometry)['--persona-detail-avatar-left'])).toBeCloseTo(PROFILE_MODAL_GEOMETRY.avatarLeftPx, 3);
	});

	it('scales them all with the banner’s width, as ProfileMediaHeader does', () => {
		const geometry = personaDetailHeaderGeometry(632, 1, false);
		const scale = 632 / 600;

		expect(geometry.avatarSize).toBeCloseTo(120 * scale, 6);
		expect(rem(vars(geometry)['--persona-detail-avatar-border'])).toBeCloseTo(
			PROFILE_MODAL_GEOMETRY.avatarBorderPx * scale,
			3,
		);
		expect(rem(vars(geometry)['--persona-detail-avatar-left'])).toBeCloseTo(16 * scale, 3);
		// The buttons start past the avatar's border, with room to spare.
		expect(rem(vars(geometry)['--persona-detail-actions-start'])).toBeCloseTo(
			(16 + 120 + 2 * PROFILE_MODAL_GEOMETRY.avatarBorderPx) * scale + 8,
			3,
		);
	});

	it('takes the zoom out of the measured width, since the avatar and rem lengths apply it again', () => {
		const zoomed = personaDetailHeaderGeometry(632 * 1.25, 1.25, false);

		expect(zoomed.avatarSize).toBeCloseTo(personaDetailHeaderGeometry(632, 1, false).avatarSize, 6);
	});

	it('uses upstream’s starting scale before the banner is measured, or when it has no width yet', () => {
		for (const width of [null, 0]) {
			expect(personaDetailHeaderGeometry(width, 1, false).avatarSize).toBeCloseTo(128, 3);
		}
	});

	it('keeps the account’s phone sheet sizes on phones, whatever the banner’s width', () => {
		const geometry = personaDetailHeaderGeometry(390, 1, true);

		expect(geometry.avatarSize).toBe(80);
		expect(vars(geometry)['--persona-detail-avatar-border']).toBe('0.25rem');
		expect(vars(geometry)['--persona-detail-avatar-left']).toBe('1rem');
		expect(vars(geometry)['--persona-detail-actions-start']).toBe('7rem');
	});
});
