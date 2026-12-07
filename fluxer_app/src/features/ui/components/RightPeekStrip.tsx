// SPDX-License-Identifier: AGPL-3.0-or-later

import styles from '@app/features/ui/components/RightPeekStrip.module.css';
import LayoutState from '@app/features/ui/state/LayoutState';
import {canUseWindowFocusedHoverControls} from '@app/features/ui/utils/WindowFocusInteractionGuard';
import type React from 'react';
import {createContext, useCallback, useContext, useEffect, useRef} from 'react';

// Hovering this strip peeks the collapsed member list in from the inline end (tyne-chat/tyne#1149). It is the last
// item of the channel's message list row, so it sits beside the list's scrollbar, is exactly as tall as the list, and
// is the gutter the list gives up for it: the channel header and the composer keep their full width. EdgeProximitySensor
// retracts the drawer once the pointer leaves it.

const INTENT_DELAY_MS = 60;

const RightPeekStripContext = createContext(false);

// Shows the strip in the message list of `chatArea`. ChannelViewScaffold calls it for its own chat area only, so a chat
// shown elsewhere in the view (a thread beside it, a stage's chat panel) has no strip.
export function withRightPeekStrip(chatArea: React.ReactNode, show: boolean): React.ReactNode {
	return <RightPeekStripContext.Provider value={show}>{chatArea}</RightPeekStripContext.Provider>;
}

export const RightPeekStrip: React.FC = () => {
	const show = useContext(RightPeekStripContext);
	const timerRef = useRef<number | null>(null);

	const clearTimer = useCallback(() => {
		if (timerRef.current !== null) {
			window.clearTimeout(timerRef.current);
			timerRef.current = null;
		}
	}, []);

	// A peek that was about to start is dropped when the strip goes away (the member list opened, a side panel took
	// its place) or unmounts.
	useEffect(() => {
		if (!show) clearTimer();
		return clearTimer;
	}, [show, clearTimer]);

	const handleMouseEnter = useCallback(() => {
		if (!LayoutState.canRightPeek) return;
		if (!canUseWindowFocusedHoverControls()) return;
		if (timerRef.current !== null) return;
		timerRef.current = window.setTimeout(() => {
			timerRef.current = null;
			// Re-check: the window may have lost focus during the intent delay.
			if (!canUseWindowFocusedHoverControls()) return;
			LayoutState.setRightHoverPeeking(true);
		}, INTENT_DELAY_MS);
	}, []);

	if (!show) return null;

	return (
		<div
			className={styles.strip}
			onMouseEnter={handleMouseEnter}
			onMouseLeave={clearTimer}
			aria-hidden="true"
			data-flx="ui.right-peek-strip.strip"
		/>
	);
};
