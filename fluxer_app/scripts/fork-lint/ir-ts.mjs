// SPDX-License-Identifier: AGPL-3.0-or-later

// Fork: Stage 3 of the monorepo custom compiler-pipeline linter — programmatic ESLint 10
// (`Linter` + `@typescript-eslint/parser`, `ScopeManager` + `CodePath` CFG, no `TypeChecker`)
// constructing the shared `TsModuleIR` in a single parse per JS/TS file (tyne-chat/tyne#955).

import {createRequire} from 'node:module';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const FORK_LINT_DIR = path.dirname(fileURLToPath(import.meta.url));
const APP_DIR = path.resolve(FORK_LINT_DIR, '../..');
const REPO_ROOT = path.resolve(APP_DIR, '..');

const rootRequire = createRequire(path.join(REPO_ROOT, 'package.json'));
const {Linter} = rootRequire('eslint');
const tseslint = rootRequire('typescript-eslint');

const sharedEslintLinter = new Linter();

const ACTION_VERB_RE =
	/^(set|toggle|clear|reset|add|remove|delete|update|open|close|mark|record|track|bump|notify|register|unregister|subscribe|unsubscribe|fetch|load|ensure|dismiss|persist)[A-Z]/;
const HANDLER_PROP_RE = /^(on|handle)[A-Z]/;
const CONSTANT_PROP_RE = /^[A-Z0-9_]+$/;
const SYNC_COLLECTION_CALLBACK_RE = /^(map|filter|find|findIndex|some|every|reduce|reduceRight|flatMap|forEach|sort)$/;
const EFFECT_HOOK_RE = /^(useEffect|useLayoutEffect)$/;
const COMPONENT_WRAPPER_RE = /^(observer|memo|forwardRef)$/;
const DOM_RECT_EDGE_RE = /^(?:top|bottom|left|right|x|y|width|height)$/;
const DOM_RECT_TYPE_RE = /^(?:DOMRect|DOMRectReadOnly)$/;

export const SNAPSHOT_PROP_RE = /(?:List|Map|Set|Version|Snapshot|All|ById)$/;

/** @param {any} node */
export function spanStart(node) {
	return node?.range?.[0] ?? node?.start ?? 0;
}

/** @param {any} node */
export function spanEnd(node) {
	return node?.range?.[1] ?? node?.end ?? 0;
}

/** @param {any} node */
export function identName(node) {
	const cur = unwrapTsExpr(node);
	if (!cur) return undefined;
	if (cur.type === 'Identifier' || cur.type === 'JSXIdentifier') return cur.name;
	if (cur.type === 'Literal' && typeof cur.value === 'string') return cur.value;
	if (cur.type === 'StringLiteral') return cur.value;
	if (cur.type === 'JSXNamespacedName') return `${cur.namespace.name}:${cur.name.name}`;
	if (
		cur.type === 'MemberExpression' ||
		cur.type === 'OptionalMemberExpression' ||
		cur.type === 'JSXMemberExpression'
	) {
		return identName(cur.property);
	}
	return undefined;
}

/** @param {any} node */
export function rootIdentName(node) {
	let cur = unwrapTsExpr(node);
	while (cur && (cur.type === 'MemberExpression' || cur.type === 'OptionalMemberExpression')) {
		cur = unwrapTsExpr(cur.object);
	}
	return identName(cur);
}

/** @param {any} node */
export function isFunctionNode(node) {
	return (
		node?.type === 'FunctionDeclaration' ||
		node?.type === 'FunctionExpression' ||
		node?.type === 'ArrowFunctionExpression' ||
		node?.type === 'ClassMethod' ||
		node?.type === 'ObjectMethod'
	);
}

/** @param {any} node */
export function isCoreFunctionNode(node) {
	return (
		node?.type === 'FunctionDeclaration' ||
		node?.type === 'FunctionExpression' ||
		node?.type === 'ArrowFunctionExpression'
	);
}

/** @param {any} node */
export function unwrapTsExpr(node) {
	let cur = node;
	while (
		cur &&
		(cur.type === 'TSAsExpression' ||
			cur.type === 'TSTypeAssertion' ||
			cur.type === 'TSNonNullExpression' ||
			cur.type === 'TSSatisfiesExpression' ||
			cur.type === 'ChainExpression' ||
			cur.type === 'ParenthesizedExpression')
	) {
		cur = cur.expression;
	}
	return cur;
}

/**
 * Returns a node's AST parent skipping ESTree `ChainExpression` wrappers so optional chains
 * share identical parent checks with regular calls/member accesses.
 * @param {any} node
 * @param {Map<any, any> | WeakMap<any, any>} [parentMap]
 */
export function logicalParent(node, parentMap = undefined) {
	let cur = parentMap?.get(node) ?? node?.parent;
	while (cur?.type === 'ChainExpression') {
		cur = parentMap?.get(cur) ?? cur.parent;
	}
	return cur;
}

function isObjectOrClassMethodParent(parent, fnNode) {
	if (!parent) return false;
	if (parent.type === 'MethodDefinition' && parent.value === fnNode) return true;
	if (
		parent.type === 'Property' &&
		parent.value === fnNode &&
		(parent.method || parent.kind === 'get' || parent.kind === 'set')
	) {
		return true;
	}
	return false;
}

function isReactComponentOrHookName(name) {
	if (!name) return false;
	return /^[A-Z][A-Za-z0-9]*$/.test(name) || /^use[A-Z][A-Za-z0-9]*$/.test(name);
}

function isEffectCallbackWithoutDeps(fnNode, parent) {
	if (parent?.type !== 'CallExpression') return false;
	if (parent.arguments[0] !== fnNode) return false;
	const hookName = identName(parent.callee);
	if (!hookName || !EFFECT_HOOK_RE.test(hookName)) return false;
	return parent.arguments.length < 2;
}

function isImmediatelyInvoked(fnNode, parent) {
	return (parent?.type === 'CallExpression' || parent?.type === 'OptionalCallExpression') && parent.callee === fnNode;
}

function resolveImportToAppPath(appFile, specifier) {
	const stripped = specifier.replace(/\.(ts|tsx|js|jsx|mjs)$/, '').replace(/\/index$/, '');
	if (stripped.startsWith('@app/')) return stripped;
	if (stripped.startsWith('./') || stripped.startsWith('../')) {
		const normalizedFile = appFile.replace(/\\/g, '/');
		const resolved = normalizedFile.includes('/')
			? `${normalizedFile.slice(0, normalizedFile.lastIndexOf('/'))}/${stripped}`
			: stripped;
		const parts = [];
		for (const seg of resolved.split('/')) {
			if (!seg || seg === '.') continue;
			if (seg === '..') parts.pop();
			else parts.push(seg);
		}
		const joined = parts.join('/');
		if (joined.startsWith('src/')) {
			return `@app/${joined.slice('src/'.length)}`;
		}
	}
	return stripped;
}

