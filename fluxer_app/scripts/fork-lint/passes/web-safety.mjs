// SPDX-License-Identifier: AGPL-3.0-or-later

// Fork: Stage 4 pass `web-safety` consuming ESLint 10 ESTree `TsModuleIR` (`ScopeManager`),
// `CssStylesheetIR`, and unified diagnostic emission (tyne-chat/tyne#955).

import {cssModuleKeyShapeCanMatch, cssModuleKeyShapes, formatCssModuleKeyShape} from '../css-module-keys.mjs';
import {cssModuleExportName, extractCssModuleClassSelectors, resolveCssModuleSpecifier} from '../css-module-usage.mjs';
import {
	getStrictImmutableConstInit,
	identName,
	isCoreFunctionNode,
	isObservableStorePropCandidate,
	logicalParent,
	nodeInBindingTarget,
	resolveScopeVariable,
	SNAPSHOT_PROP_RE,
	spanEnd,
	spanStart,
	traverseAst,
	unwrapTsExpr,
} from '../ir-ts.mjs';
import {ALL_WEB_SAFETY_RULES} from '../rules.mjs';
import {brandingTextOf, upstreamBrandingMatches, upstreamBrandingMessage} from './upstream-branding.mjs';
import {createWebSafetyMiddleClickAstPass} from './web-safety-middle-click.mjs';
import {createWebSafetyRoadmapAstPass} from './web-safety-roadmap.mjs';
import {createWebSafetyZoomAstPass} from './web-safety-zoom.mjs';

export {ALL_WEB_SAFETY_RULES};

const REACTIVITY_WORD_RE = /^(?:version|versions|revision|revisions|epoch|tick|ticks)$/i;
const CSS_MEDIA_PX_RE = /^\s*@media\b.*\b(min|max)-(width|height)\s*:\s*\d+(?:\.\d+)?px\b/i;
// A media query's rem and em are the browser's 16px, never the root font size the desktop zoom sets, so
// a window size in rem or em, or in px through range syntax, ignores the zoom too (tyne-chat/tyne#1298).
const CSS_MEDIA_SIZE_LENGTH_RE = /^\s*@media\b(?=.*\b(?:width|height)\b).*\d(?:px|r?em)\b/i;
const MEDIA_QUERY_SIZE_LENGTH_RE = /\b(?:width|height)\b.*\d(?:px|r?em)\b|\d(?:px|r?em)\b.*\b(?:width|height)\b/i;
const STATIC_STORES = new Set(['RuntimeConfig', 'Experiments', 'DeveloperOptions', 'LayoutState']);
const TS_VALUE_WRAPPER_TYPES = new Set(['TSAsExpression', 'TSSatisfiesExpression', 'TSTypeAssertion']);
const OBJECT_PROTO_PROPS = new Set([
	'toString',
	'toLocaleString',
	'valueOf',
	'hasOwnProperty',
	'isPrototypeOf',
	'propertyIsEnumerable',
	'constructor',
	'__proto__',
]);
const NON_REACTIVE_STORE_METHOD_RE =
	/^(?:reset|init|initialize|clear|dispose|destroy|cleanup|subscribe|unsubscribe|start|stop|run|open|close|toggle|fetch|load|save|send|bind|call|apply|toString|valueOf|toJSON)$/;
const METHOD_LIKE_STORE_PROP_RE = /^(?:get|find|lookup|resolve|compute|build|create|format|parse|serialize|to)[A-Z]/;

function unwrapRootMemberObject(expr) {
	let cur = unwrapTsExpr(expr);
	while (cur) {
		if (cur.type === 'MemberExpression') {
			cur = unwrapTsExpr(cur.object);
		} else if (cur.type === 'ChainExpression') {
			cur = unwrapTsExpr(cur.expression);
		} else {
			break;
		}
	}
	return cur;
}

function splitIdentWords(name) {
	return name
		.replace(/([a-z0-9])([A-Z])/g, '$1 $2')
		.replace(/([A-Z])([A-Z][a-z])/g, '$1 $2')
		.split(/[^A-Za-z0-9]+/)
		.filter(Boolean);
}

const LOOP_NODE_TYPES = new Set([
	'WhileStatement',
	'DoWhileStatement',
	'ForStatement',
	'ForInStatement',
	'ForOfStatement',
]);

function enclosingFunctionOf(node, parentMap) {
	let cur = parentMap.get(node) ?? node.parent;
	while (cur) {
		if (isCoreFunctionNode(cur)) return cur;
		cur = parentMap.get(cur) ?? cur.parent;
	}
	return null;
}

function enclosingLoopsOf(node, parentMap, stopFn) {
	const loops = new Set();
	let cur = parentMap.get(node) ?? node.parent;
	while (cur && cur !== stopFn) {
		if (LOOP_NODE_TYPES.has(cur.type)) loops.add(cur);
		cur = parentMap.get(cur) ?? cur.parent;
	}
	return loops;
}

function isVariableLocalToFunction(variable, fnNode, parentMap) {
	if (!fnNode || !variable?.defs?.length) return false;
	for (const def of variable.defs) {
		let cur = def.name ?? def.node;
		while (cur && cur !== fnNode) {
			cur = parentMap.get(cur) ?? cur.parent;
		}
		if (cur !== fnNode) return false;
	}
	return true;
}

function canWriteReachRead(writeIdent, readIdent, anchorNode, variable, parentMap) {
	if (!writeIdent?.range || !anchorNode?.range) return true;
	const readFn = enclosingFunctionOf(readIdent, parentMap);
	const writeFn = enclosingFunctionOf(writeIdent, parentMap);
	if (readFn !== null && readFn === writeFn && isVariableLocalToFunction(variable, readFn, parentMap)) {
		if (writeIdent.range[0] > anchorNode.range[1]) {
			const readLoops = enclosingLoopsOf(readIdent, parentMap, readFn);
			if (readLoops.size === 0) return false;
			const writeLoops = enclosingLoopsOf(writeIdent, parentMap, writeFn);
			for (const loop of writeLoops) {
				if (readLoops.has(loop)) return true;
			}
			return false;
		}
	}
	return true;
}

const AST_SKIP_KEYS = new Set([
	'parent',
	'loc',
	'range',
	'tokens',
	'comments',
	'typeAnnotation',
	'typeArguments',
	'typeParameters',
]);

const UNCONDITIONAL_SEQUENCE_WRAPPERS = new Set([
	'ParenthesizedExpression',
	'ChainExpression',
	'TSAsExpression',
	'TSTypeAssertion',
	'TSNonNullExpression',
	'TSSatisfiesExpression',
	'UnaryExpression',
	'UpdateExpression',
	'AwaitExpression',
	'SpreadElement',
	'BinaryExpression',
	'ArrayExpression',
	'ObjectExpression',
	'TemplateLiteral',
]);

function hasUnwrappedOptionalChain(node) {
	let cur = node;
	while (cur) {
		if (cur.optional) return true;
		if (cur.type === 'MemberExpression') {
			cur = cur.object;
		} else if (cur.type === 'CallExpression') {
			cur = cur.callee;
		} else if (cur.type === 'TSNonNullExpression' || cur.type === 'ParenthesizedExpression') {
			cur = cur.expression;
		} else {
			break;
		}
	}
	return false;
}

function findDirectBlockStatementIndex(node, block, readFn, parentMap) {
	if (!node || !block || enclosingFunctionOf(node, parentMap) !== readFn) return -1;
	let child = node;
	while (child && child !== readFn) {
		const p = parentMap.get(child) ?? child.parent;
		if (p === block) {
			return Array.isArray(block.body) ? block.body.indexOf(child) : -1;
		}
		child = p;
	}
	return -1;
}

function unconditionalBlockWriteInfo(writeRef, readFn, tsIR) {
	const {parentMap} = tsIR;
	const id = writeRef.identifier;
	if (!id || !writeRef.writeExpr) return null;
	const p = parentMap.get(id) ?? id.parent;
	if (p?.type === 'VariableDeclarator' && p.id === id && p.init === writeRef.writeExpr) {
		const decl = parentMap.get(p) ?? p.parent;
		const block = decl ? (parentMap.get(decl) ?? decl.parent) : null;
		if (
			decl?.type === 'VariableDeclaration' &&
			block?.type === 'BlockStatement' &&
			(block === readFn.body || enclosingFunctionOf(block, parentMap) === readFn)
		) {
			return {stmt: decl, range: decl.range, block, idx: block.body.indexOf(decl)};
		}
		return null;
	}
	if (p?.type === 'AssignmentExpression' && p.operator === '=' && p.left === id) {
		let stmt = parentMap.get(p) ?? p.parent;
		while (stmt?.type === 'ParenthesizedExpression') {
			stmt = parentMap.get(stmt) ?? stmt.parent;
		}
		if (stmt?.type === 'ExpressionStatement') {
			const block = parentMap.get(stmt) ?? stmt.parent;
			if (
				block?.type === 'BlockStatement' &&
				(block === readFn.body || enclosingFunctionOf(block, parentMap) === readFn)
			) {
				return {stmt, range: stmt.range, block, idx: block.body.indexOf(stmt)};
			}
		}
	}
	return null;
}

function unwrapPatternAssignRoot(id, parentMap) {
	let patternRoot = id;
	let p = parentMap.get(patternRoot) ?? patternRoot.parent;
	let hasDefaultPattern = false;
	while (p) {
		if (p.type === 'ArrayPattern' || p.type === 'ObjectPattern' || p.type === 'RestElement') {
			patternRoot = p;
			p = parentMap.get(patternRoot) ?? patternRoot.parent;
			continue;
		}
		if (p.type === 'AssignmentPattern' && p.left === patternRoot) {
			hasDefaultPattern = true;
			patternRoot = p;
			p = parentMap.get(patternRoot) ?? patternRoot.parent;
			continue;
		}
		if (p.type === 'Property' && p.value === patternRoot) {
			patternRoot = p;
			p = parentMap.get(patternRoot) ?? patternRoot.parent;
			continue;
		}
		break;
	}
	return {patternRoot, enclosingParent: p, hasDefaultPattern};
}

function findSequenceKillerInfo(writeRef, readIdent, readFn, tsIR) {
	const {parentMap} = tsIR;
	const id = writeRef.identifier;
	if (!id || !writeRef.writeExpr) return null;
	const {patternRoot, enclosingParent: assign, hasDefaultPattern} = unwrapPatternAssignRoot(id, parentMap);
	if (assign?.type !== 'AssignmentExpression' || assign.operator !== '=' || assign.left !== patternRoot) {
		return null;
	}
	if (patternRoot !== id && hasDefaultPattern) {
		return null;
	}
	let child = assign;
	while (child && child !== readFn) {
		const p = parentMap.get(child) ?? child.parent;
		if (!p || isCoreFunctionNode(p) || p.type === 'ClassExpression' || p.type === 'ClassDeclaration') break;
		if (p.type === 'SequenceExpression') {
			const exprs = p.expressions ?? [];
			const k = exprs.indexOf(child);
			if (k >= 0) {
				let rChild = readIdent;
				while (rChild && rChild !== readFn && rChild !== p) {
					const rp = parentMap.get(rChild) ?? rChild.parent;
					if (rp === p) {
						const readOpIdx = exprs.indexOf(rChild);
						if (readOpIdx > k && assign.range) {
							return {stmt: assign, range: assign.range};
						}
						break;
					}
					rChild = rp;
				}
				child = p;
				continue;
			}
		}
		const unconditionalChildEval =
			UNCONDITIONAL_SEQUENCE_WRAPPERS.has(p.type) ||
			(p.type === 'AssignmentExpression' && p.operator === '=') ||
			(p.type === 'LogicalExpression' && p.left === child) ||
			(p.type === 'ConditionalExpression' && p.test === child) ||
			(p.type === 'MemberExpression' &&
				!p.optional &&
				!hasUnwrappedOptionalChain(p.object) &&
				(p.object === child || (p.computed && p.property === child))) ||
			(p.type === 'CallExpression' && !p.optional && (child === p.callee || !hasUnwrappedOptionalChain(p.callee))) ||
			(p.type === 'NewExpression' && !p.optional) ||
			(p.type === 'Property' && (p.value === child || (p.computed && p.key === child)));
		if (!unconditionalChildEval) break;
		child = p;
	}
	return null;
}

function writeNodeRange(writeRef, parentMap) {
	const id = writeRef.identifier;
	if (!id) return null;
	const {patternRoot, enclosingParent: p} = unwrapPatternAssignRoot(id, parentMap);
	if (p?.type === 'AssignmentExpression' && p.operator === '=' && p.left === patternRoot) {
		return p.range ?? id.range;
	}
	if (p?.type === 'VariableDeclarator' && p.id === patternRoot) {
		return p.range ?? id.range;
	}
	return id.range;
}

function isDirectIifeParamInitWriteRef(variable, ref, parentMap) {
	if (!ref?.init || !variable?.defs?.length) return false;
	const idRange = ref.identifier?.range;
	if (!idRange) return false;
	for (const def of variable.defs) {
		if (def.type !== 'Parameter') continue;
		const fnNode = enclosingFunctionOf(def.name ?? def.node, parentMap);
		if (!fnNode || !findDirectIifeCallForCallee(fnNode, parentMap)) continue;
		const bodyRange = fnNode.body?.range;
		if (bodyRange && idRange[1] <= bodyRange[0]) return true;
	}
	return false;
}

