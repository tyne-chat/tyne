// SPDX-License-Identifier: AGPL-3.0-or-later

// Fork: Stage 4 pass `px` consuming shared `CssStylesheetIR` (`.css`) and ESLint 10 ESTree
// `TsModuleIR` (`.ts`/`.tsx`/`.js`/`.jsx`/`.mjs`).

import {identName, logicalParent, resolveScopeVariable, spanStart, traverseAst, unwrapTsExpr} from '../ir-ts.mjs';
import {ALL_PX_RULES} from '../rules.mjs';
import {findPositivePxMatches} from '../source-unit.mjs';

export {ALL_PX_RULES};

const STYLE_KEY_RE =
	/^(width|height|(?:min|max)(?:Width|Height|InlineSize|BlockSize)|inlineSize|blockSize|top|right|bottom|left|inset\w*|margin\w*|padding\w*|gap|rowGap|columnGap|fontSize|letterSpacing|textIndent|border\w*Radius|border\w*Width|outlineWidth|outlineOffset|flexBasis)$/;
const IO_MARGIN_KEYS = new Set(['rootMargin', 'scrollMargin']);
const IO_MARGIN_VALUE_RE =
	/^[ \t\r\n\f]*[+-]?\d+(?:\.\d+)?(?:px|%)(?:[ \t\r\n\f]+[+-]?\d+(?:\.\d+)?(?:px|%)){0,3}[ \t\r\n\f]*$/;

function fileDeclaresIntersectionObserverInitType(ast) {
	let shadowed = false;
	traverseAst(ast, (n) => {
		if (shadowed) return;
		if (
			(n.type === 'TSTypeAliasDeclaration' ||
				n.type === 'TSInterfaceDeclaration' ||
				n.type === 'ClassDeclaration' ||
				n.type === 'ClassExpression' ||
				n.type === 'TSEnumDeclaration' ||
				n.type === 'TSModuleDeclaration') &&
			n.id?.name === 'IntersectionObserverInit'
		) {
			shadowed = true;
			return;
		}
		if (n.type === 'TSTypeParameter') {
			const paramName = typeof n.name === 'string' ? n.name : n.name?.name;
			if (paramName === 'IntersectionObserverInit') {
				shadowed = true;
				return;
			}
		}
		if (
			(n.type === 'ImportSpecifier' || n.type === 'ImportDefaultSpecifier' || n.type === 'ImportNamespaceSpecifier') &&
			n.local?.name === 'IntersectionObserverInit'
		) {
			shadowed = true;
		}
	});
	return shadowed;
}

function isUnparameterizedIntersectionObserverInitRef(tsType) {
	return Boolean(
		tsType?.type === 'TSTypeReference' &&
			tsType.typeName?.type === 'Identifier' &&
			tsType.typeName.name === 'IntersectionObserverInit' &&
			!tsType.typeArguments &&
			!tsType.typeParameters,
	);
}

function isUnshadowedIntersectionObserverCtor(expr, sourceCode) {
	const callee = unwrapTsExpr(expr);
	if (callee?.type === 'Identifier' && callee.name === 'IntersectionObserver') {
		const v = resolveScopeVariable(sourceCode, callee);
		return !v || v.defs.length === 0;
	}
	if (
		callee?.type === 'MemberExpression' &&
		!callee.computed &&
		!callee.optional &&
		callee.object?.type === 'Identifier' &&
		(callee.object.name === 'window' || callee.object.name === 'globalThis') &&
		callee.property?.type === 'Identifier' &&
		callee.property.name === 'IntersectionObserver'
	) {
		const objVar = resolveScopeVariable(sourceCode, callee.object);
		return !objVar || objVar.defs.length === 0;
	}
	return false;
}

