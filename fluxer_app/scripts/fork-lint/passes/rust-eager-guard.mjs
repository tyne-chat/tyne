// SPDX-License-Identifier: AGPL-3.0-or-later

// Fork: `rust-eager-guard` (tyne-chat/tyne#885). `condition.then_some(Guard {..})` makes the guard
// whether or not the condition holds, and drops it where it does not: a reservation gives back what
// it never took. `then(|| Guard {..})` makes it only when it is wanted. Reported for a type that the
// same file implements `Drop` for, by its name or as `Self`. Known gap: a type whose `Drop` is in
// another file, and one with a field that has it.

const THEN_SOME_RE = /\.\s*then_some\s*\(\s*([A-Za-z_][A-Za-z0-9_]*)\s*(?:<[^>]*>)?\s*(?=[({]|::)/g;
const DROP_RE = /\bimpl\b[^{;]*?\bDrop\s+for\s+([A-Za-z_][A-Za-z0-9_]*)/g;
const IMPL_RE = /\bimpl\b\s*(?:<[^{]*?>\s*)?(?:[^{;]*?\bfor\s+)?([A-Za-z_][A-Za-z0-9_]*)[^{;]*\{/g;

function closingBrace(masked, open) {
	let depth = 0;
	for (let i = open; i < masked.length; i++) {
		if (masked[i] === '{') depth++;
		else if (masked[i] === '}' && --depth === 0) return i;
	}
	return masked.length;
}

/** The type whose `impl` block `offset` is in. */
function selfTypeAt(masked, offset) {
	let name = null;
	for (const match of masked.slice(0, offset).matchAll(IMPL_RE)) {
		if (closingBrace(masked, match.index + match[0].length - 1) > offset) name = match[1];
	}
	return name;
}

/**
 * @param {string} masked Rust source without its comments and literals.
 * @returns {Array<{index: number, type: string}>}
 */
export function eagerGuards(masked) {
	if (!masked.includes('then_some')) return [];
	const guards = new Set(Array.from(masked.matchAll(DROP_RE), (match) => match[1]));
	if (guards.size === 0) return [];
	return Array.from(masked.matchAll(THEN_SOME_RE)).flatMap((match) => {
		const type = match[1] === 'Self' ? selfTypeAt(masked, match.index) : match[1];
		return guards.has(type) ? [{index: match.index, type}] : [];
	});
}

export function eagerGuardMessage(type) {
	return `\`then_some\` makes the \`${type}\` also when the condition is false, and dropping it gives back what it never took (use \`then(|| ..)\`)`;
}
