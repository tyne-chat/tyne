// SPDX-License-Identifier: AGPL-3.0-or-later

// Fork: Stage 4 roadmap rules for `web-safety` (tyne-chat/tyne#983), consuming shared
// ESLint 10 `TsModuleIR` (`ScopeManager`, `FunctionIR`, `stateSetterNames`) and `WorkspaceFacts`.

import {
	getStrictImmutableConstInit,
	identName,
	isCoreFunctionNode,
	isFunctionNode,
	logicalParent,
	resolveSameFileCallableFromIdentifier,
	resolveScopeVariable,
	spanEnd,
	spanStart,
	traverseAst,
	unwrapTsExpr,
} from '../ir-ts.mjs';

const OBSERVER_CTOR_NAMES = new Set(['ResizeObserver', 'IntersectionObserver', 'MutationObserver']);
const DIRECT_HTTP_METHOD_RE = /^(?:get|post|put|patch|delete|head|request|fetch)$/;
const DIRECT_HTTP_OBJ_RE = /^(?:http|rest|api|apiClient|httpClient)$/i;
const PERSONA_CHANNEL_SCOPE_FILE_RE =
	/^src\/features\/(?:channel|messaging|lexical|signal_bar|forum|threads)\/|^src\/features\/persona\/components\/.*Composer.*\.tsx$/;
const LEXICAL_STATE_BOUND_DOLLAR_RE =
	/^\$(?:getRoot|getSelection|setSelection|getPreviousSelection|getNodeByKey|nodesOfType|insertNodes|create[A-Z]|projectComposer|hydrateComposer)/;
// Only callbacks where Lexical synchronously pushes an active EditorState (never listeners such as
// registerUpdateListener / registerRootListener, which receive editorState and must call .read()).
const LEXICAL_ACTIVE_CALLBACK_ARG_INDEX = new Map([
	['update', 0],
	['read', 0],
	['parseEditorState', 0],
	['registerNodeTransform', 1],
	['registerCommand', 1],
]);
const SYNC_ARRAY_CALLBACK_METHODS = new Set([
	'map',
	'filter',
	'find',
	'findIndex',
	'some',
	'every',
	'reduce',
	'reduceRight',
	'flatMap',
	'forEach',
	'sort',
]);
const CLEANUP_FACTORY_METHOD_RE = /^(?:subscribe|addListener|register\w*|observe\w*|on[A-Z]\w*|listen\w*|watch\w*)$/;
const LEXICAL_MUTATION_METHOD_RE =
	/^(?:replace|remove|insertBefore|insertAfter|append|spliceText|setTextContent|markDirty|select|selectStart|selectEnd|selectNext|selectPrevious|set[A-Z]\w*)$/;
const PROMISE_CHAIN_METHODS = new Set(['then', 'catch', 'finally']);
const BOUNDED_SLICE_LIMIT = 10;

const scopeVarIds = new WeakMap();
let nextScopeVarId = 1;
function getScopeVarKey(varObj) {
	if (!varObj) return null;
	let id = scopeVarIds.get(varObj);
	if (!id) {
		id = `v${nextScopeVarId++}`;
		scopeVarIds.set(varObj, id);
	}
	return id;
}

function isSetTimeoutCall(callNode) {
	if (callNode?.type !== 'CallExpression') return false;
	const callee = unwrapTsExpr(callNode.callee);
	if (callee?.type === 'Identifier' && callee.name === 'setTimeout') return true;
	return Boolean(
		callee?.type === 'MemberExpression' &&
			!callee.computed &&
			callee.object?.type === 'Identifier' &&
			(callee.object.name === 'window' || callee.object.name === 'globalThis') &&
			callee.property?.type === 'Identifier' &&
			callee.property.name === 'setTimeout',
	);
}

function exprIsExplicitlyBoundedSlice(recvNode, sourceCode) {
	const u = unwrapTsExpr(recvNode);
	if (
		u?.type === 'CallExpression' &&
		u.callee?.type === 'MemberExpression' &&
		!u.callee.computed &&
		u.callee.property?.type === 'Identifier' &&
		u.callee.property.name === 'slice' &&
		u.arguments?.length === 2
	) {
		const a0 = unwrapTsExpr(u.arguments[0]);
		const a1 = unwrapTsExpr(u.arguments[1]);
		if (a0?.type === 'Literal' && a0.value === 0 && a1?.type === 'Literal' && typeof a1.value === 'number') {
			return a1.value >= 0 && a1.value <= BOUNDED_SLICE_LIMIT;
		}
		if (a0?.type === 'Literal' && a0.value === 0 && a1?.type === 'Identifier' && sourceCode) {
			const v = resolveScopeVariable(sourceCode, a1);
			if (v && !v.references.some((r) => !r.init && r.isWrite())) {
				for (const def of v.defs ?? []) {
					if (def.type === 'Variable' && def.node?.init) {
						const init = unwrapTsExpr(def.node.init);
						if (init?.type === 'Literal' && typeof init.value === 'number') {
							return init.value >= 0 && init.value <= BOUNDED_SLICE_LIMIT;
						}
					}
				}
			}
		}
	}
	return false;
}

function resolveImmutableArrayExprFromArg(argNode, sourceCode) {
	const u = unwrapTsExpr(argNode);
	if (u?.type !== 'Identifier' || !sourceCode) return u;
	const v = resolveScopeVariable(sourceCode, u);
	if (!v) return u;
	const writes = v.references.filter((r) => !r.init && r.isWrite());
	if (writes.length > 0) return u;
	for (const def of v.defs ?? []) {
		if (def.type === 'Variable' && def.node?.init) {
			return unwrapTsExpr(def.node.init);
		}
	}
	return u;
}

function collectIdentifiersInSubtree(rootNode, sourceCode, visitedFns = new Set()) {
	const names = new Set();
	if (!rootNode) return names;
	traverseAst(rootNode, (n) => {
		// Ignore no-op `void m.field` expressions so dead reads do not satisfy parity.
		if (n.type === 'UnaryExpression' && n.operator === 'void') {
			return false;
		}
		if (n.type === 'Identifier') {
			names.add(n.name);
		} else if (n.type === 'Property' && !n.computed && identName(n.key)) {
			names.add(identName(n.key));
		}
		if (n.type === 'CallExpression') {
			const callee = unwrapTsExpr(n.callee);
			if (callee?.type === 'Identifier' && sourceCode) {
				const helperFn = resolveSameFileCallableFromIdentifier(callee, sourceCode);
				if (helperFn && !visitedFns.has(helperFn)) {
					visitedFns.add(helperFn);
					for (const sub of collectIdentifiersInSubtree(helperFn.body ?? helperFn, sourceCode, visitedFns)) {
						names.add(sub);
					}
				}
			}
		}
		return undefined;
	});
	return names;
}

function collectWriteKeysInSubtree(rootNode, sourceCode, visitedFns = new Set()) {
	const keys = new Set();
	if (!rootNode) return keys;
	traverseAst(rootNode, (n) => {
		// Destructuring patterns ({foo} = src or param ({foo}) => ...) read keys rather than writing them.
		if (n.type === 'ObjectPattern' || n.type === 'ArrayPattern') return false;
		if (n.type === 'Property' && !n.computed && identName(n.key)) {
			keys.add(identName(n.key));
		} else if (
			n.type === 'AssignmentExpression' &&
			n.operator === '=' &&
			n.left?.type === 'MemberExpression' &&
			!n.left.computed &&
			identName(n.left.property)
		) {
			keys.add(identName(n.left.property));
		} else if (n.type === 'CallExpression') {
			const callee = unwrapTsExpr(n.callee);
			if (callee?.type === 'Identifier' && sourceCode) {
				const helperFn = resolveSameFileCallableFromIdentifier(callee, sourceCode);
				if (helperFn && !visitedFns.has(helperFn)) {
					visitedFns.add(helperFn);
					for (const sub of collectWriteKeysInSubtree(helperFn.body ?? helperFn, sourceCode, visitedFns)) {
						keys.add(sub);
					}
				}
			}
		}
		return undefined;
	});
	return keys;
}

function resolveImportedCodecCall(fnOrExprNode, sourceCode) {
	const u = unwrapTsExpr(fnOrExprNode);
	const body = isFunctionNode(u) ? unwrapTsExpr(u.body) : u;
	const importedCalls = [];
	const localRoots = [];
	const inspect = (targetBody) => {
		if (!targetBody) return;
		traverseAst(targetBody, (n) => {
			if (n !== targetBody && isFunctionNode(n)) return false;
			if (n.type === 'CallExpression') {
				const callee = unwrapTsExpr(n.callee);
				if (callee?.type === 'Identifier' && sourceCode) {
					const v = resolveScopeVariable(sourceCode, callee);
					const importDef = v?.defs?.find((d) => d.type === 'ImportBinding');
					if (importDef) {
						const importDecl = importDef.parent;
						const spec = importDecl?.source?.value;
						const importedName =
							importDef.node?.imported?.type === 'Identifier'
								? importDef.node.imported.name
								: importDef.node?.local?.name;
						if (typeof spec === 'string' && typeof importedName === 'string') {
							importedCalls.push({specifier: spec, exportName: importedName});
						}
					}
				}
			}
			return undefined;
		});
		localRoots.push(targetBody);
	};
	inspect(body);
	return {importedCalls, localRoots};
}

/**
 * Whether `node` names React's hook `hookName`: imported from 'react' under that name, or read off a
 * default or namespace import of 'react' (tyne-chat/tyne#1016).
 * @param {any} node
 * @param {string} hookName
 * @param {any} sourceCode
 */
function isReactHookCallee(node, hookName, sourceCode) {
	const callee = unwrapTsExpr(node);
	const viaNamespace =
		callee?.type === 'MemberExpression' && !callee.computed && identName(callee.property) === hookName;
	const ident = viaNamespace ? unwrapTsExpr(callee.object) : callee;
	if (ident?.type !== 'Identifier') return false;
	const def = resolveScopeVariable(sourceCode, ident)?.defs?.find((d) => d.type === 'ImportBinding');
	if (def?.parent?.source?.value !== 'react') return false;
	if (viaNamespace) {
		return def.node?.type === 'ImportDefaultSpecifier' || def.node?.type === 'ImportNamespaceSpecifier';
	}
	return def.node?.type === 'ImportSpecifier' && identName(def.node.imported) === hookName;
}

/**
 * The function a never-reassigned `const name = useCallback(fn, deps)` holds (React's `useCallback`).
 * @param {any} identNode
 * @param {any} sourceCode
 */
function useCallbackFunctionOf(identNode, sourceCode) {
	const init = getStrictImmutableConstInit(identNode, sourceCode);
	if (init?.type !== 'CallExpression' || !isReactHookCallee(init.callee, 'useCallback', sourceCode)) return null;
	const fn = unwrapTsExpr(init.arguments?.[0]);
	return isFunctionNode(fn) ? fn : null;
}

/**
 * Whether `refVar` is a never-reassigned `const` holding React's `useRef(...)`, one object for every
 * render of the component.
 * @param {any} refVar
 * @param {any} sourceCode
 */
function isStableReactRef(refVar, sourceCode) {
	const def = refVar?.defs?.length === 1 ? refVar.defs[0] : null;
	if (def?.type !== 'Variable' || def.node?.type !== 'VariableDeclarator' || def.node.id !== def.name) return false;
	const init = getStrictImmutableConstInit(def.name, sourceCode);
	return init?.type === 'CallExpression' && isReactHookCallee(init.callee, 'useRef', sourceCode);
}

function subtreeClearsTimerRef(rootNode, refVar, refName, sourceCode, visitedFns = new Set()) {
	if (!rootNode) return false;
	let cleared = false;
	traverseAst(rootNode, (n) => {
		if (cleared) return false;
		if (n.type !== 'CallExpression') return undefined;
		const callee = unwrapTsExpr(n.callee);
		const calleeName = identName(callee);
		if (calleeName === 'clearTimeout' || calleeName === 'clearInterval') {
			const arg0 = unwrapTsExpr(n.arguments?.[0]);
			if (!arg0) return undefined;
			let matchesRef = false;
			traverseAst(arg0, (sub) => {
				if (matchesRef) return false;
				if (sub.type !== 'Identifier') return undefined;
				if (refVar) {
					const v = resolveScopeVariable(sourceCode, sub);
					if (v === refVar) matchesRef = true;
				} else if (sub.name === refName) {
					matchesRef = true;
				}
				return undefined;
			});
			if (matchesRef) {
				cleared = true;
				return false;
			}
		}
		if (callee?.type === 'Identifier') {
			const helperFn = resolveSameFileCallableFromIdentifier(callee, sourceCode);
			if (helperFn && !visitedFns.has(helperFn)) {
				visitedFns.add(helperFn);
				if (subtreeClearsTimerRef(helperFn.body ?? helperFn, refVar, refName, sourceCode, visitedFns)) {
					cleared = true;
					return false;
				}
			}
		}
		return undefined;
	});
	return cleared;
}

