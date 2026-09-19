// SPDX-License-Identifier: AGPL-3.0-or-later

import {PresetSrcImage} from '@app/features/ui/components/PresetSrcImage';
import type React from 'react';

interface ForkContextMenuPresetSrcImageProps extends React.ComponentProps<typeof PresetSrcImage> {
	onContextMenu: React.MouseEventHandler<HTMLElement>;
}

/**
 * Upstream's PresetSrcImage creates its <img> outside React and takes no event handlers, so the context menu is
 * handled on a layout-neutral wrapper that the image's events bubble to.
 */
export function ForkContextMenuPresetSrcImage({
	onContextMenu,
	'data-flx': dataFlx,
	...imageProps
}: ForkContextMenuPresetSrcImageProps) {
	return (
		// biome-ignore lint/a11y/noStaticElementInteractions: context-menu affordance on a preview image.
		<span
			style={{display: 'contents'}}
			onContextMenu={onContextMenu}
			data-flx="ui.fork-context-menu-preset-src-image.span.context-menu"
		>
			<PresetSrcImage {...imageProps} data-flx={dataFlx} />
		</span>
	);
}