function nodeInside(container, node) {
	return Boolean(container && node && spanStart(node) >= spanStart(container) && spanEnd(node) <= spanEnd(container));
}

/** @param {any} pat @param {any} targetNode */
export function nodeInBindingTarget(pat, targetNode) {
	if (!pat) return false;
	if (pat === targetNode) return pat.type === 'Identifier';
	if (pat.type === 'AssignmentPattern') return nodeInBindingTarget(pat.left, targetNode);
	if (pat.type === 'RestElement') return nodeInBindingTarget(pat.argument, targetNode);
	if (pat.type === 'ArrayPattern') {
		return pat.elements.some((el) => el && nodeInBindingTarget(el, targetNode));
	}
	if (pat.type === 'ObjectPattern') {
		return pat.properties.some((prop) =>
			prop.type === 'RestElement'
				? nodeInBindingTarget(prop.argument, targetNode)
				: nodeInBindingTarget(prop.value, targetNode),
		);
	}
	return false;
}

function isDomRectTypeAnnotation(typeAnnotation) {
	const tsType = typeAnnotation?.typeAnnotation;
	return (
		tsType?.type === 'TSTypeReference' &&
		tsType.typeName?.type === 'Identifier' &&
		DOM_RECT_TYPE_RE.test(tsType.typeName.name)
	);
}

function isGetBoundingClientRectCall(expr) {
	const unwrapped = unwrapTsExpr(expr);
	return unwrapped?.type === 'CallExpression' && identName(unwrapped.callee) === 'getBoundingClientRect';
}

/** @param {string} prop */
export function isObservableStorePropCandidate(prop) {
	return Boolean(prop) && !ACTION_VERB_RE.test(prop) && !HANDLER_PROP_RE.test(prop) && !CONSTANT_PROP_RE.test(prop);
}

/**
 * Resolves an `Identifier` to its lexical `ScopeManager` `Variable` (or `null` if undeclared).
 * @param {any} sourceCode
 * @param {any} identNode
 * @param {string} [overrideName]
 */
export function resolveScopeVariable(sourceCode, identNode, overrideName = undefined) {
	const name = overrideName ?? identNode?.name;
	if (!sourceCode || !identNode || !name) return null;
	let scope = sourceCode.getScope(identNode);
	while (scope) {
		const v = scope.set.get(name);
		if (v) return v;
		scope = scope.upper;
	}
	return null;
}

/**
 * Computes the enclosing `Type.member`, `Type`, top-level function, or variable declarator symbol
 * for an ESTree ancestor chain or AST node so reviewed entries survive upstream line shifts.
 * @param {ReadonlyArray<any> | any} nodeOrAncestors
 * @param {boolean} [includeSelf]
 * @returns {string}
 */
export function enclosingAstSymbol(nodeOrAncestors, includeSelf = false) {
	let chain;
	if (Array.isArray(nodeOrAncestors)) {
		chain = nodeOrAncestors;
	} else {
		if (!nodeOrAncestors) return '';
		chain = [];
		let cur = includeSelf ? nodeOrAncestors : nodeOrAncestors.parent;
		while (cur) {
			chain.push(cur);
			cur = cur.parent;
		}
		chain.reverse();
	}

	let memberName;
	let hasMember = false;
	let typeName;

	for (let i = chain.length - 1; i >= 0; i--) {
		const cur = chain[i];
		if (!cur || typeof cur.type !== 'string') continue;
		const parent = i > 0 ? chain[i - 1] : cur.parent;

		if (!hasMember) {
			if (
				(cur.type === 'ClassMethod' || cur.type === 'ObjectMethod' || cur.type === 'MethodDefinition') &&
				cur.key?.type === 'Identifier'
			) {
				memberName = cur.key.name;
				hasMember = true;
			} else if (
				cur.type === 'Property' &&
				(cur.method || cur.kind === 'get' || cur.kind === 'set') &&
				!cur.computed &&
				cur.key?.type === 'Identifier'
			) {
				memberName = cur.key.name;
				hasMember = true;
			} else if (cur.type === 'FunctionDeclaration' && cur.id?.type === 'Identifier') {
				memberName = cur.id.name;
				hasMember = true;
			} else if (cur.type === 'FunctionExpression' || cur.type === 'ArrowFunctionExpression') {
				if (parent?.type === 'VariableDeclarator' && parent.id?.type === 'Identifier') {
					memberName = parent.id.name;
					hasMember = true;
				} else if (
					(parent?.type === 'MethodDefinition' || parent?.type === 'PropertyDefinition') &&
					!parent.computed &&
					parent.key?.type === 'Identifier'
				) {
					memberName = parent.key.name;
					hasMember = true;
				} else if (
					parent?.type === 'Property' &&
					(parent.method || parent.kind === 'get' || parent.kind === 'set') &&
					!parent.computed &&
					parent.key?.type === 'Identifier'
				) {
					memberName = parent.key.name;
					hasMember = true;
				} else if (cur.id?.type === 'Identifier') {
					memberName = cur.id.name;
					hasMember = true;
				}
			} else if (
				cur.type === 'VariableDeclarator' &&
				cur.id?.type === 'Identifier' &&
				(cur.init?.type === 'ArrowFunctionExpression' ||
					cur.init?.type === 'FunctionExpression' ||
					(cur.init?.type === 'CallExpression' &&
						cur.init.callee?.type === 'Identifier' &&
						COMPONENT_WRAPPER_RE.test(cur.init.callee.name)))
			) {
				memberName = cur.id.name;
				hasMember = true;
			}
		}

		if (
			!typeName &&
			(cur.type === 'ClassDeclaration' || cur.type === 'ClassExpression') &&
			cur.id?.type === 'Identifier'
		) {
			typeName = cur.id.name;
		}
	}

	if (typeName && hasMember && memberName) {
		return `${typeName}.${memberName}`;
	}
	if (typeName) {
		return typeName;
	}
	return memberName ?? '';
}

/**
 * Walks an ESTree AST depth-first using `visitorKeys`, invoking `enter` / `leave`.
 * @param {any} node
 * @param {(node: any) => void} enter
 * @param {(node: any) => void} [leave]
 * @param {Record<string, ReadonlyArray<string>>} [visitorKeys]
 */
export function traverseAst(node, enter, leave = undefined, visitorKeys = tseslint.parser?.visitorKeys) {
	if (!node || typeof node.type !== 'string') return;
	if (enter(node) === false) return;
	const keys = visitorKeys?.[node.type] ?? Object.keys(node);
	for (const key of keys) {
		if (key === 'parent' || key === 'loc' || key === 'range') continue;
		const val = node[key];
		if (Array.isArray(val)) {
			for (const child of val) traverseAst(child, enter, leave, visitorKeys);
		} else if (val && typeof val === 'object' && typeof val.type === 'string') {
			traverseAst(val, enter, leave, visitorKeys);
		}
	}
	leave?.(node);
}