function getReachableUnkilledWrites(variable, readIdent, anchorNode, tsIR) {
	const {parentMap} = tsIR;
	const candidates = [];
	for (const ref of variable.references ?? []) {
		if (!ref.isWrite?.() || !ref.writeExpr) continue;
		if (isDirectIifeParamInitWriteRef(variable, ref, parentMap)) continue;
		if (!canWriteReachRead(ref.identifier, readIdent, anchorNode, variable, parentMap)) continue;
		candidates.push(ref);
	}
	if (candidates.length <= 1) return candidates;
	const readFn = enclosingFunctionOf(readIdent, parentMap);
	if (!readFn || !isVariableLocalToFunction(variable, readFn, parentMap)) return candidates;
	for (const ref of variable.references ?? []) {
		if (!ref.isWrite?.() || isDirectIifeParamInitWriteRef(variable, ref, parentMap)) continue;
		if (enclosingFunctionOf(ref.identifier, parentMap) !== readFn) return candidates;
	}
	const killerInfos = new Map();
	for (const c of candidates) {
		const blockInfo = unconditionalBlockWriteInfo(c, readFn, tsIR);
		if (blockInfo && blockInfo.idx >= 0 && blockInfo.range) {
			const readStmtIdx = findDirectBlockStatementIndex(readIdent, blockInfo.block, readFn, parentMap);
			if (readStmtIdx > blockInfo.idx) {
				killerInfos.set(c, blockInfo);
				continue;
			}
		}
		const seqInfo = findSequenceKillerInfo(c, readIdent, readFn, tsIR);
		if (seqInfo?.range) {
			killerInfos.set(c, seqInfo);
		}
	}
	if (killerInfos.size === 0) return candidates;
	const readLoops = enclosingLoopsOf(readIdent, parentMap, readFn);
	const killerLoopsMap = new Map();
	for (const [killer, info] of killerInfos) {
		killerLoopsMap.set(killer, enclosingLoopsOf(info.stmt, parentMap, readFn));
	}
	const anchorRange = anchorNode?.range;
	return candidates.filter((victim) => {
		const vRange = victim.identifier?.range;
		const vWriteRange = writeNodeRange(victim, parentMap);
		if (!vRange || !vWriteRange) return true;
		let victimLoops = null;
		for (const [killer, info] of killerInfos) {
			if (killer === victim) continue;
			if (
				vWriteRange[0] <= info.range[0] &&
				info.range[1] <= vWriteRange[1] &&
				vWriteRange[1] - vWriteRange[0] > info.range[1] - info.range[0]
			) {
				continue;
			}
			const kWriteRange = writeNodeRange(killer, parentMap);
			if (
				vWriteRange[1] <= info.range[0] ||
				(kWriteRange &&
					kWriteRange[0] <= vWriteRange[0] &&
					vWriteRange[1] <= kWriteRange[1] &&
					kWriteRange[1] - kWriteRange[0] > vWriteRange[1] - vWriteRange[0])
			) {
				return false;
			}
			if (anchorRange && vRange[0] > anchorRange[1] && readLoops.size > 0) {
				victimLoops ??= enclosingLoopsOf(victim.identifier, parentMap, readFn);
				const infoLoops = killerLoopsMap.get(killer);
				let hasCommonLoop = false;
				let allCommonLoopsEncloseKiller = true;
				for (const loopNode of readLoops) {
					if (!victimLoops.has(loopNode)) continue;
					hasCommonLoop = true;
					const bodyRange = loopNode.body?.range;
					if (!infoLoops?.has(loopNode) || !bodyRange || info.range[0] < bodyRange[0] || info.range[1] > bodyRange[1]) {
						allCommonLoopsEncloseKiller = false;
						break;
					}
				}
				if (hasCommonLoop && allCommonLoopsEncloseKiller) {
					return false;
				}
			}
		}
		return true;
	});
}

function dedupeStoreTargets(targets) {
	if (targets.length <= 1) return targets;
	const out = [];
	const seen = new Set();
	for (const target of targets) {
		const key = target.variable ?? target.storeName;
		if (seen.has(key)) continue;
		seen.add(key);
		out.push(target);
	}
	return out;
}

function subtreeMayExitIife(node, catchDepth = 0) {
	if (!node || typeof node !== 'object') return false;
	if (isCoreFunctionNode(node) || node.type === 'ClassExpression' || node.type === 'ClassDeclaration') {
		return false;
	}
	if (node.type === 'ReturnStatement') {
		return true;
	}
	if (node.type === 'ThrowStatement') {
		return catchDepth === 0;
	}
	if (node.type === 'TryStatement') {
		const handlerExits = Boolean(node.handler?.body && subtreeMayExitIife(node.handler.body, catchDepth));
		const blockDepth = catchDepth + (node.handler && !handlerExits ? 1 : 0);
		return (
			subtreeMayExitIife(node.block, blockDepth) ||
			handlerExits ||
			(node.finalizer ? subtreeMayExitIife(node.finalizer, catchDepth) : false)
		);
	}
	for (const key of Object.keys(node)) {
		if (AST_SKIP_KEYS.has(key)) continue;
		const val = node[key];
		if (Array.isArray(val)) {
			for (const child of val) {
				if (subtreeMayExitIife(child, catchDepth)) return true;
			}
		} else if (val && typeof val === 'object' && typeof val.type === 'string') {
			if (subtreeMayExitIife(val, catchDepth)) return true;
		}
	}
	return false;
}

function stmtUnconditionallyBreaksOrExitsSwitch(stmt, nestedBreakDepth = 0, catchDepth = 0) {
	if (!stmt || typeof stmt !== 'object') return false;
	if (stmt.type === 'ReturnStatement') return true;
	if (stmt.type === 'ThrowStatement') return catchDepth === 0;
	if (stmt.type === 'BreakStatement') return nestedBreakDepth === 0 && !stmt.label;
	if (stmt.type === 'BlockStatement')
		return stmtListUnconditionallyBreaksOrExitsSwitch(stmt.body, nestedBreakDepth, catchDepth);
	if (stmt.type === 'IfStatement') {
		return (
			stmtUnconditionallyBreaksOrExitsSwitch(stmt.consequent, nestedBreakDepth, catchDepth) &&
			Boolean(stmt.alternate && stmtUnconditionallyBreaksOrExitsSwitch(stmt.alternate, nestedBreakDepth, catchDepth))
		);
	}
	return false;
}

function stmtListUnconditionallyBreaksOrExitsSwitch(stmts, nestedBreakDepth = 0, catchDepth = 0) {
	if (!Array.isArray(stmts)) return false;
	for (const stmt of stmts) {
		if (stmtUnconditionallyBreaksOrExitsSwitch(stmt, nestedBreakDepth, catchDepth)) return true;
	}
	return false;
}

function switchCaseChainMayExitIife(cases, startIdx, catchDepth = 0) {
	for (let j = startIdx; j < cases.length; j++) {
		const conseq = cases[j]?.consequent ?? [];
		for (const stmt of conseq) {
			if (subtreeMayExitIife(stmt, catchDepth)) return true;
		}
		if (stmtListUnconditionallyBreaksOrExitsSwitch(conseq, 0, catchDepth)) return false;
	}
	return false;
}

function subtreeMayThrowUncaught(node, catchDepth = 0) {
	if (!node || typeof node !== 'object') return false;
	if (isCoreFunctionNode(node) || node.type === 'ClassExpression' || node.type === 'ClassDeclaration') {
		return false;
	}
	if (node.type === 'ThrowStatement') {
		return catchDepth === 0;
	}
	if (node.type === 'TryStatement') {
		if (node.handler) {
			return (
				(node.handler.body ? subtreeMayThrowUncaught(node.handler.body, catchDepth) : false) ||
				(node.finalizer ? subtreeMayThrowUncaught(node.finalizer, catchDepth) : false)
			);
		}
		return (
			subtreeMayThrowUncaught(node.block, catchDepth) ||
			(node.finalizer ? subtreeMayThrowUncaught(node.finalizer, catchDepth) : false)
		);
	}
	for (const key of Object.keys(node)) {
		if (AST_SKIP_KEYS.has(key)) continue;
		const val = node[key];
		if (Array.isArray(val)) {
			for (const child of val) {
				if (subtreeMayThrowUncaught(child, catchDepth)) return true;
			}
		} else if (val && typeof val === 'object' && typeof val.type === 'string') {
			if (subtreeMayThrowUncaught(val, catchDepth)) return true;
		}
	}
	return false;
}

function collectStatementListUncaughtThrowControlExprs(stmts, out, catchDepth = 0) {
	if (!Array.isArray(stmts) || stmts.length === 0) return;
	let lastThrowIdx = -1;
	for (let i = stmts.length - 1; i >= 0; i--) {
		if (subtreeMayThrowUncaught(stmts[i], catchDepth)) {
			lastThrowIdx = i;
			break;
		}
	}
	if (lastThrowIdx < 0) return;
	for (let i = 0; i <= lastThrowIdx; i++) {
		if (i < lastThrowIdx) {
			collectAbruptBranchControlExprs(stmts[i], out, 0, 0, catchDepth);
		}
		if (subtreeMayThrowUncaught(stmts[i], catchDepth)) {
			collectUncaughtThrowControlExprs(stmts[i], out, catchDepth);
		}
	}
}

function collectUncaughtThrowControlExprs(node, out, catchDepth = 0) {
	if (!subtreeMayThrowUncaught(node, catchDepth)) return;
	if (node.type === 'BlockStatement') {
		collectStatementListUncaughtThrowControlExprs(node.body, out, catchDepth);
		return;
	}
	if (node.type === 'IfStatement') {
		if (node.test) out.push(node.test);
		collectUncaughtThrowControlExprs(node.consequent, out, catchDepth);
		collectUncaughtThrowControlExprs(node.alternate, out, catchDepth);
		return;
	}
	if (node.type === 'SwitchStatement') {
		if (node.discriminant) out.push(node.discriminant);
		for (const c of node.cases ?? []) {
			if (c.test) out.push(c.test);
			collectStatementListUncaughtThrowControlExprs(c.consequent, out, catchDepth);
		}
		return;
	}
	if (LOOP_NODE_TYPES.has(node.type)) {
		if (node.test) out.push(node.test);
		if (node.right) out.push(node.right);
		collectUncaughtThrowControlExprs(node.body, out, catchDepth);
		return;
	}
	if (node.type === 'TryStatement') {
		if (node.handler) {
			const handlerThrows = Boolean(node.handler.body && subtreeMayThrowUncaught(node.handler.body, catchDepth));
			if (handlerThrows && node.block && subtreeMayThrowUncaught(node.block, 0)) {
				collectUncaughtThrowControlExprs(node.block, out, 0);
			}
			if (node.handler.body) collectUncaughtThrowControlExprs(node.handler.body, out, catchDepth);
		} else {
			collectUncaughtThrowControlExprs(node.block, out, catchDepth);
		}
		if (node.finalizer) collectUncaughtThrowControlExprs(node.finalizer, out, catchDepth);
		return;
	}
	for (const key of Object.keys(node)) {
		if (AST_SKIP_KEYS.has(key)) continue;
		const val = node[key];
		if (Array.isArray(val)) {
			for (const child of val) {
				collectUncaughtThrowControlExprs(child, out, catchDepth);
			}
		} else if (val && typeof val === 'object' && typeof val.type === 'string') {
			collectUncaughtThrowControlExprs(val, out, catchDepth);
		}
	}
}

function subtreeMayAbruptlyExitBranch(
	node,
	loopDepth = 0,
	switchDepth = 0,
	catchDepth = 0,
	enclosedLabels = new Set(),
) {
	if (!node || typeof node !== 'object') return false;
	if (isCoreFunctionNode(node) || node.type === 'ClassExpression' || node.type === 'ClassDeclaration') {
		return false;
	}
	if (node.type === 'ReturnStatement') {
		return true;
	}
	if (node.type === 'ThrowStatement') {
		return catchDepth === 0;
	}
	if (node.type === 'BreakStatement') {
		return node.label?.name ? !enclosedLabels.has(node.label.name) : loopDepth === 0 && switchDepth === 0;
	}
	if (node.type === 'ContinueStatement') {
		return node.label?.name ? !enclosedLabels.has(node.label.name) : loopDepth === 0;
	}
	if (node.type === 'TryStatement') {
		const handlerAbrupt = Boolean(
			node.handler?.body &&
				subtreeMayAbruptlyExitBranch(node.handler.body, loopDepth, switchDepth, catchDepth, enclosedLabels),
		);
		const blockDepth = catchDepth + (node.handler && !handlerAbrupt ? 1 : 0);
		return (
			subtreeMayAbruptlyExitBranch(node.block, loopDepth, switchDepth, blockDepth, enclosedLabels) ||
			handlerAbrupt ||
			(node.finalizer
				? subtreeMayAbruptlyExitBranch(node.finalizer, loopDepth, switchDepth, catchDepth, enclosedLabels)
				: false)
		);
	}
	let nextLoopDepth = loopDepth;
	let nextSwitchDepth = switchDepth;
	let nextLabels = enclosedLabels;
	if (node.type === 'LabeledStatement' && node.label?.name) {
		nextLabels = new Set(enclosedLabels);
		nextLabels.add(node.label.name);
	} else if (LOOP_NODE_TYPES.has(node.type)) {
		nextLoopDepth += 1;
	} else if (node.type === 'SwitchStatement') {
		nextSwitchDepth += 1;
	}
	for (const key of Object.keys(node)) {
		if (AST_SKIP_KEYS.has(key)) continue;
		const val = node[key];
		if (Array.isArray(val)) {
			for (const child of val) {
				if (subtreeMayAbruptlyExitBranch(child, nextLoopDepth, nextSwitchDepth, catchDepth, nextLabels)) return true;
			}
		} else if (val && typeof val === 'object' && typeof val.type === 'string') {
			if (subtreeMayAbruptlyExitBranch(val, nextLoopDepth, nextSwitchDepth, catchDepth, nextLabels)) return true;
		}
	}
	return false;
}

