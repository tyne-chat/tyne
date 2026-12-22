// SPDX-License-Identifier: AGPL-3.0-or-later

// Fork: a tab pulled off the strip in one quick move (tyne-chat/tyne#1311). useTabStripMotion.ts
// takes hold of the pointer once a tab has moved a few pixels, and until then hears only what happens
// on the strip, which is as low as a tab. A quick hand is past it by the first move: the drag never
// began, and as the release went unheard too, the tab stuck to the pointer when it next came by.

import type {TabStripMotion} from '@app/features/desktop_tabs/components/useTabStripMotion';
import type React from 'react';

let stopListening: (() => void) | null = null;

// Passes on what the strip would miss from the press of a button to its release.
export function forkHearPointerOffStrip(
	stripRef: React.RefObject<HTMLElement | null>,
	motion: TabStripMotion,
): TabStripMotion {
	const listen = (page: Window) => {
		stopListening?.();
		const handlers = {
			pointermove: motion.onPointerMove,
			pointerup: motion.onPointerUp,
			pointercancel: motion.onPointerCancel,
		};
		const pass = (event: PointerEvent) => {
			if (event.type !== 'pointermove') stopListening?.();
			if (event.target instanceof Node && stripRef.current?.contains(event.target)) return;
			// The strip reads only what React's event and the browser's have in common.
			handlers[event.type as keyof typeof handlers](event as unknown as React.PointerEvent<HTMLElement>);
		};
		const types = Object.keys(handlers) as Array<keyof typeof handlers>;
		for (const type of types) page.addEventListener(type, pass, {capture: true});
		stopListening = () => {
			for (const type of types) page.removeEventListener(type, pass, {capture: true});
			stopListening = null;
		};
	};
	return {
		...motion,
		onPointerDown: (event) => {
			motion.onPointerDown(event);
			if (event.button === 0) listen(window);
		},
	};
}