function isCleanupReturningExpr(expr, sourceCode) {
	const u = unwrapTsExpr(expr);
	if (!u) return false;
	if (isFunctionNode(u)) return true;
	if (u.type === 'Identifier') {
		if (u.name === 'undefined') return false;
		if (resolveSameFileCallableFromIdentifier(u, sourceCode)) return true;
		const v = resolveScopeVariable(sourceCode, u);
		// Accept local cleanup variable bindings (e.g. `const unsub = store.subscribe(...); return unsub;`).
		return Boolean(v);
	}
	if (u.type === 'CallExpression') {
		const callee = unwrapTsExpr(u.callee);
		const name = identName(callee);
		if (name && CLEANUP_FACTORY_METHOD_RE.test(name)) return true;
	}
	return false;
}

function isAbortSignalPassedInExpr(expr, abortCtrlVars, sourceCode) {
	if (!expr || abortCtrlVars.size === 0) return false;
	let passed = false;
	traverseAst(expr, (n) => {
		if (passed) return false;
		if (isFunctionNode(n)) return false;
		if (
			n.type === 'MemberExpression' &&
			!n.computed &&
			n.property?.type === 'Identifier' &&
			n.property.name === 'signal'
		) {
			const obj = unwrapTsExpr(n.object);
			if (obj?.type === 'Identifier') {
				const v = resolveScopeVariable(sourceCode, obj);
				if (v && abortCtrlVars.has(v)) {
					passed = true;
					return false;
				}
			}
		}
		return undefined;
	});
	return passed;
}

function findPromiseChainRootExpr(callNode) {
	let cur = callNode;
	while (cur?.type === 'CallExpression') {
		const callee = unwrapTsExpr(cur.callee);
		if (
			callee?.type === 'MemberExpression' &&
			!callee.computed &&
			callee.property?.type === 'Identifier' &&
			(callee.property.name === 'then' || callee.property.name === 'catch' || callee.property.name === 'finally')
		) {
			cur = unwrapTsExpr(callee.object);
		} else {
			return cur;
		}
	}
	return cur;
}

function collectCancellationStateForEffect(effectFnNode, cleanupFnNodes, hostNode, sourceCode) {
	const cancelVars = new Map(); // Variable -> 'truthy_means_cancelled' | 'falsy_means_cancelled' | 'unknown'
	const abortCtrlVars = new Set(); // Variable (AbortController whose .abort() runs in cleanup)
	const epochRefVars = new Set(); // Variable (useRef incremented in effect and compared against snapshot)

	const inAnyCleanup = (node) =>
		cleanupFnNodes.some((cn) => spanStart(node) >= spanStart(cn) && spanEnd(node) <= spanEnd(cn));

	const body = effectFnNode.body;
	if (body?.type !== 'BlockStatement') {
		return {cancelVars, abortCtrlVars, epochRefVars};
	}

	const effectVars = [];
	const abortedInCleanup = new Set();
	for (const cn of cleanupFnNodes) {
		traverseAst(cn, (n) => {
			if (n.type !== 'CallExpression') return undefined;
			const callee = unwrapTsExpr(n.callee);
			if (
				callee?.type === 'MemberExpression' &&
				!callee.computed &&
				callee.property?.type === 'Identifier' &&
				callee.property.name === 'abort'
			) {
				const obj = unwrapTsExpr(callee.object);
				if (obj?.type === 'Identifier') {
					const v = resolveScopeVariable(sourceCode, obj);
					if (v) abortedInCleanup.add(v);
				}
			}
			return undefined;
		});
	}

	traverseAst(body, (n) => {
		if (n !== body && isFunctionNode(n)) return false;
		if (n.type === 'VariableDeclarator') {
			for (const v of sourceCode.getDeclaredVariables(n)) {
				effectVars.push({v, init: unwrapTsExpr(n.init)});
			}
		}
		return undefined;
	});

	for (const {v, init} of effectVars) {
		if (init?.type === 'NewExpression' && identName(init.callee) === 'AbortController' && abortedInCleanup.has(v)) {
			abortCtrlVars.add(v);
			continue;
		}
		// Check whether `v` is mutated inside cleanup and read inside effect body outside cleanup.
		const cleanupWrites = [];
		let hasNonCleanupRead = false;
		for (const ref of v.references) {
			if (ref.isRead() && !inAnyCleanup(ref.identifier)) {
				hasNonCleanupRead = true;
			}
			if (!ref.init && ref.isWrite() && inAnyCleanup(ref.identifier)) {
				cleanupWrites.push(ref);
			}
		}
		if (cleanupWrites.length > 0 && hasNonCleanupRead) {
			let mode = 'unknown';
			const initVal = init?.type === 'Literal' ? init.value : undefined;
			const writeNode = cleanupWrites[0].writeExpr ? unwrapTsExpr(cleanupWrites[0].writeExpr) : null;
			const writeVal = writeNode?.type === 'Literal' ? writeNode.value : undefined;
			if (writeVal === true && initVal === false) mode = 'truthy_means_cancelled';
			else if (writeVal === false && initVal === true) mode = 'falsy_means_cancelled';
			cancelVars.set(v, mode);
		}
	}

	// Track `++ref.current` / `ref.current += 1` inside effect.
	const incrementedRefs = new Set();
	const scanScope = hostNode ?? effectFnNode;
	traverseAst(effectFnNode.body, (n) => {
		if (
			n.type === 'UpdateExpression' &&
			n.operator === '++' &&
			n.argument?.type === 'MemberExpression' &&
			!n.argument.computed &&
			identName(n.argument.property) === 'current'
		) {
			const obj = unwrapTsExpr(n.argument.object);
			if (obj?.type === 'Identifier') {
				const v = resolveScopeVariable(sourceCode, obj);
				if (v) incrementedRefs.add(v);
			}
		} else if (
			n.type === 'AssignmentExpression' &&
			(n.operator === '+=' || n.operator === '=') &&
			n.left?.type === 'MemberExpression' &&
			!n.left.computed &&
			identName(n.left.property) === 'current'
		) {
			const obj = unwrapTsExpr(n.left.object);
			if (obj?.type === 'Identifier') {
				const v = resolveScopeVariable(sourceCode, obj);
				if (v && (n.operator === '+=' || /\bcurrent\s*\+\s*1\b/.test(n.right?.raw ?? ''))) {
					incrementedRefs.add(v);
				}
			}
		}
	});
	if (incrementedRefs.size > 0 && scanScope) {
		for (const v of incrementedRefs) {
			epochRefVars.add(v);
		}
	}

	return {cancelVars, abortCtrlVars, epochRefVars};
}

function evalCancelCondition(condExpr, cancelState, sourceCode) {
	const u = unwrapTsExpr(condExpr);
	if (!u) return {whenTrue: false, whenFalse: false};
	if (u.type === 'UnaryExpression' && u.operator === '!') {
		const inner = evalCancelCondition(u.argument, cancelState, sourceCode);
		return {whenTrue: inner.whenFalse, whenFalse: inner.whenTrue};
	}
	if (u.type === 'LogicalExpression') {
		const l = evalCancelCondition(u.left, cancelState, sourceCode);
		const r = evalCancelCondition(u.right, cancelState, sourceCode);
		if (u.operator === '&&') {
			return {
				whenTrue: l.whenTrue || r.whenTrue,
				whenFalse: false,
			};
		}
		if (u.operator === '||') {
			return {
				whenTrue: false,
				whenFalse: l.whenFalse || r.whenFalse,
			};
		}
	}
	if (u.type === 'Identifier') {
		const v = resolveScopeVariable(sourceCode, u);
		if (v && cancelState.cancelVars.has(v)) {
			const mode = cancelState.cancelVars.get(v);
			if (mode === 'truthy_means_cancelled') return {whenTrue: false, whenFalse: true};
			if (mode === 'falsy_means_cancelled') return {whenTrue: true, whenFalse: false};
			return {whenTrue: true, whenFalse: true};
		}
	}
	if (u.type === 'MemberExpression' && !u.computed && identName(u.property) === 'aborted') {
		const obj = unwrapTsExpr(u.object);
		if (
			obj?.type === 'MemberExpression' &&
			!obj.computed &&
			identName(obj.property) === 'signal' &&
			obj.object?.type === 'Identifier'
		) {
			const v = resolveScopeVariable(sourceCode, obj.object);
			if (v && cancelState.abortCtrlVars.has(v)) {
				// `ctrl.signal.aborted === true` means cancelled -> enters false safely.
				return {whenTrue: false, whenFalse: true};
			}
		}
	}
	if (
		u.type === 'BinaryExpression' &&
		(u.operator === '===' || u.operator === '==' || u.operator === '!==' || u.operator === '!=')
	) {
		const checkEpoch = (side) => {
			const m = unwrapTsExpr(side);
			if (
				m?.type === 'MemberExpression' &&
				!m.computed &&
				identName(m.property) === 'current' &&
				m.object?.type === 'Identifier'
			) {
				const v = resolveScopeVariable(sourceCode, m.object);
				return Boolean(v && cancelState.epochRefVars.has(v));
			}
			return false;
		};
		if (checkEpoch(u.left) || checkEpoch(u.right)) {
			const eq = u.operator === '===' || u.operator === '==';
			return {whenTrue: eq, whenFalse: !eq};
		}
		// `error?.name === 'AbortError'`
		const isAbortErrName = (a, b) =>
			unwrapTsExpr(a)?.type === 'MemberExpression' &&
			identName(unwrapTsExpr(a).property) === 'name' &&
			unwrapTsExpr(b)?.type === 'Literal' &&
			unwrapTsExpr(b).value === 'AbortError';
		if (isAbortErrName(u.left, u.right) || isAbortErrName(u.right, u.left)) {
			const eq = u.operator === '===' || u.operator === '==';
			return {whenTrue: !eq, whenFalse: eq};
		}
	}
	return {whenTrue: false, whenFalse: false};
}

function statementAlwaysExits(stmt) {
	if (!stmt) return false;
	if (stmt.type === 'ReturnStatement' || stmt.type === 'ThrowStatement') return true;
	if (stmt.type === 'BreakStatement' || stmt.type === 'ContinueStatement') return true;
	if (stmt.type === 'BlockStatement' && stmt.body.length > 0) {
		return statementAlwaysExits(stmt.body.at(-1));
	}
	if (stmt.type === 'IfStatement' && stmt.alternate) {
		return statementAlwaysExits(stmt.consequent) && statementAlwaysExits(stmt.alternate);
	}
	return false;
}

function subtreeHasAwait(node) {
	if (!node) return false;
	let has = false;
	traverseAst(node, (n) => {
		if (has) return false;
		if (n !== node && isFunctionNode(n)) return false;
		if (n.type === 'AwaitExpression' || (n.type === 'ForOfStatement' && n.await === true)) {
			has = true;
			return false;
		}
		return undefined;
	});
	return has;
}