function collectAbruptBranchControlExprs(
	node,
	out,
	loopDepth = 0,
	switchDepth = 0,
	catchDepth = 0,
	enclosedLabels = new Set(),
) {
	if (!subtreeMayAbruptlyExitBranch(node, loopDepth, switchDepth, catchDepth, enclosedLabels)) {
		return;
	}
	if (node.type === 'IfStatement') {
		if (node.test) out.push(node.test);
		collectAbruptBranchControlExprs(node.consequent, out, loopDepth, switchDepth, catchDepth, enclosedLabels);
		collectAbruptBranchControlExprs(node.alternate, out, loopDepth, switchDepth, catchDepth, enclosedLabels);
		return;
	}
	if (node.type === 'SwitchStatement') {
		if (node.discriminant) out.push(node.discriminant);
		for (const c of node.cases ?? []) {
			if (c.test) out.push(c.test);
			for (const stmt of c.consequent ?? []) {
				collectAbruptBranchControlExprs(stmt, out, loopDepth, switchDepth + 1, catchDepth, enclosedLabels);
			}
		}
		return;
	}
	if (LOOP_NODE_TYPES.has(node.type)) {
		if (node.test) out.push(node.test);
		if (node.right) out.push(node.right);
		collectAbruptBranchControlExprs(node.body, out, loopDepth + 1, switchDepth, catchDepth, enclosedLabels);
		return;
	}
	if (node.type === 'LabeledStatement' && node.label?.name) {
		const nextLabels = new Set(enclosedLabels);
		nextLabels.add(node.label.name);
		collectAbruptBranchControlExprs(node.body, out, loopDepth, switchDepth, catchDepth, nextLabels);
		return;
	}
	if (node.type === 'TryStatement') {
		const handlerAbrupt = Boolean(
			node.handler?.body &&
				subtreeMayAbruptlyExitBranch(node.handler.body, loopDepth, switchDepth, catchDepth, enclosedLabels),
		);
		const blockDepth = catchDepth + (node.handler && !handlerAbrupt ? 1 : 0);
		collectAbruptBranchControlExprs(node.block, out, loopDepth, switchDepth, blockDepth, enclosedLabels);
		if (node.handler?.body) {
			collectAbruptBranchControlExprs(node.handler.body, out, loopDepth, switchDepth, catchDepth, enclosedLabels);
		}
		if (node.finalizer) {
			collectAbruptBranchControlExprs(node.finalizer, out, loopDepth, switchDepth, catchDepth, enclosedLabels);
		}
		return;
	}
	for (const key of Object.keys(node)) {
		if (AST_SKIP_KEYS.has(key)) continue;
		const val = node[key];
		if (Array.isArray(val)) {
			for (const child of val) {
				collectAbruptBranchControlExprs(child, out, loopDepth, switchDepth, catchDepth, enclosedLabels);
			}
		} else if (val && typeof val === 'object' && typeof val.type === 'string') {
			collectAbruptBranchControlExprs(val, out, loopDepth, switchDepth, catchDepth, enclosedLabels);
		}
	}
}

function controlExprsOfWrite(writeRef, parentMap) {
	const id = writeRef.identifier;
	if (!id) return [];
	const fn = enclosingFunctionOf(id, parentMap);
	const exprs = [];
	let cur = id;
	while (cur && cur !== fn) {
		const anc = parentMap.get(cur) ?? cur.parent;
		if (!anc || isCoreFunctionNode(anc) || anc.type === 'ClassExpression' || anc.type === 'ClassDeclaration') {
			break;
		}
		if (
			(anc.type === 'IfStatement' || anc.type === 'ConditionalExpression') &&
			(cur === anc.consequent || cur === anc.alternate)
		) {
			if (anc.test) exprs.push(anc.test);
		} else if (anc.type === 'LogicalExpression' && cur === anc.right) {
			if (anc.left) exprs.push(anc.left);
		} else if (
			anc.type === 'AssignmentExpression' &&
			(anc.operator === '&&=' || anc.operator === '||=' || anc.operator === '??=') &&
			cur === anc.right
		) {
			if (anc.left) exprs.push(anc.left);
		} else if (anc.type === 'CatchClause' && cur === anc.body) {
			const tryStmt = parentMap.get(anc) ?? anc.parent;
			if (tryStmt?.type === 'TryStatement' && tryStmt.block) {
				collectUncaughtThrowControlExprs(tryStmt.block, exprs);
			}
		} else if (anc.type === 'BlockStatement' || anc.type === 'SwitchCase') {
			const stmts = anc.type === 'BlockStatement' ? anc.body : anc.consequent;
			const idx = Array.isArray(stmts) ? stmts.indexOf(cur) : -1;
			if (idx > 0) {
				for (let i = 0; i < idx; i++) {
					collectAbruptBranchControlExprs(stmts[i], exprs);
				}
			}
			if (anc.type === 'SwitchCase' && cur !== anc.test && anc.test) {
				exprs.push(anc.test);
			}
		} else if (anc.type === 'SwitchStatement' && cur !== anc.discriminant) {
			if (anc.discriminant) exprs.push(anc.discriminant);
			if (cur?.type === 'SwitchCase' && Array.isArray(anc.cases)) {
				const caseIdx = anc.cases.indexOf(cur);
				const defaultIdx = anc.cases.findIndex((c) => !c.test);
				const canFallThrough = (fromIdx, toIdx) => {
					if (fromIdx < 0 || fromIdx > toIdx) return false;
					for (let k = fromIdx; k < toIdx; k++) {
						if (stmtListUnconditionallyBreaksOrExitsSwitch(anc.cases[k]?.consequent ?? [], 0, 0)) {
							return false;
						}
					}
					return true;
				};
				const defaultReachesCase = defaultIdx >= 0 && canFallThrough(defaultIdx, caseIdx);
				if (cur.test === null || defaultReachesCase) {
					for (const otherCase of anc.cases) {
						if (otherCase?.test) exprs.push(otherCase.test);
					}
				} else {
					for (let i = 0; i < caseIdx; i++) {
						const prevCase = anc.cases[i];
						if (prevCase?.test) exprs.push(prevCase.test);
					}
				}
				for (let m = 0; m < caseIdx; m++) {
					if (!canFallThrough(m, caseIdx)) continue;
					for (const stmt of anc.cases[m]?.consequent ?? []) {
						collectAbruptBranchControlExprs(stmt, exprs);
					}
				}
			}
		} else if (LOOP_NODE_TYPES.has(anc.type) && (cur === anc.body || cur === anc.update || cur === anc.left)) {
			if (anc.test) exprs.push(anc.test);
			if (anc.right) exprs.push(anc.right);
		}
		cur = anc;
	}
	return exprs;
}

function walkStatementListIifeValueAndControlExprs(stmts, onExpr, catchDepth) {
	if (!Array.isArray(stmts) || stmts.length === 0) return;
	let lastExitIdx = -1;
	for (let i = stmts.length - 1; i >= 0; i--) {
		if (subtreeMayExitIife(stmts[i], catchDepth)) {
			lastExitIdx = i;
			break;
		}
	}
	for (let i = 0; i < stmts.length; i++) {
		const stmt = stmts[i];
		if (i < lastExitIdx && !subtreeMayExitIife(stmt, catchDepth)) {
			collectAbruptBranchControlExprs(stmt, {push: onExpr}, 0, 0, catchDepth);
		}
		walkDirectIifeValueAndControlExprs(stmt, onExpr, catchDepth);
	}
}

function walkDirectIifeValueAndControlExprs(node, onExpr, catchDepth = 0) {
	if (!node || typeof node !== 'object') return;
	if (
		isCoreFunctionNode(node) ||
		node.type === 'ClassExpression' ||
		node.type === 'ClassDeclaration' ||
		node.type === 'ExpressionStatement' ||
		node.type === 'VariableDeclaration' ||
		node.type === 'ThrowStatement'
	) {
		return;
	}
	if (node.type === 'ReturnStatement') {
		if (node.argument) {
			onExpr(node.argument);
		}
		return;
	}
	if (node.type === 'BlockStatement') {
		walkStatementListIifeValueAndControlExprs(node.body, onExpr, catchDepth);
		return;
	}
	if (node.type === 'IfStatement') {
		const consExits = subtreeMayExitIife(node.consequent, catchDepth);
		const altExits = subtreeMayExitIife(node.alternate, catchDepth);
		if ((consExits || altExits) && node.test) onExpr(node.test);
		if (consExits) walkDirectIifeValueAndControlExprs(node.consequent, onExpr, catchDepth);
		if (altExits) walkDirectIifeValueAndControlExprs(node.alternate, onExpr, catchDepth);
		return;
	}
	if (node.type === 'SwitchStatement') {
		if (!subtreeMayExitIife(node, catchDepth)) return;
		if (node.discriminant) onExpr(node.discriminant);
		const cases = node.cases ?? [];
		const caseExitsList = cases.map((_, idx) => switchCaseChainMayExitIife(cases, idx, catchDepth));
		const defaultIdx = cases.findIndex((c) => !c.test);
		const defaultExits = defaultIdx >= 0 && caseExitsList[defaultIdx];
		for (let i = 0; i < cases.length; i++) {
			const c = cases[i];
			const caseExits = caseExitsList[i];
			let controlsLaterTestExit = false;
			for (let j = i + 1; j < cases.length; j++) {
				if (cases[j]?.test && caseExitsList[j]) {
					controlsLaterTestExit = true;
					break;
				}
			}
			if (c.test && (caseExits || defaultExits || controlsLaterTestExit)) onExpr(c.test);
			if (caseExits) {
				walkStatementListIifeValueAndControlExprs(c.consequent, onExpr, catchDepth);
			}
		}
		return;
	}
	if (LOOP_NODE_TYPES.has(node.type)) {
		if (!subtreeMayExitIife(node.body, catchDepth)) return;
		if (node.test) onExpr(node.test);
		if (node.right) onExpr(node.right);
		walkDirectIifeValueAndControlExprs(node.body, onExpr, catchDepth);
		return;
	}
	if (node.type === 'TryStatement') {
		const handlerExits = Boolean(node.handler?.body && subtreeMayExitIife(node.handler.body, catchDepth));
		const blockDepth = catchDepth + (node.handler && !handlerExits ? 1 : 0);
		if (subtreeMayExitIife(node.block, blockDepth)) {
			walkDirectIifeValueAndControlExprs(node.block, onExpr, blockDepth);
		}
		if (handlerExits) {
			walkDirectIifeValueAndControlExprs(node.handler.body, onExpr, catchDepth);
		}
		if (node.finalizer && subtreeMayExitIife(node.finalizer, catchDepth)) {
			walkDirectIifeValueAndControlExprs(node.finalizer, onExpr, catchDepth);
		}
		return;
	}
	for (const key of Object.keys(node)) {
		if (AST_SKIP_KEYS.has(key)) continue;
		const val = node[key];
		if (Array.isArray(val)) {
			for (const child of val) {
				walkDirectIifeValueAndControlExprs(child, onExpr, catchDepth);
			}
		} else if (val && typeof val === 'object' && typeof val.type === 'string') {
			walkDirectIifeValueAndControlExprs(val, onExpr, catchDepth);
		}
	}
}

function isIdentReadReference(identNode, resolvedVar, tsIR) {
	const p = tsIR.parentMap.get(identNode) ?? identNode.parent;
	if (p?.type === 'AssignmentExpression' && p.operator === '=' && p.left === identNode) {
		return false;
	}
	if (p?.type === 'VariableDeclarator' && p.id === identNode) {
		return false;
	}
	if (resolvedVar?.references) {
		for (const ref of resolvedVar.references) {
			if (ref.identifier === identNode) {
				return typeof ref.isRead === 'function' ? ref.isRead() : true;
			}
		}
	}
	return !tsIR.hasAncestor(
		identNode,
		(a) =>
			(a.type === 'VariableDeclarator' && nodeInBindingTarget(a.id, identNode)) ||
			(a.type === 'AssignmentExpression' && a.operator === '=' && nodeInBindingTarget(a.left, identNode)) ||
			(isCoreFunctionNode(a) && a.params.some((param) => nodeInBindingTarget(param, identNode))) ||
			(a.type === 'CatchClause' && nodeInBindingTarget(a.param, identNode)),
	);
}

function isDefinitelyDefinedExpr(expr) {
	const cur = unwrapTsExpr(expr);
	if (!cur) return false;
	if (
		cur.type === 'Literal' ||
		cur.type === 'ObjectExpression' ||
		cur.type === 'ArrayExpression' ||
		cur.type === 'ArrowFunctionExpression' ||
		cur.type === 'FunctionExpression' ||
		cur.type === 'ClassExpression' ||
		cur.type === 'TemplateLiteral' ||
		cur.type === 'NewExpression' ||
		cur.type === 'BinaryExpression' ||
		cur.type === 'UpdateExpression'
	) {
		return true;
	}
	if (cur.type === 'UnaryExpression') {
		return cur.operator !== 'void';
	}
	if (cur.type === 'SequenceExpression') {
		const exprs = cur.expressions ?? [];
		return exprs.length > 0 && isDefinitelyDefinedExpr(exprs[exprs.length - 1]);
	}
	if (cur.type === 'ConditionalExpression') {
		return isDefinitelyDefinedExpr(cur.consequent) && isDefinitelyDefinedExpr(cur.alternate);
	}
	return false;
}

const STATIC_UNDEFINED_EXPR = {type: 'Identifier', name: 'undefined'};