/**
 * Builds `TsModuleIR` from an already-parsed ESLint `SourceCode` (ESTree AST + `ScopeManager`).
 * @param {import('./source-unit.mjs').SourceUnit} sourceUnit
 * @param {any} sourceCode
 * @param {{mobxStateModules?: Set<string>}} [options]
 */
export function buildTsModuleIRFromSourceCode(sourceUnit, sourceCode, options = {}) {
	const {source, displayFile} = sourceUnit;
	const ast = sourceCode.ast;
	const scopeManager = sourceCode.scopeManager;
	const comments = sourceCode.getAllComments?.() ?? ast.comments ?? [];
	const directives = sourceUnit.getDirectives(comments);

	const mobxStateModules = options.mobxStateModules ?? new Set();
	const mobxImports = new Map();
	const mobxVarToStoreName = new Map();
	const mobxReactiveHelpers = new Set();
	let messagesIdent = null;
	const importsZoomScale = /\bgetAppRemScale\b/.test(source);

	for (const stmt of ast.body ?? []) {
		if (stmt.type !== 'ImportDeclaration' || stmt.importKind === 'type') continue;
		const rawMod = stmt.source?.value;
		if (typeof rawMod !== 'string') continue;
		const resolved = resolveImportToAppPath(displayFile, rawMod);
		if (mobxStateModules.has(resolved)) {
			for (const sp of stmt.specifiers) {
				if (sp.importKind === 'type' || !sp.local) continue;
				const storeName = sp.local.name;
				mobxImports.set(storeName, resolved);
				for (const v of sourceCode.getDeclaredVariables(sp)) {
					mobxVarToStoreName.set(v, storeName);
				}
			}
		}
		if (resolved === '@app/features/messaging/state/MessagingMessages') {
			for (const sp of stmt.specifiers) {
				if (sp.type === 'ImportDefaultSpecifier' && sp.local) messagesIdent = sp.local.name;
			}
		}
		if (rawMod === 'mobx') {
			for (const sp of stmt.specifiers) {
				if (
					sp.type === 'ImportSpecifier' &&
					sp.importKind !== 'type' &&
					(sp.imported?.name === 'reaction' || sp.imported?.name === 'autorun')
				) {
					mobxReactiveHelpers.add(sp.local.name);
				}
			}
		}
	}

	const parentMap = new WeakMap();
	const observerWrappedNames = new Set();
	const stateSetterNames = new Set();
	const topLevelCallables = new Map();
	const topLevelCallableNodes = new Map();
	const allCallableInitializers = new Map();
	const allCallableInitNodes = new Map();
	const functionIRMap = new WeakMap();
	const functionList = [];
	const blockDomRectVars = new WeakMap();
	const enclosingCache = new WeakMap();

	const coreFnStack = [];
	const isTsx = displayFile.endsWith('.tsx');

	for (const stmt of ast.body ?? []) {
		const decl = stmt.type === 'ExportNamedDeclaration' ? stmt.declaration : stmt;
		if (decl?.type === 'FunctionDeclaration' && decl.id) {
			topLevelCallables.set(decl.id.name, source.slice(spanStart(decl), spanEnd(decl)));
			topLevelCallableNodes.set(decl.id.name, decl);
		} else if (decl?.type === 'VariableDeclaration') {
			for (const d of decl.declarations) {
				if (
					d.id?.type === 'Identifier' &&
					d.init &&
					(d.init.type === 'ArrowFunctionExpression' || d.init.type === 'FunctionExpression')
				) {
					topLevelCallables.set(d.id.name, source.slice(spanStart(d.init), spanEnd(d.init)));
					topLevelCallableNodes.set(d.id.name, d.init);
				}
			}
		}
	}

	const resolveStoreVar = (expr) => {
		const unwrapped = unwrapTsExpr(expr);
		if (unwrapped?.type !== 'Identifier') return null;
		const v = resolveScopeVariable(sourceCode, unwrapped);
		if (!v || !mobxVarToStoreName.has(v)) return null;
		return {variable: v, storeName: mobxVarToStoreName.get(v)};
	};

	const preVisit = (node, parent) => {
		if (!node || typeof node.type !== 'string') return;
		if (parent) parentMap.set(node, parent);

		if (node.type === 'BlockStatement' || node.type === 'Program') {
			const rectVars = new Set();
			for (const stmt of node.body ?? []) {
				const declStmt =
					stmt.type === 'ExportNamedDeclaration' && stmt.declaration?.type === 'VariableDeclaration'
						? stmt.declaration
						: stmt;
				if (declStmt.type === 'VariableDeclaration') {
					for (const decl of declStmt.declarations) {
						if (
							decl.id?.type === 'Identifier' &&
							(isDomRectTypeAnnotation(decl.id.typeAnnotation) || isGetBoundingClientRectCall(decl.init))
						) {
							rectVars.add(decl.id.name);
						}
					}
				}
			}
			if (rectVars.size > 0) {
				blockDomRectVars.set(node, rectVars);
			}
		}

		if (node.type === 'CallExpression') {
			const cn = identName(node.callee);
			if ((cn === 'observer' || cn === 'Observer') && node.arguments[0]?.type === 'Identifier') {
				observerWrappedNames.add(node.arguments[0].name);
			}
		}

		if (node.type === 'VariableDeclarator') {
			if (
				node.id?.type === 'ArrayPattern' &&
				node.init?.type === 'CallExpression' &&
				identName(node.init.callee) === 'useState' &&
				node.id.elements[1]?.type === 'Identifier'
			) {
				stateSetterNames.add(node.id.elements[1].name);
			}
			if (node.id?.type === 'Identifier' && node.init) {
				allCallableInitializers.set(node.id.name, source.slice(spanStart(node.init), spanEnd(node.init)));
				allCallableInitNodes.set(node.id.name, node.init);
				// Propagate local store aliases (e.g. `const alias = StickerPicker`).
				const rhsStore = resolveStoreVar(node.init);
				if (rhsStore) {
					for (const v of sourceCode.getDeclaredVariables(node)) {
						mobxVarToStoreName.set(v, rhsStore.storeName);
					}
				}
			}
		}

		const isCoreFn = isCoreFunctionNode(node);
		let pushedFnIR = null;

		if (isCoreFn) {
			let name = node.id?.name ?? '';
			if (!name && parent?.type === 'VariableDeclarator' && parent.id?.type === 'Identifier') {
				name = parent.id.name;
			}
			if (!name && isObjectOrClassMethodParent(parent, node) && !parent.computed) {
				name = identName(parent.key) ?? '';
			}
			if (
				!name &&
				(parent?.type === 'PropertyDefinition' || parent?.type === 'Property') &&
				!parent.computed &&
				parent.value === node
			) {
				name = identName(parent.key) ?? '';
			}

			let isObs = false;
			let wrappedByComponentWrapper = false;
			let anc = parent;
			let steps = 0;
			while (anc && steps < 4) {
				if (anc.type === 'CallExpression') {
					const cn = identName(anc.callee);
					if (cn && COMPONENT_WRAPPER_RE.test(cn)) wrappedByComponentWrapper = true;
					if (cn === 'observer' || cn === 'Observer') isObs = true;
					const ancParent = parentMap.get(anc) ?? anc.parent;
					if (!name && ancParent?.type === 'VariableDeclarator' && ancParent.id?.type === 'Identifier') {
						name = ancParent.id.name;
					}
				}
				anc = parentMap.get(anc) ?? anc.parent;
				steps++;
			}

			let hookCall = null;
			if (parent?.type === 'CallExpression' && parent.arguments[0] === node) {
				const hname = identName(parent.callee);
				if (
					hname === 'useMemo' ||
					hname === 'useMobxMemo' ||
					hname === 'useEffect' ||
					hname === 'useLayoutEffect' ||
					hname === 'useCallback' ||
					hname === 'useState'
				) {
					hookCall = {hook: hname, call: parent};
				}
			}

			const parentCoreFn = coreFnStack.at(-1);
			const isIife = isImmediatelyInvoked(node, parent);
			const calleeUnwrapped = parent?.type === 'CallExpression' ? unwrapTsExpr(parent.callee) : null;
			const isSyncCollectionCallback =
				parent?.type === 'CallExpression' &&
				parent.arguments[0] === node &&
				calleeUnwrapped?.type === 'MemberExpression' &&
				!calleeUnwrapped.computed &&
				calleeUnwrapped.property?.type === 'Identifier' &&
				SYNC_COLLECTION_CALLBACK_RE.test(calleeUnwrapped.property.name);

			const hasEnclosingCoreFn = coreFnStack.length > 0;
			const isNamedComponent = Boolean(name) && /^[A-Z][A-Za-z0-9]*$/.test(name);
			const isNamedHook = Boolean(name) && /^use[A-Z][A-Za-z0-9]*$/.test(name);
			const isTopComp =
				!hasEnclosingCoreFn && (isNamedComponent ? isTsx || wrappedByComponentWrapper : wrappedByComponentWrapper);
			const isRenderPhaseHook = !hasEnclosingCoreFn && isNamedHook;
			const isRenderFnComponent =
				!hasEnclosingCoreFn && (wrappedByComponentWrapper || isReactComponentOrHookName(name));

			const runsInRender =
				isTopComp ||
				isRenderPhaseHook ||
				(isTsx && isRenderFnComponent && isTsx) ||
				(Boolean(parentCoreFn?.runsInRender) &&
					(hookCall?.hook === 'useMemo' || hookCall?.hook === 'useMobxMemo' || isIife || isSyncCollectionCallback));

			const runsInMemo =
				hookCall?.hook === 'useMemo' || (Boolean(parentCoreFn?.runsInMemo) && (isIife || isSyncCollectionCallback));

			let renderFetchMode = 'other';
			if (isEffectCallbackWithoutDeps(node, parent)) {
				renderFetchMode = 'effect-no-deps';
			} else if (parentCoreFn?.renderFetchMode === 'effect-no-deps' && (isIife || isSyncCollectionCallback)) {
				renderFetchMode = 'effect-no-deps';
			} else if (
				runsInRender ||
				(!hasEnclosingCoreFn && isRenderFnComponent) ||
				(parentCoreFn?.renderFetchMode === 'render' &&
					(hookCall?.hook === 'useState' || isIife || isSyncCollectionCallback))
			) {
				renderFetchMode = 'render';
			}

			pushedFnIR = {
				node,
				parent,
				isCoreFn: true,
				name,
				isObs,
				isTopComp,
				isRenderPhaseHook,
				hookCall,
				runsInRender,
				runsInMemo,
				renderFetchMode,
				inReactBody: Boolean(parentCoreFn?.inReactBody) || /^[A-Z]/.test(name) || /^use[A-Z]/.test(name),
				isAsync: Boolean(node.async),
				directDbWrites: [],
				directAwaitStmtIndices: new Set(),
				currentBodyStmtIndex: -1,
			};
			functionIRMap.set(node, pushedFnIR);
			functionList.push(pushedFnIR);
			coreFnStack.push(pushedFnIR);
		}

		const curFn = coreFnStack.at(-1);
		if (!isCoreFn && curFn?.isAsync) {
			if (parent === curFn.node.body && curFn.node.body?.type === 'BlockStatement') {
				curFn.currentBodyStmtIndex = curFn.node.body.body.indexOf(node);
			}
			if (node.type === 'AwaitExpression') {
				if (curFn.currentBodyStmtIndex >= 0) {
					curFn.directAwaitStmtIndices.add(curFn.currentBodyStmtIndex);
				}
				const awaitedCall = unwrapTsExpr(node.argument);
				if (awaitedCall?.type === 'CallExpression') {
					const fnName = awaitedCall.callee?.type === 'Identifier' ? awaitedCall.callee.name : undefined;
					if (fnName === 'upsertOne' || fnName === 'deleteOneOrMany' || fnName === 'executePrepared') {
						const arg = unwrapTsExpr(awaitedCall.arguments[0]);
						const argCallee = arg?.type === 'CallExpression' ? unwrapTsExpr(arg.callee) : null;
						if (
							argCallee?.type === 'MemberExpression' &&
							argCallee.object?.type === 'Identifier' &&
							argCallee.property?.type === 'Identifier' &&
							/^(upsert|patch|delete)/.test(argCallee.property.name)
						) {
							curFn.directDbWrites.push({
								table: argCallee.object.name,
								line: node.loc?.start.line,
								col: (node.loc?.start.column ?? 0) + 1,
							});
						}
					}
				}
			}
		}

		const keys = sourceCode.visitorKeys?.[node.type] ?? Object.keys(node);
		for (const key of keys) {
			if (key === 'parent' || key === 'loc' || key === 'range') continue;
			const val = node[key];
			if (Array.isArray(val)) {
				for (const child of val) preVisit(child, node);
			} else if (val && typeof val === 'object' && typeof val.type === 'string') {
				preVisit(val, node);
			}
		}

		if (pushedFnIR) {
			coreFnStack.pop();
		}
	};

	preVisit(ast, undefined);

	for (const fn of functionList) {
		if (!fn.isObs && fn.name && observerWrappedNames.has(fn.name)) {
			fn.isObs = true;
		}
	}

	const enclosingSymbol = (node, includeSelf = false) => {
		if (!node) return '';
		if (!includeSelf && enclosingCache.has(node)) {
			return enclosingCache.get(node);
		}
		const result = enclosingAstSymbol(node, includeSelf);
		if (!includeSelf) enclosingCache.set(node, result);
		return result;
	};

	const isLexicallyShadowed = (node, name) => {
		let scope = sourceCode.getScope(node);
		while (scope) {
			const v = scope.set.get(name);
			if (v) {
				if (v.scope.type === 'global') return false;
				const onlySelfInit =
					v.defs.length === 1 && v.defs[0].type === 'Variable' && nodeInside(v.defs[0].node.init, node);
				if (!onlySelfInit) return true;
			}
			scope = scope.upper;
		}
		return false;
	};

	const isDomRectVarInScope = (node, rectName) => {
		let cur = parentMap.get(node) ?? node.parent;
		while (cur) {
			if (isCoreFunctionNode(cur)) {
				for (const rawParam of cur.params) {
					const param = rawParam?.type === 'AssignmentPattern' ? rawParam.left : rawParam;
					if (
						param?.type === 'Identifier' &&
						param.name === rectName &&
						isDomRectTypeAnnotation(param.typeAnnotation)
					) {
						return true;
					}
				}
			}
			if (cur.type === 'BlockStatement' || cur.type === 'Program') {
				if (blockDomRectVars.get(cur)?.has(rectName)) return true;
			}
			cur = parentMap.get(cur) ?? cur.parent;
		}
		return false;
	};

	const isDomRectEdgeExpr = (expr, refNode) => {
		const unwrapped = unwrapTsExpr(expr);
		if (
			unwrapped?.type !== 'MemberExpression' ||
			unwrapped.computed ||
			unwrapped.property?.type !== 'Identifier' ||
			!DOM_RECT_EDGE_RE.test(unwrapped.property.name)
		) {
			return false;
		}
		if (isGetBoundingClientRectCall(unwrapped.object)) return true;
		return unwrapped.object?.type === 'Identifier' && isDomRectVarInScope(refNode, unwrapped.object.name);
	};

	const hasAncestor = (node, predicate) => {
		let cur = parentMap.get(node) ?? node.parent;
		while (cur) {
			if (predicate(cur)) return true;
			cur = parentMap.get(cur) ?? cur.parent;
		}
		return false;
	};

	const localVarFlowsOnlyTo = (declarator, isSafeRead) => {
		if (declarator?.id?.type !== 'Identifier') return false;
		const vars = sourceCode.getDeclaredVariables(declarator);
		const v = vars.find((item) => item.name === declarator.id.name);
		if (!v) return false;
		let readCount = 0;
		for (const ref of v.references) {
			if (ref.init) continue;
			if (ref.isWrite()) return false;
			const id = ref.identifier;
			const parent = parentMap.get(id) ?? id.parent;
			if (
				parent?.type?.startsWith('TS') &&
				!['TSAsExpression', 'TSSatisfiesExpression', 'TSTypeAssertion', 'TSNonNullExpression'].includes(parent.type)
			) {
				continue;
			}
			readCount++;
			if (!isSafeRead(id)) return false;
		}
		return readCount >= 1;
	};

	return {
		sourceUnit,
		ast,
		sourceCode,
		scopeManager,
		parseError: null,
		directives,
		mobxImports,
		mobxVarToStoreName,
		resolveStoreVar,
		messagesIdent,
		mobxReactiveHelpers,
		importsZoomScale,
		parentMap,
		observerWrappedNames,
		stateSetterNames,
		topLevelCallables,
		topLevelCallableNodes,
		allCallableInitializers,
		allCallableInitNodes,
		functionIRMap,
		functionList,
		enclosingSymbol,
		isLexicallyShadowed,
		isDomRectVarInScope,
		isDomRectEdgeExpr,
		hasAncestor,
		localVarFlowsOnlyTo,
	};
}