function lexicalAsyncCallbackSuspendsBeforeTarget(fnNode, targetNode) {
	if (!fnNode?.async || !fnNode.body) return false;
	let sawTargetSuspended = false;
	let foundTarget = false;

	const mergeBranch = (a, b) => {
		if (a.exited && b.exited) return {...a, exited: true};
		if (a.exited) return {...b, exited: false};
		if (b.exited) return {...a, exited: false};
		return {suspended: a.suspended || b.suspended, exited: false};
	};

	const visitExpr = (node, suspended) => {
		if (!node || typeof node.type !== 'string' || foundTarget) return suspended;
		if (node === targetNode) {
			sawTargetSuspended = suspended;
			foundTarget = true;
			return suspended;
		}
		if (isFunctionNode(node)) return suspended;
		if (node.type === 'ParenthesizedExpression' || node.type.startsWith('TS') || node.type === 'ChainExpression') {
			return visitExpr(node.expression, suspended);
		}
		if (node.type === 'AwaitExpression') {
			visitExpr(node.argument, suspended);
			return true;
		}
		if (node.type === 'LogicalExpression') {
			const sLeft = visitExpr(node.left, suspended);
			const sRight = visitExpr(node.right, sLeft);
			return sLeft || sRight;
		}
		if (node.type === 'ConditionalExpression') {
			const sTest = visitExpr(node.test, suspended);
			const sCons = visitExpr(node.consequent, sTest);
			const sAlt = visitExpr(node.alternate, sTest);
			return sCons || sAlt;
		}
		let cur = suspended;
		for (const key of Object.keys(node)) {
			if (key === 'parent' || key === 'loc' || key === 'range') continue;
			const v = node[key];
			if (Array.isArray(v)) {
				for (const child of v) {
					if (child && typeof child === 'object' && typeof child.type === 'string') cur = visitExpr(child, cur);
				}
			} else if (v && typeof v === 'object' && typeof v.type === 'string') {
				cur = visitExpr(v, cur);
			}
		}
		return cur;
	};

	const tryExitsStack = [];
	const ctrlStack = [];

	const visitStmt = (stmt, state) => {
		if (!stmt || foundTarget || state.exited) return state;
		if (stmt.type === 'BlockStatement') {
			let cur = state;
			for (const s of stmt.body ?? []) {
				cur = visitStmt(s, cur);
				if (foundTarget || cur.exited) break;
			}
			return cur;
		}
		if (stmt.type === 'IfStatement') {
			const sTest = visitExpr(stmt.test, state.suspended);
			const base = {suspended: sTest, exited: false};
			const cons = visitStmt(stmt.consequent, base);
			const alt = stmt.alternate ? visitStmt(stmt.alternate, base) : base;
			return mergeBranch(cons, alt);
		}
		if (stmt.type === 'ReturnStatement' || stmt.type === 'ThrowStatement') {
			const sArg = stmt.argument ? visitExpr(stmt.argument, state.suspended) : state.suspended;
			if (tryExitsStack.length > 0) tryExitsStack.at(-1).push({suspended: sArg, exited: false});
			return {suspended: sArg, exited: true};
		}
		if (stmt.type === 'TryStatement') {
			const hadAwait = state.suspended || subtreeHasAwait(stmt.block);
			const myExits = stmt.finalizer ? [] : null;
			if (myExits) tryExitsStack.push(myExits);
			const blk = visitStmt(stmt.block, state);
			const handlerState = stmt.handler ? visitStmt(stmt.handler.body, {suspended: hadAwait, exited: false}) : null;
			if (myExits) tryExitsStack.pop();
			const merged = handlerState ? mergeBranch(blk, handlerState) : blk;
			if (stmt.finalizer) {
				const hasExits = myExits.length > 0;
				const exitSusp = myExits.some((e) => e.suspended);
				const finSusp = (!merged.exited && merged.suspended) || exitSusp;
				const finUnion = visitStmt(stmt.finalizer, {suspended: finSusp, exited: false});
				if (foundTarget) return finUnion;
				if (hasExits && tryExitsStack.length > 0) {
					const finExit =
						exitSusp === finSusp ? finUnion : visitStmt(stmt.finalizer, {suspended: exitSusp, exited: false});
					if (foundTarget) return finExit;
					if (!finExit.exited) tryExitsStack.at(-1).push({suspended: finExit.suspended, exited: false});
				}
				if (merged.exited) {
					return {suspended: finUnion.suspended, exited: true};
				}
				if (!hasExits || merged.suspended === finSusp) {
					return finUnion;
				}
				return visitStmt(stmt.finalizer, {suspended: merged.suspended, exited: false});
			}
			return merged;
		}
		if (
			stmt.type === 'WhileStatement' ||
			stmt.type === 'DoWhileStatement' ||
			stmt.type === 'ForStatement' ||
			stmt.type === 'ForOfStatement' ||
			stmt.type === 'ForInStatement'
		) {
			const isForAwait = stmt.type === 'ForOfStatement' && stmt.await === true;
			const loopSuspends = isForAwait || subtreeHasAwait(stmt);
			let cur = state.suspended;
			if (stmt.init) cur = visitStmt(stmt.init, {suspended: cur, exited: false}).suspended;
			if (stmt.right) cur = visitExpr(stmt.right, cur);
			const bodySuspended = cur || loopSuspends;
			if (stmt.test) visitExpr(stmt.test, bodySuspended);
			if (stmt.update) visitExpr(stmt.update, bodySuspended);
			const frame = {kind: 'loop', breaks: [], continues: []};
			ctrlStack.push(frame);
			const bodyOut = visitStmt(stmt.body, {suspended: bodySuspended, exited: false});
			ctrlStack.pop();
			const postSusp =
				(stmt.type !== 'DoWhileStatement' && (cur || isForAwait)) ||
				(!bodyOut.exited && bodyOut.suspended) ||
				frame.breaks.some((b) => b.suspended) ||
				frame.continues.some((c) => c.suspended);
			return {
				suspended: postSusp,
				exited:
					stmt.type === 'DoWhileStatement' &&
					bodyOut.exited &&
					frame.breaks.length === 0 &&
					frame.continues.length === 0,
			};
		}
		if (stmt.type === 'BreakStatement' && !stmt.label && ctrlStack.length > 0) {
			ctrlStack.at(-1).breaks.push({suspended: state.suspended, exited: false});
			return {suspended: state.suspended, exited: true};
		}
		if (stmt.type === 'ContinueStatement' && !stmt.label) {
			for (let k = ctrlStack.length - 1; k >= 0; k--) {
				if (ctrlStack[k].kind === 'loop') {
					ctrlStack[k].continues.push({suspended: state.suspended, exited: false});
					break;
				}
			}
			return {suspended: state.suspended, exited: true};
		}
		if (stmt.type === 'SwitchStatement') {
			const sDisc = visitExpr(stmt.discriminant, state.suspended);
			const hasDefault = (stmt.cases ?? []).some((c) => c.test == null);
			const frame = {kind: 'switch', breaks: []};
			ctrlStack.push(frame);
			let fallthrough = null;
			for (const cs of stmt.cases ?? []) {
				if (cs.test) visitExpr(cs.test, sDisc);
				let cur = fallthrough
					? {suspended: sDisc || fallthrough.suspended, exited: false}
					: {suspended: sDisc, exited: false};
				for (const s of cs.consequent ?? []) {
					cur = visitStmt(s, cur);
					if (foundTarget || cur.exited) break;
				}
				fallthrough = cur.exited ? null : cur;
			}
			ctrlStack.pop();
			const postCandidates = [...frame.breaks];
			if (fallthrough) postCandidates.push(fallthrough);
			if (!hasDefault) postCandidates.push({suspended: sDisc, exited: false});
			if (postCandidates.length === 0) return {suspended: sDisc, exited: true};
			return {suspended: postCandidates.some((c) => c.suspended), exited: false};
		}
		if (stmt.type === 'VariableDeclaration') {
			let cur = state.suspended;
			for (const d of stmt.declarations ?? []) {
				if (d.init) cur = visitExpr(d.init, cur);
			}
			return {suspended: cur, exited: false};
		}
		if (stmt.type === 'ExpressionStatement') {
			return {suspended: visitExpr(stmt.expression, state.suspended), exited: false};
		}
		return state;
	};

	if (fnNode.body.type === 'BlockStatement') visitStmt(fnNode.body, {suspended: false, exited: false});
	else visitExpr(fnNode.body, false);
	return foundTarget && sawTargetSuspended;
}

function resolveSetterCallable(cbNode, stateSetterNames, sourceCode) {
	const u = unwrapTsExpr(cbNode);
	if (!u) return null;
	if (u.type === 'Identifier') {
		if (stateSetterNames.has(u.name)) {
			return {kind: 'direct-setter', name: u.name, node: u};
		}
		const fn = resolveSameFileCallableFromIdentifier(u, sourceCode);
		if (fn) return {kind: 'fn', fn};
	}
	if (isFunctionNode(u)) {
		return {kind: 'fn', fn: u};
	}
	return null;
}