function isDefinitelyUndefinedExpr(expr, sourceCode = null) {
	if (!expr || expr === STATIC_UNDEFINED_EXPR) return true;
	const cur = unwrapTsExpr(expr);
	if (!cur || cur === STATIC_UNDEFINED_EXPR) return true;
	if (cur.type === 'UnaryExpression' && cur.operator === 'void') return true;
	if (cur.type === 'Identifier' && cur.name === 'undefined') {
		return !sourceCode || (resolveScopeVariable(sourceCode, cur)?.defs.length ?? 0) === 0;
	}
	if (cur.type === 'SequenceExpression') {
		const exprs = cur.expressions ?? [];
		return exprs.length > 0 && isDefinitelyUndefinedExpr(exprs[exprs.length - 1], sourceCode);
	}
	if (cur.type === 'ConditionalExpression') {
		return (
			isDefinitelyUndefinedExpr(cur.consequent, sourceCode) && isDefinitelyUndefinedExpr(cur.alternate, sourceCode)
		);
	}
	return false;
}

function staticPropertyKeyName(prop) {
	if (!prop || prop.computed) return null;
	if (prop.key?.type === 'Identifier') return prop.key.name;
	if (prop.key?.type === 'Literal') return String(prop.key.value);
	return null;
}

function resolveStaticObjectPropArg(objExpr, propName) {
	const props = objExpr?.properties ?? [];
	for (let i = props.length - 1; i >= 0; i--) {
		const p = props[i];
		if (p?.type !== 'Property' || p.kind !== 'init' || p.computed) {
			return {arg: null, unknown: true};
		}
		const keyName = staticPropertyKeyName(p);
		if (keyName === null) {
			return {arg: null, unknown: true};
		}
		if (keyName === propName) {
			return {arg: p.value ?? null, unknown: false};
		}
	}
	return {arg: null, unknown: false};
}

function resolveStaticArrayElemArg(arrExpr, elemIdx) {
	const elems = arrExpr?.elements ?? [];
	for (let i = 0; i <= elemIdx && i < elems.length; i++) {
		if (elems[i]?.type === 'SpreadElement') {
			return {arg: null, unknown: true};
		}
	}
	return {arg: elemIdx < elems.length ? (elems[elemIdx] ?? null) : null, unknown: false};
}

function collectActivePatternDefaultExprs(pattern, argExpr, forceUnknownArg, out = [], sourceCode = null) {
	if (!pattern || typeof pattern !== 'object') return out;
	const arg = forceUnknownArg ? null : unwrapTsExpr(argExpr);
	if (pattern.type === 'AssignmentPattern') {
		const defined = !forceUnknownArg && Boolean(arg) && isDefinitelyDefinedExpr(arg);
		if (pattern.right && !defined) {
			out.push(pattern.right);
		}
		if (defined) {
			collectActivePatternDefaultExprs(pattern.left, arg, false, out, sourceCode);
		} else if (!forceUnknownArg && isDefinitelyUndefinedExpr(arg, sourceCode)) {
			collectActivePatternDefaultExprs(pattern.left, pattern.right ?? null, !pattern.right, out, sourceCode);
		} else {
			collectActivePatternDefaultExprs(pattern.left, null, true, out, sourceCode);
		}
		return out;
	}
	if (pattern.type === 'RestElement') {
		return collectActivePatternDefaultExprs(pattern.argument, null, false, out, sourceCode);
	}
	if (pattern.type === 'ArrayPattern') {
		const isStaticArr = !forceUnknownArg && arg?.type === 'ArrayExpression';
		const elems = pattern.elements ?? [];
		for (let i = 0; i < elems.length; i++) {
			const el = elems[i];
			if (!el) continue;
			if (isStaticArr) {
				const resolved = resolveStaticArrayElemArg(arg, i);
				collectActivePatternDefaultExprs(el, resolved.arg, resolved.unknown, out, sourceCode);
			} else {
				collectActivePatternDefaultExprs(el, null, true, out, sourceCode);
			}
		}
		return out;
	}
	if (pattern.type === 'ObjectPattern') {
		const isStaticObj = !forceUnknownArg && arg?.type === 'ObjectExpression';
		for (const prop of pattern.properties ?? []) {
			if (prop.type === 'RestElement') {
				collectActivePatternDefaultExprs(prop.argument, null, true, out, sourceCode);
			} else if (prop.type === 'Property') {
				if (prop.computed && prop.key) out.push(prop.key);
				const propName = staticPropertyKeyName(prop);
				if (isStaticObj && propName !== null) {
					const resolved = resolveStaticObjectPropArg(arg, propName);
					collectActivePatternDefaultExprs(prop.value, resolved.arg, resolved.unknown, out, sourceCode);
				} else {
					collectActivePatternDefaultExprs(prop.value, null, true, out, sourceCode);
				}
			}
		}
	}
	return out;
}

function flattenStaticSpreadArgs(args, out = []) {
	for (const rawArg of args ?? []) {
		if (rawArg?.type === 'SpreadElement') {
			const spreadTarget = unwrapTsExpr(rawArg.argument);
			if (spreadTarget?.type === 'ArrayExpression') {
				for (const elem of spreadTarget.elements ?? []) {
					if (elem === null) {
						out.push(STATIC_UNDEFINED_EXPR);
					} else if (elem.type === 'SpreadElement') {
						flattenStaticSpreadArgs([elem], out);
					} else {
						out.push(elem);
					}
				}
				continue;
			}
			if (spreadTarget?.type === 'Literal' && typeof spreadTarget.value === 'string') {
				for (const ch of spreadTarget.value) {
					out.push({type: 'Literal', value: ch});
				}
				continue;
			}
			if (spreadTarget?.type === 'TemplateLiteral' && (spreadTarget.expressions?.length ?? 0) === 0) {
				const str = spreadTarget.quasis?.map((q) => q.value?.cooked ?? q.value?.raw ?? '').join('') ?? '';
				for (const ch of str) {
					out.push({type: 'Literal', value: ch});
				}
				continue;
			}
			out.push(rawArg);
		} else {
			out.push(rawArg);
		}
	}
	return out;
}

function doesInitialParamReachRead(paramVar, readIdent, anchorNode, fnNode, tsIR) {
	if (!paramVar || !readIdent || !fnNode) return true;
	if (!isVariableLocalToFunction(paramVar, fnNode, tsIR.parentMap)) return true;
	const {parentMap} = tsIR;
	const readFn = enclosingFunctionOf(readIdent, parentMap);
	if (readFn !== fnNode) return true;
	const anchorRange = (anchorNode ?? readIdent)?.range;
	const bodyRange = fnNode.body?.range;
	for (const ref of paramVar.references ?? []) {
		if (!ref.isWrite?.() || !ref.writeExpr) continue;
		if (ref.init && bodyRange && ref.identifier?.range && ref.identifier.range[1] <= bodyRange[0]) continue;
		if (enclosingFunctionOf(ref.identifier, parentMap) !== fnNode) continue;
		if (!canWriteReachRead(ref.identifier, readIdent, anchorNode ?? readIdent, paramVar, parentMap)) continue;
		const blockInfo = unconditionalBlockWriteInfo(ref, fnNode, tsIR);
		if (blockInfo && blockInfo.idx >= 0) {
			const readStmtIdx = findDirectBlockStatementIndex(readIdent, blockInfo.block, fnNode, parentMap);
			if (readStmtIdx > blockInfo.idx) return false;
		}
		if (findSequenceKillerInfo(ref, readIdent, fnNode, tsIR)) return false;
		if (anchorRange && ref.identifier?.range && ref.identifier.range[0] <= anchorRange[1]) {
			const readStmtIdx = blockInfo ? findDirectBlockStatementIndex(readIdent, blockInfo.block, fnNode, parentMap) : -1;
			if (readStmtIdx >= 0 && blockInfo && readStmtIdx === blockInfo.idx) {
				// Same statement; fall through cleanly.
			}
		}
	}
	return true;
}

function collectParamInputExprsForSlot(callNode, slot, slotIdx, totalSlots, sourceCode = null) {
	const param = slot?.param ?? slot;
	const flatArgs = flattenStaticSpreadArgs(callNode.arguments ?? []);
	let minBefore = 0;
	let seenUnknownSpread = false;
	const argSpans = flatArgs.map((item) => {
		if (item?.type === 'SpreadElement') {
			const span = {expr: item, isSpread: true, earliest: minBefore, latest: Infinity};
			seenUnknownSpread = true;
			return span;
		}
		const span = {
			expr: item,
			isSpread: false,
			earliest: minBefore,
			latest: seenUnknownSpread ? Infinity : minBefore,
		};
		minBefore += 1;
		return span;
	});
	const out = [];
	if (param?.type === 'RestElement') {
		collectActivePatternDefaultExprs(param, null, false, out, sourceCode);
		if (slotIdx >= totalSlots) return out;
		const restUsedIndices = slot?.restUsedIndices;
		const restUsesAll = slot?.restUsesAll ?? true;
		if (restUsesAll) {
			for (const s of argSpans) {
				if (s.latest >= slotIdx) out.push(s.expr);
			}
		} else if (restUsedIndices?.size > 0) {
			for (const s of argSpans) {
				for (const k of restUsedIndices) {
					const pos = slotIdx + k;
					if (s.earliest <= pos && pos <= s.latest) {
						out.push(s.expr);
						break;
					}
				}
			}
		}
		return out;
	}
	const hasUnknownSpreadAtOrBefore = argSpans.some((s) => s.isSpread && s.earliest <= slotIdx);
	const directSpan = !hasUnknownSpreadAtOrBefore ? argSpans.find((s) => !s.isSpread && s.earliest === slotIdx) : null;
	const directArg = directSpan?.expr ?? null;
	collectActivePatternDefaultExprs(param, directArg, hasUnknownSpreadAtOrBefore, out, sourceCode);
	for (const s of argSpans) {
		if (s.earliest <= slotIdx && slotIdx <= s.latest) {
			if (!s.isSpread && isDefinitelyUndefinedExpr(s.expr, sourceCode)) continue;
			out.push(s.expr);
		}
	}
	return out;
}

function findDirectIifeCallForCallee(fnNode, parentMap) {
	if (!fnNode) return null;
	let child = fnNode;
	let anc = parentMap.get(child) ?? child.parent;
	while (
		anc &&
		(anc.type === 'ParenthesizedExpression' ||
			TS_VALUE_WRAPPER_TYPES.has(anc.type) ||
			anc.type === 'TSNonNullExpression')
	) {
		child = anc;
		anc = parentMap.get(child) ?? child.parent;
	}
	if (
		anc &&
		(anc.type === 'CallExpression' || anc.type === 'OptionalCallExpression') &&
		unwrapTsExpr(anc.callee) === fnNode
	) {
		return anc;
	}
	return null;
}

