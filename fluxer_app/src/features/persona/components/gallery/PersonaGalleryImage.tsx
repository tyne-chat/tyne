// SPDX-License-Identifier: AGPL-3.0-or-later

import {useAnimatedImageUrl} from '@app/features/app/hooks/useAnimatedImageUrl';
import type {ShouldAnimateKind} from '@app/features/app/hooks/useShouldAnimate';
import {GifIndicator} from '@app/features/channel/components/embeds/media/GifIndicator';
import type React from 'react';

interface PersonaGalleryImageProps {
	staticUrl: string;
	/** The animated picture, or '' / null for a still one. */
	animatedUrl?: string | null;
	/**
	 * `avatar` and `banner` play on hover, as in upstream's lists; `gif` plays by the GIF autoplay
	 * setting, as the banner of upstream's full profile does (`ProfileMediaHeader`).
	 */
	kind: Extract<ShouldAnimateKind, 'avatar' | 'banner' | 'gif'>;
	className?: string;
	loading?: 'lazy' | 'eager';
	'data-flx': string;
}

/**
 * A persona's picture in the gallery: an animated one plays where and when an account's does in
 * the same place, by the person's animation settings (tyne-chat/tyne#1219).
 */
export const PersonaGalleryImage: React.FC<PersonaGalleryImageProps> = ({
	staticUrl,
	animatedUrl,
	kind,
	className,
	loading,
	'data-flx': dataFlx,
}) => {
	const {hoverRef, imageUrl, showGifIndicator} = useAnimatedImageUrl({
		staticUrl,
		animatedUrl: animatedUrl || null,
		kind,
	});
	return (
		<>
			<img
				ref={hoverRef}
				src={imageUrl ?? staticUrl}
				alt=""
				loading={loading}
				className={className}
				data-flx={dataFlx}
			/>
			{/* With GIF autoplay off, as on upstream's profile banner (ProfileMediaHeader). */}
			{showGifIndicator && <GifIndicator data-flx="persona.gallery.image.gif-indicator" />}
		</>
	);
};