function collectUnguardedAsyncEffectSetterCalls(effectFnNode, cleanupFnNodes, hostNode, stateSetterNames, sourceCode) {
	const results = [];
	if (!stateSetterNames || stateSetterNames.size === 0 || !effectFnNode.body) return results;

	const cancelState = collectCancellationStateForEffect(effectFnNode, cleanupFnNodes, hostNode, sourceCode);

	const walkWithCancel = (root, viaKind, initialSuspended, initialAbortSafe, visitedFns = new Set()) => {
		const tryExitsStack = [];
		const ctrlStack = [];

		const mergeStates = (a, b) => {
			if (a.exited && b.exited) return {...a, exited: true};
			if (a.exited) return {...b, exited: false};
			if (b.exited) return {...a, exited: false};
			return {
				suspended: a.suspended || b.suspended,
				abortProtected: (!a.suspended || a.abortProtected) && (!b.suspended || b.abortProtected),
				guarded: a.guarded && b.guarded,
				exited: false,
			};
		};

		const mergeStateList = (list) => {
			let acc = null;
			for (const st of list) {
				acc = acc ? mergeStates(acc, st) : st;
			}
			return acc;
		};

		const visitExpr = (node, state) => {
			if (!node || typeof node.type !== 'string') return state;
			if (isFunctionNode(node)) {
				// Nested functions inside effect/callback are handled at outer scan or promise chain; skip uninvoked closures.
				return state;
			}
			if (node.type === 'ParenthesizedExpression' || node.type.startsWith('TS') || node.type === 'ChainExpression') {
				return visitExpr(node.expression, state);
			}
			if (node.type === 'AwaitExpression') {
				const argState = visitExpr(node.argument, state);
				const usesSignal = isAbortSignalPassedInExpr(node.argument, cancelState.abortCtrlVars, sourceCode);
				const nextAbort = !argState.suspended ? usesSignal : argState.abortProtected && usesSignal;
				return {
					suspended: true,
					abortProtected: nextAbort,
					guarded: false,
					exited: false,
				};
			}
			if (node.type === 'CallExpression') {
				let cur = state;
				for (const arg of node.arguments ?? []) {
					cur = visitExpr(arg, cur);
				}
				cur = visitExpr(node.callee, cur);
				const callee = unwrapTsExpr(node.callee);
				if (callee?.type === 'Identifier') {
					if (stateSetterNames.has(callee.name)) {
						if (cur.suspended && !cur.guarded && !cur.abortProtected && node.loc?.start.line) {
							results.push({
								setter: callee.name,
								via: viaKind,
								line: node.loc.start.line,
								col: (node.loc.start.column ?? 0) + 1,
							});
						}
						return cur;
					}
					const helperFn = resolveSameFileCallableFromIdentifier(callee, sourceCode);
					if (helperFn && !visitedFns.has(helperFn) && !(helperFn.async && !cur.suspended)) {
						visitedFns.add(helperFn);
						walkWithCancel(
							helperFn.body ?? helperFn,
							viaKind,
							cur.suspended,
							cur.guarded || cur.abortProtected,
							visitedFns,
						);
					}
				}
				return cur;
			}
			if (node.type === 'LogicalExpression') {
				const leftState = visitExpr(node.left, state);
				const c = evalCancelCondition(node.left, cancelState, sourceCode);
				const rightGuard = leftState.guarded || (node.operator === '&&' ? c.whenTrue : c.whenFalse);
				const rightState = visitExpr(node.right, {...leftState, guarded: rightGuard});
				return {
					suspended: leftState.suspended || rightState.suspended,
					abortProtected:
						(!leftState.suspended || leftState.abortProtected) && (!rightState.suspended || rightState.abortProtected),
					guarded: state.guarded && leftState.guarded && rightState.guarded,
					exited: false,
				};
			}
			if (node.type === 'ConditionalExpression') {
				const testState = visitExpr(node.test, state);
				const c = evalCancelCondition(node.test, cancelState, sourceCode);
				const cons = visitExpr(node.consequent, {...testState, guarded: testState.guarded || c.whenTrue});
				const alt = visitExpr(node.alternate, {...testState, guarded: testState.guarded || c.whenFalse});
				return mergeStates(cons, alt);
			}
			// Fallback generic child traversal for arrays, objects, assignments, etc.
			let cur = state;
			for (const key of Object.keys(node)) {
				if (key === 'parent' || key === 'loc' || key === 'range') continue;
				const v = node[key];
				if (Array.isArray(v)) {
					for (const child of v) {
						if (child && typeof child === 'object' && typeof child.type === 'string') {
							cur = visitExpr(child, cur);
						}
					}
				} else if (v && typeof v === 'object' && typeof v.type === 'string') {
					cur = visitExpr(v, cur);
				}
			}
			return cur;
		};

		const visitStmt = (stmt, state) => {
			if (!stmt || state.exited) return state;
			if (stmt.type === 'BlockStatement') {
				let cur = state;
				for (const s of stmt.body ?? []) {
					cur = visitStmt(s, cur);
					if (cur.exited) break;
				}
				return cur;
			}
			if (stmt.type === 'IfStatement') {
				const testState = visitExpr(stmt.test, state);
				const c = evalCancelCondition(stmt.test, cancelState, sourceCode);
				const cons = visitStmt(stmt.consequent, {...testState, guarded: testState.guarded || c.whenTrue});
				const alt = stmt.alternate
					? visitStmt(stmt.alternate, {...testState, guarded: testState.guarded || c.whenFalse})
					: {...testState, guarded: testState.guarded || c.whenFalse, exited: false};
				return mergeStates(cons, alt);
			}
			if (stmt.type === 'TryStatement') {
				const tryHasAwait = subtreeHasAwait(stmt.block);
				const myExits = stmt.finalizer ? [] : null;
				if (myExits) tryExitsStack.push(myExits);
				const blkState = visitStmt(stmt.block, state);
				// `catch` / `finally` run even when aborted, so abortProtected does not shield them unless guarded!
				const errEntry = {
					suspended: state.suspended || tryHasAwait,
					abortProtected: false,
					guarded: tryHasAwait ? false : state.guarded,
					exited: false,
				};
				const catchState = stmt.handler ? visitStmt(stmt.handler.body, errEntry) : null;
				if (myExits) tryExitsStack.pop();
				const merged = catchState ? mergeStates(blkState, catchState) : blkState;
				if (stmt.finalizer) {
					const exitMerged = myExits.length > 0 ? mergeStateList(myExits) : null;
					const finCandidates = [];
					if (!merged.exited) finCandidates.push(merged);
					if (exitMerged) finCandidates.push(exitMerged);
					const finMerged =
						finCandidates.length > 0
							? mergeStateList(finCandidates)
							: {suspended: merged.suspended, abortProtected: false, guarded: merged.guarded, exited: false};
					const finUnion = visitStmt(stmt.finalizer, {
						suspended: finMerged.suspended,
						abortProtected: false,
						guarded: finMerged.guarded,
						exited: false,
					});
					if (exitMerged && tryExitsStack.length > 0) {
						let finExit = finUnion;
						if (exitMerged.suspended !== finMerged.suspended || exitMerged.guarded !== finMerged.guarded) {
							const prevLen = results.length;
							finExit = visitStmt(stmt.finalizer, {
								suspended: exitMerged.suspended,
								abortProtected: false,
								guarded: exitMerged.guarded,
								exited: false,
							});
							results.length = prevLen;
						}
						if (!finExit.exited) {
							tryExitsStack.at(-1).push({...finExit, exited: false});
						}
					}
					if (merged.exited) {
						return {...finUnion, exited: true};
					}
					if (!exitMerged || (merged.suspended === finMerged.suspended && merged.guarded === finMerged.guarded)) {
						return finUnion;
					}
					const prevLen = results.length;
					const finFallthrough = visitStmt(stmt.finalizer, {
						suspended: merged.suspended,
						abortProtected: false,
						guarded: merged.guarded,
						exited: false,
					});
					results.length = prevLen;
					return finFallthrough;
				}
				return merged;
			}
			if (
				stmt.type === 'WhileStatement' ||
				stmt.type === 'DoWhileStatement' ||
				stmt.type === 'ForStatement' ||
				stmt.type === 'ForOfStatement' ||
				stmt.type === 'ForInStatement'
			) {
				const isForAwait = stmt.type === 'ForOfStatement' && stmt.await === true;
				const loopSuspends = isForAwait || subtreeHasAwait(stmt);
				let cur = state;
				if (stmt.init) cur = visitStmt(stmt.init, cur);
				if (stmt.right) cur = visitExpr(stmt.right, cur);
				const rhsUsesSignal = isAbortSignalPassedInExpr(stmt.right ?? stmt.test, cancelState.abortCtrlVars, sourceCode);
				const forAwaitAbortSafe =
					isForAwait && !subtreeHasAwait(stmt.body) && rhsUsesSignal && (!cur.suspended || cur.abortProtected);
				const loopEntry = loopSuspends
					? {
							suspended: true,
							abortProtected: forAwaitAbortSafe,
							guarded: false,
							exited: false,
						}
					: cur;
				if (stmt.left) visitExpr(stmt.left, loopEntry);
				if (stmt.test) visitExpr(stmt.test, loopEntry);
				if (stmt.update) visitExpr(stmt.update, loopEntry);
				const frame = {kind: 'loop', breaks: [], continues: []};
				ctrlStack.push(frame);
				const bodyOut = visitStmt(stmt.body, loopEntry);
				ctrlStack.pop();
				const zeroIterState = isForAwait
					? {
							suspended: true,
							abortProtected: false,
							guarded: false,
							exited: false,
						}
					: cur;
				const postCandidates = stmt.type === 'DoWhileStatement' ? [] : [zeroIterState];
				if (!bodyOut.exited) postCandidates.push(bodyOut);
				for (const br of frame.breaks) postCandidates.push(br);
				for (const ct of frame.continues) postCandidates.push(ct);
				if (postCandidates.length === 0) return {...bodyOut, exited: true};
				return mergeStateList(postCandidates);
			}
			if (stmt.type === 'SwitchStatement') {
				const discState = visitExpr(stmt.discriminant, state);
				const hasDefault = (stmt.cases ?? []).some((cs) => cs.test == null);
				const frame = {kind: 'switch', breaks: []};
				ctrlStack.push(frame);
				let fallthrough = null;
				for (const cs of stmt.cases ?? []) {
					if (cs.test) visitExpr(cs.test, discState);
					let cur = fallthrough
						? mergeStates(fallthrough, {...discState, exited: false})
						: {...discState, exited: false};
					for (const s of cs.consequent ?? []) {
						cur = visitStmt(s, cur);
						if (cur.exited) break;
					}
					fallthrough = cur.exited ? null : cur;
				}
				ctrlStack.pop();
				const postCandidates = [...frame.breaks];
				if (fallthrough) postCandidates.push(fallthrough);
				if (!hasDefault) postCandidates.push({...discState, exited: false});
				if (postCandidates.length === 0) return {...discState, exited: true};
				return mergeStateList(postCandidates);
			}
			if (stmt.type === 'BreakStatement' && !stmt.label && ctrlStack.length > 0) {
				ctrlStack.at(-1).breaks.push({...state, exited: false});
				return {...state, exited: true};
			}
			if (stmt.type === 'ContinueStatement' && !stmt.label) {
				for (let k = ctrlStack.length - 1; k >= 0; k--) {
					if (ctrlStack[k].kind === 'loop') {
						ctrlStack[k].continues.push({...state, exited: false});
						break;
					}
				}
				return {...state, exited: true};
			}
			if (stmt.type === 'VariableDeclaration') {
				let cur = state;
				for (const d of stmt.declarations ?? []) {
					if (d.init) cur = visitExpr(d.init, cur);
				}
				return cur;
			}
			if (stmt.type === 'ExpressionStatement') {
				return visitExpr(stmt.expression, state);
			}
			if (stmt.type === 'ReturnStatement' || stmt.type === 'ThrowStatement') {
				const next = stmt.argument ? visitExpr(stmt.argument, state) : state;
				if (tryExitsStack.length > 0) tryExitsStack.at(-1).push({...next, exited: false});
				return {...next, exited: true};
			}
			return state;
		};

		const initState = {suspended: initialSuspended, abortProtected: initialAbortSafe, guarded: false, exited: false};
		if (root.type === 'BlockStatement') visitStmt(root, initState);
		else visitExpr(root, initState);
	};

	traverseAst(effectFnNode.body, (n) => {
		if (n.type === 'CallExpression') {
			const callee = unwrapTsExpr(n.callee);
			if (
				callee?.type === 'MemberExpression' &&
				!callee.computed &&
				callee.property?.type === 'Identifier' &&
				(callee.property.name === 'then' || callee.property.name === 'catch' || callee.property.name === 'finally')
			) {
				const method = callee.property.name;
				const rootExpr = findPromiseChainRootExpr(n);
				const chainSignalOk =
					method === 'then' && isAbortSignalPassedInExpr(rootExpr, cancelState.abortCtrlVars, sourceCode);
				for (let argIdx = 0; argIdx < (n.arguments?.length ?? 0); argIdx++) {
					const arg = n.arguments[argIdx];
					const target = resolveSetterCallable(arg, stateSetterNames, sourceCode);
					if (!target) continue;
					// AbortController.abort() rejects the promise and runs the rejection handler (.then(_, onReject) / .catch / .finally).
					const resolveSignalOk = method === 'then' && argIdx === 0 && chainSignalOk;
					if (target.kind === 'direct-setter') {
						if (!resolveSignalOk && target.node.loc?.start.line) {
							results.push({
								setter: target.name,
								via: `.${method}()`,
								line: target.node.loc.start.line,
								col: (target.node.loc.start.column ?? 0) + 1,
							});
						}
					} else {
						walkWithCancel(target.fn.body ?? target.fn, `.${method}()`, true, resolveSignalOk);
					}
				}
			}
		}
		if (n !== effectFnNode && isFunctionNode(n) && n.async) {
			walkWithCancel(n.body ?? n, 'await', false, false);
		}
	});

	return results;
}

function collectEnclosingClassMethodsForWeb(node, parentMap) {
	let anc = parentMap.get(node) ?? node.parent;
	while (anc && anc.type !== 'ClassBody') anc = parentMap.get(anc) ?? anc.parent;
	if (anc?.type !== 'ClassBody') return null;
	const methods = new Map();
	for (const el of anc.body ?? []) {
		if (
			(el.type === 'MethodDefinition' || el.type === 'PropertyDefinition') &&
			!el.computed &&
			el.key?.type === 'Identifier'
		) {
			const valFn = unwrapTsExpr(el.value);
			if (isFunctionNode(valFn)) {
				methods.set(el.key.name, valFn);
			}
		}
	}
	return methods;
}

function findDirectHttpInMapCallback(mapCallbackNode, sourceCode, classMethods = null, visitedFns = new Set()) {
	let found = null;
	const root = mapCallbackNode.body ?? mapCallbackNode;
	// Concise arrow returning an uninvoked closure (`id => () => fetch(id)`) performs no immediate I/O during `.map`.
	if (isFunctionNode(root)) return null;
	traverseAst(root, (n) => {
		if (found) return false;
		if (n !== root && isFunctionNode(n)) return false;
		if (n.type !== 'CallExpression') return undefined;
		const callee = unwrapTsExpr(n.callee);
		if (isFunctionNode(callee) && !visitedFns.has(callee)) {
			visitedFns.add(callee);
			const sub = findDirectHttpInMapCallback(callee, sourceCode, classMethods, visitedFns);
			if (sub) {
				found = sub;
				return false;
			}
		}
		if (
			callee?.type === 'MemberExpression' &&
			!callee.computed &&
			callee.property?.type === 'Identifier' &&
			PROMISE_CHAIN_METHODS.has(callee.property.name)
		) {
			for (const arg of n.arguments ?? []) {
				const cb = unwrapTsExpr(arg);
				if (isFunctionNode(cb) && !visitedFns.has(cb)) {
					visitedFns.add(cb);
					const sub = findDirectHttpInMapCallback(cb, sourceCode, classMethods, visitedFns);
					if (sub) {
						found = sub;
						return false;
					}
				}
			}
		}
		if (callee?.type === 'Identifier') {
			if (callee.name === 'fetch') {
				found = 'fetch()';
				return false;
			}
			const helper = sourceCode ? resolveSameFileCallableFromIdentifier(callee, sourceCode) : null;
			if (helper && !visitedFns.has(helper)) {
				visitedFns.add(helper);
				const sub = findDirectHttpInMapCallback(helper, sourceCode, classMethods, visitedFns);
				if (sub) {
					found = sub;
					return false;
				}
			}
		}
		if (callee?.type === 'MemberExpression' && !callee.computed && callee.property?.type === 'Identifier') {
			const obj = unwrapTsExpr(callee.object);
			const mName = callee.property.name;
			if (obj?.type === 'ThisExpression' && classMethods?.has(mName)) {
				const helper = classMethods.get(mName);
				if (helper && !visitedFns.has(helper)) {
					visitedFns.add(helper);
					const sub = findDirectHttpInMapCallback(helper, sourceCode, classMethods, visitedFns);
					if (sub) {
						found = sub;
						return false;
					}
				}
			}
			if (DIRECT_HTTP_METHOD_RE.test(mName) && obj?.type === 'Identifier' && DIRECT_HTTP_OBJ_RE.test(obj.name)) {
				found = `${obj.name}.${mName}()`;
				return false;
			}
		}
		return undefined;
	});
	return found;
}

function isClassExtendingLexicalNode(classNode) {
	const sup = classNode?.superClass ? identName(classNode.superClass) : '';
	return Boolean(sup && /Node$/.test(sup));
}

function isSynchronousCallSiteForHelper(identNode, parentMap) {
	const p = logicalParent(identNode, parentMap);
	if (p?.type === 'CallExpression' && p.callee === identNode) return true;
	if (p?.type === 'CallExpression' && p.arguments?.includes(identNode)) {
		const m = identName(unwrapTsExpr(p.callee));
		if (m && SYNC_ARRAY_CALLBACK_METHODS.has(m)) return true;
		const activeArgIdx = m ? LEXICAL_ACTIVE_CALLBACK_ARG_INDEX.get(m) : undefined;
		if (activeArgIdx !== undefined && p.arguments[activeArgIdx] === identNode) return true;
	}
	return false;
}

