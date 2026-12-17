// SPDX-License-Identifier: AGPL-3.0-or-later

/**
 * A restored draft of the persona editor (tyne-chat/tyne#1267) brings back only what the person
 * changed: a field the draft changed against the form it started from comes from the draft; every
 * other field comes from the persona as it is now. So a draft from yesterday does not undo what
 * was saved since on another device, in fields nobody touched here.
 */
export function mergeEditDraft<F extends object>(
	draft: Readonly<Record<string, unknown>>,
	base: Readonly<Record<string, unknown>>,
	current: F,
): F {
	// A form's interface has no index signature; its fields are read by name below.
	const merged: Record<string, unknown> = {...(current as Record<string, unknown>)};
	for (const key of Object.keys(current)) {
		if (!Object.hasOwn(draft, key)) continue;
		if (Object.hasOwn(base, key) && sameValue(draft[key], base[key])) continue;
		merged[key] = draft[key];
	}
	return merged as F;
}

/** Equality of plain data: strings, numbers, booleans, null, arrays and plain objects. */
export function sameValue(a: unknown, b: unknown): boolean {
	if (Object.is(a, b)) return true;
	if (a === null || b === null || typeof a !== 'object' || typeof b !== 'object') return false;
	if (Array.isArray(a) !== Array.isArray(b)) return false;
	if (Array.isArray(a) && Array.isArray(b)) {
		return a.length === b.length && a.every((item, index) => sameValue(item, b[index]));
	}
	const aRecord = a as Record<string, unknown>;
	const bRecord = b as Record<string, unknown>;
	const aKeys = Object.keys(aRecord).filter((key) => aRecord[key] !== undefined);
	const bKeys = Object.keys(bRecord).filter((key) => bRecord[key] !== undefined);
	return aKeys.length === bKeys.length && aKeys.every((key) => sameValue(aRecord[key], bRecord[key]));
}