/**
 * Runs ESLint 10 single-parse analysis over a `SourceUnit`, building `TsModuleIR` once and
 * executing all passes (AST hooks + `CodePath` CFG handlers) within one `Linter.verify` call.
 * @param {import('./source-unit.mjs').SourceUnit} sourceUnit
 * @param {{
 *   mobxStateModules?: Set<string>;
 *   onParse?: (displayFile: string) => void;
 *   createPasses?: (tsIR: ReturnType<typeof buildTsModuleIRFromSourceCode>) => Array<any>;
 * }} [options]
 * @returns {ReturnType<typeof buildTsModuleIRFromSourceCode> | {parseError: string; sourceUnit: import('./source-unit.mjs').SourceUnit}}
 */
export function runWithESLintTsHost(sourceUnit, options = {}) {
	const {source, displayFile} = sourceUnit;
	options.onParse?.(displayFile);

	/** @type {ReturnType<typeof buildTsModuleIRFromSourceCode> | null} */
	let builtIR = null;
	let activePasses = [];
	let enterHooks = [];
	let leaveHooks = [];
	let afterHooks = [];
	let codePathPasses = [];

	const forwardCodePath = (hookName, ...args) => {
		for (const pass of codePathPasses) {
			pass.codePath?.[hookName]?.(...args);
		}
	};

	const pipelinePlugin = {
		rules: {
			pipeline: {
				meta: {type: 'problem', schema: []},
				create(context) {
					builtIR = buildTsModuleIRFromSourceCode(sourceUnit, context.sourceCode, {
						mobxStateModules: options.mobxStateModules,
					});
					activePasses = options.createPasses ? options.createPasses(builtIR) : [];
					enterHooks = activePasses.map((p) => p?.enter).filter(Boolean);
					leaveHooks = activePasses.map((p) => p?.leave).filter(Boolean);
					afterHooks = activePasses.map((p) => p?.afterAst).filter(Boolean);
					codePathPasses = activePasses.filter((p) => p?.codePath);

					const listeners = {
						'*'(node) {
							for (let i = 0; i < enterHooks.length; i++) enterHooks[i](node);
						},
						'*:exit'(node) {
							for (let i = leaveHooks.length - 1; i >= 0; i--) leaveHooks[i](node);
						},
						'Program:exit'() {
							for (const fn of afterHooks) fn();
						},
					};

					if (codePathPasses.length > 0) {
						listeners.onCodePathStart = (cp, node) => forwardCodePath('onCodePathStart', cp, node);
						listeners.onCodePathSegmentStart = (seg, node) => forwardCodePath('onCodePathSegmentStart', seg, node);
						listeners.onCodePathSegmentEnd = (seg, node) => forwardCodePath('onCodePathSegmentEnd', seg, node);
						listeners.onUnreachableCodePathSegmentStart = (seg, node) =>
							forwardCodePath('onUnreachableCodePathSegmentStart', seg, node);
						listeners.onUnreachableCodePathSegmentEnd = (seg, node) =>
							forwardCodePath('onUnreachableCodePathSegmentEnd', seg, node);
						listeners.onCodePathEnd = (cp, node) => forwardCodePath('onCodePathEnd', cp, node);
						listeners.IfStatement = (node) => forwardCodePath('IfStatement', node);
						listeners.ConditionalExpression = (node) => forwardCodePath('ConditionalExpression', node);
						listeners.LogicalExpression = (node) => forwardCodePath('LogicalExpression', node);
						listeners['AwaitExpression:exit'] = (node) => forwardCodePath('onAwaitExit', node);
						listeners['ForOfStatement > *.left'] = (leftNode) => {
							if (leftNode.parent?.type === 'ForOfStatement' && leftNode.parent.await) {
								forwardCodePath('onAwaitExit', leftNode);
							}
						};
						listeners['ForOfStatement:exit'] = (node) => {
							if (node.await) forwardCodePath('onAwaitExit', node);
						};
						listeners['CallExpression:exit'] = (node) => forwardCodePath('onCallExit', node);
						listeners['NewExpression:exit'] = (node) => forwardCodePath('onNewExit', node);
						listeners['ImportExpression:exit'] = (node) => forwardCodePath('onImportExit', node);
						listeners['ReturnStatement:exit'] = (node) => forwardCodePath('onReturnExit', node);
						listeners['AssignmentExpression:exit'] = (node) => forwardCodePath('onAssignmentExit', node);
						listeners['UpdateExpression:exit'] = (node) => forwardCodePath('onUpdateExit', node);
						listeners['UnaryExpression:exit'] = (node) => {
							if (node.operator === 'delete') forwardCodePath('onDeleteExit', node);
						};
						listeners['VariableDeclarator:exit'] = (node) => forwardCodePath('onVariableDeclaratorExit', node);
					}
					return listeners;
				},
			},
		},
	};

	const lintFilename =
		displayFile.endsWith('.ts') ||
		displayFile.endsWith('.tsx') ||
		displayFile.endsWith('.js') ||
		displayFile.endsWith('.jsx') ||
		displayFile.endsWith('.mjs')
			? displayFile
			: `${displayFile}.tsx`;

	const messages = sharedEslintLinter.verify(
		source,
		[
			{
				files: ['**/*.{ts,tsx,js,jsx,mjs}'],
				linterOptions: {reportUnusedDisableDirectives: 'off'},
				languageOptions: {
					parser: tseslint.parser,
					parserOptions: {ecmaFeatures: {jsx: true}},
				},
				plugins: {fork: pipelinePlugin},
				rules: {'fork/pipeline': 'error'},
			},
		],
		lintFilename,
	);

	const fatal = messages.find((m) => m.fatal);
	if (fatal || !builtIR) {
		return {parseError: fatal?.message ?? 'Unknown ESLint parse failure', sourceUnit};
	}
	return builtIR;
}

