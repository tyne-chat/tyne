// SPDX-License-Identifier: AGPL-3.0-or-later

import {remFromPx} from '@app/features/theme/layout/RemFromPx';
import {getAppRemScale} from '@app/features/ui/utils/AppZoomUtils';
import {PROFILE_MODAL_GEOMETRY} from '@app/features/user/constants/UserProfileSurfaceGeometry';
import type React from 'react';
import {useEffect, useState} from 'react';

/** The scale upstream's ProfileMediaHeader assumes until it has measured its banner. */
const PROFILE_MODAL_DEFAULT_SCALE = 1.0666667;

/** The account's phone sheet (UserProfileMobileSheet.module.css): an 80 avatar in a 0.25rem border, 1rem in. */
const PHONE_SHEET_AVATAR = {sizePx: 80, borderPx: 4, leftPx: 16} as const;

/** Between the avatar's border and the buttons beside it, when they wrap in a narrow window. */
const ACTIONS_CLEARANCE_PX = 8;

export interface PersonaDetailHeaderGeometry {
	/** The avatar's `size`, in px at the default zoom, as `<Avatar>` takes it. */
	avatarSize: number;
	/** The variables PersonaGallery.module.css's detail header reads. */
	style: React.CSSProperties;
}

/**
 * The header of a persona's full profile, laid out as the account's (tyne-chat/tyne#1234). On a
 * computer that is the profile window's: the avatar is 120 at a 600-wide banner, with its border
 * and inset scaled alike, as upstream's ProfileMediaHeader does from PROFILE_MODAL_GEOMETRY. On a
 * phone it is the account's phone sheet, whose avatar does not scale.
 *
 * `bannerWidthPx` is the banner's width on screen, or null before it is measured; `remScale` is the
 * zoom (`getAppRemScale`), which `<Avatar>` and rem lengths apply again.
 */
export function personaDetailHeaderGeometry(
	bannerWidthPx: number | null,
	remScale: number,
	isMobile: boolean,
): PersonaDetailHeaderGeometry {
	let avatar: {sizePx: number; borderPx: number; leftPx: number} = PHONE_SHEET_AVATAR;
	if (!isMobile) {
		const viewBoxWidthPx = PROFILE_MODAL_GEOMETRY.bannerViewBoxWidthPx;
		const widthPx = bannerWidthPx && bannerWidthPx > 0 ? bannerWidthPx : viewBoxWidthPx * PROFILE_MODAL_DEFAULT_SCALE;
		const scale = widthPx / viewBoxWidthPx / (remScale > 0 ? remScale : 1);
		avatar = {
			sizePx: PROFILE_MODAL_GEOMETRY.avatarSizePx * scale,
			borderPx: PROFILE_MODAL_GEOMETRY.avatarBorderPx * scale,
			leftPx: PROFILE_MODAL_GEOMETRY.avatarLeftPx * scale,
		};
	}
	const style = {
		'--persona-detail-avatar-border': remFromPx(avatar.borderPx),
		'--persona-detail-avatar-left': remFromPx(avatar.leftPx),
		'--persona-detail-actions-start': remFromPx(
			avatar.leftPx + avatar.sizePx + 2 * avatar.borderPx + ACTIONS_CLEARANCE_PX,
		),
	} as React.CSSProperties;
	return {avatarSize: avatar.sizePx, style};
}

/**
 * `personaDetailHeaderGeometry` for the banner given to the returned ref, measured again whenever
 * its width changes (a resized window, the expanded view). Phones measure nothing.
 */
export function usePersonaDetailHeaderGeometry(
	isMobile: boolean,
): [bannerRef: (node: HTMLElement | null) => void, geometry: PersonaDetailHeaderGeometry] {
	const [banner, setBanner] = useState<HTMLElement | null>(null);
	const [bannerWidth, setBannerWidth] = useState<number | null>(null);
	useEffect(() => {
		if (!banner || isMobile) return;
		const ownerWindow = banner.ownerDocument.defaultView ?? window;
		const measure = () => setBannerWidth(banner.getBoundingClientRect().width);
		measure();
		if (typeof ownerWindow.ResizeObserver === 'undefined') return;
		const resizeObserver = new ownerWindow.ResizeObserver(measure);
		resizeObserver.observe(banner);
		return () => resizeObserver.disconnect();
	}, [banner, isMobile]);
	return [setBanner, personaDetailHeaderGeometry(bannerWidth, getAppRemScale(banner?.ownerDocument), isMobile)];
}
