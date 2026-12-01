// SPDX-License-Identifier: AGPL-3.0-or-later

// Content hashes for reviewed-catalogue entries (tyne-chat/tyne#990): an entry records the hash of
// the code it was reviewed against, so a later change to that code un-suppresses the finding and
// `--check-reviewed` asks for it to be looked at again.

import {createHash} from 'node:crypto';

const FUNCTION_TYPES = new Set(['FunctionDeclaration', 'FunctionExpression', 'ArrowFunctionExpression']);

/**
 * Hash of `text` with runs of whitespace collapsed, so re-indenting or re-wrapping keeps it.
 * @param {string} text
 * @returns {string} 16 lowercase hex characters
 */
export function contextHash(text) {
	return createHash('sha256').update(text.replace(/\s+/g, ' ').trim()).digest('hex').slice(0, 16);
}

/**
 * Builds a lookup from a 1-based line to the hash of the code a finding on it is reviewed
 * against: the outermost function containing the line (the component, hook, method or function
 * the entry's `enclosing` names), else the top-level statement containing it, else the line.
 * @param {{ast: any; text: string; visitorKeys?: Record<string, ReadonlyArray<string>>}} sourceCode
 * @returns {(line: number) => string}
 */
export function createContextHasher(sourceCode) {
	const {ast, text} = sourceCode;
	const visitorKeys = sourceCode.visitorKeys ?? {};
	const lines = text.split('\n');
	/** @type {Array<{start: number; end: number; from: number; to: number}>} */
	const functions = [];
	/** @type {Array<{start: number; end: number; from: number; to: number}>} */
	const statements = [];
	const spanOf = (node) => ({
		start: node.loc.start.line,
		end: node.loc.end.line,
		from: node.range[0],
		to: node.range[1],
	});

	const visit = (node) => {
		if (!node || typeof node.type !== 'string') return;
		if (FUNCTION_TYPES.has(node.type) && node.loc && node.range) {
			// Outermost only: nested functions belong to the one already recorded.
			functions.push(spanOf(node));
			return;
		}
		const keys = visitorKeys[node.type] ?? Object.keys(node).filter((key) => key !== 'parent');
		for (const key of keys) {
			const child = node[key];
			if (Array.isArray(child)) {
				for (const item of child) visit(item);
			} else if (child && typeof child === 'object') {
				visit(child);
			}
		}
	};

	for (const statement of ast?.body ?? []) {
		if (statement.loc && statement.range) statements.push(spanOf(statement));
		visit(statement);
	}

	const cache = new Map();
	return (line) => {
		const cached = cache.get(line);
		if (cached !== undefined) return cached;
		const contains = (span) => span.start <= line && line <= span.end;
		const span = functions.find(contains) ?? statements.find(contains);
		const hash = span ? contextHash(text.slice(span.from, span.to)) : contextHash(lines[line - 1] ?? '');
		cache.set(line, hash);
		return hash;
	};
}
