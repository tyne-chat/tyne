// SPDX-License-Identifier: AGPL-3.0-or-later

import {distinctBackupCodes} from '@app/api/auth/ForkBackupCodeStore';
import {describe, expect, it} from 'vitest';

const SHEET = ['aaaa-0001', 'aaaa-0002', 'aaaa-0003', 'aaaa-0004', 'aaaa-0005'];
const MORE = ['bbbb-0001', 'bbbb-0002', 'bbbb-0003', 'bbbb-0004', 'bbbb-0005', 'bbbb-0006'];

describe('distinctBackupCodes', () => {
	it('keeps ten well-formed distinct codes as they are', () => {
		const codes = [...SHEET, ...MORE.slice(0, 5)];
		expect(distinctBackupCodes(codes, () => [])).toEqual(codes);
	});

	it('replaces codes that repeat after normalising, or are not shaped like a code', () => {
		const draws = [MORE];
		const codes = distinctBackupCodes(
			[...SHEET, 'AAAA-0001', 'aaaa0002', 'short', 'aaaa-00010', 'cccc-0001'],
			() => draws.shift() ?? [],
		);
		expect(codes).toEqual([...SHEET, 'cccc-0001', 'bbbb-0001', 'bbbb-0002', 'bbbb-0003', 'bbbb-0004']);
	});

	it('draws fresh codes until it has ten', () => {
		const codes = distinctBackupCodes([]);
		expect(codes).toHaveLength(10);
		expect(new Set(codes.map((code) => code.replace('-', ''))).size).toBe(10);
		for (const code of codes) {
			expect(code).toMatch(/^[a-z0-9]{4}-[a-z0-9]{4}$/);
		}
	});
});