function getDirectIifeCalleeAnalysis(callee, tsIR) {
	const cache = (tsIR._directIifeCalleeCache ??= new WeakMap());
	if (cache.has(callee)) return cache.get(callee);
	const {parentMap, sourceCode} = tsIR;
	let fnScope = sourceCode?.getScope(callee.body ?? callee) ?? null;
	while (fnScope && fnScope.block !== callee) {
		fnScope = fnScope.upper;
	}
	const paramVarToSlotIdx = new Map();
	const params = callee.params ?? [];
	const paramSlots = params.map((param, idx) => {
		const vars = [];
		for (const id of collectPatternBindings(param)) {
			const v = fnScope?.set.get(id.name) ?? resolveScopeVariable(sourceCode, callee.body ?? callee, id.name);
			if (v) {
				if (!paramVarToSlotIdx.has(v)) paramVarToSlotIdx.set(v, idx);
				vars.push(v);
			}
		}
		return {
			param,
			isRest: param?.type === 'RestElement',
			boundVars: vars,
			allDefaultExprs: collectPatternDefaultExprs(param),
			restUsedIndices: new Set(),
			restUsesAll: false,
		};
	});

	const roots = [];
	if (callee.expression && callee.body) {
		roots.push(callee.body);
	} else if (callee.body?.type === 'BlockStatement') {
		walkDirectIifeValueAndControlExprs(callee.body, (e) => roots.push(e));
	}

	const usedParamVars = new Set();
	const effectiveExprs = [...roots];
	const freeReadIdents = [];
	let usesArgumentsObject = false;
	const queuedExprs = new Set();
	const visitedReadIdents = new Set();
	const visitedWriteRefs = new Set();
	const queuedParamDefaults = new Set();
	const freeIdentSet = new Set();
	const queue = [];

	const enqueueExpr = (expr, recordEffective = false) => {
		if (!expr || typeof expr !== 'object') return;
		if (recordEffective) effectiveExprs.push(expr);
		if (queuedExprs.has(expr)) return;
		queuedExprs.add(expr);
		queue.push(expr);
	};

	const recordFreeIdent = (n) => {
		if (!freeIdentSet.has(n)) {
			freeIdentSet.add(n);
			freeReadIdents.push(n);
		}
	};

	const processIdent = (n, expr, fromDefaultOfcalleeParam) => {
		if (n?.type !== 'Identifier' || isNonValueIdentifierPosition(n, parentMap)) return;
		const v = resolveScopeVariable(sourceCode, n);
		if (n.name === 'arguments' && (!v || v.defs.length === 0)) {
			usesArgumentsObject = true;
			return;
		}
		if (!isIdentReadReference(n, v, tsIR)) return;
		if (!v) {
			if (!fromDefaultOfcalleeParam) recordFreeIdent(n);
			return;
		}
		if (paramVarToSlotIdx.has(v)) {
			if (!visitedReadIdents.has(n)) {
				visitedReadIdents.add(n);
				if (doesInitialParamReachRead(v, n, expr, callee, tsIR)) {
					usedParamVars.add(v);
					const slotIdx = paramVarToSlotIdx.get(v);
					const slot = paramSlots[slotIdx];
					if (slot.isRest) {
						const restParent = logicalParent(n, parentMap);
						if (
							(restParent?.type === 'MemberExpression' || restParent?.type === 'OptionalMemberExpression') &&
							restParent.computed &&
							restParent.object &&
							unwrapTsExpr(restParent.object) === n &&
							restParent.property?.type === 'Literal' &&
							Number.isInteger(restParent.property.value) &&
							restParent.property.value >= 0
						) {
							slot.restUsedIndices.add(restParent.property.value);
						} else {
							slot.restUsesAll = true;
						}
					}
					if (!queuedParamDefaults.has(v)) {
						queuedParamDefaults.add(v);
						for (const defExpr of slot.allDefaultExprs) {
							enqueueDefaultExpr(defExpr);
						}
					}
				}
				for (const writeRef of getReachableUnkilledWrites(v, n, expr, tsIR)) {
					if (visitedWriteRefs.has(writeRef)) continue;
					visitedWriteRefs.add(writeRef);
					if (writeRef.writeExpr) enqueueExpr(writeRef.writeExpr, true);
					for (const ctrl of controlExprsOfWrite(writeRef, parentMap)) enqueueExpr(ctrl, true);
				}
			}
			return;
		}
		if (isVariableLocalToFunction(v, callee, parentMap)) {
			if (!visitedReadIdents.has(n)) {
				visitedReadIdents.add(n);
				for (const writeRef of getReachableUnkilledWrites(v, n, expr, tsIR)) {
					if (visitedWriteRefs.has(writeRef)) continue;
					visitedWriteRefs.add(writeRef);
					if (writeRef.writeExpr) enqueueExpr(writeRef.writeExpr, !fromDefaultOfcalleeParam);
					for (const ctrl of controlExprsOfWrite(writeRef, parentMap)) {
						enqueueExpr(ctrl, !fromDefaultOfcalleeParam);
					}
				}
			}
			return;
		}
		if (!fromDefaultOfcalleeParam) recordFreeIdent(n);
	};

	const defaultQueue = [];
	const queuedDefaultExprs = new Set();
	const enqueueDefaultExpr = (expr) => {
		if (!expr || typeof expr !== 'object' || queuedDefaultExprs.has(expr)) return;
		queuedDefaultExprs.add(expr);
		defaultQueue.push(expr);
	};

	const walkExpr = (expr, rootExpr, fromDefault) => {
		const visitedNodes = new Set();
		const visit = (node) => {
			if (!node || typeof node !== 'object' || visitedNodes.has(node)) return;
			visitedNodes.add(node);
			if (isCoreFunctionNode(node) || node.type === 'ClassExpression' || node.type === 'ClassDeclaration') {
				return;
			}
			if (node.type === 'Identifier') {
				processIdent(node, rootExpr, fromDefault);
				return;
			}
			if (node.type === 'SequenceExpression') {
				const exprs = node.expressions ?? [];
				if (exprs.length > 0) visit(exprs[exprs.length - 1]);
				return;
			}
			if (node.type === 'AssignmentExpression' && node.operator === '=') {
				visit(node.right);
				return;
			}
			if (node.type === 'Property') {
				if (node.computed) visit(node.key);
				visit(node.value);
				return;
			}
			if (node.type === 'CallExpression' || node.type === 'OptionalCallExpression') {
				const innerCallee = unwrapTsExpr(node.callee);
				if (innerCallee && isCoreFunctionNode(innerCallee)) {
					const innerAnalysis = getDirectIifeCalleeAnalysis(innerCallee, tsIR);
					if (innerCallee.type === 'ArrowFunctionExpression' && innerAnalysis.usesArgumentsObject) {
						usesArgumentsObject = true;
					}
					for (const freeIdent of innerAnalysis.freeReadIdents) {
						processIdent(freeIdent, node, fromDefault);
					}
					forEachUsedDirectIifeArg(node, innerCallee, tsIR, (argExpr) => {
						if (fromDefault) {
							enqueueDefaultExpr(argExpr);
						} else {
							enqueueExpr(argExpr, false);
						}
					});
					return;
				}
			}
			for (const key of Object.keys(node)) {
				if (AST_SKIP_KEYS.has(key)) continue;
				const val = node[key];
				if (Array.isArray(val)) {
					for (const child of val) {
						if (child && typeof child === 'object' && typeof child.type === 'string') visit(child);
					}
				} else if (val && typeof val === 'object' && typeof val.type === 'string') {
					visit(val);
				}
			}
		};
		visit(expr);
	};

	for (const r of roots) {
		queuedExprs.add(r);
		queue.push(r);
	}
	while (queue.length > 0 || defaultQueue.length > 0) {
		while (queue.length > 0) {
			const expr = queue.pop();
			walkExpr(expr, expr, false);
		}
		while (defaultQueue.length > 0) {
			const defExpr = defaultQueue.pop();
			walkExpr(defExpr, defExpr, true);
		}
	}

	const summary = {
		paramSlots,
		paramVarToSlotIdx,
		usedParamVars,
		usesArgumentsObject,
		effectiveExprs,
		freeReadIdents,
	};
	cache.set(callee, summary);
	return summary;
}

function getIncomingDirectIifeParamExprs(variable, readIdent, anchorNode, tsIR) {
	if (!variable?.defs?.length) return [];
	const {parentMap} = tsIR;
	const out = [];
	for (const def of variable.defs) {
		if (def.type !== 'Parameter') continue;
		const fnNode = enclosingFunctionOf(def.name ?? def.node, parentMap);
		if (!fnNode) continue;
		const callNode = findDirectIifeCallForCallee(fnNode, parentMap);
		if (!callNode) continue;
		if (!doesInitialParamReachRead(variable, readIdent, anchorNode, fnNode, tsIR)) continue;
		const analysis = getDirectIifeCalleeAnalysis(fnNode, tsIR);
		const slotIdx = analysis.paramVarToSlotIdx.get(variable);
		if (slotIdx === undefined) continue;
		out.push(
			...collectParamInputExprsForSlot(
				callNode,
				analysis.paramSlots[slotIdx],
				slotIdx,
				analysis.paramSlots.length,
				tsIR?.sourceCode ?? null,
			),
		);
	}
	return out;
}

function summarizeStoreExpr(expr, tsIR, exprSummaryCache) {
	if (exprSummaryCache.has(expr)) return exprSummaryCache.get(expr);
	const directTargets = [];
	const readIdents = [];
	const visitedNodes = new Set();
	const visit = (node) => {
		const cur = unwrapTsExpr(node);
		if (!cur || visitedNodes.has(cur)) return;
		visitedNodes.add(cur);
		if (isCoreFunctionNode(cur) || cur.type === 'ClassExpression' || cur.type === 'ClassDeclaration') {
			return;
		}
		if (cur.type === 'Identifier') {
			const direct = tsIR.resolveStoreVar(cur);
			if (direct) {
				directTargets.push(direct);
			} else {
				readIdents.push(cur);
			}
			return;
		}
		if (cur.type === 'MemberExpression' || cur.type === 'OptionalMemberExpression') {
			const targetExpr = unwrapRootMemberObject(cur);
			const resolved = targetExpr ? tsIR.resolveStoreVar(targetExpr) : null;
			if (resolved) {
				directTargets.push(resolved);
			} else {
				visit(cur.object);
			}
			if (cur.computed) {
				visit(cur.property);
			}
			return;
		}
		if (cur.type === 'SequenceExpression') {
			const exprs = cur.expressions ?? [];
			if (exprs.length > 0) {
				visit(exprs[exprs.length - 1]);
			}
			return;
		}
		if (cur.type === 'CallExpression' || cur.type === 'OptionalCallExpression' || cur.type === 'NewExpression') {
			const callee = unwrapTsExpr(cur.callee);
			if (cur.type !== 'NewExpression' && callee && isCoreFunctionNode(callee)) {
				const analysis = getDirectIifeCalleeAnalysis(callee, tsIR);
				for (const eff of analysis.effectiveExprs) {
					visit(eff);
				}
				forEachUsedDirectIifeArg(cur, callee, tsIR, visit);
			} else {
				visit(cur.callee);
				for (const arg of cur.arguments ?? []) {
					visit(arg);
				}
			}
			return;
		}
		if (cur.type === 'AssignmentExpression' && cur.operator === '=') {
			visit(cur.right);
			return;
		}
		if (cur.type === 'UnaryExpression' && cur.operator === 'void') {
			return;
		}
		if (cur.type === 'Property') {
			if (cur.computed) {
				visit(cur.key);
			}
			visit(cur.value);
			return;
		}
		for (const key of Object.keys(cur)) {
			if (AST_SKIP_KEYS.has(key)) continue;
			const val = cur[key];
			if (Array.isArray(val)) {
				for (const child of val) {
					if (child && typeof child === 'object' && typeof child.type === 'string') {
						visit(child);
					}
				}
			} else if (val && typeof val === 'object' && typeof val.type === 'string') {
				visit(val);
			}
		}
	};
	visit(expr);
	const summary = {directTargets: dedupeStoreTargets(directTargets), readIdents};
	exprSummaryCache.set(expr, summary);
	return summary;
}

function isNonValueIdentifierPosition(node, parentMap) {
	const parent = parentMap.get(node) ?? node.parent;
	if (parent) {
		if (
			(parent.type === 'MemberExpression' || parent.type === 'OptionalMemberExpression') &&
			!parent.computed &&
			parent.property === node
		) {
			return true;
		}
		if (parent.type === 'Property' && parent.key === node && !parent.computed && !parent.shorthand) {
			return true;
		}
		if (
			(parent.type === 'MethodDefinition' ||
				parent.type === 'PropertyDefinition' ||
				parent.type === 'AccessorProperty') &&
			parent.key === node &&
			!parent.computed
		) {
			return true;
		}
		if (
			(parent.type === 'LabeledStatement' || parent.type === 'BreakStatement' || parent.type === 'ContinueStatement') &&
			parent.label === node
		) {
			return true;
		}
		if (parent.type === 'VariableDeclarator' && parent.id === node) {
			return true;
		}
		if (
			(parent.type === 'FunctionDeclaration' ||
				parent.type === 'FunctionExpression' ||
				parent.type === 'ClassDeclaration' ||
				parent.type === 'ClassExpression') &&
			parent.id === node
		) {
			return true;
		}
	}
	return isInTsTypePosition(node, parentMap);
}

function collectPatternBindings(pattern, out = []) {
	if (!pattern || typeof pattern !== 'object') return out;
	if (pattern.type === 'Identifier') {
		out.push(pattern);
		return out;
	}
	if (pattern.type === 'AssignmentPattern') {
		return collectPatternBindings(pattern.left, out);
	}
	if (pattern.type === 'RestElement') {
		return collectPatternBindings(pattern.argument, out);
	}
	if (pattern.type === 'ArrayPattern') {
		for (const el of pattern.elements ?? []) {
			if (el) collectPatternBindings(el, out);
		}
		return out;
	}
	if (pattern.type === 'ObjectPattern') {
		for (const prop of pattern.properties ?? []) {
			if (prop.type === 'RestElement') {
				collectPatternBindings(prop.argument, out);
			} else if (prop.type === 'Property') {
				collectPatternBindings(prop.value, out);
			}
		}
	}
	return out;
}

function collectPatternDefaultExprs(pattern, out = []) {
	if (!pattern || typeof pattern !== 'object') return out;
	if (pattern.type === 'AssignmentPattern') {
		if (pattern.right) out.push(pattern.right);
		collectPatternDefaultExprs(pattern.left, out);
	} else if (pattern.type === 'RestElement') {
		collectPatternDefaultExprs(pattern.argument, out);
	} else if (pattern.type === 'ArrayPattern') {
		for (const el of pattern.elements ?? []) {
			if (el) collectPatternDefaultExprs(el, out);
		}
	} else if (pattern.type === 'ObjectPattern') {
		for (const prop of pattern.properties ?? []) {
			if (prop.type === 'RestElement') {
				collectPatternDefaultExprs(prop.argument, out);
			} else if (prop.type === 'Property') {
				if (prop.computed && prop.key) out.push(prop.key);
				collectPatternDefaultExprs(prop.value, out);
			}
		}
	}
	return out;
}

function forEachUsedDirectIifeArg(callNode, callee, tsIR, onArg) {
	const args = callNode.arguments ?? [];
	const params = callee.params ?? [];
	if (!tsIR?.sourceCode) {
		for (const arg of args) onArg(arg);
		for (const param of params) {
			for (const defExpr of collectPatternDefaultExprs(param)) onArg(defExpr);
		}
		return;
	}
	const analysis = getDirectIifeCalleeAnalysis(callee, tsIR);
	if (args.length === 0 && analysis.paramSlots.every((slot) => slot.allDefaultExprs.length === 0)) return;
	if (analysis.usesArgumentsObject) {
		for (const arg of args) onArg(arg);
		for (const slot of analysis.paramSlots) {
			for (const defExpr of slot.allDefaultExprs) onArg(defExpr);
		}
		return;
	}
	for (let i = 0; i < analysis.paramSlots.length; i++) {
		const slot = analysis.paramSlots[i];
		if (!slot.boundVars.some((v) => analysis.usedParamVars.has(v))) continue;
		for (const inputExpr of collectParamInputExprsForSlot(
			callNode,
			slot,
			i,
			analysis.paramSlots.length,
			tsIR?.sourceCode ?? null,
		)) {
			onArg(inputExpr);
		}
	}
}

