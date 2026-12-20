// SPDX-License-Identifier: AGPL-3.0-or-later

// Fork: `web-safety` rules for sizes that ignore the desktop app's zoom (tyne-chat/tyne#1298). The desktop
// app zooms by the root font size (`--custom-zoom`): rem follows it, a CSS px or a screen px does not.
// Upstream made every surface follow it in fluxerapp/fluxer#4835 (`remFromPx`, `appZoomPx`,
// `Window.designSize`, `@container app-viewport`); these rules catch the shapes it fixed:
//
// - `zoom-blind-popover-offset`: a number given to a Floating UI middleware (`offset(8)`,
//   `shift({padding: 8})`, `offset({mainAxis: 4})`, also returned by a function argument) is screen px.
//   Pass `appZoomPx(n, elements.floating.ownerDocument)` from a function argument instead. Inside
//   `size()`'s `apply`, which works in the screen px of `rects` and `availableWidth`, a number added,
//   subtracted or given to `Math.min`/`Math.max` is a design size in screen px too (`innerWidth - 32`).
// - `zoom-blind-canvas`: a `<canvas>` with no CSS size (no `className`, no `style` width or height)
//   shows at its backing-store size in CSS px, so it stays the same size when everything around it
//   grows. Size it in CSS in rem (`remFromPx`), and draw at that size (`useAppRemScale()`).
//
// `zoom-blind-viewport` (`web-safety.mjs`) covers media queries and `matchMedia`, in px and, since
// tyne-chat/tyne#1298, in rem or em, which a media query reads as the browser's 16px.
//
// Known gaps (static): a number passed to a fork helper that builds the middleware; a size in a
// variable that is not a `const` of this file; a canvas sized by a parent's CSS through `display:
// contents` or a spread of props (a spread is trusted); arithmetic mixing measured screen px
// (`getBoundingClientRect()`, `clientWidth`) with design px constants outside `size()`'s `apply`.

import {
	getStrictImmutableConstInit,
	identName,
	isFunctionNode,
	resolveScopeVariable,
	traverseAst,
	unwrapTsExpr,
} from '../ir-ts.mjs';

const FLOATING_UI_MODULE_RE = /^@floating-ui\//;
const FLOATING_UI_MIDDLEWARE = new Set([
	'offset',
	'shift',
	'flip',
	'size',
	'autoPlacement',
	'hide',
	'arrow',
	'inline',
	'limitShift',
]);
const FLOATING_UI_PX_OPTIONS = new Set(['padding', 'mainAxis', 'crossAxis', 'alignmentAxis', 'offset']);
const CSS_SIZE_STYLE_KEYS = new Set(['width', 'height', 'inlineSize', 'blockSize']);

/** A Floating UI middleware this file imports, by its imported name, or null. */
function floatingUiMiddlewareName(callee, sourceCode) {
	const cur = unwrapTsExpr(callee);
	if (cur?.type !== 'Identifier') return null;
	const variable = resolveScopeVariable(sourceCode, cur);
	const def = variable?.defs?.length === 1 ? variable.defs[0] : null;
	if (def?.type !== 'ImportBinding' || def.node?.type !== 'ImportSpecifier') return null;
	if (!FLOATING_UI_MODULE_RE.test(String(def.parent?.source?.value ?? ''))) return null;
	const imported = identName(def.node.imported);
	return FLOATING_UI_MIDDLEWARE.has(imported) ? imported : null;
}

/** A number known when the code is written, other than 0: a literal, `-n`, or a `const` holding one. */
function nonZeroConstantNumber(node, sourceCode, depth = 0) {
	const cur = unwrapTsExpr(node);
	if (!cur) return null;
	if (cur.type === 'Literal' && typeof cur.value === 'number') return cur.value === 0 ? null : cur.value;
	if (cur.type === 'UnaryExpression' && (cur.operator === '-' || cur.operator === '+')) {
		const inner = nonZeroConstantNumber(cur.argument, sourceCode, depth);
		if (inner === null) return null;
		return cur.operator === '-' ? -inner : inner;
	}
	if (cur.type === 'Identifier' && depth < 3) {
		const init = getStrictImmutableConstInit(cur, sourceCode);
		return init ? nonZeroConstantNumber(init, sourceCode, depth + 1) : null;
	}
	return null;
}

/** The value a middleware's argument gives: itself, or what a function argument returns in one expression. */
function middlewareOptionValues(arg) {
	const cur = unwrapTsExpr(arg);
	if (cur?.type === 'ArrowFunctionExpression' || cur?.type === 'FunctionExpression') {
		if (cur.body.type !== 'BlockStatement') return [cur.body];
		return cur.body.body
			.filter((statement) => statement.type === 'ReturnStatement' && statement.argument)
			.map((statement) => statement.argument);
	}
	return [cur];
}

/** Every screen-px number in a middleware's options: the value itself (`offset(4)`) or its px options. */
function screenPxNumbers(value, middleware, sourceCode) {
	const cur = unwrapTsExpr(value);
	if (!cur) return [];
	if (middleware === 'offset' && nonZeroConstantNumber(cur, sourceCode) !== null) return [cur];
	if (cur.type !== 'ObjectExpression') return [];
	const found = [];
	for (const prop of cur.properties) {
		if (prop.type !== 'Property' || prop.computed || !FLOATING_UI_PX_OPTIONS.has(identName(prop.key))) continue;
		const propValue = unwrapTsExpr(prop.value);
		if (nonZeroConstantNumber(propValue, sourceCode) !== null) {
			found.push(propValue);
		} else if (propValue?.type === 'ObjectExpression') {
			// `padding: {top: 8, bottom: 8}`
			for (const side of propValue.properties) {
				if (side.type === 'Property' && nonZeroConstantNumber(side.value, sourceCode) !== null) {
					found.push(unwrapTsExpr(side.value));
				}
			}
		}
	}
	return found;
}