function isIntersectionObserverMarginLiteral(literalNode, tsIR, getHasLocalInitTypeShadow) {
	if (typeof literalNode.value !== 'string' || !IO_MARGIN_VALUE_RE.test(literalNode.value)) return false;
	const {parentMap, sourceCode} = tsIR;

	let valNode = literalNode;
	let prop = parentMap.get(valNode) ?? valNode.parent;
	while (prop?.type === 'ParenthesizedExpression') {
		valNode = prop;
		prop = parentMap.get(valNode) ?? valNode.parent;
	}
	if (
		prop?.type !== 'Property' ||
		prop.kind !== 'init' ||
		prop.computed ||
		prop.method ||
		prop.shorthand ||
		prop.value !== valNode
	) {
		return false;
	}
	if (!IO_MARGIN_KEYS.has(identName(prop.key))) return false;

	const obj = parentMap.get(prop) ?? prop.parent;
	if (obj?.type !== 'ObjectExpression') return false;

	let wrappedObj = obj;
	let holder = parentMap.get(wrappedObj) ?? wrappedObj.parent;
	while (holder?.type === 'ParenthesizedExpression') {
		wrappedObj = holder;
		holder = parentMap.get(wrappedObj) ?? wrappedObj.parent;
	}
	if (!holder) return false;

	if (
		holder.type === 'NewExpression' &&
		!holder.optional &&
		holder.arguments?.length === 2 &&
		holder.arguments[0]?.type !== 'SpreadElement' &&
		holder.arguments[1] === wrappedObj &&
		isUnshadowedIntersectionObserverCtor(holder.callee, sourceCode)
	) {
		return true;
	}

	if (getHasLocalInitTypeShadow()) return false;

	if (
		(holder.type === 'TSAsExpression' ||
			holder.type === 'TSSatisfiesExpression' ||
			holder.type === 'TSTypeAssertion') &&
		holder.expression === wrappedObj &&
		isUnparameterizedIntersectionObserverInitRef(holder.typeAnnotation)
	) {
		return true;
	}

	if (holder.type === 'VariableDeclarator' && holder.init === wrappedObj) {
		return isUnparameterizedIntersectionObserverInitRef(holder.id?.typeAnnotation?.typeAnnotation);
	}

	return false;
}

function isStyleObjectExpression(node, parent, parentMap) {
	if (node.type !== 'ObjectExpression' || !parent) return false;
	if (parent.type === 'JSXExpressionContainer') {
		const attr = logicalParent(parent, parentMap);
		return attr?.type === 'JSXAttribute' && identName(attr.name) === 'style';
	}
	if (parent.type === 'Property' && !parent.computed && !parent.method && parent.value === node) {
		return identName(parent.key) === 'style';
	}
	if (parent.type === 'CallExpression') {
		const idx = parent.arguments.indexOf(node);
		if (idx > 0) {
			const prev = unwrapTsExpr(parent.arguments[idx - 1]);
			return prev?.type === 'MemberExpression' && !prev.computed && identName(prev.property) === 'style';
		}
	}
	return false;
}

function collectStyleNumbersFromExpr(expr, keyName, out) {
	const cur = unwrapTsExpr(expr);
	if (!cur) return;
	if (cur.type === 'Literal' && typeof cur.value === 'number') {
		if (cur.value > 0) {
			out.push({offset: spanStart(cur), problem: `${keyName}: ${cur.value} (px)`});
		}
		return;
	}
	if (cur.type === 'UnaryExpression' && (cur.operator === '-' || cur.operator === '+')) {
		const inner = unwrapTsExpr(cur.argument);
		if (inner?.type === 'Literal' && typeof inner.value === 'number' && inner.value > 0) {
			out.push({offset: spanStart(inner), problem: `${keyName}: ${inner.value} (px)`});
		}
		return;
	}
	if (cur.type === 'ConditionalExpression') {
		collectStyleNumbersFromExpr(cur.consequent, keyName, out);
		collectStyleNumbersFromExpr(cur.alternate, keyName, out);
		return;
	}
	if (cur.type === 'LogicalExpression') {
		collectStyleNumbersFromExpr(cur.left, keyName, out);
		collectStyleNumbersFromExpr(cur.right, keyName, out);
	}
}