/**
 * Parses a JS/TS/JSX/TSX `SourceUnit` once and builds `TsModuleIR` via ESLint 10 (`ScopeManager`).
 * @param {import('./source-unit.mjs').SourceUnit} sourceUnit
 * @param {{mobxStateModules?: Set<string>; onParse?: (displayFile: string) => void}} [options]
 * @returns {ReturnType<typeof buildTsModuleIRFromSourceCode> | {parseError: string; sourceUnit: import('./source-unit.mjs').SourceUnit}}
 */
export function parseAndBuildTsModuleIR(sourceUnit, options = {}) {
	return runWithESLintTsHost(sourceUnit, options);
}

const SAFE_PURE_NUMBER_METHODS = new Set(['isSafeInteger', 'isFinite', 'isInteger', 'isNaN']);
const PURE_BINARY_OPS = new Set(['===', '!==', '<', '<=', '>', '>=']);
const PURE_LOGICAL_OPS = new Set(['&&', '||', '??']);

function astContains(container, target) {
	return Boolean(
		container && target && spanStart(target) >= spanStart(container) && spanEnd(target) <= spanEnd(container),
	);
}

function isConstVarDefinition(def) {
	if (def?.type !== 'Variable') return false;
	if (def.parent?.kind) return def.parent.kind === 'const';
	const p = def.node?.parent;
	return p?.type === 'VariableDeclaration' && p.kind === 'const';
}