function createStoreReachabilitySolver(tsIR) {
	const nodeCache = new Map();
	const exprSummaryCache = new Map();
	const nodeEdges = new Map();
	const identAnchorMap = new WeakMap();
	let nextIndex = 0;
	const indexMap = new Map();
	const lowlinkMap = new Map();
	const onStack = new Set();
	const stack = [];

	const computeEdges = (u) => {
		if (nodeEdges.has(u)) return nodeEdges.get(u);
		let directTargets = [];
		let succs = [];
		if (typeof u.isWrite === 'function') {
			const summary = summarizeStoreExpr(u.writeExpr, tsIR, exprSummaryCache);
			const controls = controlExprsOfWrite(u, tsIR.parentMap);
			if (controls.length === 0) {
				directTargets = summary.directTargets;
				succs = summary.readIdents;
			} else {
				const combinedTargets = [...summary.directTargets];
				const combinedIdents = [...summary.readIdents];
				for (const ctrlExpr of controls) {
					const ctrlSummary = summarizeStoreExpr(ctrlExpr, tsIR, exprSummaryCache);
					combinedTargets.push(...ctrlSummary.directTargets);
					combinedIdents.push(...ctrlSummary.readIdents);
				}
				directTargets = dedupeStoreTargets(combinedTargets);
				succs = combinedIdents;
			}
		} else {
			const v = resolveScopeVariable(tsIR.sourceCode, u);
			if (v) {
				const anchor = identAnchorMap.get(u) ?? u;
				const writeRefs = getReachableUnkilledWrites(v, u, anchor, tsIR);
				const incomingParamExprs = getIncomingDirectIifeParamExprs(v, u, anchor, tsIR);
				if (incomingParamExprs.length === 0) {
					succs = writeRefs;
				} else {
					const combinedTargets = [];
					const combinedSuccs = [...writeRefs];
					for (const inExpr of incomingParamExprs) {
						const inSummary = summarizeStoreExpr(inExpr, tsIR, exprSummaryCache);
						combinedTargets.push(...inSummary.directTargets);
						combinedSuccs.push(...inSummary.readIdents);
					}
					directTargets = dedupeStoreTargets(combinedTargets);
					succs = combinedSuccs;
				}
			}
		}
		const info = {directTargets, succs};
		nodeEdges.set(u, info);
		return info;
	};

	const strongConnect = (u) => {
		const uIndex = nextIndex++;
		indexMap.set(u, uIndex);
		lowlinkMap.set(u, uIndex);
		stack.push(u);
		onStack.add(u);
		const {succs} = computeEdges(u);
		for (const w of succs) {
			if (nodeCache.has(w)) continue;
			if (!indexMap.has(w)) {
				strongConnect(w);
				lowlinkMap.set(u, Math.min(lowlinkMap.get(u), lowlinkMap.get(w)));
			} else if (onStack.has(w)) {
				lowlinkMap.set(u, Math.min(lowlinkMap.get(u), indexMap.get(w)));
			}
		}
		if (lowlinkMap.get(u) === uIndex) {
			const scc = [];
			while (true) {
				const w = stack.pop();
				onStack.delete(w);
				scc.push(w);
				if (w === u) break;
			}
			const combined = [];
			for (const member of scc) {
				const info = computeEdges(member);
				combined.push(...info.directTargets);
				for (const child of info.succs) {
					const cached = nodeCache.get(child);
					if (cached) combined.push(...cached);
				}
			}
			const finalTargets = dedupeStoreTargets(combined);
			for (const member of scc) {
				nodeCache.set(member, finalTargets);
			}
		}
	};

	return {
		targetsForRef(ref) {
			if (!nodeCache.has(ref)) {
				strongConnect(ref);
			}
			return nodeCache.get(ref) ?? [];
		},
		targetsForIdent(identNode, anchorNode = identNode) {
			if (!nodeCache.has(identNode)) {
				if (!identAnchorMap.has(identNode)) {
					identAnchorMap.set(identNode, anchorNode);
				}
				strongConnect(identNode);
			}
			return nodeCache.get(identNode) ?? [];
		},
	};
}

function traverseEffectiveDepValueAst(node, visitor, tsIR = null, visitedNodes = new Set()) {
	if (!node || typeof node !== 'object' || visitedNodes.has(node)) return;
	visitedNodes.add(node);
	visitor(node);
	if (node.type === 'SequenceExpression') {
		const exprs = node.expressions ?? [];
		if (exprs.length > 0) {
			traverseEffectiveDepValueAst(exprs[exprs.length - 1], visitor, tsIR, visitedNodes);
		}
		return;
	}
	if (node.type === 'AssignmentExpression' && node.operator === '=') {
		traverseEffectiveDepValueAst(node.right, visitor, tsIR, visitedNodes);
		return;
	}
	if (node.type === 'UnaryExpression' && node.operator === 'void') {
		return;
	}
	if (node.type === 'CallExpression' || node.type === 'OptionalCallExpression') {
		const callee = unwrapTsExpr(node.callee);
		if (callee && isCoreFunctionNode(callee)) {
			if (tsIR?.sourceCode) {
				const analysis = getDirectIifeCalleeAnalysis(callee, tsIR);
				for (const eff of analysis.effectiveExprs) {
					traverseEffectiveDepValueAst(eff, visitor, tsIR, visitedNodes);
				}
			} else if (callee.expression && callee.body) {
				traverseEffectiveDepValueAst(callee.body, visitor, tsIR, visitedNodes);
			} else if (callee.body?.type === 'BlockStatement') {
				walkDirectIifeValueAndControlExprs(callee.body, (e) =>
					traverseEffectiveDepValueAst(e, visitor, tsIR, visitedNodes),
				);
			}
			forEachUsedDirectIifeArg(node, callee, tsIR, (arg) =>
				traverseEffectiveDepValueAst(arg, visitor, tsIR, visitedNodes),
			);
			return;
		}
	}
	for (const key of Object.keys(node)) {
		if (AST_SKIP_KEYS.has(key)) continue;
		const val = node[key];
		if (Array.isArray(val)) {
			for (const child of val) {
				if (child && typeof child === 'object' && typeof child.type === 'string') {
					traverseEffectiveDepValueAst(child, visitor, tsIR, visitedNodes);
				}
			}
		} else if (val && typeof val === 'object' && typeof val.type === 'string') {
			traverseEffectiveDepValueAst(val, visitor, tsIR, visitedNodes);
		}
	}
}

function hasReactivityIdent(depsNode, read, tsIR) {
	const {parentMap} = tsIR;
	const solver = createStoreReachabilitySolver(tsIR);
	let found = false;
	traverseEffectiveDepValueAst(
		depsNode,
		(n) => {
			if (found || n.type !== 'Identifier') return;
			if (tsIR.resolveStoreVar(n)) return;
			const p = parentMap.get(n) ?? n.parent;
			const isDirectMemberProp =
				(p?.type === 'MemberExpression' || p?.type === 'OptionalMemberExpression') && !p.computed && p.property === n;
			if (!isDirectMemberProp && isNonValueIdentifierPosition(n, parentMap)) return;
			if (isDirectMemberProp) {
				const rootObj = unwrapRootMemberObject(p.object);
				const resolved = rootObj ? tsIR.resolveStoreVar(rootObj) : null;
				if (resolved) {
					const matchesReadStore =
						(read.storeVar && resolved.variable === read.storeVar) || resolved.storeName === read.store;
					if (!matchesReadStore) return;
				}
			} else {
				const v = resolveScopeVariable(tsIR.sourceCode, n);
				if (!isIdentReadReference(n, v, tsIR)) return;
				if (v) {
					let mismatchOtherStore = false;
					for (const resolved of solver.targetsForIdent(n, depsNode)) {
						const matchesReadStore =
							(read.storeVar && resolved.variable === read.storeVar) || resolved.storeName === read.store;
						if (!matchesReadStore) {
							mismatchOtherStore = true;
							break;
						}
					}
					if (mismatchOtherStore) return;
				}
			}
			if (splitIdentWords(n.name).some((word) => REACTIVITY_WORD_RE.test(word))) {
				found = true;
			}
		},
		tsIR,
	);
	return found;
}

function depsHasBindingRead(depsNode, targetIdent, targetVar, tsIR) {
	let found = false;
	traverseEffectiveDepValueAst(
		depsNode,
		(n) => {
			if (found || n.type !== 'Identifier' || isNonValueIdentifierPosition(n, tsIR.parentMap)) return;
			const resolved = resolveScopeVariable(tsIR.sourceCode, n);
			if (!isIdentReadReference(n, resolved, tsIR)) return;
			if (targetVar) {
				if (resolved === targetVar) {
					found = true;
				}
			} else if (!resolved && n.name === targetIdent) {
				found = true;
			}
		},
		tsIR,
	);
	return found;
}

function isDepsTrackingStore(depsNode, read, tsIR) {
	if (hasReactivityIdent(depsNode, read, tsIR)) return true;
	// Require a reactive property/collection read (or invoked read) on the store/alias in deps;
	// bare `[Store]`, `[storeAlias]`, or stable method refs like `[Store.toString]` / `[Store.getX]`
	// do not invalidate when MobX mutates observable properties.
	const {parentMap} = tsIR;
	let tracked = false;
	traverseEffectiveDepValueAst(
		depsNode,
		(n) => {
			if (tracked || n.type !== 'MemberExpression' || n.computed) return;
			const resolved = tsIR.resolveStoreVar(n.object);
			if (!resolved) return;
			if (!((read.storeVar && resolved.variable === read.storeVar) || resolved.storeName === read.store)) {
				return;
			}
			const prop = n.property?.type === 'Identifier' ? n.property.name : '';
			if (
				!prop ||
				OBJECT_PROTO_PROPS.has(prop) ||
				NON_REACTIVE_STORE_METHOD_RE.test(prop) ||
				!isObservableStorePropCandidate(prop)
			) {
				return;
			}
			const parent = logicalParent(n, parentMap);
			const isInvoked = parent?.type === 'CallExpression' && unwrapTsExpr(parent.callee) === n;
			if ((METHOD_LIKE_STORE_PROP_RE.test(prop) || (prop === read.prop && read.isCall)) && !isInvoked) {
				return;
			}
			tracked = true;
		},
		tsIR,
	);
	return tracked;
}

function isInTsTypePosition(node, parentMap) {
	let child = node;
	let anc = parentMap.get(node) ?? node.parent;
	while (anc) {
		if (TS_VALUE_WRAPPER_TYPES.has(anc.type)) {
			if (child === anc.typeAnnotation) return true;
			if (child === anc.expression) {
				child = anc;
				anc = parentMap.get(anc) ?? anc.parent;
				continue;
			}
			return true;
		}
		if (anc.type === 'TSNonNullExpression') {
			child = anc;
			anc = parentMap.get(anc) ?? anc.parent;
			continue;
		}
		if (anc.type.startsWith('TS')) return true;
		child = anc;
		anc = parentMap.get(anc) ?? anc.parent;
	}
	return false;
}

function isPhysicalDeviceCheck(expr) {
	const cur = unwrapTsExpr(expr);
	if (!cur) return false;
	if (
		cur.type === 'MemberExpression' &&
		!cur.computed &&
		cur.object?.type === 'Identifier' &&
		cur.object.name === 'Platform' &&
		cur.property?.type === 'Identifier' &&
		(cur.property.name === 'isMobileDevice' || cur.property.name === 'isTabletDevice')
	) {
		return true;
	}
	if (cur.type === 'LogicalExpression') {
		if (cur.operator === '&&') {
			return isPhysicalDeviceCheck(cur.left) || isPhysicalDeviceCheck(cur.right);
		}
		if (cur.operator === '||') {
			return isPhysicalDeviceCheck(cur.left) && isPhysicalDeviceCheck(cur.right);
		}
	}
	return false;
}

function isInsidePhysicalDeviceGuard(parentMap, node) {
	let child = node;
	let anc = parentMap.get(node) ?? node.parent;
	while (anc) {
		if (isCoreFunctionNode(anc)) break;
		if (
			(anc.type === 'IfStatement' || anc.type === 'ConditionalExpression') &&
			anc.consequent === child &&
			isPhysicalDeviceCheck(anc.test)
		) {
			return true;
		}
		if (
			anc.type === 'LogicalExpression' &&
			anc.operator === '&&' &&
			anc.right === child &&
			isPhysicalDeviceCheck(anc.left)
		) {
			return true;
		}
		child = anc;
		anc = parentMap.get(anc) ?? anc.parent;
	}
	return false;
}

function hasSetterCallInAst(node, stateSetterNames) {
	if (!node || stateSetterNames.size === 0) return false;
	let found = false;
	traverseAst(node, (inner) => {
		if (found || inner.type !== 'CallExpression') return;
		const callee = unwrapTsExpr(inner.callee);
		if (callee?.type === 'Identifier' && stateSetterNames.has(callee.name)) {
			found = true;
		}
	});
	return found;
}

function hasOnceOrSignalOption(listenerCall, tsIR) {
	const thirdArg = unwrapTsExpr(listenerCall.arguments[2]);
	if (!thirdArg) return false;
	if (thirdArg.type === 'ObjectExpression') {
		for (const prop of thirdArg.properties) {
			if (prop.type === 'Property' && !prop.computed && !prop.method) {
				const key = identName(prop.key);
				if (key === 'signal') return true;
				if (key === 'once' && prop.value?.type === 'Literal' && prop.value.value === true) return true;
			} else if (prop.type === 'SpreadElement') {
				const spreadText = tsIR.sourceUnit.source.slice(spanStart(prop), spanEnd(prop));
				if (/\b(?:once|signal)\b/.test(spreadText)) return true;
			}
		}
		return false;
	}
	const argText = tsIR.sourceUnit.source.slice(spanStart(thirdArg), spanEnd(thirdArg));
	return /\bsignal\b/.test(argText);
}

/**
 * Checks CSS `@media` pixel queries using shared `CssStylesheetIR`, and CSS module classes nothing reads.
 * @param {{
 *   sourceUnit: import('../source-unit.mjs').SourceUnit;
 *   rules?: Set<string>;
 *   workspaceFacts?: import('../discovery.mjs').WorkspaceFacts | null;
 *   emit: (diag: any) => boolean;
 * }} ctx
 */
