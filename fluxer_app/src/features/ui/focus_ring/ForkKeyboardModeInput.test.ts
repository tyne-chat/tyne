// SPDX-License-Identifier: AGPL-3.0-or-later
// @vitest-environment happy-dom

import {listenForKeyboardMode} from '@app/features/ui/focus_ring/KeyboardModeInput';
import {afterEach, beforeEach, expect, test, vi} from 'vitest';

const onTab = vi.fn();
const onNavigationKey = vi.fn();
let stop: () => void;

beforeEach(() => {
	onTab.mockClear();
	onNavigationKey.mockClear();
	stop = listenForKeyboardMode(window, {onTab, onNavigationKey, onPointer: () => undefined, onLeave: () => undefined});
});

afterEach(() => stop());

const press = (init: KeyboardEventInit) => window.dispatchEvent(new KeyboardEvent('keydown', init));

// tyne-chat/tyne#1311: the blue outline came up around a tab.
test('Ctrl+Tab changes tabs and shows no focus outline', () => {
	press({key: 'Tab', ctrlKey: true});
	press({key: 'Tab', ctrlKey: true, shiftKey: true});
	expect(onTab).not.toHaveBeenCalled();
	expect(onNavigationKey).not.toHaveBeenCalled();
});

test('Tab and Shift+Tab still do', () => {
	press({key: 'Tab'});
	press({key: 'Tab', shiftKey: true});
	expect(onTab).toHaveBeenCalledTimes(2);
});