function isInsideLexicalEditorContext(node, parentMap, sourceCode, seenFns = new Set()) {
	let targetInFn = node;
	let cur = parentMap.get(node) ?? node.parent;
	while (cur) {
		if (cur.type === 'MethodDefinition') {
			const classBody = parentMap.get(cur) ?? cur.parent;
			const classNode = classBody ? (parentMap.get(classBody) ?? classBody.parent) : null;
			return isClassExtendingLexicalNode(classNode);
		}
		if (isCoreFunctionNode(cur)) {
			let fnName = cur.id?.type === 'Identifier' ? cur.id.name : null;
			const p = parentMap.get(cur) ?? cur.parent;
			if (!fnName) {
				if (p?.type === 'VariableDeclarator' && p.id?.type === 'Identifier') {
					fnName = p.id.name;
				} else if (p?.type === 'Property' && p.key?.type === 'Identifier') {
					fnName = p.key.name;
				}
			}
			if (fnName?.startsWith('$') || (p?.type === 'Property' && fnName === 'editorState')) {
				return true;
			}
			// Lexical active callbacks/synchronous helpers run synchronously and end when an `async` body awaits.
			if (cur.async && lexicalAsyncCallbackSuspendsBeforeTarget(cur, targetInFn)) {
				return false;
			}
			const fnParent = logicalParent(cur, parentMap);
			if (fnParent?.type === 'CallExpression') {
				const callee = unwrapTsExpr(fnParent.callee);
				const method = identName(callee);
				const activeArgIdx = method ? LEXICAL_ACTIVE_CALLBACK_ARG_INDEX.get(method) : undefined;
				if (activeArgIdx !== undefined && fnParent.arguments?.[activeArgIdx] === cur) {
					return true;
				}
				// Synchronous IIFE or synchronous Array helper preserves active outer editor context.
				const isSyncInline =
					unwrapTsExpr(fnParent.callee) === cur ||
					(method && SYNC_ARRAY_CALLBACK_METHODS.has(method) && fnParent.arguments?.includes(cur));
				if (isSyncInline) {
					targetInFn = fnParent;
					cur = fnParent;
					continue;
				}
			}

			// File-private helper function whose every reference in the module runs synchronously
			// inside a Lexical editor context. Never propagate across deferred boundaries (setTimeout/rAF/listeners).
			if (sourceCode && !seenFns.has(cur)) {
				const declNode = p?.type === 'VariableDeclarator' ? p : cur;
				const declContainer = parentMap.get(declNode) ?? declNode.parent;
				const isExported =
					declContainer?.type === 'ExportNamedDeclaration' ||
					declContainer?.type === 'ExportDefaultDeclaration' ||
					(declNode !== cur &&
						(parentMap.get(declContainer) ?? declContainer?.parent)?.type === 'ExportNamedDeclaration');
				if (!isExported) {
					const vars = sourceCode.getDeclaredVariables(declNode);
					const fnVar = vars[0];
					if (fnVar) {
						const nonInitRefs = fnVar.references.filter((r) => !r.init && r.identifier !== cur.id);
						if (nonInitRefs.length > 0) {
							const nextSeen = new Set(seenFns);
							nextSeen.add(cur);
							const allSafe = nonInitRefs.every((r) => {
								if (!isSynchronousCallSiteForHelper(r.identifier, parentMap)) {
									return false;
								}
								const refParent = logicalParent(r.identifier, parentMap);
								const activeArgIdx =
									refParent?.type === 'CallExpression'
										? LEXICAL_ACTIVE_CALLBACK_ARG_INDEX.get(identName(unwrapTsExpr(refParent.callee)))
										: undefined;
								if (activeArgIdx !== undefined && refParent.arguments?.[activeArgIdx] === r.identifier) {
									return true;
								}
								return isInsideLexicalEditorContext(r.identifier, parentMap, sourceCode, nextSeen);
							});
							if (allSafe) {
								return true;
							}
						}
					}
				}
			}
			// Stop propagation at any unproven function/closure boundary (e.g. registerUpdateListener, rAF, setTimeout).
			return false;
		}
		cur = parentMap.get(cur) ?? cur.parent;
	}
	return false;
}

function evalIsComposingCond(condExpr, editorName, editorVar, sourceCode) {
	const u = unwrapTsExpr(condExpr);
	if (!u) return {returnsWhenComposing: false, entersWhenNotComposing: false};
	if (u.type === 'UnaryExpression' && u.operator === '!') {
		const inner = evalIsComposingCond(u.argument, editorName, editorVar, sourceCode);
		return {
			returnsWhenComposing: inner.entersWhenNotComposing,
			entersWhenNotComposing: inner.returnsWhenComposing,
		};
	}
	if (u.type === 'LogicalExpression') {
		const l = evalIsComposingCond(u.left, editorName, editorVar, sourceCode);
		const r = evalIsComposingCond(u.right, editorName, editorVar, sourceCode);
		if (u.operator === '||') {
			return {
				returnsWhenComposing: l.returnsWhenComposing || r.returnsWhenComposing,
				entersWhenNotComposing: l.entersWhenNotComposing && r.entersWhenNotComposing,
			};
		}
		if (u.operator === '&&') {
			return {
				returnsWhenComposing: l.returnsWhenComposing && r.returnsWhenComposing,
				entersWhenNotComposing: l.entersWhenNotComposing || r.entersWhenNotComposing,
			};
		}
	}
	if (u.type === 'CallExpression') {
		const callee = unwrapTsExpr(u.callee);
		if (callee?.type === 'MemberExpression' && !callee.computed && identName(callee.property) === 'isComposing') {
			const obj = unwrapTsExpr(callee.object);
			const objMatch = editorVar
				? obj?.type === 'Identifier' && resolveScopeVariable(sourceCode, obj) === editorVar
				: Boolean(obj?.type === 'Identifier' && obj.name === editorName) || !editorName;
			if (objMatch) {
				return {returnsWhenComposing: true, entersWhenNotComposing: false};
			}
		}
	}
	return {returnsWhenComposing: false, entersWhenNotComposing: false};
}

function transformHasUnguardedMutation(targetFn, editorName, editorVar, sourceCode) {
	let sawUnguardedMutation = false;
	const checkStmtOrFn = (bodyNode, edName, edVar, visitedFns = new Set(), initialGuarded = false) => {
		const exprHasMutation = (expr, guarded) => {
			if (!expr || guarded || sawUnguardedMutation) return;
			if (isFunctionNode(expr)) return;
			if (expr.type === 'CallExpression') {
				const callee = unwrapTsExpr(expr.callee);
				const mName = identName(callee);
				const isSyncArrCb =
					callee?.type === 'MemberExpression' && !callee.computed && mName && SYNC_ARRAY_CALLBACK_METHODS.has(mName);
				for (const a of expr.arguments ?? []) {
					const uArg = unwrapTsExpr(a);
					if (isSyncArrCb && isFunctionNode(uArg)) {
						checkStmtOrFn(uArg.body ?? uArg, edName, edVar, visitedFns, guarded);
					} else {
						exprHasMutation(a, guarded);
					}
				}
				if (callee?.type === 'MemberExpression' && !callee.computed && callee.object) {
					exprHasMutation(callee.object, guarded);
				}
				if (
					callee?.type === 'MemberExpression' &&
					!callee.computed &&
					mName &&
					LEXICAL_MUTATION_METHOD_RE.test(mName)
				) {
					sawUnguardedMutation = true;
					return;
				}
				if (callee?.type === 'Identifier') {
					if (/^\$(?:insertNodes|setSelection)/.test(callee.name)) {
						sawUnguardedMutation = true;
						return;
					}
					const helper = resolveSameFileCallableFromIdentifier(callee, sourceCode);
					if (helper && !visitedFns.has(helper)) {
						visitedFns.add(helper);
						// Check if `editor` was forwarded to a parameter in `helper`.
						let subEdName = edName;
						let subEdVar = edVar;
						for (let idx = 0; idx < (expr.arguments?.length ?? 0); idx++) {
							const a = unwrapTsExpr(expr.arguments[idx]);
							const aMatches = edVar
								? a?.type === 'Identifier' && resolveScopeVariable(sourceCode, a) === edVar
								: a?.type === 'Identifier' && a.name === edName;
							if (aMatches && helper.params?.[idx]?.type === 'Identifier') {
								subEdName = helper.params[idx].name;
								subEdVar = sourceCode.getDeclaredVariables(helper.params[idx])[0] ?? null;
							}
						}
						checkStmtOrFn(helper.body ?? helper, subEdName, subEdVar, visitedFns);
					}
				}
				return;
			}
			for (const key of Object.keys(expr)) {
				if (key === 'parent' || key === 'loc' || key === 'range') continue;
				const val = expr[key];
				if (Array.isArray(val)) {
					for (const child of val) {
						if (child && typeof child === 'object' && typeof child.type === 'string') exprHasMutation(child, guarded);
					}
				} else if (val && typeof val === 'object' && typeof val.type === 'string') {
					exprHasMutation(val, guarded);
				}
			}
		};

		const walkStmt = (stmt, guarded) => {
			if (!stmt || sawUnguardedMutation) return;
			if (stmt.type === 'BlockStatement') {
				let blockGuarded = guarded;
				for (const s of stmt.body ?? []) {
					walkStmt(s, blockGuarded);
					if (s.type === 'IfStatement') {
						const c = evalIsComposingCond(s.test, edName, edVar, sourceCode);
						if (!s.alternate && statementAlwaysExits(s.consequent) && c.returnsWhenComposing) {
							blockGuarded = true;
						} else if (s.alternate && statementAlwaysExits(s.alternate) && c.entersWhenNotComposing) {
							blockGuarded = true;
						}
					}
				}
				return;
			}
			if (stmt.type === 'IfStatement') {
				exprHasMutation(stmt.test, guarded);
				const c = evalIsComposingCond(stmt.test, edName, edVar, sourceCode);
				walkStmt(stmt.consequent, guarded || c.entersWhenNotComposing);
				if (stmt.alternate) walkStmt(stmt.alternate, guarded || c.returnsWhenComposing);
				return;
			}
			if (stmt.type === 'VariableDeclaration') {
				for (const d of stmt.declarations ?? []) {
					if (d.init) exprHasMutation(d.init, guarded);
				}
				return;
			}
			if (stmt.type === 'ExpressionStatement') {
				exprHasMutation(stmt.expression, guarded);
				return;
			}
			if (stmt.type === 'ReturnStatement') {
				if (stmt.argument) exprHasMutation(stmt.argument, guarded);
				return;
			}
			if (stmt.type === 'SwitchStatement') {
				exprHasMutation(stmt.discriminant, guarded);
				for (const cs of stmt.cases ?? []) {
					if (cs.test) exprHasMutation(cs.test, guarded);
					let caseGuarded = guarded;
					for (const s of cs.consequent ?? []) {
						walkStmt(s, caseGuarded);
						if (s.type === 'IfStatement') {
							const c = evalIsComposingCond(s.test, edName, edVar, sourceCode);
							if (!s.alternate && statementAlwaysExits(s.consequent) && c.returnsWhenComposing) {
								caseGuarded = true;
							} else if (s.alternate && statementAlwaysExits(s.alternate) && c.entersWhenNotComposing) {
								caseGuarded = true;
							}
						}
					}
				}
				return;
			}
			if (
				stmt.type === 'ForOfStatement' ||
				stmt.type === 'ForInStatement' ||
				stmt.type === 'ForStatement' ||
				stmt.type === 'WhileStatement'
			) {
				walkStmt(stmt.body, guarded);
				return;
			}
			if (stmt.type === 'TryStatement') {
				walkStmt(stmt.block, guarded);
				if (stmt.handler) walkStmt(stmt.handler.body, guarded);
				if (stmt.finalizer) walkStmt(stmt.finalizer, guarded);
			}
		};

		if (bodyNode.type === 'BlockStatement') walkStmt(bodyNode, initialGuarded);
		else exprHasMutation(bodyNode, initialGuarded);
	};

	const root = targetFn.body ?? targetFn;
	checkStmtOrFn(root, editorName, editorVar);
	if (sawUnguardedMutation) return true;
	// Fallback: if transform didn't use one of the named mutation methods, require `isComposing` somewhere in transform.
	const idents = collectIdentifiersInSubtree(root, sourceCode);
	return !idents.has('isComposing');
}

function subtreeTearsDownLoopElement(subtree, elemName) {
	if (!subtree || !elemName) return false;
	let matched = false;
	traverseAst(subtree, (n) => {
		if (matched) return false;
		if (n.type !== 'CallExpression') return undefined;
		const callee = unwrapTsExpr(n.callee);
		if (callee?.type === 'Identifier' && callee.name === elemName) {
			matched = true;
			return false;
		}
		if (
			callee?.type === 'MemberExpression' &&
			!callee.computed &&
			callee.property?.type === 'Identifier' &&
			(callee.property.name === 'disconnect' ||
				callee.property.name === 'unobserve' ||
				callee.property.name === 'unsubscribe' ||
				callee.property.name === 'removeListener' ||
				callee.property.name === 'off')
		) {
			const obj = unwrapTsExpr(callee.object);
			if (obj?.type === 'Identifier' && obj.name === elemName) {
				matched = true;
				return false;
			}
		}
		return undefined;
	});
	return matched;
}