/** `size()`'s `apply` (a method or a function property) in its options. */
function sizeApplyFunction(value) {
	const cur = unwrapTsExpr(value);
	if (cur?.type !== 'ObjectExpression') return null;
	for (const prop of cur.properties) {
		if (prop.type !== 'Property' || prop.computed || identName(prop.key) !== 'apply') continue;
		const fn = unwrapTsExpr(prop.value);
		return isFunctionNode(fn) ? fn : null;
	}
	return null;
}

const MIN_DESIGN_PX = 2;

/** Numbers in `apply` that are design sizes: added or subtracted, or given to `Math.min`/`Math.max`. */
function designPxInSizeApply(fn, sourceCode) {
	const found = [];
	const consider = (operand) => {
		const value = nonZeroConstantNumber(operand, sourceCode);
		if (value !== null && Math.abs(value) >= MIN_DESIGN_PX) found.push(unwrapTsExpr(operand));
	};
	traverseAst(fn.body, (node) => {
		if (node.type === 'BinaryExpression' && (node.operator === '+' || node.operator === '-')) {
			consider(node.left);
			consider(node.right);
		} else if (node.type === 'CallExpression') {
			const callee = unwrapTsExpr(node.callee);
			if (
				callee?.type === 'MemberExpression' &&
				identName(callee.object) === 'Math' &&
				(identName(callee.property) === 'min' || identName(callee.property) === 'max')
			) {
				for (const arg of node.arguments) consider(arg);
			}
		}
	});
	return found;
}

function jsxAttribute(opening, name) {
	return opening.attributes.find((attr) => attr.type === 'JSXAttribute' && identName(attr.name) === name) ?? null;
}

/** The `style` object's keys, when it is written out (`style={{...}}`); null when it is not. */
function writtenStyleKeys(styleAttr) {
	const expression =
		styleAttr?.value?.type === 'JSXExpressionContainer' ? unwrapTsExpr(styleAttr.value.expression) : null;
	if (expression?.type !== 'ObjectExpression') return null;
	const keys = new Set();
	for (const prop of expression.properties) {
		if (prop.type !== 'Property') return null;
		const key = identName(prop.key);
		if (key) keys.add(key);
		if (key === 'display' && unwrapTsExpr(prop.value)?.value === 'none') keys.add('display:none');
	}
	return keys;
}

/**
 * @param {{tsIR: any; rules: Set<string>; emitProblem: (rule: string, line: number, col: number, message: string, meta?: any) => void}} ctx
 */
export function createWebSafetyZoomAstPass({tsIR, rules, emitProblem}) {
	const wantOffset = rules.has('zoom-blind-popover-offset');
	const wantCanvas = rules.has('zoom-blind-canvas');
	const {sourceCode, sourceUnit} = tsIR;
	const textOf = (node) => sourceUnit.source.slice(node.range[0], node.range[1]);
	return {
		enter(node) {
			if (wantOffset && node.type === 'CallExpression' && node.arguments.length > 0) {
				const middleware = floatingUiMiddlewareName(node.callee, sourceCode);
				if (!middleware) return;
				for (const value of middlewareOptionValues(node.arguments[0])) {
					const applyFn = middleware === 'size' ? sizeApplyFunction(value) : null;
					const inApply = applyFn ? designPxInSizeApply(applyFn, sourceCode) : [];
					for (const px of [...screenPxNumbers(value, middleware, sourceCode), ...inApply]) {
						const line = px.loc?.start.line ?? node.loc.start.line;
						const col = (px.loc?.start.column ?? node.loc.start.column) + 1;
						emitProblem(
							'zoom-blind-popover-offset',
							line,
							col,
							`\`${middleware}()\` takes \`${textOf(px)}\` as screen px, which ignore the desktop zoom (pass \`appZoomPx(n, elements.floating.ownerDocument)\` from a function argument; tyne-chat/tyne#1298)`,
							{enclosing: tsIR.enclosingSymbol(node), symbol: middleware, target: textOf(px)},
						);
					}
				}
				return;
			}
			if (wantCanvas && node.type === 'JSXOpeningElement' && node.name.type === 'JSXIdentifier') {
				if (node.name.name !== 'canvas') return;
				if (node.attributes.some((attr) => attr.type === 'JSXSpreadAttribute')) return;
				if (jsxAttribute(node, 'className') || jsxAttribute(node, 'hidden')) return;
				const styleAttr = jsxAttribute(node, 'style');
				const keys = writtenStyleKeys(styleAttr);
				if (styleAttr && keys === null) return;
				if (keys && (keys.has('display:none') || [...CSS_SIZE_STYLE_KEYS].some((key) => keys.has(key)))) return;
				emitProblem(
					'zoom-blind-canvas',
					node.loc.start.line,
					node.loc.start.column + 1,
					'`<canvas>` without a CSS size shows at its backing-store size in CSS px, which ignores the desktop zoom (size it in rem with `remFromPx` or a class, and draw at `useAppRemScale()`; tyne-chat/tyne#1298)',
					{enclosing: tsIR.enclosingSymbol(node), target: '<canvas>'},
				);
			}
		},
	};
}