/**
 * Checks CSS files for `px` sizes using shared `CssStylesheetIR`.
 * @param {{
 *   sourceUnit: import('../source-unit.mjs').SourceUnit;
 *   rules?: Set<string>;
 *   emit: (diag: any) => void;
 * }} ctx
 */
export function runPxCssPass({sourceUnit, rules = ALL_PX_RULES, emit}) {
	if (!rules.has('px-lint')) return;
	const cssIR = sourceUnit.getCssIR();

	for (const entry of cssIR.entries) {
		if (entry.isMediaQuery) continue;
		for (const match of findPositivePxMatches(entry.code)) {
			const problem = entry.declProperty ? `${entry.declProperty}: ${match.label}` : match.label;
			emit({
				linter: 'px',
				rule: 'px-lint',
				line: entry.line,
				col: 1,
				target: problem,
				message: problem,
				formatted: `${sourceUnit.displayFile}:${entry.line}: ${problem}`,
				ignoreKinds: ['px-ok'],
			});
		}
	}
}

/**
 * Creates Stage 4 AST hooks for `px-lint` on JS/TS/JSX/TSX using shared `TsModuleIR`.
 * @param {{
 *   tsIR: ReturnType<import('../ir-ts.mjs').buildTsModuleIRFromSourceCode>;
 *   rules?: Set<string>;
 *   emit: (diag: any) => void;
 * }} ctx
 */
export function createPxAstPass({tsIR, rules = ALL_PX_RULES, emit}) {
	if (!rules.has('px-lint')) return {};
	const {ast, sourceUnit, parentMap} = tsIR;
	const {displayFile} = sourceUnit;
	const found = [];
	let cachedLocalInitTypeShadow = null;
	const getHasLocalInitTypeShadow = () => {
		if (cachedLocalInitTypeShadow === null) {
			cachedLocalInitTypeShadow = fileDeclaresIntersectionObserverInitType(ast);
		}
		return cachedLocalInitTypeShadow;
	};

	return {
		enter(node) {
			if (node.type === 'Literal' && typeof node.value === 'string') {
				if (isIntersectionObserverMarginLiteral(node, tsIR, getHasLocalInitTypeShadow)) return;
				const rawText = String(node.raw ?? '');
				const inner = rawText.length >= 2 ? rawText.slice(1, -1) : node.value;
				for (const m of findPositivePxMatches(inner)) {
					found.push({offset: spanStart(node) + 1 + m.index, problem: `literal ${m.label}`});
				}
				return;
			}
			if (node.type === 'TemplateElement') {
				const rawText = node.value?.raw ?? '';
				for (const m of findPositivePxMatches(rawText)) {
					// ESTree TemplateElement starts at `` ` `` or `}`, 1 char before rawText.
					found.push({offset: spanStart(node) + 1 + m.index, problem: `literal ${m.label}`});
				}
				return;
			}
			if (
				node.type === 'ObjectExpression' &&
				isStyleObjectExpression(node, logicalParent(node, parentMap), parentMap)
			) {
				for (const prop of node.properties) {
					if (prop.type !== 'Property' || prop.computed || prop.method) continue;
					const keyName = identName(prop.key);
					if (keyName && STYLE_KEY_RE.test(keyName)) {
						collectStyleNumbersFromExpr(prop.value, keyName, found);
					}
				}
			}
		},
		afterAst() {
			found.sort((a, b) => a.offset - b.offset);
			for (const {offset, problem} of found) {
				const {line} = sourceUnit.lineColOf(offset);
				emit({
					linter: 'px',
					rule: 'px-lint',
					line,
					col: 1,
					target: problem,
					message: problem,
					formatted: `${displayFile}:${line}: ${problem}`,
					ignoreKinds: ['px-ok'],
				});
			}
		},
	};
}
