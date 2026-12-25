// SPDX-License-Identifier: AGPL-3.0-or-later

import {fitMessageTag} from '@app/features/persona/utils/MessageTagFit';
import {observeResize} from '@app/features/platform/utils/SharedResizeObserver';
import messageStyles from '@app/features/theme/styles/Message.module.css';
import {type RefObject, useLayoutEffect} from 'react';

const FIT_ATTRIBUTE = 'data-persona-tag-fit';
const KEEPS_ATTRIBUTE = 'data-persona-tag-keeps';

/** The build names classes `Message.module__x___hash`: unescaped, the dot would start a second class. */
function byClass(name: string): string {
	return `.${CSS.escape(name)}`;
}

/** An element's width with its margins, as a flex row counts it. */
function outerWidth(element: Element): number {
	const style = getComputedStyle(element);
	return (
		element.getBoundingClientRect().width +
		(Number.parseFloat(style.marginInlineStart) || 0) +
		(Number.parseFloat(style.marginInlineEnd) || 0)
	);
}

function totalWidth(elements: Iterable<Element>, except?: Element): number {
	let total = 0;
	for (const element of elements) {
		if (element !== except) total += outerWidth(element);
	}
	return total;
}

interface MessageTagFitOptions {
	/** The element that draws the tag. */
	tagRef: RefObject<HTMLElement | null>;
	/** The tag's text, inside `tagRef`; null for a tag that is only a picture. */
	textRef: RefObject<HTMLElement | null>;
	hasIcon: boolean;
	/** The tags behind it are not the original poster's (a bot's, a crosspost's): they always stay. */
	keepsOtherTags: boolean;
	/** What the header shows that can change without resizing anything: measured again when it does. */
	name: string;
	tagText: string | null;
}

/**
 * Makes a persona's account tag give way before the name in a phone's message header, which upstream
 * keeps on one line by cutting the name (tyne-chat/tyne#1367): the header gets `data-persona-tag-fit`,
 * which `PersonaTag.module.css` and the end of `Message.module.css` read. It writes the attribute from
 * the resize observer, after layout and before paint, so no row is laid out twice or drawn wrong first,
 * and nothing renders again. Elsewhere (computers, the compact layout, previews) it does nothing.
 */
export function useMessageTagFit({
	tagRef,
	textRef,
	hasIcon,
	keepsOtherTags,
	name,
	tagText,
}: MessageTagFitOptions): void {
	useLayoutEffect(() => {
		const tag = tagRef.current;
		const header = tag?.closest<HTMLElement>(byClass(messageStyles.messageAuthorInfo));
		const part = tag?.closest<HTMLElement>(byClass(messageStyles.messageAuthorPart));
		const nameBox = part?.querySelector<HTMLElement>(`:scope > ${byClass(messageStyles.messageAuthorName)}`);
		const nameText = nameBox?.firstElementChild;
		const row = part?.parentElement;
		const timestamp = part?.nextElementSibling;
		if (!tag || !header || !part || !nameBox || !nameText || !row || !timestamp) return;
		if (!tag.closest(byClass(messageStyles.mobileLayout)) || tag.closest(byClass(messageStyles.messagePreview))) return;
		if (typeof ResizeObserver === 'undefined') return;

		const tagItem = [...part.children].find((child) => child.contains(tag));
		if (!tagItem) return;
		let measured: {tag: number; icon: number | null; originalPoster: number; timestamp: number} | null = null;

		const measure = () => {
			// Only a tag that is shown in full can be measured in full.
			header.removeAttribute(FIT_ATTRIBUTE);
			const tagWidth = outerWidth(tagItem);
			const textWidth = hasIcon && textRef.current ? textRef.current.getBoundingClientRect().width : null;
			return {
				tag: tagWidth,
				icon: textWidth === null ? null : tagWidth - textWidth,
				originalPoster: keepsOtherTags ? 0 : totalWidth(part.querySelectorAll(byClass(messageStyles.userTagOffset))),
				timestamp: timestamp.getBoundingClientRect().width,
			};
		};
		const update = () => {
			if (header.clientWidth === 0) return;
			measured ??= measure();
			let stays =
				totalWidth(header.children, row) + totalWidth(row.children, part) + totalWidth(nameBox.children, nameText);
			for (const child of part.children) {
				if (child === nameBox || child === tagItem) continue;
				if (!keepsOtherTags && child.classList.contains(messageStyles.userTagOffset)) continue;
				stays += outerWidth(child);
			}
			// scrollWidth is the whole name's, cut or not, rounded: the pixel keeps a fraction from cutting it.
			const room = header.clientWidth - stays - (nameText.scrollWidth + 1);
			header.setAttribute(FIT_ATTRIBUTE, fitMessageTag({room, ...measured}));
		};
		if (keepsOtherTags) header.setAttribute(KEEPS_ATTRIBUTE, '');
		const unobserveHeader = observeResize(header, update);
		// The timestamp changes size with its text, the font and the text size, which change the tag too.
		const unobserveTimestamp = observeResize(timestamp, () => {
			if (measured && Math.abs(measured.timestamp - timestamp.getBoundingClientRect().width) < 0.5) return;
			measured = null;
			update();
		});
		return () => {
			unobserveHeader();
			unobserveTimestamp();
			header.removeAttribute(FIT_ATTRIBUTE);
			header.removeAttribute(KEEPS_ATTRIBUTE);
		};
	}, [tagRef, textRef, hasIcon, keepsOtherTags, name, tagText]);
}