export function runWebSafetyCssPass({sourceUnit, rules = ALL_WEB_SAFETY_RULES, workspaceFacts = null, emit}) {
	if (rules.has('css-module-orphan-class') && workspaceFacts) {
		runCssModuleOrphanClassCheck({sourceUnit, workspaceFacts, emit});
	}
	if (!rules.has('zoom-blind-viewport')) return;
	const cssIR = sourceUnit.getCssIR();
	for (const entry of cssIR.entries) {
		if (!CSS_MEDIA_PX_RE.test(entry.code) && CSS_MEDIA_SIZE_LENGTH_RE.test(entry.code)) {
			const trimmed = entry.trimmedRaw;
			const message = `CSS @media query \`${trimmed}\` sizes the window in rem, em or a px range, which ignores desktop zoom: a media query's rem is the browser's 16px (use @container app-viewport in rem to fit the window, or .mobile-layout for phone design; tyne-chat/tyne#1298)`;
			emit({
				linter: 'web-safety',
				rule: 'zoom-blind-viewport',
				line: entry.line,
				col: 1,
				enclosing: '',
				symbol: trimmed,
				target: '@media',
				message,
				formatted: `${sourceUnit.displayFile}:${entry.line}:1: [zoom-blind-viewport] ${message}`,
				ignoreKinds: ['web-safety-ignore', 'px-ok'],
			});
		}
		if (CSS_MEDIA_PX_RE.test(entry.code)) {
			const trimmed = entry.trimmedRaw;
			const message = `CSS @media pixel query \`${trimmed}\` ignores desktop zoom (use @container in rem or mark with \`/* px-ok: <reason> */\`; tyne-chat/tyne#639)`;
			emit({
				linter: 'web-safety',
				rule: 'zoom-blind-viewport',
				line: entry.line,
				col: 1,
				enclosing: '',
				symbol: trimmed,
				target: '@media',
				message,
				formatted: `${sourceUnit.displayFile}:${entry.line}:1: [zoom-blind-viewport] ${message}`,
				ignoreKinds: ['web-safety-ignore', 'px-ok'],
			});
		}
	}
}

/**
 * `css-module-orphan-class` (tyne-chat/tyne#1213): a class selector on the fork's lines of a CSS module that no
 * app file importing the module reads (`styles.headerLabel`), and no `composes:` pulls in, styles nothing.
 * Upstream moving an element into another component leaves the fork's block for it behind this way, and a fork
 * rewrite can leave its own module's rules behind (tyne-chat/tyne#1214). Only the fork's lines are checked when the
 * file's provenance is known: upstream's own unused classes are upstream's. A module read through an index that is
 * not a string literal, or passed on whole, is
 * skipped (its readers cannot be named), as is one that is not among the workspace's files.
 * @param {{sourceUnit: import('../source-unit.mjs').SourceUnit; workspaceFacts: import('../discovery.mjs').WorkspaceFacts; emit: (diag: any) => boolean}} ctx
 */
function runCssModuleOrphanClassCheck({sourceUnit, workspaceFacts, emit}) {
	if (!/\.module\.css$/.test(sourceUnit.repoFile) || !sourceUnit.repoFile.startsWith('fluxer_app/src/')) return;
	const forkLines = sourceUnit.forkLines;
	if (forkLines instanceof Set && forkLines.size === 0) return;
	const selectors = extractCssModuleClassSelectors(sourceUnit.source).filter(
		(sel) => !(forkLines instanceof Set) || forkLines.has(sel.line),
	);
	if (selectors.length === 0) return;
	const usage = workspaceFacts.getCssModuleUsage(sourceUnit.repoFile);
	// A module outside the scanned workspace (a test's made-up file) has no countable importers.
	if (!usage.known || usage.open.length > 0) return;
	for (const sel of selectors) {
		const exported = cssModuleExportName(sel.name);
		if (usage.reads.has(exported) || usage.composed.has(exported)) continue;
		const why =
			usage.importers.length === 0
				? 'no app file imports this CSS module'
				: `none of the ${usage.importers.length} app file(s) importing this module reads \`${exported}\``;
		const message = `\`.${sel.name}\` styles nothing: ${why} (if upstream moved the element, move the fork's rule to the module that styles it now; otherwise remove it; tyne-chat/tyne#1213)`;
		emit({
			linter: 'web-safety',
			rule: 'css-module-orphan-class',
			line: sel.line,
			col: sel.col,
			enclosing: '',
			symbol: `.${sel.name}`,
			target: 'css-module',
			message,
			formatted: `${sourceUnit.displayFile}:${sel.line}:${sel.col}: [css-module-orphan-class] ${message}`,
			ignoreKinds: ['web-safety-ignore'],
		});
	}
}

/**
 * `css-module-unknown-class` (tyne-chat/tyne#1215): a read of an imported CSS module (`styles.x`, `styles['x']`,
 * `` styles[`type_${kind}`] ``, or through a `const` holding such a key) whose name can match none of the names the
 * build exports. The build exports camelCase names only, so the read is always `undefined`; a cast to
 * `keyof typeof styles` keeps tsc from saying so. Keys known only at run time (props, parameters) are not checked.
 * @param {{tsIR: any; workspaceFacts: import('../discovery.mjs').WorkspaceFacts; emitProblem: Function}} ctx
 * @returns {((node: any) => void) | null}
 */
function createCssModuleUnknownClassCheck({tsIR, workspaceFacts, emitProblem}) {
	const {sourceUnit, sourceCode, ast} = tsIR;
	if (!sourceUnit.repoFile.startsWith('fluxer_app/src/') || !sourceUnit.source.includes('.module.css')) return null;
	const moduleByLocal = new Map();
	for (const stmt of ast.body ?? []) {
		if (stmt.type !== 'ImportDeclaration' || stmt.importKind === 'type') continue;
		const cssPath = resolveCssModuleSpecifier(sourceUnit.repoFile, stmt.source?.value);
		if (!cssPath) continue;
		for (const spec of stmt.specifiers) {
			const isWholeModule =
				spec.type === 'ImportDefaultSpecifier' ||
				spec.type === 'ImportNamespaceSpecifier' ||
				(spec.type === 'ImportSpecifier' && identName(spec.imported) === 'default');
			if (isWholeModule) moduleByLocal.set(spec.local, cssPath);
		}
	}
	if (moduleByLocal.size === 0) return null;
	// The import's binding, or a `const` alias of it (`const s = styles`), never a local that shadows the name.
	const cssModuleOf = (ident, depth = 0) => {
		const variable = resolveScopeVariable(sourceCode, ident);
		if (variable?.defs.length !== 1) return undefined;
		const def = variable.defs[0];
		if (def.type === 'ImportBinding') return moduleByLocal.get(def.name);
		const init = depth < 4 ? getStrictImmutableConstInit(ident, sourceCode) : null;
		return init?.type === 'Identifier' ? cssModuleOf(init, depth + 1) : undefined;
	};

	return (node) => {
		const object = unwrapTsExpr(node.object);
		if (object?.type !== 'Identifier') return;
		const cssPath = cssModuleOf(object);
		if (!cssPath) return;
		const exported = workspaceFacts.getCssModuleExports(cssPath);
		if (!exported) return;
		let shapes = [];
		if (node.computed) shapes = cssModuleKeyShapes(node.property, sourceCode);
		else if (node.property.type === 'Identifier') shapes = [[node.property.name]];
		const reported = new Set();
		for (const shape of shapes) {
			if (cssModuleKeyShapeCanMatch(shape, exported)) continue;
			const key = formatCssModuleKeyShape(shape);
			if (reported.has(key)) continue;
			reported.add(key);
			const isStatic = shape.every((part) => typeof part === 'string');
			const fix =
				isStatic && exported.has(cssModuleExportName(key))
					? `; the build exports it as \`${cssModuleExportName(key)}\``
					: '';
			const message = `\`${key}\` can never name a class of ${cssPath.slice('fluxer_app/'.length)}: the build exports camelCase names only, so this read is always undefined${fix} (tyne-chat/tyne#1215)`;
			emitProblem('css-module-unknown-class', node.loc.start.line, node.loc.start.column + 1, message, {
				enclosing: tsIR.enclosingSymbol(node),
				symbol: key,
				target: cssPath,
			});
		}
	};
}

/**
 * Creates Stage 4 AST hooks for all `web-safety` JS/TS rules using `TsModuleIR`.
 * @param {{
 *   tsIR: ReturnType<import('../ir-ts.mjs').buildTsModuleIRFromSourceCode>;
 *   rules?: Set<string>;
 *   emit: (diag: any) => boolean;
 * }} ctx
 */