function isNumericLiteralExpr(expr) {
	const cur = unwrapTsExpr(expr);
	return Boolean(cur?.type === 'Literal' && typeof cur.value === 'number');
}

function isPrimitiveLiteralExpr(expr) {
	const cur = unwrapTsExpr(expr);
	return Boolean(
		cur?.type === 'Literal' &&
			!cur.regex &&
			(cur.value === null ||
				typeof cur.value === 'string' ||
				typeof cur.value === 'number' ||
				typeof cur.value === 'boolean'),
	);
}

/**
 * Resolves a single-def, never-reassigned `const` binding's unwrapped initializer expression.
 * @param {any} identNode
 * @param {any} sourceCode
 * @returns {any | null}
 */
export function getStrictImmutableConstInit(identNode, sourceCode) {
	const unwrapped = unwrapTsExpr(identNode);
	if (unwrapped?.type !== 'Identifier') return null;
	const v = resolveScopeVariable(sourceCode, unwrapped);
	if (v?.defs.length !== 1) return null;
	if (v.references.some((r) => !r.init && r.isWrite())) return null;
	const def = v.defs[0];
	if (!isConstVarDefinition(def) || def.node?.type !== 'VariableDeclarator') return null;
	if (def.node.id !== def.name || !def.node.init) return null;
	return unwrapTsExpr(def.node.init);
}

/**
 * Resolves a non-reassigned same-file callable (`function f` or `const f = (...) => ...`).
 * @param {any} identNode
 * @param {any} sourceCode
 * @param {{requireConstVar?: boolean}} [options]
 * @returns {any | null}
 */
export function resolveSameFileCallableFromIdentifier(identNode, sourceCode, {requireConstVar = false} = {}) {
	const unwrapped = unwrapTsExpr(identNode);
	if (unwrapped?.type !== 'Identifier') return null;
	const variable = resolveScopeVariable(sourceCode, unwrapped);
	if (!variable) return null;
	if (variable.references.some((ref) => !ref.init && ref.isWrite())) return null;
	if (variable.defs.length !== 1) return null;
	const def = variable.defs[0];
	if (def.type === 'FunctionName' && isFunctionNode(def.node)) {
		return def.node;
	}
	if (def.type === 'Variable' && def.node?.type === 'VariableDeclarator' && def.node.id === def.name && def.node.init) {
		if (requireConstVar && !isConstVarDefinition(def)) return null;
		const initFn = unwrapTsExpr(def.node.init);
		if (isFunctionNode(initFn)) return initFn;
	}
	return null;
}