function resolveMemberOrIdentKey(exprNode, sourceCode) {
	const u = unwrapTsExpr(exprNode);
	if (!u) return null;
	if (u.type === 'Literal' && (typeof u.value === 'string' || typeof u.value === 'number')) {
		return `lit:${u.value}`;
	}
	if (u.type === 'ThisExpression') {
		return 'this';
	}
	if (u.type === 'Identifier' && sourceCode) {
		const v = resolveScopeVariable(sourceCode, u);
		return v ? `var:${getScopeVarKey(v)}` : `ident:${u.name}`;
	}
	if (u.type === 'MemberExpression' && !u.computed && u.property?.type === 'Identifier') {
		const base = resolveMemberOrIdentKey(u.object, sourceCode);
		if (base) return `member:${base}.${u.property.name}`;
	}
	return null;
}

function extractListenerEventAndHandler(callNode, sourceCode) {
	const eventKey = resolveMemberOrIdentKey(callNode.arguments?.[0], sourceCode);
	const arg1 = unwrapTsExpr(callNode.arguments?.[1]);
	let handlerKey = null;
	if (arg1) {
		if (isFunctionNode(arg1)) {
			handlerKey = 'INLINE';
		} else {
			handlerKey = resolveMemberOrIdentKey(arg1, sourceCode);
		}
	}
	return {eventKey, handlerKey};
}

function collectCleanedEffectResources(cleanupFnNodes, sourceCode) {
	const cleanedVars = new Set();
	const cleanedPropRefs = new Set();
	const cleanedListeners = [];
	const inspectedBodies = [];

	const addBodyAndHelpers = (node, seen = new Set()) => {
		if (!node) return;
		inspectedBodies.push(node);
		traverseAst(node, (n) => {
			if (n.type !== 'CallExpression') return undefined;
			const callee = unwrapTsExpr(n.callee);
			if (callee?.type === 'Identifier') {
				const fn = resolveSameFileCallableFromIdentifier(callee, sourceCode);
				if (fn && !seen.has(fn)) {
					seen.add(fn);
					addBodyAndHelpers(fn.body ?? fn, seen);
				}
			}
			return undefined;
		});
	};

	for (const cn of cleanupFnNodes) addBodyAndHelpers(cn);
	if (inspectedBodies.length === 0) return {cleanedVars, cleanedPropRefs, cleanedListeners};

	for (const body of inspectedBodies) {
		traverseAst(body, (n) => {
			if (n.type === 'ForOfStatement') {
				const right = unwrapTsExpr(n.right);
				let elemName = null;
				if (n.left?.type === 'VariableDeclaration') {
					const declId = n.left.declarations?.[0]?.id;
					if (declId?.type === 'Identifier') elemName = declId.name;
				} else if (n.left?.type === 'Identifier') {
					elemName = n.left.name;
				}
				if (elemName && subtreeTearsDownLoopElement(n.body, elemName)) {
					if (right?.type === 'Identifier') {
						const v = resolveScopeVariable(sourceCode, right);
						if (v) cleanedVars.add(v);
					} else if (
						right?.type === 'MemberExpression' &&
						!right.computed &&
						right.object?.type === 'Identifier' &&
						identName(right.property) === 'current'
					) {
						const v = resolveScopeVariable(sourceCode, right.object);
						if (v) cleanedPropRefs.add(v);
					}
				}
			}
			if (n.type !== 'CallExpression') return undefined;
			const callee = unwrapTsExpr(n.callee);
			if (callee?.type === 'Identifier') {
				const v = resolveScopeVariable(sourceCode, callee);
				if (v) cleanedVars.add(v);
			} else if (callee?.type === 'MemberExpression' && !callee.computed && callee.property?.type === 'Identifier') {
				const mName = callee.property.name;
				if (
					mName === 'disconnect' ||
					mName === 'unobserve' ||
					(mName === 'unsubscribe' && (n.arguments?.length ?? 0) === 0)
				) {
					const obj = unwrapTsExpr(callee.object);
					if (obj?.type === 'Identifier') {
						const v = resolveScopeVariable(sourceCode, obj);
						if (v) cleanedVars.add(v);
					} else if (
						obj?.type === 'MemberExpression' &&
						!obj.computed &&
						obj.object?.type === 'Identifier' &&
						identName(obj.property) === 'current'
					) {
						const v = resolveScopeVariable(sourceCode, obj.object);
						if (v) cleanedPropRefs.add(v);
					}
				} else if (
					mName === 'removeListener' ||
					mName === 'off' ||
					mName === 'removeAllListeners' ||
					(mName === 'unsubscribe' && (n.arguments?.length ?? 0) >= 2)
				) {
					const obj = unwrapTsExpr(callee.object);
					const recvVar = obj?.type === 'Identifier' ? resolveScopeVariable(sourceCode, obj) : null;
					const {eventKey, handlerKey} =
						mName === 'removeAllListeners'
							? {
									eventKey: extractListenerEventAndHandler(n, sourceCode).eventKey,
									handlerKey: null,
								}
							: extractListenerEventAndHandler(n, sourceCode);
					if (recvVar) {
						cleanedListeners.push({
							recvVar,
							isAll: mName === 'removeAllListeners',
							eventKey,
							handlerKey,
							rangeStart: n.range?.[0] ?? 0,
							rangeEnd: n.range?.[1] ?? 0,
							bodyStart: body.range?.[0] ?? 0,
							bodyEnd: body.range?.[1] ?? 0,
						});
					}
				} else if (mName === 'unsubscribe' && (n.arguments?.length ?? 0) === 1) {
					const obj = unwrapTsExpr(callee.object);
					const recvVar = obj?.type === 'Identifier' ? resolveScopeVariable(sourceCode, obj) : null;
					const {eventKey, handlerKey} = extractListenerEventAndHandler(n, sourceCode);
					if (recvVar) {
						cleanedListeners.push({
							recvVar,
							isAll: false,
							eventKey,
							handlerKey,
							rangeStart: n.range?.[0] ?? 0,
							rangeEnd: n.range?.[1] ?? 0,
							bodyStart: body.range?.[0] ?? 0,
							bodyEnd: body.range?.[1] ?? 0,
						});
					}
				} else if (mName === 'forEach') {
					const cb = unwrapTsExpr(n.arguments?.[0]);
					const p0 = isFunctionNode(cb) ? cb.params?.[0] : null;
					const elemName = p0?.type === 'Identifier' ? p0.name : null;
					if (elemName && subtreeTearsDownLoopElement(cb.body ?? cb, elemName)) {
						const obj = unwrapTsExpr(callee.object);
						if (obj?.type === 'Identifier') {
							const v = resolveScopeVariable(sourceCode, obj);
							if (v) cleanedVars.add(v);
						} else if (
							obj?.type === 'MemberExpression' &&
							!obj.computed &&
							obj.object?.type === 'Identifier' &&
							identName(obj.property) === 'current'
						) {
							const v = resolveScopeVariable(sourceCode, obj.object);
							if (v) cleanedPropRefs.add(v);
						}
					}
				}
			}
			return undefined;
		});
	}

	return {cleanedVars, cleanedPropRefs, cleanedListeners};
}

/**
 * Creates Stage 4 AST hooks for the `tyne-chat/tyne#983` `web-safety` rules.
 */