export function createWebSafetyAstPass({
	tsIR,
	rules = ALL_WEB_SAFETY_RULES,
	workspaceFacts = null,
	gitRef = null,
	isBaselinePass = false,
	onUnpinnedBaselineLookup = null,
	emit,
}) {
	const {sourceUnit, sourceCode, messagesIdent, mobxReactiveHelpers, parentMap} = tsIR;
	const {source, displayFile} = sourceUnit;
	const allowRawStorage = displayFile.includes('src/features/platform/state/');
	const isChannelMessagesCacheHost = displayFile.endsWith('src/features/channel/components/ChannelMessages.tsx');

	const fnStack = [];
	const compStack = [];

	const emitProblem = (rule, line, col, message, meta = {}) =>
		emit({
			linter: 'web-safety',
			rule,
			line,
			col,
			enclosing: meta.enclosing ?? '',
			symbol: meta.symbol,
			target: meta.target,
			dedupeKey: meta.dedupeKey,
			message,
			formatted: `${displayFile}:${line}:${col}: [${rule}] ${message}`,
			ignoreKinds: rule === 'zoom-blind-viewport' ? ['web-safety-ignore', 'px-ok'] : ['web-safety-ignore'],
			ignoreLines: meta.ignoreLines ?? [line],
		});

	const checkCssModuleRead =
		rules.has('css-module-unknown-class') && workspaceFacts
			? createCssModuleUnknownClassCheck({tsIR, workspaceFacts, emitProblem})
			: null;

	const zoomPass = createWebSafetyZoomAstPass({tsIR, rules, emitProblem});
	const middleClickPass = createWebSafetyMiddleClickAstPass({tsIR, rules, emitProblem});

	const roadmapPass = createWebSafetyRoadmapAstPass({
		tsIR,
		rules,
		workspaceFacts,
		gitRef,
		isBaselinePass,
		onUnpinnedBaselineLookup,
		emitProblem,
	});

	const enter = (node) => {
		const rawParent = parentMap.get(node) ?? node.parent;
		const parent = logicalParent(node, parentMap);
		const grandParent = parent ? logicalParent(parent, parentMap) : undefined;
		const line = node.loc?.start.line;
		const col = (node.loc?.start.column ?? 0) + 1;

		// Rule: web-upstream-branding (tyne-chat/tyne#1018)
		if (rules.has('web-upstream-branding') && line) {
			const text = brandingTextOf(node, rawParent);
			if (text !== null) {
				for (const host of upstreamBrandingMatches(text)) {
					emitProblem('web-upstream-branding', line, col, upstreamBrandingMessage(host), {
						enclosing: tsIR.enclosingSymbol(node),
						symbol: host,
					});
				}
			}
		}

		// Rule: raw-web-storage
		if (
			rules.has('raw-web-storage') &&
			!allowRawStorage &&
			node.type === 'Identifier' &&
			(node.name === 'localStorage' || node.name === 'sessionStorage') &&
			line
		) {
			const parentObj = rawParent?.type === 'MemberExpression' ? unwrapTsExpr(rawParent.object) : null;
			const isGlobalMemberProp =
				rawParent?.type === 'MemberExpression' &&
				rawParent.property === node &&
				!rawParent.computed &&
				parentObj?.type === 'Identifier' &&
				(parentObj.name === 'window' || parentObj.name === 'globalThis');
			const isNonGlobalProp =
				rawParent?.type === 'MemberExpression' &&
				rawParent.property === node &&
				!rawParent.computed &&
				!isGlobalMemberProp;
			const isObjKey = rawParent?.type === 'Property' && rawParent.key === node && !rawParent.computed;
			const isImportSpecifier = rawParent?.type === 'ImportSpecifier' && rawParent.imported === node;
			const isParamOrBinding =
				rawParent?.type === 'VariableDeclarator' && rawParent.id === node
					? true
					: tsIR.hasAncestor(
							node,
							(a) =>
								(a.type === 'VariableDeclarator' && nodeInBindingTarget(a.id, node)) ||
								(isCoreFunctionNode(a) && a.params.some((p) => nodeInBindingTarget(p, node))) ||
								(a.type === 'CatchClause' && nodeInBindingTarget(a.param, node)),
						);
			const isTypePos = isInTsTypePosition(node, parentMap);
			const isShadowedRef = !isGlobalMemberProp && tsIR.isLexicallyShadowed(node, node.name);
			if (!isNonGlobalProp && !isObjKey && !isImportSpecifier && !isParamOrBinding && !isTypePos && !isShadowedRef) {
				emitProblem(
					'raw-web-storage',
					line,
					col,
					`direct \`${node.name}\` usage fails in production builds where storage is stripped (use AppStorage / makePersistent; tyne-chat/tyne#140)`,
					{enclosing: tsIR.enclosingSymbol(node), symbol: node.name},
				);
			}
		}

		// Rule: zoom-blind-viewport (JS/TS)
		if (rules.has('zoom-blind-viewport') && !tsIR.importsZoomScale && line) {
			if (
				node.type === 'MemberExpression' &&
				!node.computed &&
				node.object.type === 'Identifier' &&
				node.object.name === 'window' &&
				node.property.type === 'Identifier' &&
				(node.property.name === 'innerWidth' || node.property.name === 'innerHeight') &&
				parent?.type === 'BinaryExpression' &&
				(parent.operator === '<' || parent.operator === '<=' || parent.operator === '>' || parent.operator === '>=')
			) {
				const otherOperand = parent.left === node ? parent.right : parent.left;
				if (!tsIR.isDomRectEdgeExpr(otherOperand, node) && !isInsidePhysicalDeviceGuard(parentMap, node)) {
					emitProblem(
						'zoom-blind-viewport',
						line,
						col,
						`\`window.${node.property.name}\` comparison without \`getAppRemScale()\` ignores desktop zoom (tyne-chat/tyne#639)`,
						{enclosing: tsIR.enclosingSymbol(node), target: `window.${node.property.name}`},
					);
				}
			} else if (node.type === 'CallExpression' && identName(node.callee) === 'matchMedia' && node.arguments[0]) {
				const argNode = node.arguments[0];
				const argSrc = source.slice(spanStart(argNode), spanEnd(argNode));
				if (/\b(min|max)-(width|height)\s*:\s*\d+(?:\.\d+)?px\b/i.test(argSrc)) {
					emitProblem(
						'zoom-blind-viewport',
						line,
						col,
						`\`matchMedia(${argSrc})\` without \`getAppRemScale()\` ignores desktop zoom (tyne-chat/tyne#639)`,
						{enclosing: tsIR.enclosingSymbol(node), target: 'matchMedia()'},
					);
				} else if (MEDIA_QUERY_SIZE_LENGTH_RE.test(argSrc)) {
					emitProblem(
						'zoom-blind-viewport',
						line,
						col,
						`\`matchMedia(${argSrc})\` sizes the window in rem, em or a px range, which ignores desktop zoom: a media query's rem is the browser's 16px (compare \`Window.designSize\`; tyne-chat/tyne#1298)`,
						{enclosing: tsIR.enclosingSymbol(node), target: 'matchMedia()'},
					);
				}
			}
		}

		if (isCoreFunctionNode(node)) {
			const fnIR = tsIR.functionIRMap.get(node);
			const state = {
				fnIR,
				hasJSX: false,
				renderStoreReads: [],
				memoStoreReads: [],
				storeSnapshotBindings: [],
				readsMessagesGet: null,
				readsMessagesVersion: false,
				hasCleanupReturn: node.body?.type !== 'BlockStatement',
				effectResources: [],
			};
			fnStack.push(state);
			if (fnIR.isTopComp) compStack.push(state);
		}

		const curFn = fnStack.at(-1);
		const curComp = compStack.at(-1);
		if (curComp && (node.type === 'JSXElement' || node.type === 'JSXFragment')) {
			curComp.hasJSX = true;
		}

		if (curFn && node.type === 'VariableDeclarator' && node.id?.type === 'Identifier' && node.init) {
			const initUnwrapped = unwrapTsExpr(node.init);
			let initMember = null;
			if (initUnwrapped?.type === 'MemberExpression') {
				initMember = initUnwrapped;
			} else if (initUnwrapped?.type === 'CallExpression' && initUnwrapped.arguments.length === 0) {
				initMember = unwrapTsExpr(initUnwrapped.callee);
			}
			const memberStore = initMember?.type === 'MemberExpression' ? tsIR.resolveStoreVar(initMember.object) : null;
			const memberPropName = initMember?.type === 'MemberExpression' ? identName(initMember.property) : '';
			if (memberStore && memberPropName && SNAPSHOT_PROP_RE.test(memberPropName)) {
				let block = curFn.fnIR.node.body;
				let anc = parentMap.get(node) ?? node.parent;
				while (anc) {
					if (anc.type === 'BlockStatement' || anc.type === 'Program') {
						block = anc;
						break;
					}
					anc = parentMap.get(anc) ?? anc.parent;
				}
				curFn.storeSnapshotBindings.push({
					name: node.id.name,
					variable: resolveScopeVariable(sourceCode, node.id),
					store: memberStore.storeName,
					storeVar: memberStore.variable,
					blockStart: spanStart(block ?? curFn.fnIR.node),
					blockEnd: spanEnd(block ?? curFn.fnIR.node),
				});
			}
		}

		// Track MobX store reads (including scope-resolved local aliases) and MessagingMessages reads.
		if (curFn && node.type === 'MemberExpression' && !node.computed && !isInTsTypePosition(node, parentMap)) {
			const prop = node.property?.type === 'Identifier' ? node.property.name : '';
			const resolvedStore = tsIR.resolveStoreVar(node.object);
			if (resolvedStore && isObservableStorePropCandidate(prop) && !STATIC_STORES.has(resolvedStore.storeName)) {
				const isEventPropRef =
					parent?.type === 'JSXExpressionContainer' &&
					grandParent?.type === 'JSXAttribute' &&
					grandParent.name?.type === 'JSXIdentifier' &&
					/^on[A-Z]/.test(grandParent.name.name);
				if (!isEventPropRef) {
					const enclosing = tsIR.enclosingSymbol(node);
					if (curFn.fnIR.runsInRender && curComp) {
						curComp.renderStoreReads.push({
							store: resolvedStore.storeName,
							storeVar: resolvedStore.variable,
							prop,
							line,
							col,
							enclosing,
						});
					}
					if (curFn.fnIR.runsInMemo) {
						const callParent = parent;
						const isCall = callParent?.type === 'CallExpression' && unwrapTsExpr(callParent.callee) === node;
						const overrideArg =
							prop === 'getFrecentEmojis' && isCall && callParent.arguments.length >= 3
								? unwrapTsExpr(callParent.arguments[2])
								: null;
						const overrideDepIdent = overrideArg?.type === 'Identifier' ? overrideArg.name : undefined;
						const overrideDepVar =
							overrideArg?.type === 'Identifier' ? resolveScopeVariable(sourceCode, overrideArg) : null;
						for (let i = fnStack.length - 1; i >= 0; i--) {
							if (fnStack[i].fnIR.hookCall?.hook === 'useMemo') {
								fnStack[i].memoStoreReads.push({
									store: resolvedStore.storeName,
									storeVar: resolvedStore.variable,
									prop,
									isCall,
									line,
									col,
									enclosing,
									overrideDepIdent,
									overrideDepVar,
								});
								break;
							}
						}
					}
				}
			}

			const objIdent = unwrapTsExpr(node.object);
			if (
				messagesIdent &&
				objIdent?.type === 'Identifier' &&
				objIdent.name === messagesIdent &&
				curComp &&
				curFn.fnIR.runsInRender
			) {
				const objVar = resolveScopeVariable(sourceCode, objIdent);
				const isImportedMessages = !objVar || objVar.defs?.some((d) => d.type === 'ImportBinding');
				if (isImportedMessages) {
					if (prop === 'getMessage' || prop === 'getMessages' || prop === 'getCachedMessages') {
						curComp.readsMessagesGet ??= {prop, line, col, enclosing: tsIR.enclosingSymbol(node)};
					}
					if (prop === 'version') {
						curComp.readsMessagesVersion = true;
					}
				}
			}
		}

		// Rule: uncaptured-timer
		if (rules.has('uncaptured-timer') && node.type === 'CallExpression' && line) {
			const isExprStmt =
				parent?.type === 'ExpressionStatement' ||
				(parent?.type === 'UnaryExpression' &&
					parent.operator === 'void' &&
					grandParent?.type === 'ExpressionStatement');
			if (isExprStmt) {
				const callee = unwrapTsExpr(node.callee);
				let timerName;
				if (callee?.type === 'Identifier') {
					timerName = callee.name;
				} else if (
					callee?.type === 'MemberExpression' &&
					!callee.computed &&
					callee.object?.type === 'Identifier' &&
					(callee.object.name === 'window' || callee.object.name === 'globalThis') &&
					callee.property?.type === 'Identifier'
				) {
					timerName = callee.property.name;
				}
				if (timerName === 'setTimeout' || timerName === 'setInterval') {
					const inReactBody = Boolean(curFn?.fnIR.inReactBody);
					const inEffectBody =
						curFn?.fnIR.hookCall?.hook === 'useEffect' || curFn?.fnIR.hookCall?.hook === 'useLayoutEffect';
					const cb = node.arguments[0];
					if (inReactBody && cb) {
						const callsSetter = hasSetterCallInAst(cb, tsIR.stateSetterNames);
						if ((timerName === 'setInterval' && !inEffectBody) || callsSetter) {
							const msg =
								`uncaptured \`${timerName}\` ${timerName === 'setInterval' ? '' : 'calling React state setter '}cannot be cleared on unmount (store timer ID in a ref and clear in useEffect cleanup; tyne-chat/tyne#861)`.replace(
									'  ',
									' ',
								);
							emitProblem('uncaptured-timer', line, col, msg, {
								enclosing: tsIR.enclosingSymbol(node),
								target: `${timerName}()`,
							});
						}
					}
				}
			}
		}

		// Track resources & cleanup inside useEffect / useLayoutEffect.
		if (
			curFn?.fnIR.hookCall &&
			(curFn.fnIR.hookCall.hook === 'useEffect' || curFn.fnIR.hookCall.hook === 'useLayoutEffect')
		) {
			if (node.type === 'ReturnStatement' && node.argument) {
				curFn.hasCleanupReturn = true;
			}
			if (node.type === 'CallExpression') {
				const callee = unwrapTsExpr(node.callee);
				const calleeProp = identName(callee);
				const isDirectTimer =
					calleeProp === 'setInterval' &&
					(callee?.type === 'Identifier' ||
						(callee?.type === 'MemberExpression' &&
							callee.object?.type === 'Identifier' &&
							(callee.object.name === 'window' || callee.object.name === 'globalThis')));
				const isListener =
					calleeProp === 'addEventListener' &&
					callee?.type === 'MemberExpression' &&
					!hasOnceOrSignalOption(node, tsIR);
				const isMobxReaction = callee?.type === 'Identifier' && mobxReactiveHelpers.has(callee.name);
				if (isDirectTimer || isListener || isMobxReaction) {
					curFn.effectResources.push({kind: calleeProp, line, col, enclosing: tsIR.enclosingSymbol(node)});
				}
			}
		}
		if (checkCssModuleRead && node.type === 'MemberExpression') checkCssModuleRead(node);
		zoomPass.enter(node);
		middleClickPass.enter(node);
		roadmapPass.enter(node);
	};

	const leave = (node) => {
		roadmapPass.leave(node);
		if (!isCoreFunctionNode(node)) return;
		const popped = fnStack.pop();
		const {fnIR} = popped;
		if (fnIR.isTopComp) compStack.pop();

		if (
			rules.has('mobx-stale-memo') &&
			fnIR.hookCall?.hook === 'useMemo' &&
			popped.memoStoreReads.length > 0 &&
			fnIR.hookCall.call.arguments.length >= 2
		) {
			const depsNode = fnIR.hookCall.call.arguments[1];
			const fnStart = spanStart(fnIR.node);
			const fnEnd = spanEnd(fnIR.node);
			for (const read of popped.memoStoreReads) {
				let trackedBySnapshot = false;
				for (const fn of fnStack) {
					for (const binding of fn.storeSnapshotBindings) {
						if (
							binding.store === read.store &&
							fnStart >= binding.blockStart &&
							fnEnd <= binding.blockEnd &&
							depsHasBindingRead(depsNode, binding.name, binding.variable, tsIR)
						) {
							trackedBySnapshot = true;
							break;
						}
					}
					if (trackedBySnapshot) break;
				}
				const trackedByOverrideArg = Boolean(
					read.overrideDepIdent && depsHasBindingRead(depsNode, read.overrideDepIdent, read.overrideDepVar, tsIR),
				);
				if (!isDepsTrackingStore(depsNode, read, tsIR) && !trackedBySnapshot && !trackedByOverrideArg) {
					emitProblem(
						'mobx-stale-memo',
						read.line,
						read.col,
						`\`useMemo\` reads \`${read.store}.${read.prop}\` without \`useMobxMemo\` or a reactive property on \`${read.store}\` in its dependency array (breaks MobX updates once memoized; tyne-chat/tyne#937)`,
						{enclosing: read.enclosing, symbol: `${read.store}.${read.prop}`, target: 'useMemo'},
					);
				}
			}
		}

		if (rules.has('missing-observer') && fnIR.isTopComp && popped.hasJSX && !fnIR.isObs) {
			const dedupeKey = `missing-observer:${fnIR.name}:${spanStart(fnIR.node)}`;
			for (const read of popped.renderStoreReads) {
				emitProblem(
					'missing-observer',
					read.line,
					read.col,
					`component \`${fnIR.name}\` reads \`${read.store}.${read.prop}\` during render without \`observer()\` (never re-renders on store changes)`,
					{enclosing: fnIR.name, symbol: `${read.store}.${read.prop}`, dedupeKey},
				);
			}
		}

		if (
			rules.has('messages-untracked-read') &&
			!isChannelMessagesCacheHost &&
			fnIR.isTopComp &&
			fnIR.isObs &&
			popped.readsMessagesGet &&
			!popped.readsMessagesVersion
		) {
			const read = popped.readsMessagesGet;
			emitProblem(
				'messages-untracked-read',
				read.line,
				read.col,
				`\`${fnIR.name}\` calls \`${messagesIdent}.${read.prop}()\` during render without reading \`${messagesIdent}.version\` (Messages is not deep-observable)`,
				{enclosing: fnIR.name, symbol: `${messagesIdent}.${read.prop}()`},
			);
		}

		if (
			rules.has('effect-missing-cleanup') &&
			fnIR.hookCall &&
			(fnIR.hookCall.hook === 'useEffect' || fnIR.hookCall.hook === 'useLayoutEffect') &&
			popped.effectResources.length > 0 &&
			!popped.hasCleanupReturn
		) {
			for (const res of popped.effectResources) {
				emitProblem(
					'effect-missing-cleanup',
					res.line,
					res.col,
					`\`${fnIR.hookCall.hook}\` registers \`${res.kind}()\` without returning a cleanup function`,
					{enclosing: res.enclosing, symbol: `${res.kind}()`, target: fnIR.hookCall.hook},
				);
			}
		}
	};

	return {enter, leave};
}