/**
 * Verifies an identifier references an unshadowed, non-reassigned, empty outer/global `Map` or `Set` `const`.
 * @param {any} identNode
 * @param {any} sourceCode
 * @param {'get' | 'has'} methodName
 * @param {any | null} [disallowInsideNode]
 * @returns {boolean}
 */
export function isImmutableGlobalMapOrSetIdent(identNode, sourceCode, methodName, disallowInsideNode = null) {
	if (methodName !== 'get' && methodName !== 'has') return false;
	const unwrapped = unwrapTsExpr(identNode);
	if (unwrapped?.type !== 'Identifier') return false;
	const v = resolveScopeVariable(sourceCode, unwrapped);
	if (v?.defs.length !== 1) return false;
	if (v.references.some((r) => !r.init && r.isWrite())) return false;
	const def = v.defs[0];
	if (!isConstVarDefinition(def) || def.node?.type !== 'VariableDeclarator') return false;
	if (def.node.id !== def.name || !def.node.init) return false;
	if (disallowInsideNode && astContains(disallowInsideNode, def.node)) return false;

	const init = unwrapTsExpr(def.node.init);
	if (init?.type !== 'NewExpression' || init.optional || (init.arguments?.length ?? 0) !== 0) return false;
	const ctor = unwrapTsExpr(init.callee);
	if (ctor?.type !== 'Identifier') return false;
	const ctorVar = resolveScopeVariable(sourceCode, ctor);
	if (ctorVar && ctorVar.defs.length > 0) return false;
	if (ctor.name === 'Map') return methodName === 'get' || methodName === 'has';
	if (ctor.name === 'Set') return methodName === 'has';
	return false;
}

/**
 * Fail-closed check proving a function is a synchronous, allocation-free, side-effect-free validator
 * suitable to run prior to IPC sender authorization checks (tyne-chat/tyne#973).
 * @param {any} fnNode
 * @param {any} sourceCode
 * @param {number} [depth]
 * @param {Set<any>} [seenFns]
 * @returns {boolean}
 */