export function createWebSafetyRoadmapAstPass({
	tsIR,
	rules,
	workspaceFacts = null,
	gitRef = null,
	isBaselinePass = false,
	onUnpinnedBaselineLookup = null,
	emitProblem,
}) {
	const {sourceUnit, sourceCode, parentMap, stateSetterNames} = tsIR;
	const {source, displayFile} = sourceUnit;

	const inPersonaChannelScope = PERSONA_CHANNEL_SCOPE_FILE_RE.test(displayFile);
	const isPersonaMediaHelper =
		displayFile.endsWith('/PersonaAvatarUrls.ts') ||
		displayFile.endsWith('/PersonaTagIconUrls.ts') ||
		displayFile.endsWith('/PersonaAvatar.tsx');
	const isLexicalFile = displayFile.startsWith('src/features/lexical/');
	const isCaretAnchorsFile = displayFile.endsWith('/registerComposerCaretAnchors.ts');
	const isPillFile = isLexicalFile && /Pill\.tsx$/.test(displayFile);

	const fnStack = [];
	const hostScopeStack = []; // Component or custom hook scopes for cross-effect ref cleanup resolution
	const lexicalDollarImports = new Set();

	const findBoundReceiver = (exprNode) => {
		// A branch of a conditional (`typeof X === 'undefined' ? null : new X(cb)`) or a TypeScript wrapper
		// still binds the resource to the same target (tyne-chat/tyne#1016).
		let child = exprNode;
		let p = logicalParent(exprNode, parentMap);
		while (
			(p?.type === 'ConditionalExpression' && (p.consequent === child || p.alternate === child)) ||
			p?.type === 'TSAsExpression' ||
			p?.type === 'TSNonNullExpression' ||
			p?.type === 'TSSatisfiesExpression'
		) {
			child = p;
			p = logicalParent(p, parentMap);
		}
		if (p?.type === 'VariableDeclarator' && p.id?.type === 'Identifier') {
			return {varObj: sourceCode.getDeclaredVariables(p)[0] ?? null, isRef: false};
		}
		if (p?.type === 'ArrayExpression') {
			const arrParent = logicalParent(p, parentMap);
			if (arrParent?.type === 'VariableDeclarator' && arrParent.id?.type === 'Identifier') {
				return {varObj: sourceCode.getDeclaredVariables(arrParent)[0] ?? null, isRef: false};
			}
		}
		if (
			p?.type === 'CallExpression' &&
			p.callee?.type === 'MemberExpression' &&
			!p.callee.computed &&
			identName(p.callee.property) === 'push'
		) {
			const obj = unwrapTsExpr(p.callee.object);
			if (obj?.type === 'Identifier') {
				return {varObj: resolveScopeVariable(sourceCode, obj), isRef: false};
			}
		}
		if (p?.type === 'AssignmentExpression' && p.operator === '=') {
			const l = unwrapTsExpr(p.left);
			if (l?.type === 'Identifier') {
				return {varObj: resolveScopeVariable(sourceCode, l), isRef: false};
			}
			if (
				l?.type === 'MemberExpression' &&
				!l.computed &&
				l.object?.type === 'Identifier' &&
				identName(l.property) === 'current'
			) {
				return {varObj: resolveScopeVariable(sourceCode, l.object), isRef: true};
			}
		}
		return null;
	};

	const enter = (node) => {
		const line = node.loc?.start.line;
		const col = (node.loc?.start.column ?? 0) + 1;
		const parent = logicalParent(node, parentMap);

		if (
			node.type === 'ImportDeclaration' &&
			node.importKind !== 'type' &&
			typeof node.source?.value === 'string' &&
			(node.source.value === 'lexical' ||
				node.source.value.startsWith('@lexical/') ||
				node.source.value.includes('/features/lexical/'))
		) {
			for (const spec of node.specifiers ?? []) {
				if (
					spec.type === 'ImportSpecifier' &&
					spec.importKind !== 'type' &&
					spec.local?.type === 'Identifier' &&
					LEXICAL_STATE_BOUND_DOLLAR_RE.test(spec.local.name)
				) {
					lexicalDollarImports.add(spec.local.name);
				}
			}
		}

		if (isCoreFunctionNode(node)) {
			const fnIR = tsIR.functionIRMap.get(node);
			const isEffect = fnIR?.hookCall?.hook === 'useEffect' || fnIR?.hookCall?.hook === 'useLayoutEffect';
			const isHostCompOrHook =
				hostScopeStack.length === 0 &&
				Boolean(fnIR?.isTopComp || fnIR?.isObs || (fnIR?.name && /^(?:[A-Z]|use[A-Z])/.test(fnIR.name)));
			const exprReturnsCleanup =
				isEffect && node.body && node.body.type !== 'BlockStatement' && isCleanupReturningExpr(node.body, sourceCode);
			const exprCleanupNodes = exprReturnsCleanup ? [node.body] : [];
			const state = {
				node,
				fnIR,
				isEffect,
				isHostCompOrHook,
				hasCleanupReturn: exprReturnsCleanup,
				cleanupNodes: [...exprCleanupNodes],
				cleanupFnNodes: [...exprCleanupNodes],
				returnedCleanupVars: new Set(),
				extraEffectResources: [],
				inDecorateMethod:
					parent?.type === 'MethodDefinition' && parent.key?.type === 'Identifier' && parent.key.name === 'decorate',
			};
			fnStack.push(state);
			if (isHostCompOrHook) {
				hostScopeStack.push({
					node,
					timerRefAssignments: [],
					effectCleanupNodes: [],
					effectCleanupCallbacks: [],
				});
			}
			if (exprCleanupNodes.length > 0) {
				hostScopeStack.at(-1)?.effectCleanupNodes.push(...exprCleanupNodes);
			}
		}

		const curFn = fnStack.at(-1);
		const curHost = hostScopeStack.at(-1);

		// Track direct cleanup returns in useEffect / useLayoutEffect.
		if (curFn?.isEffect && node.type === 'ReturnStatement' && node.argument) {
			let anc = parentMap.get(node) ?? node.parent;
			while (anc && !isCoreFunctionNode(anc)) anc = parentMap.get(anc) ?? anc.parent;
			if (anc === curFn.node && isCleanupReturningExpr(node.argument, sourceCode)) {
				curFn.hasCleanupReturn = true;
				curFn.cleanupNodes.push(node.argument);
				curHost?.effectCleanupNodes.push(node.argument);
				const argU = unwrapTsExpr(node.argument);
				if (isFunctionNode(argU)) {
					curFn.cleanupFnNodes.push(argU);
				} else if (argU?.type === 'Identifier') {
					const helper = resolveSameFileCallableFromIdentifier(argU, sourceCode);
					if (helper) {
						curFn.cleanupFnNodes.push(helper);
						// The timer-ref check reads the helper's body, not the returned name (tyne-chat/tyne#1016).
						curHost?.effectCleanupNodes.push(helper);
					} else {
						const callback = useCallbackFunctionOf(argU, sourceCode);
						if (callback) curHost?.effectCleanupCallbacks.push(callback);
						const retVar = resolveScopeVariable(sourceCode, argU);
						if (retVar) curFn.returnedCleanupVars.add(retVar);
					}
				}
			}
		}

		// Expanded `effect-missing-cleanup`: DOM observers, `.subscribe()`/`.addListener()`, and `ref.current = setTimeout(...)`.
		if (rules.has('effect-missing-cleanup') && curFn?.isEffect && line) {
			if (
				node.type === 'NewExpression' &&
				node.callee?.type === 'Identifier' &&
				OBSERVER_CTOR_NAMES.has(node.callee.name)
			) {
				curFn.extraEffectResources.push({
					kind: `new ${node.callee.name}`,
					symbol: node.callee.name,
					bound: findBoundReceiver(node),
					receiverVar: null,
					directlyReturned: false,
					line,
					col,
					enclosing: tsIR.enclosingSymbol(node),
				});
			}
			if (node.type === 'CallExpression') {
				const callee = unwrapTsExpr(node.callee);
				if (
					callee?.type === 'MemberExpression' &&
					!callee.computed &&
					callee.property?.type === 'Identifier' &&
					(callee.property.name === 'subscribe' || callee.property.name === 'addListener')
				) {
					const directRet = parent?.type === 'ReturnStatement' || (parent === curFn.node && curFn.node.body === node);
					const recvObj = unwrapTsExpr(callee.object);
					const recvVar = recvObj?.type === 'Identifier' ? resolveScopeVariable(sourceCode, recvObj) : null;
					const listenerMeta =
						callee.property.name === 'addListener' ||
						(callee.property.name === 'subscribe' && (node.arguments?.length ?? 0) >= 2)
							? extractListenerEventAndHandler(node, sourceCode)
							: null;
					curFn.extraEffectResources.push({
						kind: `.${callee.property.name}`,
						symbol: `${callee.property.name}()`,
						bound: findBoundReceiver(node),
						receiverVar: recvVar,
						hasEventHandlerArgs: Boolean(listenerMeta),
						eventKey: listenerMeta?.eventKey ?? null,
						handlerKey: listenerMeta?.handlerKey ?? null,
						regNode: node,
						regRangeStart: node.range?.[0] ?? 0,
						regRangeEnd: node.range?.[1] ?? 0,
						directlyReturned: Boolean(directRet),
						line,
						col,
						enclosing: tsIR.enclosingSymbol(node),
					});
				}
			}
			if (
				node.type === 'AssignmentExpression' &&
				node.operator === '=' &&
				node.left?.type === 'MemberExpression' &&
				!node.left.computed &&
				node.left.object?.type === 'Identifier' &&
				node.left.property?.type === 'Identifier' &&
				node.left.property.name === 'current' &&
				isSetTimeoutCall(unwrapTsExpr(node.right))
			) {
				const refIdent = node.left.object;
				const refVar = resolveScopeVariable(sourceCode, refIdent);
				if (curHost) {
					curHost.timerRefAssignments.push({
						refName: refIdent.name,
						refVar,
						effectState: curFn,
						line,
						col,
						enclosing: tsIR.enclosingSymbol(node),
					});
				}
			}
		}

		// Rule: web-unbounded-parallel-io
		if (
			rules.has('web-unbounded-parallel-io') &&
			node.type === 'CallExpression' &&
			node.callee?.type === 'MemberExpression' &&
			!node.callee.computed &&
			node.callee.object?.type === 'Identifier' &&
			node.callee.object.name === 'Promise' &&
			node.callee.property?.type === 'Identifier' &&
			(node.callee.property.name === 'all' || node.callee.property.name === 'allSettled') &&
			line
		) {
			const arg0 = resolveImmutableArrayExprFromArg(node.arguments?.[0], sourceCode);
			if (
				arg0?.type === 'CallExpression' &&
				arg0.callee?.type === 'MemberExpression' &&
				!arg0.callee.computed &&
				arg0.callee.property?.type === 'Identifier' &&
				arg0.callee.property.name === 'map'
			) {
				const isExplicitlyBounded = exprIsExplicitlyBoundedSlice(arg0.callee.object, sourceCode);
				let mapCb = unwrapTsExpr(arg0.arguments?.[0]);
				let directTearOffHttpDesc = null;
				if (!isExplicitlyBounded && mapCb?.type === 'Identifier') {
					if (mapCb.name === 'fetch') {
						directTearOffHttpDesc = 'fetch()';
					} else {
						mapCb = resolveSameFileCallableFromIdentifier(mapCb, sourceCode) ?? mapCb;
					}
				} else if (
					!isExplicitlyBounded &&
					mapCb?.type === 'MemberExpression' &&
					!mapCb.computed &&
					mapCb.property?.type === 'Identifier'
				) {
					const obj = unwrapTsExpr(mapCb.object);
					const propName = mapCb.property.name;
					if (obj?.type === 'ThisExpression') {
						let anc = parentMap.get(node) ?? node.parent;
						while (anc && anc.type !== 'ClassBody') anc = parentMap.get(anc) ?? anc.parent;
						if (anc?.type === 'ClassBody') {
							for (const el of anc.body ?? []) {
								if (
									(el.type === 'MethodDefinition' || el.type === 'PropertyDefinition') &&
									!el.computed &&
									el.key?.type === 'Identifier' &&
									el.key.name === propName
								) {
									const valFn = unwrapTsExpr(el.value);
									if (isFunctionNode(valFn)) {
										mapCb = valFn;
										break;
									}
								}
							}
						}
					} else if (
						obj?.type === 'Identifier' &&
						DIRECT_HTTP_OBJ_RE.test(obj.name) &&
						DIRECT_HTTP_METHOD_RE.test(propName)
					) {
						directTearOffHttpDesc = `${obj.name}.${propName}()`;
					}
				}
				if (!isExplicitlyBounded && (directTearOffHttpDesc || isFunctionNode(mapCb))) {
					const classMethods = collectEnclosingClassMethodsForWeb(node, parentMap);
					const httpDesc = directTearOffHttpDesc ?? findDirectHttpInMapCallback(mapCb, sourceCode, classMethods);
					if (httpDesc) {
						emitProblem(
							'web-unbounded-parallel-io',
							line,
							col,
							`unbounded \`Promise.${node.callee.property.name}(...map(...))\` over \`${httpDesc}\` risks tripping the 50 req/s global rate limit (batch or bound concurrency; tyne-chat/tyne#886)`,
							{enclosing: tsIR.enclosingSymbol(node), symbol: httpDesc, target: `Promise.${node.callee.property.name}`},
						);
					}
				}
			}
		}

		// Rule: synced-field-proto-parity
		if (
			rules.has('synced-field-proto-parity') &&
			node.type === 'CallExpression' &&
			identName(node.callee) === 'makeSyncedField' &&
			node.arguments?.length >= 2 &&
			line
		) {
			const configArg = unwrapTsExpr(node.arguments[1]);
			if (configArg?.type === 'ObjectExpression' && workspaceFacts) {
				let schemaIdent = null;
				let toMessageNode = null;
				let applyMessageNode = null;
				for (const prop of configArg.properties ?? []) {
					if (prop.type !== 'Property' || prop.computed) continue;
					const keyName = identName(prop.key);
					if (keyName === 'schema') {
						const val = unwrapTsExpr(prop.value);
						if (val?.type === 'Identifier' && val.name.endsWith('Schema')) {
							schemaIdent = val.name;
						}
					} else if (keyName === 'toMessage') {
						toMessageNode = prop.value;
					} else if (keyName === 'applyMessage') {
						applyMessageNode = prop.value;
					}
				}
				if (schemaIdent && toMessageNode && applyMessageNode) {
					const protoMessageName = schemaIdent.slice(0, -'Schema'.length);
					const protoMsg = workspaceFacts
						.getProtoMessagesMap({gitRef, isBaselinePass, onUnpinnedBaselineLookup})
						.get(protoMessageName);
					if (protoMsg && protoMsg.fields.length > 0) {
						const collectCodecKeys = (codecNode, forWrite) => {
							const keys = forWrite
								? collectWriteKeysInSubtree(codecNode, sourceCode)
								: collectIdentifiersInSubtree(codecNode, sourceCode);
							const {importedCalls} = resolveImportedCodecCall(codecNode, sourceCode);
							for (const imp of importedCalls) {
								const opts = {gitRef, isBaselinePass, onUnpinnedBaselineLookup};
								const extKeys = forWrite
									? workspaceFacts.getExportedWebCodecWriteKeys(displayFile, imp.specifier, imp.exportName, opts)
									: workspaceFacts.getExportedWebCodecIdents(displayFile, imp.specifier, imp.exportName, opts);
								if (extKeys) {
									for (const name of extKeys) keys.add(name);
								}
							}
							return keys;
						};
						const toMsgIdents = collectCodecKeys(toMessageNode, true);
						const applyMsgIdents = collectCodecKeys(applyMessageNode, false);
						for (const f of protoMsg.fields) {
							const inTo = toMsgIdents.has(f.camelName);
							const inApply = applyMsgIdents.has(f.camelName);
							if (!inTo || !inApply) {
								let missingWhere = 'applyMessage';
								if (!inTo && !inApply) {
									missingWhere = 'toMessage/applyMessage';
								} else if (!inTo) {
									missingWhere = 'toMessage';
								}
								emitProblem(
									'synced-field-proto-parity',
									line,
									col,
									`\`makeSyncedField(${schemaIdent})\` omits protobuf field \`${protoMessageName}.${f.protoName}\` (\`${f.camelName}\`, tag ${f.number}) in \`${missingWhere}\`, silently wiping it on web saves (\`fluxer_common/js/fluxer-schema/AGENTS.md\`)`,
									{
										enclosing: tsIR.enclosingSymbol(node),
										symbol: `${protoMessageName}.${f.camelName}`,
										target: schemaIdent,
									},
								);
							}
						}
					}
				}
			}
		}

		// Rule: lexical-transform-ime-guard
		if (
			rules.has('lexical-transform-ime-guard') &&
			isLexicalFile &&
			!isCaretAnchorsFile &&
			node.type === 'CallExpression' &&
			node.callee?.type === 'MemberExpression' &&
			!node.callee.computed &&
			node.callee.property?.type === 'Identifier' &&
			node.callee.property.name === 'registerNodeTransform' &&
			node.arguments?.length >= 2 &&
			line
		) {
			const rawCb = unwrapTsExpr(node.arguments[1]);
			let targetFn = null;
			if (rawCb?.type === 'Identifier') {
				targetFn = resolveSameFileCallableFromIdentifier(rawCb, sourceCode);
			} else if (isFunctionNode(rawCb)) {
				targetFn = rawCb;
			}
			if (targetFn) {
				const edObj = unwrapTsExpr(node.callee.object);
				const edName = edObj?.type === 'Identifier' ? edObj.name : '';
				const edVar = edObj?.type === 'Identifier' ? resolveScopeVariable(sourceCode, edObj) : null;
				if (transformHasUnguardedMutation(targetFn, edName, edVar, sourceCode)) {
					emitProblem(
						'lexical-transform-ime-guard',
						line,
						col,
						'`registerNodeTransform(...)` callback mutates without a dominating `editor.isComposing()` guard, risking IME composition corruption (`lexical/AGENTS.md`)',
						{enclosing: tsIR.enclosingSymbol(node), symbol: 'registerNodeTransform', target: 'isComposing'},
					);
				}
			}
		}

		// Rule: lexical-dollar-and-pill-hygiene
		if (rules.has('lexical-dollar-and-pill-hygiene') && line) {
			if (
				node.type === 'CallExpression' &&
				node.callee?.type === 'Identifier' &&
				lexicalDollarImports.has(node.callee.name)
			) {
				const calleeVar = resolveScopeVariable(sourceCode, node.callee);
				const isImportedLexicalHelper = Boolean(calleeVar?.defs?.some((d) => d.type === 'ImportBinding'));
				if (isImportedLexicalHelper && !isInsideLexicalEditorContext(node, parentMap, sourceCode)) {
					emitProblem(
						'lexical-dollar-and-pill-hygiene',
						line,
						col,
						`Lexical helper \`${node.callee.name}()\` called outside \`editor.update\` / \`editor.read\` / \`editorState.read\` / \`$\`-function (\`lexical/AGENTS.md\`, tyne-chat/tyne#121)`,
						{enclosing: tsIR.enclosingSymbol(node), symbol: node.callee.name, target: node.callee.name},
					);
				}
			}

			const inDecorateOrPillRender =
				Boolean(curFn?.inDecorateMethod) || Boolean(isPillFile && curFn?.fnIR?.runsInRender);
			if (inDecorateOrPillRender) {
				if (node.type === 'CallExpression') {
					const callee = unwrapTsExpr(node.callee);
					const isFetch = callee?.type === 'Identifier' && callee.name === 'fetch';
					const isHttp =
						callee?.type === 'MemberExpression' &&
						!callee.computed &&
						callee.property?.type === 'Identifier' &&
						DIRECT_HTTP_METHOD_RE.test(callee.property.name) &&
						callee.object?.type === 'Identifier' &&
						DIRECT_HTTP_OBJ_RE.test(callee.object.name);
					if (isFetch || isHttp) {
						const desc = isFetch ? 'fetch()' : `${callee.object.name}.${callee.property.name}()`;
						emitProblem(
							'lexical-dollar-and-pill-hygiene',
							line,
							col,
							`direct network call \`${desc}\` inside Lexical \`decorate()\` / pill render fires on every node re-render or hydrate (\`lexical/AGENTS.md\`)`,
							{enclosing: tsIR.enclosingSymbol(node), symbol: desc, target: desc},
						);
					}
				}
				if (node.type === 'AssignmentExpression' && node.left?.type === 'MemberExpression' && !node.left.computed) {
					const storeResolved = tsIR.resolveStoreVar(node.left.object);
					if (storeResolved) {
						const prop = identName(node.left.property);
						emitProblem(
							'lexical-dollar-and-pill-hygiene',
							line,
							col,
							`MobX store write \`${storeResolved.storeName}.${prop} = ...\` inside Lexical \`decorate()\` / pill render (\`lexical/AGENTS.md\`)`,
							{
								enclosing: tsIR.enclosingSymbol(node),
								symbol: `${storeResolved.storeName}.${prop}`,
								target: storeResolved.storeName,
							},
						);
					}
				}
			}
		}

		// Rule: web-persona-hygiene
		if (rules.has('web-persona-hygiene') && line) {
			if (node.type === 'MemberExpression' && !node.computed && node.property?.type === 'Identifier') {
				const prop = node.property.name;
				const resolvedStore = tsIR.resolveStoreVar(node.object);
				if (resolvedStore?.storeName === 'PersonaStore') {
					if (inPersonaChannelScope && (prop === 'activePersona' || prop === 'activePersonaId')) {
						emitProblem(
							'web-persona-hygiene',
							line,
							col,
							`\`PersonaStore.${prop}\` in channel/composer/signal module ignores per-channel persona scope (use \`PersonaStore.latchedPersonaFor(channelId)\`; \`persona/AGENTS.md\`)`,
							{enclosing: tsIR.enclosingSymbol(node), symbol: `PersonaStore.${prop}`, target: prop},
						);
					}
					if (
						prop === 'matchOutgoingMessage' &&
						parent?.type === 'CallExpression' &&
						unwrapTsExpr(parent.callee) === node &&
						(curFn?.fnIR?.runsInRender || curFn?.fnIR?.runsInMemo)
					) {
						emitProblem(
							'web-persona-hygiene',
							line,
							col,
							'`PersonaStore.matchOutgoingMessage()` mutates selection and usage counts during render/memo (use `previewOutgoingContent` or `getEffectivePersonaForText`; `persona/AGENTS.md`)',
							{
								enclosing: tsIR.enclosingSymbol(node),
								symbol: 'PersonaStore.matchOutgoingMessage',
								target: 'matchOutgoingMessage',
							},
						);
					}
				}
			}

			if (!isPersonaMediaHelper && node.type === 'TemplateLiteral' && node.expressions?.length > 0) {
				const rawQuasis = node.quasis.map((q) => q.value?.raw ?? '').join('');
				if (rawQuasis.includes('/avatars/') || rawQuasis.includes('/banners/')) {
					const exprSrc = node.expressions.map((e) => source.slice(spanStart(e), spanEnd(e))).join(' ');
					if (/\b(?:persona|subprofile|tagIcon|displayTag)\b/i.test(exprSrc)) {
						emitProblem(
							'web-persona-hygiene',
							line,
							col,
							'manual persona media URL template bypasses `PERSONA_ASSET_HASH` validation (use `personaAvatarUrls`, `personaTagIconUrls`, or `<PersonaAvatar>`; `persona/AGENTS.md`)',
							{
								enclosing: tsIR.enclosingSymbol(node),
								symbol: 'personaMediaUrl',
								target: rawQuasis.includes('/banners/') ? '/banners/' : '/avatars/',
							},
						);
					}
				}
			}
		}
	};

	const leave = (node) => {
		if (!isCoreFunctionNode(node)) return;
		const popped = fnStack.pop();
		if (!popped) return;

		if (popped.isEffect) {
			if (rules.has('effect-missing-cleanup') && popped.extraEffectResources.length > 0) {
				const hookName = popped.fnIR.hookCall.hook;
				const {cleanedVars, cleanedPropRefs, cleanedListeners} = collectCleanedEffectResources(
					popped.cleanupFnNodes,
					sourceCode,
				);
				const handlerWrites = [];
				for (const scanRoot of [popped.node, ...popped.cleanupFnNodes]) {
					if (!scanRoot) continue;
					traverseAst(scanRoot, (wn) => {
						if (wn.type === 'AssignmentExpression') {
							const k = resolveMemberOrIdentKey(wn.left, sourceCode);
							if (k) handlerWrites.push({key: k, pos: wn.range?.[0] ?? 0, node: wn});
						} else if (wn.type === 'UpdateExpression') {
							const k = resolveMemberOrIdentKey(wn.argument, sourceCode);
							if (k) handlerWrites.push({key: k, pos: wn.range?.[0] ?? 0, node: wn});
						}
						return undefined;
					});
				}
				const isWriteUnreachableFromReg = (regNode, writeNode) => {
					if (!regNode || !writeNode) return false;
					const regChain = new Map();
					let cur = regNode;
					let p = parentMap.get(cur) ?? cur.parent;
					while (p) {
						if (p.type === 'IfStatement') {
							if (cur === p.consequent) regChain.set(p, 'consequent');
							else if (cur === p.alternate) regChain.set(p, 'alternate');
							if (
								(cur === p.consequent || cur === p.alternate) &&
								statementAlwaysExits(cur) &&
								(writeNode.range?.[0] ?? 0) >= (p.range?.[1] ?? 0)
							) {
								return true;
							}
						} else if (p.type === 'ConditionalExpression') {
							if (cur === p.consequent) regChain.set(p, 'consequent');
							else if (cur === p.alternate) regChain.set(p, 'alternate');
						}
						if (p === popped.node) break;
						cur = p;
						p = parentMap.get(cur) ?? cur.parent;
					}
					cur = writeNode;
					p = parentMap.get(cur) ?? cur.parent;
					while (p) {
						const regArm = regChain.get(p);
						if (regArm) {
							if (regArm === 'consequent' && cur === p.alternate) return true;
							if (regArm === 'alternate' && cur === p.consequent) return true;
						}
						if (p === popped.node) break;
						cur = p;
						p = parentMap.get(cur) ?? cur.parent;
					}
					return false;
				};
				const handlerMutatedBetween = (res, cl) => {
					if (!res.handlerKey) return false;
					return handlerWrites.some((w) => {
						if (w.key !== res.handlerKey && !res.handlerKey.startsWith(`member:${w.key}.`)) return false;
						const inCleanupBody = cl.bodyEnd > cl.bodyStart && w.pos >= cl.bodyStart && w.pos <= cl.bodyEnd;
						if (inCleanupBody) return w.pos < cl.rangeStart;
						if (isWriteUnreachableFromReg(res.regNode, w.node)) return false;
						return w.pos > res.regRangeEnd;
					});
				};
				for (const res of popped.extraEffectResources) {
					if (res.directlyReturned) continue;
					const hasSpecificCleanup =
						popped.hasCleanupReturn &&
						((res.bound?.varObj &&
							((res.bound.isRef ? cleanedPropRefs : cleanedVars).has(res.bound.varObj) ||
								(!res.bound.isRef && popped.returnedCleanupVars.has(res.bound.varObj)))) ||
							(res.receiverVar &&
								(cleanedVars.has(res.receiverVar) ||
									((res.kind === '.addListener' || (res.kind === '.subscribe' && res.hasEventHandlerArgs)) &&
										cleanedListeners.some(
											(cl) =>
												cl.recvVar === res.receiverVar &&
												(cl.isAll
													? !cl.eventKey || cl.eventKey === res.eventKey
													: Boolean(res.eventKey && cl.eventKey === res.eventKey) &&
														Boolean(
															res.handlerKey &&
																cl.handlerKey &&
																res.handlerKey !== 'INLINE' &&
																cl.handlerKey === res.handlerKey &&
																!handlerMutatedBetween(res, cl),
														)),
										)))));
					if (!hasSpecificCleanup) {
						emitProblem(
							'effect-missing-cleanup',
							res.line,
							res.col,
							`\`${hookName}\` registers \`${res.kind}()\` without releasing that resource in a returned cleanup function`,
							{enclosing: res.enclosing, symbol: res.symbol, target: hookName},
						);
					}
				}
			}

			if (rules.has('effect-async-stale-write')) {
				const hostNode = hostScopeStack.at(-1)?.node ?? null;
				const asyncSetters = collectUnguardedAsyncEffectSetterCalls(
					popped.node,
					popped.cleanupFnNodes,
					hostNode,
					stateSetterNames,
					sourceCode,
				);
				if (asyncSetters.length > 0) {
					const hookName = popped.fnIR.hookCall.hook;
					for (const hit of asyncSetters) {
						emitProblem(
							'effect-async-stale-write',
							hit.line,
							hit.col,
							`\`${hookName}\` calls state setter \`${hit.setter}()\` after \`${hit.via}\` without a dominating \`AbortController\` signal or cleanup cancellation guard, risking stale state writes on rapid prop changes or unmount (tyne-chat/tyne#938, #977)`,
							{enclosing: tsIR.enclosingSymbol(popped.node), symbol: `${hit.setter}()`, target: hookName},
						);
					}
				}
			}
		}

		if (popped.isHostCompOrHook) {
			const host = hostScopeStack.pop();
			if (host && rules.has('effect-missing-cleanup') && host.timerRefAssignments.length > 0) {
				for (const assign of host.timerRefAssignments) {
					const clearedInAnyEffect =
						host.effectCleanupNodes.some((cleanupNode) =>
							subtreeClearsTimerRef(cleanupNode, assign.refVar, assign.refName, sourceCode),
						) ||
						// A returned `useCallback` may be an earlier render's function, so it counts only for a
						// `useRef` every render shares (tyne-chat/tyne#1016).
						(isStableReactRef(assign.refVar, sourceCode) &&
							host.effectCleanupCallbacks.some((fn) =>
								subtreeClearsTimerRef(fn.body ?? fn, assign.refVar, assign.refName, sourceCode),
							));
					if (!clearedInAnyEffect) {
						const hookName = assign.effectState.fnIR.hookCall.hook;
						emitProblem(
							'effect-missing-cleanup',
							assign.line,
							assign.col,
							`\`${hookName}\` assigns \`${assign.refName}.current = setTimeout(...)\` without clearing \`${assign.refName}\` in any \`useEffect\` cleanup (tyne-chat/tyne#861)`,
							{enclosing: assign.enclosing, symbol: `${assign.refName}.current`, target: hookName},
						);
					}
				}
			}
		}
	};

	return {enter, leave};
}
