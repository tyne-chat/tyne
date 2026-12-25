// SPDX-License-Identifier: AGPL-3.0-or-later

// Fork: `web-safety` rule for selectors that match nothing in a real build (tyne-chat/tyne#1372). The build
// names a CSS module's class `Message.module__header___MFAxam` (`localIdentName` in rspack.config.mjs), and the
// dot in it starts a second class, so `` closest(`.${styles.header}`) `` asks for two classes and finds nothing.
// Nothing says so: the answer is null, and Vitest's class names have no dot, so tests pass.
//
// - `css-module-unescaped-selector`: a CSS module's class put right after a dot in a string, in a template or
//   with `+`, without `CSS.escape`. Any such string is a selector, so it does not matter where it goes:
//   `closest`, a `const`, a helper's argument, a style sheet's text.
//
// Follows `const`s, conditionals and `??`/`||` on both sides of the dot. Known gaps (static): a class or a
// selector that comes through a parameter, a prop, an object or a function's result
// (`` const byClass = (name) => `.${name}` ``), and strings put together with `join` or `replace`.

import {createCssModuleResolver} from '../css-module-resolver.mjs';
import {getStrictImmutableConstInit, unwrapTsExpr} from '../ir-ts.mjs';

const RULE = 'css-module-unescaped-selector';
const MAX_CONST_DEPTH = 4;

/**
 * @param {{tsIR: any; rules: Set<string>; emitProblem: (rule: string, line: number, col: number, message: string, meta?: any) => void}} ctx
 */
export function createWebSafetyCssSelectorAstPass({tsIR, rules, emitProblem}) {
	const {sourceCode} = tsIR;
	const cssModuleOf = rules.has(RULE) ? createCssModuleResolver(tsIR) : null;
	if (!cssModuleOf) return {enter() {}};

	const constOf = (expr, depth) =>
		expr.type === 'Identifier' && depth < MAX_CONST_DEPTH ? getStrictImmutableConstInit(expr, sourceCode) : null;

	/** The reads of a CSS module's class that the expression's text can start with. */
	const classesAtStart = (node, depth = 0) => {
		const expr = unwrapTsExpr(node);
		if (!expr) return [];
		if (expr.type === 'MemberExpression') {
			const object = unwrapTsExpr(expr.object);
			const cssPath = object?.type === 'Identifier' ? cssModuleOf(object) : undefined;
			return cssPath ? [{name: sourceCode.getText(expr), cssPath}] : [];
		}
		if (expr.type === 'ConditionalExpression') {
			return [...classesAtStart(expr.consequent, depth), ...classesAtStart(expr.alternate, depth)];
		}
		if (expr.type === 'LogicalExpression') {
			return [...classesAtStart(expr.left, depth), ...classesAtStart(expr.right, depth)];
		}
		if (expr.type === 'TemplateLiteral') {
			return expr.quasis[0].value.cooked === '' && expr.expressions.length > 0
				? classesAtStart(expr.expressions[0], depth)
				: [];
		}
		if (expr.type === 'BinaryExpression' && expr.operator === '+') return classesAtStart(expr.left, depth);
		const init = constOf(expr, depth);
		return init ? classesAtStart(init, depth + 1) : [];
	};

	/** Whether the expression's text can end in a dot. */
	const endsInDot = (node, depth = 0) => {
		const expr = unwrapTsExpr(node);
		if (!expr) return false;
		if (expr.type === 'Literal') return typeof expr.value === 'string' && expr.value.endsWith('.');
		if (expr.type === 'TemplateLiteral') {
			const last = expr.quasis[expr.quasis.length - 1].value.cooked ?? '';
			if (last !== '') return last.endsWith('.');
			return expr.expressions.length > 0 && endsInDot(expr.expressions[expr.expressions.length - 1], depth);
		}
		if (expr.type === 'BinaryExpression' && expr.operator === '+') return endsInDot(expr.right, depth);
		if (expr.type === 'ConditionalExpression') {
			return endsInDot(expr.consequent, depth) || endsInDot(expr.alternate, depth);
		}
		if (expr.type === 'LogicalExpression') return endsInDot(expr.left, depth) || endsInDot(expr.right, depth);
		const init = constOf(expr, depth);
		return init ? endsInDot(init, depth + 1) : false;
	};

	const report = (node) => {
		for (const {name, cssPath} of classesAtStart(node)) {
			emitProblem(
				RULE,
				node.loc.start.line,
				node.loc.start.column + 1,
				`\`${name}\` after a dot in a selector: the build's class names have a dot in them, so this matches nothing (use \`CSS.escape(${name})\`; tyne-chat/tyne#1372)`,
				{enclosing: tsIR.enclosingSymbol(node), symbol: name, target: cssPath},
			);
		}
	};

	return {
		enter(node) {
			if (node.type === 'TemplateLiteral') {
				node.expressions.forEach((expression, i) => {
					const before = node.quasis[i].value.cooked ?? '';
					const afterDot = before === '' ? i > 0 && endsInDot(node.expressions[i - 1]) : before.endsWith('.');
					if (afterDot) report(expression);
				});
			} else if (node.type === 'BinaryExpression' && node.operator === '+' && endsInDot(node.left)) {
				report(node.right);
			}
		},
	};
}
