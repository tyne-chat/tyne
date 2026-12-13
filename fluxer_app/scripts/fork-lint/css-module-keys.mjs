// SPDX-License-Identifier: AGPL-3.0-or-later

// Fork: `css-module-unknown-class` (tyne-chat/tyne#1215): a read of a CSS module whose class name, written out or
// built at run time, matches none of the names the build exports. The build exports camelCase names only
// (`exportsConvention: 'camel-case-only'` in rspack.config.mjs): `.type_update` is `styles.typeUpdate`, and
// `` styles[`type_${kind}`] `` is always `undefined`. A cast to `keyof typeof styles` hides that from tsc, which is
// how the activity log's icons lost their colours.

import {getStrictImmutableConstInit, unwrapTsExpr} from './ir-ts.mjs';

/** More alternatives than this (nested conditionals in a template) and the key counts as unknown. */
const MAX_ALTERNATIVES = 32;
const MAX_CONST_DEPTH = 4;
const UNKNOWN = Object.freeze([Object.freeze([null])]);

/**
 * The keys an expression can produce, as alternatives. Each alternative is a list of parts: a string for text
 * known statically, `null` for a part known only at run time. Follows string literals, templates, `+`,
 * conditionals, `??`/`||` and same-file `const`s that are never reassigned; anything else is a run-time part.
 * Known gaps: function parameters and props (`styles[size]`), object lookups, and helpers returning the key.
 * @param {any} node
 * @param {any} sourceCode
 * @param {number} [depth]
 * @returns {Array<Array<string | null>>}
 */
export function cssModuleKeyShapes(node, sourceCode, depth = 0) {
	const expr = unwrapTsExpr(node);
	if (!expr) return UNKNOWN;
	if (expr.type === 'Literal') {
		return typeof expr.value === 'string' ? [[expr.value]] : UNKNOWN;
	}
	if (expr.type === 'TemplateLiteral') {
		let shapes = [[expr.quasis[0].value.cooked ?? '']];
		for (let i = 0; i < expr.expressions.length; i++) {
			shapes = concatShapes(shapes, cssModuleKeyShapes(expr.expressions[i], sourceCode, depth));
			shapes = concatShapes(shapes, [[expr.quasis[i + 1].value.cooked ?? '']]);
		}
		return shapes;
	}
	if (expr.type === 'BinaryExpression' && expr.operator === '+') {
		return concatShapes(
			cssModuleKeyShapes(expr.left, sourceCode, depth),
			cssModuleKeyShapes(expr.right, sourceCode, depth),
		);
	}
	if (expr.type === 'ConditionalExpression') {
		return unionShapes(
			cssModuleKeyShapes(expr.consequent, sourceCode, depth),
			cssModuleKeyShapes(expr.alternate, sourceCode, depth),
		);
	}
	if (expr.type === 'LogicalExpression' && (expr.operator === '??' || expr.operator === '||')) {
		return unionShapes(
			cssModuleKeyShapes(expr.left, sourceCode, depth),
			cssModuleKeyShapes(expr.right, sourceCode, depth),
		);
	}
	if (expr.type === 'Identifier' && depth < MAX_CONST_DEPTH) {
		const init = getStrictImmutableConstInit(expr, sourceCode);
		if (init) return cssModuleKeyShapes(init, sourceCode, depth + 1);
	}
	return UNKNOWN;
}

function normalizeShape(parts) {
	const out = [];
	for (const part of parts) {
		const last = out.length > 0 ? out[out.length - 1] : undefined;
		if (part === '') continue;
		if (part === null && last === null) continue;
		if (typeof part === 'string' && typeof last === 'string') out[out.length - 1] = last + part;
		else out.push(part);
	}
	return out.length > 0 ? out : [''];
}

function concatShapes(left, right) {
	if (left.length * right.length > MAX_ALTERNATIVES) return UNKNOWN;
	return left.flatMap((a) => right.map((b) => normalizeShape([...a, ...b])));
}

function unionShapes(left, right) {
	if (left.length + right.length > MAX_ALTERNATIVES) return UNKNOWN;
	return [...left, ...right];
}

/** `type_${…}` for a shape, as the finding names it. */
export function formatCssModuleKeyShape(shape) {
	return shape.map((part) => (part === null ? `\${…}` : part)).join('');
}

/**
 * Whether some exported name can come out of the shape. A shape with no static text says nothing and passes.
 * @param {Array<string | null>} shape
 * @param {Set<string>} exportedNames
 */
export function cssModuleKeyShapeCanMatch(shape, exportedNames) {
	if (!shape.some((part) => typeof part === 'string' && part !== '')) return true;
	if (shape.every((part) => typeof part === 'string')) return exportedNames.has(shape.join(''));
	const re = new RegExp(
		`^${shape.map((part) => (part === null ? '[\\s\\S]*' : part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))).join('')}$`,
	);
	for (const name of exportedNames) if (re.test(name)) return true;
	return false;
}