export function isPureSyncValidatorFunction(fnNode, sourceCode, depth = 0, seenFns = new Set()) {
	if (!isCoreFunctionNode(fnNode) || fnNode.async || fnNode.generator || !fnNode.body) return false;
	if (depth > 2 || seenFns.has(fnNode)) return false;
	if (!(fnNode.params ?? []).every((p) => p?.type === 'Identifier')) return false;

	const nextSeen = new Set(seenFns);
	nextSeen.add(fnNode);

	const resolveTrackableLocalVar = (identNode) => {
		const cur = unwrapTsExpr(identNode);
		if (cur?.type !== 'Identifier') return null;
		const v = resolveScopeVariable(sourceCode, cur);
		if (v?.defs.length !== 1) return null;
		if (!v.defs.every((d) => astContains(fnNode, d.node))) return null;
		if (v.references.some((r) => !r.init && r.isWrite())) return null;
		return v;
	};

	const isUnshadowedGlobalIdent = (identNode, expectedName) => {
		if (identNode?.type !== 'Identifier' || identNode.name !== expectedName) return false;
		const v = resolveScopeVariable(sourceCode, identNode);
		return !v || v.defs.length === 0;
	};

	const refineEnvForCondition = (condNode, whenTrue, env) => {
		const cur = unwrapTsExpr(condNode);
		if (!cur) return env;
		if (cur.type === 'UnaryExpression' && cur.operator === '!') {
			return refineEnvForCondition(cur.argument, !whenTrue, env);
		}
		if (cur.type === 'LogicalExpression' && cur.operator === '&&' && whenTrue) {
			return refineEnvForCondition(cur.right, true, refineEnvForCondition(cur.left, true, env));
		}
		if (cur.type === 'LogicalExpression' && cur.operator === '||' && !whenTrue) {
			return refineEnvForCondition(cur.right, false, refineEnvForCondition(cur.left, false, env));
		}
		if (cur.type === 'BinaryExpression' && (cur.operator === '===' || cur.operator === '!==')) {
			const isPositiveTypeof = (cur.operator === '===') === whenTrue;
			if (isPositiveTypeof) {
				const matchPair = (typeofSide, litSide) => {
					const uTypeof = unwrapTsExpr(typeofSide);
					const uLit = unwrapTsExpr(litSide);
					if (
						uTypeof?.type === 'UnaryExpression' &&
						uTypeof.operator === 'typeof' &&
						uLit?.type === 'Literal' &&
						(uLit.value === 'string' ||
							uLit.value === 'number' ||
							uLit.value === 'boolean' ||
							uLit.value === 'undefined')
					) {
						const v = resolveTrackableLocalVar(uTypeof.argument);
						if (v) {
							const next = new Map(env);
							next.set(v, uLit.value);
							return next;
						}
					}
					return null;
				};
				return matchPair(cur.left, cur.right) ?? matchPair(cur.right, cur.left) ?? env;
			}
		}
		if (cur.type === 'CallExpression' && !cur.optional && cur.arguments?.length === 1 && whenTrue) {
			const callee = unwrapTsExpr(cur.callee);
			if (
				callee?.type === 'MemberExpression' &&
				!callee.computed &&
				!callee.optional &&
				callee.property?.type === 'Identifier'
			) {
				const v = resolveTrackableLocalVar(cur.arguments[0]);
				if (v) {
					if (
						isUnshadowedGlobalIdent(callee.object, 'Number') &&
						(callee.property.name === 'isSafeInteger' ||
							callee.property.name === 'isFinite' ||
							callee.property.name === 'isInteger')
					) {
						const next = new Map(env);
						next.set(v, 'number');
						return next;
					}
					if (isUnshadowedGlobalIdent(callee.object, 'Array') && callee.property.name === 'isArray') {
						const next = new Map(env);
						next.set(v, 'array');
						return next;
					}
				}
			}
		}
		return env;
	};

	const evalPureExprType = (node, env) => {
		if (!node || typeof node.type !== 'string') return null;
		switch (node.type) {
			case 'ParenthesizedExpression':
			case 'TSAsExpression':
			case 'TSTypeAssertion':
			case 'TSSatisfiesExpression':
			case 'TSNonNullExpression':
				return evalPureExprType(node.expression, env);
			case 'Literal': {
				if (!isPrimitiveLiteralExpr(node)) return null;
				return node.value === null ? 'null' : typeof node.value;
			}
			case 'Identifier': {
				const v = resolveScopeVariable(sourceCode, node);
				if (!v || v.defs.length === 0) return node.name === 'undefined' ? 'undefined' : null;
				if (v.defs.every((d) => astContains(fnNode, d.node))) {
					return env.get(v) ?? 'unknown';
				}
				const init = getStrictImmutableConstInit(node, sourceCode);
				if (!init) return null;
				if (isPrimitiveLiteralExpr(init)) {
					return init.value === null ? 'null' : typeof init.value;
				}
				if (
					init.type === 'UnaryExpression' &&
					(init.operator === '-' || init.operator === '+') &&
					isNumericLiteralExpr(init.argument)
				) {
					return 'number';
				}
				return null;
			}
			case 'UnaryExpression':
				if (node.operator === 'typeof') return evalPureExprType(node.argument, env) !== null ? 'string' : null;
				if (node.operator === '!') return evalPureExprType(node.argument, env) !== null ? 'boolean' : null;
				if (node.operator === '-' || node.operator === '+')
					return isNumericLiteralExpr(node.argument) ? 'number' : null;
				if (node.operator === 'void') return isPrimitiveLiteralExpr(node.argument) ? 'undefined' : null;
				return null;
			case 'BinaryExpression': {
				if (!PURE_BINARY_OPS.has(node.operator)) return null;
				const lt = evalPureExprType(node.left, env);
				const rt = evalPureExprType(node.right, env);
				if (!lt || !rt) return null;
				if (node.operator === '===' || node.operator === '!==') return 'boolean';
				if ((lt === 'number' && rt === 'number') || (lt === 'string' && rt === 'string')) {
					return 'boolean';
				}
				return null;
			}
			case 'LogicalExpression': {
				if (!PURE_LOGICAL_OPS.has(node.operator)) return null;
				const lt = evalPureExprType(node.left, env);
				if (!lt) return null;
				let rhsEnv = env;
				if (node.operator === '&&') {
					rhsEnv = refineEnvForCondition(node.left, true, env);
				} else if (node.operator === '||') {
					rhsEnv = refineEnvForCondition(node.left, false, env);
				}
				const rt = evalPureExprType(node.right, rhsEnv);
				if (!rt) return null;
				return lt === rt ? lt : 'unknown';
			}
			case 'ConditionalExpression': {
				const tt = evalPureExprType(node.test, env);
				if (!tt) return null;
				const ct = evalPureExprType(node.consequent, refineEnvForCondition(node.test, true, env));
				const at = evalPureExprType(node.alternate, refineEnvForCondition(node.test, false, env));
				if (!ct || !at) return null;
				return ct === at ? ct : 'unknown';
			}
			case 'MemberExpression': {
				if (node.computed || node.optional || node.property?.type !== 'Identifier' || node.property.name !== 'length') {
					return null;
				}
				const objType = evalPureExprType(node.object, env);
				return objType === 'string' || objType === 'array' ? 'number' : null;
			}
			case 'CallExpression': {
				if (node.optional) return null;
				if (!(node.arguments ?? []).every((a) => a?.type !== 'SpreadElement' && evalPureExprType(a, env) !== null)) {
					return null;
				}
				const callee = unwrapTsExpr(node.callee);
				if (
					callee?.type === 'MemberExpression' &&
					!callee.computed &&
					!callee.optional &&
					callee.object?.type === 'Identifier' &&
					callee.property?.type === 'Identifier'
				) {
					if (isUnshadowedGlobalIdent(callee.object, 'Number') && SAFE_PURE_NUMBER_METHODS.has(callee.property.name)) {
						return 'boolean';
					}
					if (isUnshadowedGlobalIdent(callee.object, 'Array') && callee.property.name === 'isArray') {
						return 'boolean';
					}
					return null;
				}
				if (callee?.type === 'Identifier') {
					const helperFn = resolveSameFileCallableFromIdentifier(callee, sourceCode, {requireConstVar: true});
					if (!helperFn) return null;
					return isPureSyncValidatorFunction(helperFn, sourceCode, depth + 1, nextSeen) ? 'unknown' : null;
				}
				return null;
			}
			default:
				return null;
		}
	};

	const mergeEnvs = (a, b) => {
		const merged = new Map();
		for (const [k, v] of a) {
			if (b.get(k) === v) merged.set(k, v);
		}
		return merged;
	};

	const validatePureStmt = (stmt, env) => {
		if (!stmt || typeof stmt.type !== 'string') return null;
		switch (stmt.type) {
			case 'EmptyStatement':
				return {env, alwaysReturns: false};
			case 'BlockStatement': {
				let curEnv = env;
				let alwaysReturns = false;
				for (const s of stmt.body ?? []) {
					const res = validatePureStmt(s, curEnv);
					if (!res) return null;
					curEnv = res.env;
					if (res.alwaysReturns) alwaysReturns = true;
				}
				return {env: curEnv, alwaysReturns};
			}
			case 'ExpressionStatement':
				return evalPureExprType(stmt.expression, env) !== null ? {env, alwaysReturns: false} : null;
			case 'IfStatement': {
				if (evalPureExprType(stmt.test, env) === null) return null;
				const trueEnv = refineEnvForCondition(stmt.test, true, env);
				const falseEnv = refineEnvForCondition(stmt.test, false, env);
				const thenRes = validatePureStmt(stmt.consequent, trueEnv);
				if (!thenRes) return null;
				if (!stmt.alternate) {
					return {
						env: thenRes.alwaysReturns ? falseEnv : mergeEnvs(thenRes.env, falseEnv),
						alwaysReturns: false,
					};
				}
				const elseRes = validatePureStmt(stmt.alternate, falseEnv);
				if (!elseRes) return null;
				let outEnv = mergeEnvs(thenRes.env, elseRes.env);
				if (thenRes.alwaysReturns && !elseRes.alwaysReturns) {
					outEnv = elseRes.env;
				} else if (elseRes.alwaysReturns && !thenRes.alwaysReturns) {
					outEnv = thenRes.env;
				}
				return {env: outEnv, alwaysReturns: thenRes.alwaysReturns && elseRes.alwaysReturns};
			}
			case 'ReturnStatement': {
				if (stmt.argument && evalPureExprType(stmt.argument, env) === null) return null;
				return {env, alwaysReturns: true};
			}
			case 'VariableDeclaration': {
				if (stmt.kind !== 'const' && stmt.kind !== 'let') return null;
				const nextEnv = new Map(env);
				for (const d of stmt.declarations ?? []) {
					if (d?.type !== 'VariableDeclarator' || d.id?.type !== 'Identifier') return null;
					if (d.init) {
						const initType = evalPureExprType(d.init, nextEnv);
						if (!initType) return null;
						const v = resolveTrackableLocalVar(d.id);
						if (v && initType !== 'unknown') {
							nextEnv.set(v, initType);
						}
					}
				}
				return {env: nextEnv, alwaysReturns: false};
			}
			default:
				return null;
		}
	};

	const rootEnv = new Map();
	if (fnNode.expression) {
		return evalPureExprType(fnNode.body, rootEnv) !== null;
	}
	return fnNode.body.type === 'BlockStatement' && validatePureStmt(fnNode.body, rootEnv) !== null;
}
