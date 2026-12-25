// SPDX-License-Identifier: AGPL-3.0-or-later

/**
 * How much of a persona's account tag a phone's one-line message header shows (tyne-chat/tyne#1367), as in
 * the mobile app: `all` with the original poster's tag behind it, `tag` in full, `icon` only, or `none`.
 */
export type MessageTagFit = 'all' | 'tag' | 'icon' | 'none';

export interface MessageTagWidths {
	/** What the header leaves beside the whole name, the timestamp and everything else that stays. */
	room: number;
	tag: number;
	/** The tag without its text; null for a tag that has no icon, or that is an icon already. */
	icon: number | null;
	/** The original poster's tag, or 0. */
	originalPoster: number;
}

/** The most of the tag that fits without cutting the name. */
export function fitMessageTag({room, tag, icon, originalPoster}: MessageTagWidths): MessageTagFit {
	if (tag + originalPoster <= room) return 'all';
	if (tag <= room) return 'tag';
	if (icon !== null && icon <= room) return 'icon';
	return 'none';
}
