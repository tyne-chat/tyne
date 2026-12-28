// SPDX-License-Identifier: AGPL-3.0-or-later

import {forkPlaceOf, forkStandsRight} from '@app/features/messaging/state/ForkMessagePlace';
import {describe, expect, it} from 'vitest';

const server = (id: number) => ({id: String(id), nonce: null});
/** One that was sent from this device and that the server has. */
const sent = (id: number) => ({id: String(id), nonce: '99999'});
/** One that the server does not have. Its id comes from this device's clock and may be anything. */
const unsent = (id: number) => ({id: String(id), nonce: String(id)});

type Listed = {id: string; nonce: string | null};
const stretch = (list: Array<Listed>, hasMoreBefore = false, hasMoreAfter = false) => ({
	list,
	hasMoreBefore,
	hasMoreAfter,
});

describe('forkPlaceOf', () => {
	it.each([
		['the newest', [server(10), server(20)], 30, 2],
		['one between two', [server(10), server(20), server(30)], 25, 2],
		['the oldest of a channel that is shown from its start', [server(10), server(20)], 5, 0],
		['one between two that were sent from here', [sent(10), sent(30)], 20, 1],
		['the first of an empty channel', [], 10, 0],
		['the first that the server has, below those not sent', [unsent(5)], 10, 1],
		['the newest, below those not sent', [server(10), unsent(5), unsent(40)], 20, 3],
		['one between two, whatever the ids of those not sent', [server(10), unsent(5), unsent(90), server(30)], 20, 3],
		['ids of different lengths', [server(9), server(100)], 20, 1],
	])('puts %s in its place', (_name, list, id, index) => {
		expect(forkPlaceOf(String(id), stretch(list))).toEqual({kind: 'shown', index});
	});

	it('puts a message that was just sent above those written after it', () => {
		expect(forkPlaceOf('20', stretch([server(10), unsent(50)]), true)).toEqual({kind: 'shown', index: 1});
	});

	it('leaves out what the window does not reach', () => {
		const list = [server(10), server(20)];
		expect(forkPlaceOf('5', stretch(list, true, true))).toEqual({kind: 'above'});
		expect(forkPlaceOf('30', stretch(list, true, true))).toEqual({kind: 'below'});
		expect(forkPlaceOf('15', stretch(list, true, true))).toEqual({kind: 'shown', index: 1});
	});

	it('does not know the place in a window that shows nothing of a longer channel', () => {
		for (const [before, after] of [
			[true, false],
			[false, true],
			[true, true],
		]) {
			expect(forkPlaceOf('10', stretch([], before, after))).toEqual({kind: 'unknown'});
			expect(forkPlaceOf('10', stretch([unsent(5)], before, after))).toEqual({kind: 'unknown'});
		}
	});
});

describe('forkStandsRight', () => {
	it('holds between an older and a newer message, whatever is not sent beside it', () => {
		const list = [server(10), unsent(70), unsent(15), unsent(3), server(30)];
		expect(forkStandsRight('20', 2, stretch(list, true, true))).toBe(true);
		expect(forkStandsRight('5', 2, stretch(list, true, true))).toBe(false);
		expect(forkStandsRight('40', 2, stretch(list, true, true))).toBe(false);
	});

	it('holds at an end only if the channel ends there', () => {
		const list = [unsent(15)];
		expect(forkStandsRight('20', 0, stretch(list))).toBe(true);
		expect(forkStandsRight('20', 0, stretch(list, true, false))).toBe(false);
		expect(forkStandsRight('20', 0, stretch(list, false, true))).toBe(false);
	});
});
