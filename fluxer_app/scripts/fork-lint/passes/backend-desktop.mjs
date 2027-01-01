// SPDX-License-Identifier: AGPL-3.0-or-later

// Fork: Stage 4 pass `backend-desktop` consuming shared `SourceUnit`, `MaskedBracedIR` (Rust/Gleam),
// ESLint 10 ESTree `TsModuleIR` (`ScopeManager`), and ESLint `CodePath` CFG for `desktop-window-safety`
// (tyne-chat/tyne#955).

import {TEST_FILE_RE} from '../discovery.mjs';
import {
	getStrictImmutableConstInit,
	identName,
	isCoreFunctionNode,
	isFunctionNode,
	isImmutableGlobalMapOrSetIdent,
	isPureSyncValidatorFunction,
	logicalParent,
	resolveSameFileCallableFromIdentifier,
	resolveScopeVariable,
	rootIdentName,
	spanEnd,
	spanStart,
	traverseAst,
	unwrapTsExpr,
} from '../ir-ts.mjs';
import {ALL_BACKEND_DESKTOP_RULES} from '../rules.mjs';
import {fileStoreMessage, fileStores} from './api-file-store.mjs';
import {
	createBackendDesktopRoadmapAstPass,
	runBackendProtoPass,
	runBackendRustRoadmapPass,
} from './backend-desktop-roadmap.mjs';
import {createForkTestSleepChecker, isForkTestSleepCandidate} from './fork-test-sleep.mjs';
import {
	isAroundNativeWork,
	nativeWorkOutsideJobMessage,
	nativeWorkOutsideJobs,
	unlimitedDecoderMessage,
	unlimitedDecoders,
} from './native-job-memory.mjs';
import {eagerGuardMessage, eagerGuards} from './rust-eager-guard.mjs';
import {brandingTextOf, upstreamBrandingMatches, upstreamBrandingMessage} from './upstream-branding.mjs';

export {ALL_BACKEND_DESKTOP_RULES, runBackendProtoPass};

const READONLY_SAFE_IPC_CHANNELS = new Set([
	'get-desktop-info',
	'get-gpu-info',
	'get-app-metrics',
	'streamer-mode:get-capture-app-status',
	'system-idle-time-ms',
	'desktop-window-behavior-get',
	'desktop-troubleshooting-get',
	'get-accessibility-support-enabled',
	'system-locale-get',
	'linux-appearance-get',
	'streaming-priority-get-diagnostics',
]);

const READONLY_SAFE_IPC_IDENTIFIERS = new Set([
	'DESKTOP_CAPABILITY_MANIFEST_CHANNEL',
	'ACCOUNT_ENGINE_CHANNELS.isAvailable',
]);

const THROWING_IPC_GUARD_CALLS = new Set([
	'requirePrivilegedRendererDocumentSender',
	'requireMainAppDocument',
	'requireTrustedRenderer',
	'rendererDocuments.requireExecutingCurrentMainFrameForRead',
	'rendererDocuments.requireExecutingCurrentMainFrameForMutation',
	'rendererDocuments.capture',
]);
const BOOL_IPC_GUARD_CALLS = new Set([
	'isPrivilegedRendererDocumentSender',
	'routes.isPrivilegedRendererDocumentSender',
	'isSplashSender',
	'validateIpcSender',
]);
const BOOL_IPC_SENDER_ARG_CALLS = new Set(['isMainWindowWebContents']);
const NON_NULL_IPC_GUARD_CALLS = new Set(['appWindowForIpcSender']);

const LOG_OBJECT_RE = /^(console|logger|log|Logger|LOG|Sentry)$/;
const WINDOW_GUARD_NAMES = new Set(['isDestroyed', 'isAliveWindow']);
const SYNC_VOID_WINDOW_METHODS = new Set(['send', 'focus', 'show', 'close', 'setBounds', 'setTitle']);
const PURE_ARG_BINARY_OPS = new Set(['===', '!==', '<', '<=', '>', '>=']);
const PURE_ARG_LOGICAL_OPS = new Set(['&&', '||', '??']);
const PURE_GLOBAL_VALIDATOR_METHODS = new Map([
	['Number', new Set(['isSafeInteger', 'isFinite', 'isInteger', 'isNaN'])],
	['Array', new Set(['isArray'])],
]);
const ipcEnvByCache = new WeakMap();

const ISOLATED_API_TEST_FILES = new Set([
	'fluxer_api/src/api/operator_pass/OperatorPassFulfilmentService.test.ts',
	'fluxer_api/src/api/voice/tests/VoiceAvailabilityService.test.ts',
	'fluxer_api/src/api/billing_documents/BillingDocuments.test.ts',
	'fluxer_api/src/api/database/CassandraDriverPath.test.ts',
	'fluxer_api/src/api/admin/tests/InstanceConfigPendingRegistrationApproval.test.ts',
	'fluxer_api/src/api/utils/AgeUtils.test.ts',
]);

const WINDOW_METHOD_CALL_RE =
	/^(?:(?:this\.)?(?:[A-Za-z0-9]*(?:Window|Win|Popup|WebContents)|win|window|popup|webContents)(?:\.webContents)?|.+\.webContents)\.(send|loadURL|executeJavaScript|focus|show|close|setBounds|setTitle)$/;

function areSiblingIndexTables(tables) {
	if (tables.length < 2) return false;
	for (let i = 0; i < tables.length; i++) {
		for (let j = i + 1; j < tables.length; j++) {
			const a = tables[i];
			const b = tables[j];
			if (a === b) continue;
			const aRoot = a.split('By')[0];
			const bRoot = b.split('By')[0];
			if (
				aRoot === bRoot ||
				aRoot.replace(/s$/, '') === bRoot.replace(/s$/, '') ||
				b.startsWith(`${a}By`) ||
				a.startsWith(`${b}By`)
			) {
				return true;
			}
		}
	}
	return false;
}

function getDottedMemberChain(expr) {
	const parts = [];
	let cur = unwrapTsExpr(expr);
	while (cur) {
		if (cur.type === 'ThisExpression') {
			parts.push('this');
			parts.reverse();
			return parts.join('.');
		}
		if (cur.type === 'Identifier') {
			parts.push(cur.name);
			parts.reverse();
			return parts.join('.');
		}
		if (cur.type === 'MemberExpression' && !cur.computed && cur.property?.type === 'Identifier') {
			parts.push(cur.property.name);
			cur = unwrapTsExpr(cur.object);
			continue;
		}
		return null;
	}
	return null;
}

function isLoggingCallNode(callNode) {
	if (callNode?.type !== 'CallExpression') return false;
	const root = rootIdentName(callNode.callee);
	return Boolean(root && LOG_OBJECT_RE.test(root));
}

function isWindowDestroyedCallNode(callNode) {
	if (callNode?.type !== 'CallExpression') return false;
	const callee = unwrapTsExpr(callNode.callee);
	return Boolean(
		callee?.type === 'MemberExpression' &&
			!callee.computed &&
			callee.property?.type === 'Identifier' &&
			callee.property.name === 'isDestroyed',
	);
}

function nodeContains(container, target) {
	return Boolean(
		container && target && spanStart(target) >= spanStart(container) && spanEnd(target) <= spanEnd(container),
	);
}

function hasSideEffectOrControlInExpr(rootNode) {
	let found = false;
	traverseAst(rootNode, (n) => {
		if (found) return;
		if (
			n.type === 'CallExpression' ||
			n.type === 'NewExpression' ||
			n.type === 'AwaitExpression' ||
			n.type === 'YieldExpression' ||
			n.type === 'ImportExpression' ||
			n.type === 'AssignmentExpression' ||
			n.type === 'UpdateExpression' ||
			(n.type === 'UnaryExpression' && n.operator === 'delete') ||
			n.type === 'TaggedTemplateExpression' ||
			isFunctionNode(n)
		) {
			found = true;
		}
	});
	return found;
}

const SAFE_CATCH_LOG_METHODS = new Set(['debug', 'info', 'log', 'warn', 'error']);
const VERIFIED_REGISTRY_MAP_CALLS = new Set(['get', 'has', 'delete', 'clear', 'keys', 'values', 'entries', 'set']);

function isPureCallArgExpr(expr, tsIR, ipcEnv, seenCalls = new Set()) {
	const cur = unwrapTsExpr(expr);
	if (!cur || typeof cur.type !== 'string') return false;
	switch (cur.type) {
		case 'Literal':
			return (
				!cur.regex &&
				(cur.value === null ||
					typeof cur.value === 'string' ||
					typeof cur.value === 'number' ||
					typeof cur.value === 'boolean')
			);
		case 'Identifier':
			return true;
		case 'UnaryExpression': {
			if (cur.operator === 'typeof' || cur.operator === '!') {
				return isPureCallArgExpr(cur.argument, tsIR, ipcEnv, seenCalls);
			}
			const inner = unwrapTsExpr(cur.argument);
			if (cur.operator === '-' || cur.operator === '+') {
				return Boolean(inner?.type === 'Literal' && typeof inner.value === 'number');
			}
			if (cur.operator === 'void') {
				return Boolean(inner?.type === 'Literal' && !inner.regex);
			}
			return false;
		}
		case 'BinaryExpression': {
			if (!PURE_ARG_BINARY_OPS.has(cur.operator)) return false;
			if (cur.operator === '===' || cur.operator === '!==') {
				return (
					isPureCallArgExpr(cur.left, tsIR, ipcEnv, seenCalls) && isPureCallArgExpr(cur.right, tsIR, ipcEnv, seenCalls)
				);
			}
			const l = unwrapTsExpr(cur.left);
			const r = unwrapTsExpr(cur.right);
			const bothNumbers =
				l?.type === 'Literal' && typeof l.value === 'number' && r?.type === 'Literal' && typeof r.value === 'number';
			const bothStrings =
				l?.type === 'Literal' && typeof l.value === 'string' && r?.type === 'Literal' && typeof r.value === 'string';
			return bothNumbers || bothStrings;
		}
		case 'LogicalExpression':
			return (
				PURE_ARG_LOGICAL_OPS.has(cur.operator) &&
				isPureCallArgExpr(cur.left, tsIR, ipcEnv, seenCalls) &&
				isPureCallArgExpr(cur.right, tsIR, ipcEnv, seenCalls)
			);
		case 'ConditionalExpression':
			return (
				isPureCallArgExpr(cur.test, tsIR, ipcEnv, seenCalls) &&
				isPureCallArgExpr(cur.consequent, tsIR, ipcEnv, seenCalls) &&
				isPureCallArgExpr(cur.alternate, tsIR, ipcEnv, seenCalls)
			);
		case 'MemberExpression': {
			const obj = unwrapTsExpr(cur.object);
			return (
				!cur.computed &&
				!cur.optional &&
				cur.property?.type === 'Identifier' &&
				cur.property.name === 'length' &&
				obj?.type === 'Literal' &&
				typeof obj.value === 'string'
			);
		}
		case 'CallExpression':
			return isPurePreGuardCallNode(cur, tsIR, ipcEnv, seenCalls);
		default:
			return false;
	}
}

function isPurePreGuardCallNode(callNode, tsIR, ipcEnv, seenCalls = new Set()) {
	const unwrapped = unwrapTsExpr(callNode);
	if (unwrapped?.type !== 'CallExpression' || unwrapped.optional) return false;
	if (seenCalls.has(unwrapped)) return false;
	const args = unwrapped.arguments ?? [];
	if (args.some((a) => !a || a.type === 'SpreadElement')) return false;

	const nextSeen = new Set(seenCalls);
	nextSeen.add(unwrapped);
	if (!args.every((a) => isPureCallArgExpr(a, tsIR, ipcEnv, nextSeen))) return false;

	const {sourceCode, sourceUnit} = tsIR;
	const workspaceFacts = ipcEnv?.workspaceFacts ?? null;
	const gitRef = ipcEnv?.gitRef ?? null;
	const isBaselinePass = ipcEnv?.isBaselinePass === true;
	const onUnpinnedBaselineLookup = ipcEnv?.onUnpinnedBaselineLookup ?? null;
	const callee = unwrapTsExpr(unwrapped.callee);
	if (
		callee?.type === 'MemberExpression' &&
		!callee.computed &&
		!callee.optional &&
		callee.property?.type === 'Identifier' &&
		callee.object?.type === 'Identifier'
	) {
		const propName = callee.property.name;
		const allowedGlobalMethods = PURE_GLOBAL_VALIDATOR_METHODS.get(callee.object.name);
		if (allowedGlobalMethods?.has(propName)) {
			const objVar = resolveScopeVariable(sourceCode, callee.object);
			if (!objVar || objVar.defs.length === 0) return true;
		}
		return isImmutableGlobalMapOrSetIdent(callee.object, sourceCode, propName);
	}

	if (callee?.type === 'Identifier') {
		const sameFileFn = resolveSameFileCallableFromIdentifier(callee, sourceCode, {requireConstVar: true});
		if (sameFileFn) {
			return isPureSyncValidatorFunction(sameFileFn, sourceCode);
		}
		if (workspaceFacts) {
			const v = resolveScopeVariable(sourceCode, callee);
			if (v && v.defs.length === 1 && !v.references.some((r) => !r.init && r.isWrite())) {
				const def = v.defs[0];
				if (
					def.type === 'ImportBinding' &&
					def.node?.type === 'ImportSpecifier' &&
					def.parent?.type === 'ImportDeclaration' &&
					def.parent.importKind !== 'type' &&
					def.node.importKind !== 'type' &&
					typeof def.parent.source?.value === 'string'
				) {
					const exportedName = identName(def.node.imported);
					if (
						exportedName &&
						workspaceFacts.isExportedPureDesktopHelper(sourceUnit.repoFile, def.parent.source.value, exportedName, {
							gitRef,
							isBaselinePass,
							onUnpinnedBaselineLookup,
						})
					) {
						return true;
					}
				}
			}
		}
	}
	return false;
}

function isSafeCatchLoggerObject(identNode, sourceCode) {
	if (identNode?.type !== 'Identifier') return false;
	const v = resolveScopeVariable(sourceCode, identNode);
	if (identNode.name === 'console') {
		return !v || v.defs.length === 0;
	}
	if (identNode.name !== 'log' && identNode.name !== 'logger') return false;
	if (v?.defs.length !== 1 || v.references.some((r) => !r.init && r.isWrite())) return false;
	const def = v.defs[0];
	if (def.type === 'ImportBinding') return true;
	return Boolean(getStrictImmutableConstInit(identNode, sourceCode));
}

function isInertCatchLogArg(expr, catchBody, sourceCode) {
	const cur = unwrapTsExpr(expr);
	if (!cur || typeof cur.type !== 'string') return false;
	if (cur.type === 'Literal') {
		return (
			!cur.regex &&
			(cur.value === null ||
				typeof cur.value === 'string' ||
				typeof cur.value === 'number' ||
				typeof cur.value === 'boolean')
		);
	}
	if (cur.type === 'TemplateLiteral') {
		return (cur.expressions ?? []).length === 0;
	}
	if (cur.type === 'Identifier') {
		const v = resolveScopeVariable(sourceCode, cur);
		if (!v || v.defs.length === 0) return cur.name === 'undefined';
		// Reject TDZ-prone variables declared inside the catch block itself; catch param and outer vars are safe.
		return v.defs.every((d) => !nodeContains(catchBody, d.node));
	}
	if (cur.type === 'ArrayExpression') {
		return (cur.elements ?? []).every(
			(el) => el !== null && el.type !== 'SpreadElement' && isInertCatchLogArg(el, catchBody, sourceCode),
		);
	}
	if (cur.type === 'ObjectExpression') {
		return (cur.properties ?? []).every(
			(p) =>
				p?.type === 'Property' &&
				p.kind === 'init' &&
				!p.computed &&
				!p.method &&
				isInertCatchLogArg(p.value, catchBody, sourceCode),
		);
	}
	return false;
}

function isPostAwaitWindowCallSwallowedByTry(callNode, tsIR) {
	if (callNode?.type !== 'CallExpression' || callNode.optional) return false;
	const {parentMap, sourceCode} = tsIR;
	const callee = unwrapTsExpr(callNode.callee);
	if (
		callee?.type !== 'MemberExpression' ||
		callee.computed ||
		callee.optional ||
		callee.property?.type !== 'Identifier' ||
		!SYNC_VOID_WINDOW_METHODS.has(callee.property.name)
	) {
		return false;
	}
	if (hasSideEffectOrControlInExpr(callee.object)) return false;
	for (const arg of callNode.arguments ?? []) {
		if (!arg || arg.type === 'SpreadElement' || hasSideEffectOrControlInExpr(arg)) return false;
	}

	let cur = callNode;
	let parent = parentMap.get(cur) ?? cur.parent;
	while (parent?.type === 'ParenthesizedExpression') {
		cur = parent;
		parent = parentMap.get(cur) ?? cur.parent;
	}
	if (parent?.type !== 'ExpressionStatement') return false;

	const block = parentMap.get(parent) ?? parent.parent;
	if (block?.type !== 'BlockStatement' || block.body.length !== 1 || block.body[0] !== parent) {
		return false;
	}

	const tryStmt = parentMap.get(block) ?? block.parent;
	if (tryStmt?.type !== 'TryStatement' || tryStmt.block !== block || !tryStmt.handler || tryStmt.finalizer) {
		return false;
	}
	if (tryStmt.handler.param && tryStmt.handler.param.type !== 'Identifier') return false;

	const catchBody = tryStmt.handler.body;
	if (catchBody?.type !== 'BlockStatement') return false;
	for (const stmt of catchBody.body) {
		if (stmt.type === 'EmptyStatement') continue;
		if (stmt.type !== 'ExpressionStatement') return false;
		const expr = unwrapTsExpr(stmt.expression);
		if (expr?.type !== 'CallExpression' || expr.optional) return false;
		const logCallee = unwrapTsExpr(expr.callee);
		if (
			logCallee?.type !== 'MemberExpression' ||
			logCallee.computed ||
			logCallee.optional ||
			logCallee.property?.type !== 'Identifier' ||
			!SAFE_CATCH_LOG_METHODS.has(logCallee.property.name) ||
			!isSafeCatchLoggerObject(unwrapTsExpr(logCallee.object), sourceCode)
		) {
			return false;
		}
		for (const arg of expr.arguments ?? []) {
			if (!arg || arg.type === 'SpreadElement' || !isInertCatchLogArg(arg, catchBody, sourceCode)) {
				return false;
			}
		}
	}
	return true;
}

function resolveIpcHandlerFunction(handlerNode, tsIR, seen = new Set()) {
	const unwrapped = unwrapTsExpr(handlerNode);
	if (!unwrapped || seen.has(unwrapped)) return null;
	seen.add(unwrapped);
	if (isFunctionNode(unwrapped)) return unwrapped;
	if (unwrapped.type === 'Identifier') {
		return resolveSameFileCallableFromIdentifier(unwrapped, tsIR.sourceCode);
	}
	if (unwrapped.type === 'CallExpression' && unwrapped.arguments.length === 1) {
		return resolveIpcHandlerFunction(unwrapped.arguments[0], tsIR, seen);
	}
	return null;
}

function getImmutableConstInit(identNode, sourceCode) {
	if (identNode?.type !== 'Identifier') return null;
	const v = resolveScopeVariable(sourceCode, identNode);
	if (!v) return null;
	if (v.references.some((r) => !r.init && r.isWrite())) return null;
	if (v.defs.length !== 1) return null;
	const def = v.defs[0];
	if (def.type === 'Variable' && def.node?.type === 'VariableDeclarator' && def.node.id === def.name && def.node.init) {
		return unwrapTsExpr(def.node.init);
	}
	return null;
}

function isNullLiteralExpr(expr) {
	const cur = unwrapTsExpr(expr);
	return Boolean(cur && cur.type === 'Literal' && cur.value === null);
}

function isNullishLiteralExpr(expr) {
	const cur = unwrapTsExpr(expr);
	if (!cur) return false;
	if (cur.type === 'Literal' && cur.value === null) return true;
	if (cur.type === 'Identifier' && cur.name === 'undefined') return true;
	if (cur.type === 'UnaryExpression' && cur.operator === 'void') return true;
	return false;
}

function isValidNonNullCheckLiteral(expr, isStrict) {
	return isStrict ? isNullLiteralExpr(expr) : isNullishLiteralExpr(expr);
}

function isTrivialLiteralReturnExpr(expr) {
	const cur = unwrapTsExpr(expr);
	if (!cur) return true;
	if (isNullishLiteralExpr(cur)) return true;
	if (cur.type === 'Literal') return true;
	if (cur.type === 'UnaryExpression' && (cur.operator === '-' || cur.operator === '+' || cur.operator === '!')) {
		return isTrivialLiteralReturnExpr(cur.argument);
	}
	if (cur.type === 'ArrayExpression' && cur.elements.length === 0) return true;
	if (cur.type === 'ObjectExpression' && cur.properties.length === 0) return true;
	return false;
}

function getEventParamVar(fnNode, sourceCode) {
	const param0 = fnNode?.params?.[0];
	if (!param0) return null;
	let idNode = null;
	if (param0.type === 'Identifier') idNode = param0;
	else if (param0.type === 'AssignmentPattern' && param0.left?.type === 'Identifier') idNode = param0.left;
	if (!idNode) return null;
	const vars = sourceCode.getDeclaredVariables(fnNode);
	return (
		vars.find((v) => v.node === fnNode && v.identifiers.includes(idNode)) ?? resolveScopeVariable(sourceCode, idNode)
	);
}

function isEventVarExpr(expr, eventVar, sourceCode) {
	const cur = unwrapTsExpr(expr);
	if (!cur || !eventVar || cur.type !== 'Identifier') return false;
	return resolveScopeVariable(sourceCode, cur) === eventVar;
}

function getEventRelativeMemberChain(expr, eventVar, sourceCode, visitedVars = new Set()) {
	const cur = unwrapTsExpr(expr);
	if (!cur || !eventVar) return null;
	if (isEventVarExpr(cur, eventVar, sourceCode)) return [];
	if (cur.type === 'Identifier') {
		const v = resolveScopeVariable(sourceCode, cur);
		if (v && !visitedVars.has(v)) {
			const init = getImmutableConstInit(cur, sourceCode);
			if (init) {
				visitedVars.add(v);
				const resolved = getEventRelativeMemberChain(init, eventVar, sourceCode, visitedVars);
				visitedVars.delete(v);
				if (resolved) return resolved;
			}
		}
		return null;
	}
	if (cur.type === 'MemberExpression' && !cur.computed && cur.property?.type === 'Identifier') {
		const base = getEventRelativeMemberChain(cur.object, eventVar, sourceCode, visitedVars);
		if (base) return [...base, cur.property.name];
	}
	return null;
}

const SAFE_ERROR_CONSTRUCTORS = new Set([
	'Error',
	'TypeError',
	'RangeError',
	'SyntaxError',
	'URIError',
	'ReferenceError',
	'EvalError',
]);

function isBenignErrorNewExpr(newNode, parentMap = null) {
	if (newNode?.type !== 'NewExpression') return false;
	const callee = unwrapTsExpr(newNode.callee);
	if (callee?.type !== 'Identifier') return false;
	const inThrowStmt = parentMap ? logicalParent(newNode, parentMap)?.type === 'ThrowStatement' : false;
	const isErrorName = SAFE_ERROR_CONSTRUCTORS.has(callee.name) || (inThrowStmt && callee.name.endsWith('Error'));
	if (!isErrorName) return false;
	let hasEffect = false;
	for (const arg of newNode.arguments ?? []) {
		traverseAst(arg, (n) => {
			if (hasEffect) return;
			if (
				n.type === 'CallExpression' ||
				n.type === 'NewExpression' ||
				n.type === 'ImportExpression' ||
				n.type === 'AssignmentExpression' ||
				n.type === 'UpdateExpression' ||
				(n.type === 'UnaryExpression' && n.operator === 'delete') ||
				isFunctionNode(n)
			) {
				hasEffect = true;
			}
		});
		if (hasEffect) return false;
	}
	return true;
}

function targetsSenderIdMember(node) {
	const cur = unwrapTsExpr(node);
	if (cur?.type !== 'MemberExpression') return false;
	if (!cur.computed) return identName(cur.property) === 'senderId';
	const key = unwrapTsExpr(cur.property);
	return !(key?.type === 'Literal' && key.value !== 'senderId');
}

function astMutatesAnySenderIdField(ast) {
	let mutated = false;
	traverseAst(ast, (n) => {
		if (mutated) return;
		if (n.type === 'AssignmentExpression' && targetsSenderIdMember(n.left)) {
			mutated = true;
		} else if (n.type === 'UpdateExpression' && targetsSenderIdMember(n.argument)) {
			mutated = true;
		} else if (n.type === 'UnaryExpression' && n.operator === 'delete' && targetsSenderIdMember(n.argument)) {
			mutated = true;
		}
	});
	return mutated;
}

function isTrustedWebContentsIdProducerExpr(valueExpr, tsIR, ipcHandlerFns) {
	const {sourceCode, parentMap} = tsIR;
	const chain = getDottedMemberChain(valueExpr);
	if (!chain || !/(?:^|\.)webContents\.id$/.test(chain)) return false;

	let cur = unwrapTsExpr(valueExpr);
	while (cur?.type === 'MemberExpression') {
		if (cur.computed || cur.optional) return false;
		cur = unwrapTsExpr(cur.object);
	}
	if (cur?.type !== 'Identifier') return false;
	const rootVar = resolveScopeVariable(sourceCode, cur);
	if (!rootVar || rootVar.defs.length === 0) return false;

	let anc = parentMap.get(valueExpr) ?? valueExpr.parent;
	while (anc) {
		if (ipcHandlerFns?.has(anc)) {
			const ev = getEventParamVar(anc, sourceCode);
			const rel = getEventRelativeMemberChain(valueExpr, ev, sourceCode);
			if (rel?.join('.') !== 'sender.id') return false;
		}
		anc = parentMap.get(anc) ?? anc.parent;
	}
	return true;
}

function isVerifiedSenderIdRegistryMap(mapIdentNode, tsIR, ipcEnv, fnNode) {
	const {sourceCode, parentMap, ast} = tsIR;
	if (!isImmutableGlobalMapOrSetIdent(mapIdentNode, sourceCode, 'get', fnNode)) return false;
	const unwrapped = unwrapTsExpr(mapIdentNode);
	const mapVar = resolveScopeVariable(sourceCode, unwrapped);
	if (mapVar?.defs.length !== 1) return false;

	const varDecl = mapVar.defs[0].parent ?? mapVar.defs[0].node?.parent;
	const declParent = varDecl ? (parentMap.get(varDecl) ?? varDecl.parent) : null;
	if (declParent?.type === 'ExportNamedDeclaration' || declParent?.type === 'ExportDefaultDeclaration') {
		return false;
	}
	for (const stmt of ast.body ?? []) {
		if (stmt.type === 'ExportDefaultDeclaration' && unwrapTsExpr(stmt.declaration) === unwrapped) {
			return false;
		}
		if (stmt.type === 'ExportNamedDeclaration' && !stmt.source) {
			for (const spec of stmt.specifiers ?? []) {
				if (spec.local && resolveScopeVariable(sourceCode, spec.local) === mapVar) {
					return false;
				}
			}
		}
	}

	if (astMutatesAnySenderIdField(ast)) return false;

	let setCallCount = 0;
	for (const ref of mapVar.references) {
		if (ref.init) continue;
		const idNode = ref.identifier;
		const p = parentMap.get(idNode) ?? idNode.parent;
		if (p?.type === 'ForOfStatement' && p.right === idNode) {
			continue;
		}
		if (
			p?.type !== 'MemberExpression' ||
			p.computed ||
			p.optional ||
			p.object !== idNode ||
			p.property?.type !== 'Identifier'
		) {
			return false;
		}
		const propName = p.property.name;
		const gp = parentMap.get(p) ?? p.parent;
		if (propName === 'size') {
			if (
				(gp?.type === 'AssignmentExpression' && gp.left === p) ||
				gp?.type === 'UpdateExpression' ||
				(gp?.type === 'UnaryExpression' && gp.operator === 'delete') ||
				(gp?.type === 'CallExpression' && unwrapTsExpr(gp.callee) === p)
			) {
				return false;
			}
			continue;
		}
		if (
			!VERIFIED_REGISTRY_MAP_CALLS.has(propName) ||
			gp?.type !== 'CallExpression' ||
			gp.optional ||
			unwrapTsExpr(gp.callee) !== p
		) {
			return false;
		}
		if (propName === 'set') {
			setCallCount++;
			const setArgs = gp.arguments ?? [];
			if (setArgs.length !== 2 || setArgs.some((a) => !a || a.type === 'SpreadElement')) {
				return false;
			}
			const recordExpr = unwrapTsExpr(setArgs[1]);
			if (recordExpr?.type !== 'ObjectExpression') return false;
			let senderProp = null;
			for (const prop of recordExpr.properties ?? []) {
				if (!prop || prop.type === 'SpreadElement') return false;
				if (prop.type !== 'Property') return false;
				if (prop.computed) {
					const k = unwrapTsExpr(prop.key);
					if (!(k?.type === 'Literal' && k.value !== 'senderId')) return false;
					continue;
				}
				if (identName(prop.key) === 'senderId') {
					if (prop.kind !== 'init' || prop.method || senderProp !== null) return false;
					senderProp = prop;
				}
			}
			if (!senderProp || !isTrustedWebContentsIdProducerExpr(senderProp.value, tsIR, ipcEnv?.ipcHandlerFns)) {
				return false;
			}
		}
	}
	return setCallCount > 0;
}

function isTrustedSenderTargetExpr(expr, chain, eventVar, tsIR, ipcEnv, fnNode) {
	const {sourceCode} = tsIR;
	if (!chain) return false;
	if (chain === 'DESKTOP_APP_ORIGIN' || /(?:^|\.)webContents(?:\.id)?$/.test(chain)) {
		return true;
	}
	if (chain === 'pending.senderId') {
		const mem = unwrapTsExpr(expr);
		if (
			mem?.type !== 'MemberExpression' ||
			mem.computed ||
			mem.optional ||
			mem.object?.type !== 'Identifier' ||
			identName(mem.property) !== 'senderId'
		) {
			return false;
		}
		const pendingInit = getStrictImmutableConstInit(mem.object, sourceCode);
		if (
			pendingInit?.type !== 'CallExpression' ||
			pendingInit.optional ||
			(pendingInit.arguments ?? []).some((a) => !a || a.type === 'SpreadElement')
		) {
			return false;
		}
		const mapCallee = unwrapTsExpr(pendingInit.callee);
		if (
			mapCallee?.type !== 'MemberExpression' ||
			mapCallee.computed ||
			mapCallee.optional ||
			identName(mapCallee.property) !== 'get'
		) {
			return false;
		}
		return isVerifiedSenderIdRegistryMap(mapCallee.object, tsIR, ipcEnv, fnNode);
	}
	if (chain === 'contents') {
		const id = unwrapTsExpr(expr);
		if (id?.type !== 'Identifier') return false;
		if (getEventRelativeMemberChain(id, eventVar, sourceCode)) return false;
		const v = resolveScopeVariable(sourceCode, id);
		if (!v || v === eventVar || v.defs.length === 0) return false;
		if (fnNode && v.defs.some((def) => nodeContains(fnNode, def.node))) return false;
		return true;
	}
	return false;
}

function isTrustedSenderComparison(left, right, eventVar, tsIR, ipcEnv, fnNode) {
	const {sourceCode} = tsIR;
	const checkPair = (eventExpr, targetExpr) => {
		const rel = getEventRelativeMemberChain(eventExpr, eventVar, sourceCode);
		if (!rel) return false;
		const relChain = rel.join('.');
		const targetChain = getDottedMemberChain(targetExpr);
		if (!targetChain || !isTrustedSenderTargetExpr(targetExpr, targetChain, eventVar, tsIR, ipcEnv, fnNode)) {
			return false;
		}
		if (relChain === 'sender.id') {
			return targetChain === 'pending.senderId' || /(?:^|\.)webContents(?:\.id)?$/.test(targetChain);
		}
		if (relChain === 'sender') {
			return targetChain === 'contents' || /(?:^|\.)webContents(?:\.id)?$/.test(targetChain);
		}
		if (relChain === 'senderFrame.origin') {
			return targetChain === 'DESKTOP_APP_ORIGIN';
		}
		return false;
	};
	return checkPair(left, right) || checkPair(right, left);
}

function getCallGuardClassification(callNode, eventVar, tsIR, codePathByFnNode, depth, helperCache, isAwaited = false) {
	const {sourceCode, parentMap} = tsIR;
	const unwrapped = unwrapTsExpr(callNode);
	if (unwrapped?.type !== 'CallExpression') return null;
	const calleeChain = getDottedMemberChain(unwrapped.callee);
	const arg0 = unwrapped.arguments[0];
	const callIsAwaited = isAwaited || logicalParent(unwrapped, parentMap)?.type === 'AwaitExpression';

	if (calleeChain && THROWING_IPC_GUARD_CALLS.has(calleeChain)) {
		if (arg0 && isEventVarExpr(arg0, eventVar, sourceCode)) {
			return {kind: 'throwing'};
		}
		return null;
	}
	if (calleeChain && BOOL_IPC_GUARD_CALLS.has(calleeChain)) {
		if (arg0 && isEventVarExpr(arg0, eventVar, sourceCode)) {
			return {kind: 'boolean'};
		}
		return null;
	}
	if (calleeChain && BOOL_IPC_SENDER_ARG_CALLS.has(calleeChain)) {
		const rel = arg0 ? getEventRelativeMemberChain(arg0, eventVar, sourceCode) : null;
		if (rel && rel.join('.') === 'sender') {
			return {kind: 'boolean'};
		}
		return null;
	}
	if (calleeChain === 'isTrustedOrigin') {
		const rel = arg0 ? getEventRelativeMemberChain(arg0, eventVar, sourceCode) : null;
		if (rel && rel.join('.') === 'senderFrame.url') {
			return {kind: 'boolean'};
		}
		return null;
	}
	if (calleeChain && NON_NULL_IPC_GUARD_CALLS.has(calleeChain)) {
		if (arg0 && isEventVarExpr(arg0, eventVar, sourceCode)) {
			return {kind: 'nonNull'};
		}
		return null;
	}

	const calleeExpr = unwrapTsExpr(unwrapped.callee);
	if (depth < 2 && calleeExpr?.type === 'Identifier' && arg0 && isEventVarExpr(arg0, eventVar, sourceCode)) {
		const helperFn = resolveSameFileCallableFromIdentifier(calleeExpr, sourceCode);
		if (helperFn) {
			if (helperFn.async && !callIsAwaited) {
				return null;
			}
			const helperSummary = evaluateIpcHelperSummary(helperFn, tsIR, codePathByFnNode, depth + 1, helperCache);
			if (helperSummary.isThrowingGuard) return {kind: 'throwing'};
			if (helperSummary.isBoolGuard) return {kind: 'boolean'};
			if (helperSummary.isNonNullGuard) return {kind: 'nonNull'};
		}
	}
	return null;
}

function doesExprGrantNonNullSender(
	expr,
	eventVar,
	tsIR,
	codePathByFnNode,
	depth,
	helperCache,
	visitedVars = new Set(),
	isAwaited = false,
) {
	const cur = unwrapTsExpr(expr);
	if (!cur) return false;
	if (cur.type === 'AwaitExpression') {
		return doesExprGrantNonNullSender(
			cur.argument,
			eventVar,
			tsIR,
			codePathByFnNode,
			depth,
			helperCache,
			visitedVars,
			true,
		);
	}
	if (cur.type === 'CallExpression') {
		const info = getCallGuardClassification(cur, eventVar, tsIR, codePathByFnNode, depth, helperCache, isAwaited);
		return info?.kind === 'nonNull';
	}
	if (cur.type === 'Identifier') {
		const v = resolveScopeVariable(tsIR.sourceCode, cur);
		if (v && !visitedVars.has(v)) {
			const init = getImmutableConstInit(cur, tsIR.sourceCode);
			if (init) {
				visitedVars.add(v);
				const ok = doesExprGrantNonNullSender(
					init,
					eventVar,
					tsIR,
					codePathByFnNode,
					depth,
					helperCache,
					visitedVars,
					isAwaited,
				);
				visitedVars.delete(v);
				return ok;
			}
		}
	}
	return false;
}

function doesExprGuardIpcSender(
	expr,
	requiredTruthy,
	eventVar,
	tsIR,
	codePathByFnNode,
	depth = 0,
	helperCache = new Map(),
	visitedVars = new Set(),
	fnNode = null,
	isAwaited = false,
) {
	const cur = unwrapTsExpr(expr);
	if (!cur || !eventVar) return false;

	if (cur.type === 'AwaitExpression') {
		return doesExprGuardIpcSender(
			cur.argument,
			requiredTruthy,
			eventVar,
			tsIR,
			codePathByFnNode,
			depth,
			helperCache,
			visitedVars,
			fnNode,
			true,
		);
	}

	if (cur.type === 'UnaryExpression' && cur.operator === '!') {
		return doesExprGuardIpcSender(
			cur.argument,
			!requiredTruthy,
			eventVar,
			tsIR,
			codePathByFnNode,
			depth,
			helperCache,
			visitedVars,
			fnNode,
			false,
		);
	}

	if (cur.type === 'BinaryExpression' && ['===', '==', '!==', '!='].includes(cur.operator)) {
		const isEq = cur.operator === '===' || cur.operator === '==';
		const isStrict = cur.operator === '===' || cur.operator === '!==';
		let boolVal;
		let other;
		if (cur.right?.type === 'Literal' && typeof cur.right.value === 'boolean') {
			boolVal = cur.right.value;
			other = cur.left;
		} else if (cur.left?.type === 'Literal' && typeof cur.left.value === 'boolean') {
			boolVal = cur.left.value;
			other = cur.right;
		}
		if (other !== undefined) {
			const effectiveTruthy = isEq === boolVal ? requiredTruthy : !requiredTruthy;
			return doesExprGuardIpcSender(
				other,
				effectiveTruthy,
				eventVar,
				tsIR,
				codePathByFnNode,
				depth,
				helperCache,
				visitedVars,
				fnNode,
				false,
			);
		}

		// Non-null check: `x != null` / `x !== null` when `requiredTruthy`, or `x == null` / `x === null` when `!requiredTruthy`
		let nonNullOther;
		if (isValidNonNullCheckLiteral(cur.right, isStrict)) {
			nonNullOther = cur.left;
		} else if (isValidNonNullCheckLiteral(cur.left, isStrict)) {
			nonNullOther = cur.right;
		}
		if (nonNullOther !== undefined) {
			const effectiveNonNull = isEq ? !requiredTruthy : requiredTruthy;
			if (effectiveNonNull) {
				return doesExprGrantNonNullSender(
					nonNullOther,
					eventVar,
					tsIR,
					codePathByFnNode,
					depth,
					helperCache,
					visitedVars,
					false,
				);
			}
			return false;
		}

		const equalityMustHold = isEq ? requiredTruthy : !requiredTruthy;
		const ipcEnv = helperCache ? ipcEnvByCache.get(helperCache) : null;
		if (equalityMustHold && isTrustedSenderComparison(cur.left, cur.right, eventVar, tsIR, ipcEnv, fnNode)) {
			return true;
		}
		return false;
	}

	if (cur.type === 'LogicalExpression') {
		if (cur.operator === '&&' && requiredTruthy) {
			return (
				doesExprGuardIpcSender(
					cur.left,
					true,
					eventVar,
					tsIR,
					codePathByFnNode,
					depth,
					helperCache,
					visitedVars,
					fnNode,
					false,
				) ||
				doesExprGuardIpcSender(
					cur.right,
					true,
					eventVar,
					tsIR,
					codePathByFnNode,
					depth,
					helperCache,
					visitedVars,
					fnNode,
					false,
				)
			);
		}
		if (cur.operator === '||' && !requiredTruthy) {
			return (
				doesExprGuardIpcSender(
					cur.left,
					false,
					eventVar,
					tsIR,
					codePathByFnNode,
					depth,
					helperCache,
					visitedVars,
					fnNode,
					false,
				) ||
				doesExprGuardIpcSender(
					cur.right,
					false,
					eventVar,
					tsIR,
					codePathByFnNode,
					depth,
					helperCache,
					visitedVars,
					fnNode,
					false,
				)
			);
		}
		return false;
	}

	if (cur.type === 'CallExpression' && requiredTruthy) {
		const info = getCallGuardClassification(cur, eventVar, tsIR, codePathByFnNode, depth, helperCache, isAwaited);
		return info?.kind === 'boolean' || info?.kind === 'nonNull';
	}

	if (cur.type === 'Identifier') {
		if (
			requiredTruthy &&
			doesExprGrantNonNullSender(cur, eventVar, tsIR, codePathByFnNode, depth, helperCache, visitedVars, isAwaited)
		) {
			return true;
		}
		const v = resolveScopeVariable(tsIR.sourceCode, cur);
		if (v && !visitedVars.has(v)) {
			const init = getImmutableConstInit(cur, tsIR.sourceCode);
			if (init) {
				visitedVars.add(v);
				const ok = doesExprGuardIpcSender(
					init,
					requiredTruthy,
					eventVar,
					tsIR,
					codePathByFnNode,
					depth,
					helperCache,
					visitedVars,
					fnNode,
					isAwaited,
				);
				visitedVars.delete(v);
				return ok;
			}
		}
	}

	return false;
}

function isReturnOrAssignValueSafeOnPath(
	expr,
	eventVar,
	guardedAtEvalStart,
	tsIR,
	codePathByFnNode,
	depth,
	helperCache,
	fnNode = null,
) {
	if (guardedAtEvalStart) return true;
	const cur = unwrapTsExpr(expr);
	if (!cur || isTrivialLiteralReturnExpr(cur)) return true;
	if (cur.type === 'ConditionalExpression') {
		const conseqGuarded = doesExprGuardIpcSender(
			cur.test,
			true,
			eventVar,
			tsIR,
			codePathByFnNode,
			depth,
			helperCache,
			new Set(),
			fnNode,
		);
		const altGuarded = doesExprGuardIpcSender(
			cur.test,
			false,
			eventVar,
			tsIR,
			codePathByFnNode,
			depth,
			helperCache,
			new Set(),
			fnNode,
		);
		return (
			isReturnOrAssignValueSafeOnPath(
				cur.consequent,
				eventVar,
				conseqGuarded,
				tsIR,
				codePathByFnNode,
				depth,
				helperCache,
				fnNode,
			) &&
			isReturnOrAssignValueSafeOnPath(
				cur.alternate,
				eventVar,
				altGuarded,
				tsIR,
				codePathByFnNode,
				depth,
				helperCache,
				fnNode,
			)
		);
	}
	if (cur.type === 'LogicalExpression' && cur.operator === '&&') {
		if (
			doesExprGuardIpcSender(cur.left, true, eventVar, tsIR, codePathByFnNode, depth, helperCache, new Set(), fnNode)
		) {
			return isReturnOrAssignValueSafeOnPath(
				cur.right,
				eventVar,
				true,
				tsIR,
				codePathByFnNode,
				depth,
				helperCache,
				fnNode,
			);
		}
	}
	if (cur.type === 'LogicalExpression' && cur.operator === '||') {
		if (
			doesExprGuardIpcSender(cur.left, false, eventVar, tsIR, codePathByFnNode, depth, helperCache, new Set(), fnNode)
		) {
			return isReturnOrAssignValueSafeOnPath(
				cur.right,
				eventVar,
				true,
				tsIR,
				codePathByFnNode,
				depth,
				helperCache,
				fnNode,
			);
		}
	}
	if (cur.type === 'SequenceExpression') {
		const items = cur.expressions ?? [];
		if (items.length === 0) return true;
		let seqGuarded = guardedAtEvalStart;
		for (let i = 0; i < items.length - 1; i++) {
			const item = unwrapTsExpr(items[i]);
			if (item?.type === 'CallExpression') {
				const cls = getCallGuardClassification(item, eventVar, tsIR, codePathByFnNode, depth, helperCache);
				if (cls?.kind === 'throwing') seqGuarded = true;
			}
		}
		return isReturnOrAssignValueSafeOnPath(
			items.at(-1),
			eventVar,
			seqGuarded,
			tsIR,
			codePathByFnNode,
			depth,
			helperCache,
			fnNode,
		);
	}
	return false;
}

function collectPatternWriteLeaves(pattern, out = []) {
	if (!pattern) return out;
	if (pattern.type === 'ArrayPattern') {
		for (const el of pattern.elements) {
			if (el) collectPatternWriteLeaves(el, out);
		}
		return out;
	}
	if (pattern.type === 'ObjectPattern') {
		for (const prop of pattern.properties) {
			if (prop.type === 'RestElement') collectPatternWriteLeaves(prop.argument, out);
			else if (prop.type === 'Property') collectPatternWriteLeaves(prop.value, out);
		}
		return out;
	}
	if (pattern.type === 'AssignmentPattern') {
		return collectPatternWriteLeaves(pattern.left, out);
	}
	if (pattern.type === 'RestElement') {
		return collectPatternWriteLeaves(pattern.argument, out);
	}
	out.push(pattern);
	return out;
}

function isFreshLocalContainerBinding(variable, sourceCode) {
	if (variable?.defs.length !== 1) return false;
	const def = variable.defs[0];
	if (
		def.type !== 'Variable' ||
		def.node?.type !== 'VariableDeclarator' ||
		def.node.id !== def.name ||
		!def.node.init
	) {
		return false;
	}
	const init = unwrapTsExpr(def.node.init);
	if (init?.type !== 'ObjectExpression' && init?.type !== 'ArrayExpression') return false;
	for (const ref of variable.references) {
		if (ref.init || !ref.isWrite()) continue;
		const rhs = ref.writeExpr ? unwrapTsExpr(ref.writeExpr) : null;
		if (rhs?.type !== 'ObjectExpression' && rhs?.type !== 'ArrayExpression') return false;
	}
	return Boolean(sourceCode);
}

function isExternalWriteTarget(lhs, handlerFnNode, sourceCode) {
	const unwrapped = unwrapTsExpr(lhs);
	if (!unwrapped) return true;
	if (
		unwrapped.type === 'ArrayPattern' ||
		unwrapped.type === 'ObjectPattern' ||
		unwrapped.type === 'AssignmentPattern' ||
		unwrapped.type === 'RestElement'
	) {
		const leaves = collectPatternWriteLeaves(unwrapped);
		return leaves.length === 0 || leaves.some((leaf) => isExternalWriteTarget(leaf, handlerFnNode, sourceCode));
	}
	let root = unwrapped;
	let hadMember = false;
	while (root?.type === 'MemberExpression') {
		hadMember = true;
		root = unwrapTsExpr(root.object);
	}
	if (!root) return true;
	if (root.type !== 'Identifier') return hadMember;
	const v = resolveScopeVariable(sourceCode, root);
	if (!v) return true;
	if (v.defs.length === 0) return true;
	if (v.defs.some((def) => !nodeContains(handlerFnNode, def.node))) return true;
	if (!hadMember) return false;
	// Member writes/updates/deletes through a handler-local variable (such as `const pending = map.get(id)`)
	// mutate external/shared state unless the variable holds only fresh local `{...}` / `[...]` literals.
	if (unwrapTsExpr(unwrapped.object) !== root) return true;
	return !isFreshLocalContainerBinding(v, sourceCode);
}

function isEventReturnValueAssignment(assignNode, eventVar, sourceCode) {
	const lhs = unwrapTsExpr(assignNode?.left);
	if (lhs?.type !== 'MemberExpression' || lhs.computed || lhs.property?.type !== 'Identifier') return false;
	return lhs.property.name === 'returnValue' && isEventVarExpr(lhs.object, eventVar, sourceCode);
}

function solveIpcFunctionCodePath(fnNode, tsIR, codePathByFnNode, depth = 0, helperCache = new Map()) {
	const frame = codePathByFnNode.get(fnNode);
	const {parentMap, sourceCode} = tsIR;
	const ipcEnv = helperCache ? ipcEnvByCache.get(helperCache) : null;
	if (!frame) {
		return {hasViolation: true, isThrowingGuard: false, isBoolGuard: false, isNonNullGuard: false};
	}

	const eventVar = getEventParamVar(fnNode, sourceCode);
	const {segOrder, segInfoMap, codePath} = frame;

	// Edge guard predicate mirroring `buildEdgeGuardChecker` with `doesExprGuardIpcSender`.
	const edgeGrantsGuard = (prevHead, nextHead, endNode) => {
		if (!nextHead) return false;
		const nextParent = parentMap.get(nextHead) ?? nextHead.parent;
		if (nextParent?.type === 'IfStatement') {
			if (nextHead === nextParent.consequent) {
				return doesExprGuardIpcSender(
					nextParent.test,
					true,
					eventVar,
					tsIR,
					codePathByFnNode,
					depth,
					helperCache,
					new Set(),
					fnNode,
				);
			}
			if (nextHead === nextParent.alternate) {
				return doesExprGuardIpcSender(
					nextParent.test,
					false,
					eventVar,
					tsIR,
					codePathByFnNode,
					depth,
					helperCache,
					new Set(),
					fnNode,
				);
			}
		}
		if (
			nextHead.type === 'IfStatement' &&
			endNode === nextHead.consequent &&
			!nextHead.alternate &&
			!nodeContains(nextHead.consequent, prevHead)
		) {
			return doesExprGuardIpcSender(
				nextHead.test,
				false,
				eventVar,
				tsIR,
				codePathByFnNode,
				depth,
				helperCache,
				new Set(),
				fnNode,
			);
		}
		if (nextParent?.type === 'ConditionalExpression') {
			if (nextHead === nextParent.consequent) {
				return doesExprGuardIpcSender(
					nextParent.test,
					true,
					eventVar,
					tsIR,
					codePathByFnNode,
					depth,
					helperCache,
					new Set(),
					fnNode,
				);
			}
			if (nextHead === nextParent.alternate) {
				return doesExprGuardIpcSender(
					nextParent.test,
					false,
					eventVar,
					tsIR,
					codePathByFnNode,
					depth,
					helperCache,
					new Set(),
					fnNode,
				);
			}
		}
		if (nextParent?.type === 'LogicalExpression' && nextHead === nextParent.right) {
			if (nextParent.operator === '&&') {
				return doesExprGuardIpcSender(
					nextParent.left,
					true,
					eventVar,
					tsIR,
					codePathByFnNode,
					depth,
					helperCache,
					new Set(),
					fnNode,
				);
			}
			if (nextParent.operator === '||') {
				return doesExprGuardIpcSender(
					nextParent.left,
					false,
					eventVar,
					tsIR,
					codePathByFnNode,
					depth,
					helperCache,
					new Set(),
					fnNode,
				);
			}
		}
		if (
			nextHead.type === 'LogicalExpression' &&
			prevHead &&
			!nodeContains(nextHead.right, prevHead) &&
			endNode === nextHead.right
		) {
			if (nextHead.operator === '&&') {
				return doesExprGuardIpcSender(
					nextHead.left,
					false,
					eventVar,
					tsIR,
					codePathByFnNode,
					depth,
					helperCache,
					new Set(),
					fnNode,
				);
			}
			if (nextHead.operator === '||') {
				return doesExprGuardIpcSender(
					nextHead.left,
					true,
					eventVar,
					tsIR,
					codePathByFnNode,
					depth,
					helperCache,
					new Set(),
					fnNode,
				);
			}
		}
		if (
			nextParent &&
			(nextParent.type === 'WhileStatement' ||
				nextParent.type === 'DoWhileStatement' ||
				nextParent.type === 'ForStatement') &&
			nextHead === nextParent.body &&
			nextParent.test
		) {
			return doesExprGuardIpcSender(
				nextParent.test,
				true,
				eventVar,
				tsIR,
				codePathByFnNode,
				depth,
				helperCache,
				new Set(),
				fnNode,
			);
		}
		if (
			(nextHead.type === 'WhileStatement' ||
				nextHead.type === 'DoWhileStatement' ||
				nextHead.type === 'ForStatement') &&
			nextHead.test &&
			endNode === nextHead.body &&
			!nodeContains(nextHead.body, prevHead)
		) {
			return doesExprGuardIpcSender(
				nextHead.test,
				false,
				eventVar,
				tsIR,
				codePathByFnNode,
				depth,
				helperCache,
				new Set(),
				fnNode,
			);
		}
		return false;
	};

	const findEnclosingTryOfHead = (headNode) => {
		if (!headNode) return null;
		const p = parentMap.get(headNode) ?? headNode.parent;
		if (headNode.type === 'CatchClause' && p?.type === 'TryStatement' && p.handler === headNode) {
			return {kind: 'catch', tryStmt: p};
		}
		if (p?.type === 'TryStatement' && p.finalizer === headNode) {
			return {kind: 'finally', tryStmt: p};
		}
		return null;
	};

	const applySegmentOps = (entryGuarded, seg) => {
		const info = segInfoMap.get(seg);
		let guarded = entryGuarded;
		for (const op of info.ipcOps) {
			if (op.kind === 'call') {
				const cls = getCallGuardClassification(op.node, eventVar, tsIR, codePathByFnNode, depth, helperCache);
				if (cls?.kind === 'throwing') {
					guarded = true;
				}
			}
		}
		return guarded;
	};

	const segIn = new Map();
	const segOut = new Map();
	const initial = codePath.initialSegment;
	for (const seg of segOrder) {
		segIn.set(seg, null);
		segOut.set(seg, null);
	}
	segIn.set(initial, false);
	segOut.set(initial, applySegmentOps(false, initial));

	let changed = true;
	let iterations = 0;
	const maxIterations = Math.max(16, segOrder.length * 6);
	while (changed && iterations < maxIterations) {
		changed = false;
		iterations++;
		for (const seg of segOrder) {
			if (seg === initial) continue;
			const info = segInfoMap.get(seg);
			const tryEntry = findEnclosingTryOfHead(info.headNode);
			let preTryGuarded = false;
			if (tryEntry) {
				const outsideStates = [];
				for (const p of seg.prevSegments) {
					const pOut = segOut.get(p);
					if (pOut === null || pOut === undefined) continue;
					const pHead = segInfoMap.get(p)?.headNode;
					const insideBody =
						nodeContains(tryEntry.tryStmt.block, pHead) ||
						(tryEntry.kind === 'finally' && tryEntry.tryStmt.handler && nodeContains(tryEntry.tryStmt.handler, pHead));
					if (!insideBody) outsideStates.push(pOut);
				}
				preTryGuarded = outsideStates.length > 0 && outsideStates.every(Boolean);
			}

			let joined = true;
			let hasPred = false;
			for (const prev of seg.prevSegments) {
				const prevOut = segOut.get(prev);
				if (prevOut === null || prevOut === undefined) continue;
				hasPred = true;
				const prevInfo = segInfoMap.get(prev);
				let edgeGuarded = prevOut;

				// Guards added inside `try { ... }` (or an uncaught `catch`) cannot hold on throw into `catch`/`finally`;
				// only guards already holding prior to entering `try` carry over.
				if (
					tryEntry?.kind === 'catch' &&
					nodeContains(tryEntry.tryStmt.block, prevInfo?.headNode ?? tryEntry.tryStmt.block)
				) {
					edgeGuarded = edgeGuarded && preTryGuarded;
				}
				if (tryEntry?.kind === 'finally' && seg.prevSegments.length > 1) {
					edgeGuarded = edgeGuarded && preTryGuarded;
				}

				if (edgeGrantsGuard(prevInfo?.headNode, info.headNode, prevInfo?.endNode)) {
					edgeGuarded = true;
				}
				joined = joined && edgeGuarded;
			}
			if (!hasPred) continue;
			const nextOut = applySegmentOps(joined, seg);
			if (segIn.get(seg) !== joined || segOut.get(seg) !== nextOut) {
				segIn.set(seg, joined);
				segOut.set(seg, nextOut);
				changed = true;
			}
		}
	}

	let hasUnguardedEffect = false;
	let sawAnyGuardedSegmentOrOp = false;
	let allReturnedPathsGuarded = codePath.returnedSegments.length > 0;
	let allNonNullReturnsGuarded = true;
	let hasNonNullReturn = false;

	for (const seg of codePath.returnedSegments) {
		const out = segOut.get(seg);
		if (out === null || out === undefined) continue;
		if (!out) {
			allReturnedPathsGuarded = false;
		}
	}

	for (const seg of segOrder) {
		const inState = segIn.get(seg);
		if (inState === null || inState === undefined) continue;
		if (inState) sawAnyGuardedSegmentOrOp = true;
		const info = segInfoMap.get(seg);
		let guarded = inState;
		for (const op of info.ipcOps) {
			if (guarded) sawAnyGuardedSegmentOrOp = true;
			if (op.kind === 'call') {
				const cls = getCallGuardClassification(op.node, eventVar, tsIR, codePathByFnNode, depth, helperCache);
				if (cls?.kind === 'throwing') {
					guarded = true;
					sawAnyGuardedSegmentOrOp = true;
					continue;
				}
				if (
					cls ||
					isLoggingCallNode(op.node) ||
					isWindowDestroyedCallNode(op.node) ||
					isPurePreGuardCallNode(op.node, tsIR, ipcEnv)
				) {
					continue;
				}
				if (!guarded) {
					hasUnguardedEffect = true;
				}
			} else if (op.kind === 'new') {
				if (!isBenignErrorNewExpr(op.node, parentMap) && !guarded) {
					hasUnguardedEffect = true;
				}
			} else if (op.kind === 'import') {
				if (!guarded) {
					hasUnguardedEffect = true;
				}
			} else if (op.kind === 'delete') {
				if (isExternalWriteTarget(op.node.argument, fnNode, sourceCode) && !guarded) {
					hasUnguardedEffect = true;
				}
			} else if (op.kind === 'assign') {
				if (isEventReturnValueAssignment(op.node, eventVar, sourceCode)) {
					if (
						!isReturnOrAssignValueSafeOnPath(
							op.node.right,
							eventVar,
							guarded,
							tsIR,
							codePathByFnNode,
							depth,
							helperCache,
							fnNode,
						)
					) {
						hasUnguardedEffect = true;
					}
				} else if (isExternalWriteTarget(op.node.left, fnNode, sourceCode) && !guarded) {
					hasUnguardedEffect = true;
				}
			} else if (op.kind === 'update') {
				if (isExternalWriteTarget(op.node.argument, fnNode, sourceCode) && !guarded) {
					hasUnguardedEffect = true;
				}
			} else if (op.kind === 'return') {
				if (!isNullishLiteralExpr(op.node.argument) && op.node.argument !== null) {
					hasNonNullReturn = true;
					if (!guarded) {
						allNonNullReturnsGuarded = false;
					}
				}
				if (
					!isReturnOrAssignValueSafeOnPath(
						op.node.argument,
						eventVar,
						guarded,
						tsIR,
						codePathByFnNode,
						depth,
						helperCache,
						fnNode,
					)
				) {
					hasUnguardedEffect = true;
				}
			}
		}
		if (guarded) sawAnyGuardedSegmentOrOp = true;
	}

	if (fnNode.body && fnNode.body.type !== 'BlockStatement') {
		if (!isNullishLiteralExpr(fnNode.body)) {
			hasNonNullReturn = true;
			if (!allReturnedPathsGuarded) {
				allNonNullReturnsGuarded = false;
			}
		}
		if (
			!isReturnOrAssignValueSafeOnPath(
				fnNode.body,
				eventVar,
				segIn.get(codePath.initialSegment) ?? false,
				tsIR,
				codePathByFnNode,
				depth,
				helperCache,
				fnNode,
			)
		) {
			hasUnguardedEffect = true;
		}
	}

	const isBoolGuard = evaluateBoolReturnOnlyHelper(fnNode, eventVar, tsIR, codePathByFnNode, depth, helperCache, segIn);
	const isThrowingGuard = !hasUnguardedEffect && allReturnedPathsGuarded;
	const isNonNullGuard = !hasUnguardedEffect && hasNonNullReturn && allNonNullReturnsGuarded;

	return {
		hasViolation: hasUnguardedEffect || !sawAnyGuardedSegmentOrOp,
		isThrowingGuard,
		isBoolGuard,
		isNonNullGuard,
	};
}

function evaluateBoolReturnOnlyHelper(fnNode, eventVar, tsIR, codePathByFnNode, depth, helperCache, segIn) {
	if (!eventVar) return false;
	const frame = codePathByFnNode.get(fnNode);
	if (!frame) return false;
	const body = fnNode.body;
	if (!body) return false;
	const ipcEnv = helperCache ? ipcEnvByCache.get(helperCache) : null;
	let hasPositiveGuardReturn = false;

	for (const seg of frame.segOrder) {
		const inState = segIn?.get(seg);
		if (inState === null || inState === undefined) continue;
		let guarded = inState;
		for (const op of frame.segInfoMap.get(seg).ipcOps) {
			if (op.kind === 'await') {
				if (!fnNode.async) return false;
				continue;
			}
			if (op.kind === 'new') {
				if (!isBenignErrorNewExpr(op.node, tsIR.parentMap)) return false;
				continue;
			}
			if (op.kind === 'import') return false;
			if (op.kind === 'delete' && isExternalWriteTarget(op.node.argument, fnNode, tsIR.sourceCode)) return false;
			if (op.kind === 'update' && isExternalWriteTarget(op.node.argument, fnNode, tsIR.sourceCode)) return false;
			if (op.kind === 'assign' && isExternalWriteTarget(op.node.left, fnNode, tsIR.sourceCode)) return false;
			if (op.kind === 'call') {
				const cls = getCallGuardClassification(op.node, eventVar, tsIR, codePathByFnNode, depth, helperCache);
				if (cls?.kind === 'throwing') {
					guarded = true;
					continue;
				}
				if (
					!cls &&
					!isLoggingCallNode(op.node) &&
					!isWindowDestroyedCallNode(op.node) &&
					!isPurePreGuardCallNode(op.node, tsIR, ipcEnv)
				) {
					return false;
				}
			}
			if (op.kind === 'return' && body.type === 'BlockStatement') {
				const arg = unwrapTsExpr(op.node.argument);
				if (!arg || isNullishLiteralExpr(arg) || (arg.type === 'Literal' && arg.value === false)) continue;
				if (
					doesExprGuardIpcSender(arg, true, eventVar, tsIR, codePathByFnNode, depth, helperCache, new Set(), fnNode)
				) {
					hasPositiveGuardReturn = true;
					continue;
				}
				if (guarded && arg.type === 'Literal' && arg.value === true) {
					hasPositiveGuardReturn = true;
					continue;
				}
				return false;
			}
		}
	}
	if (body.type !== 'BlockStatement') {
		return doesExprGuardIpcSender(body, true, eventVar, tsIR, codePathByFnNode, depth, helperCache, new Set(), fnNode);
	}
	return hasPositiveGuardReturn;
}

function evaluateIpcHelperSummary(fnNode, tsIR, codePathByFnNode, depth, helperCache) {
	if (helperCache.has(fnNode)) return helperCache.get(fnNode);
	const placeholder = {hasViolation: true, isThrowingGuard: false, isBoolGuard: false, isNonNullGuard: false};
	helperCache.set(fnNode, placeholder);
	const res = solveIpcFunctionCodePath(fnNode, tsIR, codePathByFnNode, depth, helperCache);
	helperCache.set(fnNode, res);
	return res;
}

function isSetTimeoutCall(callNode) {
	if (callNode?.type !== 'CallExpression') return false;
	const callee = unwrapTsExpr(callNode.callee);
	if (callee?.type === 'Identifier') return callee.name === 'setTimeout';
	if (
		callee?.type === 'MemberExpression' &&
		!callee.computed &&
		callee.object?.type === 'Identifier' &&
		(callee.object.name === 'window' || callee.object.name === 'globalThis') &&
		callee.property?.type === 'Identifier'
	) {
		return callee.property.name === 'setTimeout';
	}
	return false;
}

function isClearTimeoutCallee(callee) {
	const unwrapped = unwrapTsExpr(callee);
	if (unwrapped?.type === 'Identifier') return unwrapped.name === 'clearTimeout';
	if (
		unwrapped?.type === 'MemberExpression' &&
		!unwrapped.computed &&
		unwrapped.object?.type === 'Identifier' &&
		(unwrapped.object.name === 'window' || unwrapped.object.name === 'globalThis') &&
		unwrapped.property?.type === 'Identifier'
	) {
		return unwrapped.property.name === 'clearTimeout';
	}
	return false;
}

function enclosingCoreOrAnyFn(node, parentMap) {
	let cur = parentMap.get(node) ?? node.parent;
	while (cur && !isFunctionNode(cur)) cur = parentMap.get(cur) ?? cur.parent;
	return cur ?? null;
}

function isTimerClearedOrUnrefed(setTimeoutCall, tsIR) {
	const {parentMap, sourceCode} = tsIR;
	const immediateParent = logicalParent(setTimeoutCall, parentMap);
	if (
		immediateParent?.type === 'MemberExpression' &&
		!immediateParent.computed &&
		immediateParent.object === setTimeoutCall &&
		identName(immediateParent.property) === 'unref' &&
		logicalParent(immediateParent, parentMap)?.type === 'CallExpression'
	) {
		return true;
	}

	let timerVar = null;
	let cur = immediateParent;
	while (
		cur &&
		[
			'TSAsExpression',
			'TSTypeAssertion',
			'TSSatisfiesExpression',
			'TSNonNullExpression',
			'ParenthesizedExpression',
		].includes(cur.type)
	) {
		cur = logicalParent(cur, parentMap);
	}
	if (cur?.type === 'VariableDeclarator' && cur.id?.type === 'Identifier') {
		const vars = sourceCode.getDeclaredVariables(cur);
		timerVar = vars.find((v) => v.name === cur.id.name) ?? null;
	} else if (cur?.type === 'AssignmentExpression' && cur.left?.type === 'Identifier') {
		timerVar = resolveScopeVariable(sourceCode, cur.left);
	}

	if (!timerVar) return false;

	const timerScopeNode = timerVar.scope?.block ?? enclosingCoreOrAnyFn(setTimeoutCall, parentMap);
	const timeoutEnd = spanEnd(setTimeoutCall);
	let nextReassignStart = Number.POSITIVE_INFINITY;
	for (const ref of timerVar.references) {
		if (ref.init || !ref.isWrite()) continue;
		const wStart = spanStart(ref.identifier);
		if (wStart > timeoutEnd && (!timerScopeNode || nodeContains(timerScopeNode, ref.identifier))) {
			nextReassignStart = Math.min(nextReassignStart, wStart);
		}
	}

	const isCleanupCallAfterTimeout = (callNode) => {
		const timeoutCallback = setTimeoutCall.arguments[0];
		if (timeoutCallback && nodeContains(timeoutCallback, callNode)) {
			return false;
		}
		const callStart = spanStart(callNode);
		if (callStart <= timeoutEnd) return false;
		// Also accept a `finally { clearTimeout(t); }` cleanup enclosing `setTimeoutCall` directly.
		let anc = parentMap.get(callNode) ?? callNode.parent;
		while (anc && anc !== timerScopeNode) {
			const p = parentMap.get(anc) ?? anc.parent;
			if (
				p?.type === 'TryStatement' &&
				p.finalizer === anc &&
				nodeContains(p, setTimeoutCall) &&
				!nodeContains(p.finalizer, setTimeoutCall) &&
				nextReassignStart >= spanStart(p.finalizer)
			) {
				return true;
			}
			anc = p;
		}
		return callStart <= nextReassignStart;
	};

	for (const ref of timerVar.references) {
		if (ref.init) continue;
		const id = ref.identifier;
		const p = logicalParent(id, parentMap);
		if (p?.type === 'CallExpression' && isClearTimeoutCallee(p.callee)) {
			if (p.arguments.some((arg) => unwrapTsExpr(arg) === id) && isCleanupCallAfterTimeout(p)) {
				return true;
			}
		}
		if (
			p?.type === 'MemberExpression' &&
			!p.computed &&
			unwrapTsExpr(p.object) === id &&
			identName(p.property) === 'unref'
		) {
			const unrefCall = logicalParent(p, parentMap);
			if (unrefCall?.type === 'CallExpression' && isCleanupCallAfterTimeout(unrefCall)) {
				return true;
			}
		}
	}
	return false;
}

function collectLocalVarExprs(identNode, enclosingFn, tsIR, visitedVars = new Set()) {
	const exprs = [];
	const v = resolveScopeVariable(tsIR.sourceCode, identNode);
	if (!v || visitedVars.has(v)) return exprs;
	visitedVars.add(v);
	for (const def of v.defs) {
		if (def.type === 'Variable' && def.node?.init) {
			const init = unwrapTsExpr(def.node.init);
			if (init && (!enclosingFn || nodeContains(enclosingFn, init))) {
				exprs.push(init);
			}
		}
	}
	for (const ref of v.references) {
		if (ref.init || !ref.isWrite()) continue;
		const writeExpr = ref.writeExpr ? unwrapTsExpr(ref.writeExpr) : null;
		if (writeExpr && (!enclosingFn || nodeContains(enclosingFn, writeExpr))) {
			exprs.push(writeExpr);
		}
	}
	return exprs;
}

function promiseRaceHasLeakedTimeout(raceCall, enclosingFn, tsIR) {
	const arg0 = unwrapTsExpr(raceCall.arguments[0]);
	if (!arg0) return false;

	const workRoots = [];
	if (arg0.type === 'ArrayExpression') {
		for (const el of arg0.elements) {
			if (el) workRoots.push(unwrapTsExpr(el));
		}
	} else if (arg0.type === 'Identifier') {
		for (const defExpr of collectLocalVarExprs(arg0, enclosingFn, tsIR)) {
			if (defExpr.type === 'ArrayExpression') {
				for (const el of defExpr.elements) {
					if (el) workRoots.push(unwrapTsExpr(el));
				}
			}
		}
	}
	if (workRoots.length === 0) return false;

	const queue = [...workRoots];
	const expandedIdents = new Set();
	const inspectedNodes = new Set();
	while (queue.length > 0) {
		const item = queue.shift();
		if (!item || inspectedNodes.has(item)) continue;
		inspectedNodes.add(item);

		if (item.type === 'Identifier') {
			const v = resolveScopeVariable(tsIR.sourceCode, item);
			if (v && !expandedIdents.has(v)) {
				expandedIdents.add(v);
				for (const nextExpr of collectLocalVarExprs(item, enclosingFn, tsIR)) {
					queue.push(nextExpr);
				}
			}
		}

		let leaked = false;
		traverseAst(item, (inner) => {
			if (leaked) return;
			if (inner !== item && inner.type === 'Identifier') {
				const memberParent = logicalParent(inner, tsIR.parentMap);
				const callParent =
					memberParent?.type === 'MemberExpression' &&
					!memberParent.computed &&
					unwrapTsExpr(memberParent.object) === inner &&
					['then', 'catch', 'finally'].includes(identName(memberParent.property))
						? logicalParent(memberParent, tsIR.parentMap)
						: null;
				if (callParent?.type === 'CallExpression' && unwrapTsExpr(callParent.callee) === memberParent) {
					const v = resolveScopeVariable(tsIR.sourceCode, inner);
					if (v && !expandedIdents.has(v)) {
						expandedIdents.add(v);
						for (const nextExpr of collectLocalVarExprs(inner, enclosingFn, tsIR)) {
							queue.push(nextExpr);
						}
					}
				}
			}
			if (isSetTimeoutCall(inner) && !isTimerClearedOrUnrefed(inner, tsIR)) {
				leaked = true;
			}
		});
		if (leaked) return true;
	}
	return false;
}

function normalizeWindowReceiverKey(expr) {
	const chain = getDottedMemberChain(expr);
	if (!chain) return null;
	if (chain.endsWith('.webContents')) {
		return chain.slice(0, -'.webContents'.length);
	}
	return chain;
}

function isWindowGuardCall(callNode) {
	if (callNode?.type !== 'CallExpression') return false;
	const callee = unwrapTsExpr(callNode.callee);
	if (callee?.type === 'Identifier') {
		return WINDOW_GUARD_NAMES.has(callee.name);
	}
	if (callee?.type === 'MemberExpression' && !callee.computed && callee.property?.type === 'Identifier') {
		return callee.property.name === 'isDestroyed';
	}
	return false;
}

function getGuardedWindowsFromExpr(expr, requiredTruthy, tsIR, freshAliases) {
	const cur = unwrapTsExpr(expr);
	if (!cur) return new Set();

	if (cur.type === 'UnaryExpression' && cur.operator === '!') {
		return getGuardedWindowsFromExpr(cur.argument, !requiredTruthy, tsIR, freshAliases);
	}

	if (cur.type === 'BinaryExpression' && ['===', '==', '!==', '!='].includes(cur.operator)) {
		const isEq = cur.operator === '===' || cur.operator === '==';
		let boolVal;
		let other;
		if (cur.right?.type === 'Literal' && typeof cur.right.value === 'boolean') {
			boolVal = cur.right.value;
			other = cur.left;
		} else if (cur.left?.type === 'Literal' && typeof cur.left.value === 'boolean') {
			boolVal = cur.left.value;
			other = cur.right;
		}
		if (other !== undefined) {
			const effectiveTruthy = isEq === boolVal ? requiredTruthy : !requiredTruthy;
			return getGuardedWindowsFromExpr(other, effectiveTruthy, tsIR, freshAliases);
		}
	}

	if (cur.type === 'LogicalExpression') {
		if ((cur.operator === '&&' && requiredTruthy) || (cur.operator === '||' && !requiredTruthy)) {
			const combined = getGuardedWindowsFromExpr(cur.left, requiredTruthy, tsIR, freshAliases);
			for (const t of getGuardedWindowsFromExpr(cur.right, requiredTruthy, tsIR, freshAliases)) {
				combined.add(t);
			}
			return combined;
		}
		if ((cur.operator === '||' && requiredTruthy) || (cur.operator === '&&' && !requiredTruthy)) {
			const leftTargets = getGuardedWindowsFromExpr(cur.left, requiredTruthy, tsIR, freshAliases);
			const rightTargets = getGuardedWindowsFromExpr(cur.right, requiredTruthy, tsIR, freshAliases);
			const out = new Set();
			for (const t of leftTargets) {
				if (rightTargets.has(t) || rightTargets.has('__any__')) out.add(t);
			}
			for (const t of rightTargets) {
				if (leftTargets.has('__any__')) out.add(t);
			}
			if (leftTargets.has('__any__') && rightTargets.has('__any__')) out.add('__any__');
			return out;
		}
		return new Set();
	}

	if (cur.type === 'CallExpression' && isWindowGuardCall(cur)) {
		const callee = unwrapTsExpr(cur.callee);
		const name = identName(callee);
		if (name === 'isAliveWindow' && requiredTruthy === true) {
			const argTarget = cur.arguments[0] ? normalizeWindowReceiverKey(cur.arguments[0]) : null;
			return argTarget ? new Set([argTarget]) : new Set();
		}
		if (name === 'isDestroyed' && requiredTruthy === false && callee?.type === 'MemberExpression') {
			const targetKey = normalizeWindowReceiverKey(callee.object);
			if (targetKey) return new Set([targetKey]);
		}
	}

	if (cur.type === 'Identifier' && requiredTruthy === true && freshAliases) {
		const v = resolveScopeVariable(tsIR.sourceCode, cur);
		if (v && freshAliases.has(v)) {
			return new Set(freshAliases.get(v));
		}
	}

	return new Set();
}

function blockContainsDirectAwait(blockNode) {
	if (!blockNode) return false;
	let hasAwait = false;
	const walk = (n) => {
		if (hasAwait || !n || typeof n.type !== 'string') return;
		if (n !== blockNode && isCoreFunctionNode(n)) return;
		if (n.type === 'AwaitExpression' || (n.type === 'ForOfStatement' && n.await)) {
			hasAwait = true;
			return;
		}
		for (const key of Object.keys(n)) {
			if (key === 'parent' || key === 'loc' || key === 'range') continue;
			const val = n[key];
			if (Array.isArray(val)) val.forEach(walk);
			else if (val && typeof val === 'object' && typeof val.type === 'string') walk(val);
		}
	};
	walk(blockNode);
	return hasAwait;
}

function buildEdgeGuardChecker(tsIR) {
	return (prevHead, nextHead, endNode, parentMap, prevFreshAliases) => {
		if (!nextHead) return new Set();

		// Edge entering `IfStatement.consequent` / `alternate` / bypass `IfStatement`
		const nextParent = parentMap.get(nextHead) ?? nextHead.parent;
		if (nextParent?.type === 'IfStatement') {
			if (nextHead === nextParent.consequent) {
				return getGuardedWindowsFromExpr(nextParent.test, true, tsIR, prevFreshAliases);
			}
			if (nextHead === nextParent.alternate) {
				return getGuardedWindowsFromExpr(nextParent.test, false, tsIR, prevFreshAliases);
			}
		}
		if (
			nextHead.type === 'IfStatement' &&
			endNode === nextHead.consequent &&
			!nextHead.alternate &&
			!nodeContains(nextHead.consequent, prevHead)
		) {
			return getGuardedWindowsFromExpr(nextHead.test, false, tsIR, prevFreshAliases);
		}

		// Edge entering `ConditionalExpression` branches
		if (nextParent?.type === 'ConditionalExpression') {
			if (nextHead === nextParent.consequent) {
				return getGuardedWindowsFromExpr(nextParent.test, true, tsIR, prevFreshAliases);
			}
			if (nextHead === nextParent.alternate) {
				return getGuardedWindowsFromExpr(nextParent.test, false, tsIR, prevFreshAliases);
			}
		}

		// Edge entering `LogicalExpression.right` (or bypass past `.right`)
		if (nextParent?.type === 'LogicalExpression' && nextHead === nextParent.right) {
			if (nextParent.operator === '&&') return getGuardedWindowsFromExpr(nextParent.left, true, tsIR, prevFreshAliases);
			if (nextParent.operator === '||')
				return getGuardedWindowsFromExpr(nextParent.left, false, tsIR, prevFreshAliases);
		}
		if (
			nextHead.type === 'LogicalExpression' &&
			prevHead &&
			!nodeContains(nextHead.right, prevHead) &&
			endNode === nextHead.right
		) {
			if (nextHead.operator === '&&') return getGuardedWindowsFromExpr(nextHead.left, false, tsIR, prevFreshAliases);
			if (nextHead.operator === '||') return getGuardedWindowsFromExpr(nextHead.left, true, tsIR, prevFreshAliases);
		}

		// Edge entering loop body on truthy test or exiting loop on falsy test
		if (
			nextParent &&
			(nextParent.type === 'WhileStatement' ||
				nextParent.type === 'DoWhileStatement' ||
				nextParent.type === 'ForStatement')
		) {
			if (nextHead === nextParent.body && nextParent.test) {
				return getGuardedWindowsFromExpr(nextParent.test, true, tsIR, prevFreshAliases);
			}
		}
		if (
			(nextHead.type === 'WhileStatement' ||
				nextHead.type === 'DoWhileStatement' ||
				nextHead.type === 'ForStatement') &&
			nextHead.test &&
			endNode === nextHead.body &&
			!nodeContains(nextHead.body, prevHead)
		) {
			return getGuardedWindowsFromExpr(nextHead.test, false, tsIR, prevFreshAliases);
		}

		return new Set();
	};
}

function setEquals(a, b) {
	if (a.size !== b.size) return false;
	for (const x of a) if (!b.has(x)) return false;
	return true;
}

function aliasMapEquals(a, b) {
	if (a.size !== b.size) return false;
	for (const [k, v] of a) {
		const bv = b.get(k);
		if (!bv || !setEquals(v, bv)) return false;
	}
	return true;
}

function cloneAliasMap(map) {
	const copy = new Map();
	for (const [k, v] of map) copy.set(k, new Set(v));
	return copy;
}

function intersectSets(sets) {
	if (sets.length === 0) return new Set();
	const out = new Set(sets[0]);
	for (let i = 1; i < sets.length; i++) {
		for (const x of out) {
			if (!sets[i].has(x)) out.delete(x);
		}
	}
	return out;
}

function intersectAliasMaps(maps) {
	if (maps.length === 0) return new Map();
	const out = new Map();
	for (const [v, targets] of maps[0]) {
		let cur = new Set(targets);
		let presentAll = true;
		for (let i = 1; i < maps.length; i++) {
			const other = maps[i].get(v);
			if (!other) {
				presentAll = false;
				break;
			}
			cur = intersectSets([cur, other]);
		}
		if (presentAll && cur.size > 0) out.set(v, cur);
	}
	return out;
}

function invalidateWindowTargetKeys(lhsPattern, guardedTargets, freshAliases) {
	for (const leaf of collectPatternWriteLeaves(lhsPattern)) {
		const assignedKey = normalizeWindowReceiverKey(leaf);
		if (!assignedKey) continue;
		for (const k of [...guardedTargets]) {
			if (k === assignedKey || k.startsWith(`${assignedKey}.`)) {
				guardedTargets.delete(k);
			}
		}
		for (const [aliasVar, aliasTargets] of freshAliases) {
			for (const k of [...aliasTargets]) {
				if (k === assignedKey || k.startsWith(`${assignedKey}.`)) {
					aliasTargets.delete(k);
				}
			}
			if (aliasTargets.size === 0) {
				freshAliases.delete(aliasVar);
			}
		}
	}
}

function stepWindowSafetyOp(state, op, tsIR) {
	const {sourceCode} = tsIR;
	if (op.kind === 'await') {
		return {mayAwaited: true, guardedTargets: new Set(), freshAliases: new Map()};
	}
	if (op.kind === 'initAlias') {
		invalidateWindowTargetKeys(op.node.id, state.guardedTargets, state.freshAliases);
		if (op.node.id?.type === 'Identifier') {
			const v = sourceCode.getDeclaredVariables(op.node).find((item) => item.name === op.node.id.name);
			if (v) {
				if (op.node.init) {
					const targets = getGuardedWindowsFromExpr(op.node.init, true, tsIR, state.freshAliases);
					if (targets.size > 0) state.freshAliases.set(v, targets);
					else state.freshAliases.delete(v);
				} else {
					state.freshAliases.delete(v);
				}
			}
		} else {
			for (const v of sourceCode.getDeclaredVariables(op.node)) {
				state.freshAliases.delete(v);
			}
		}
	} else if (op.kind === 'assignAlias') {
		invalidateWindowTargetKeys(op.node.left, state.guardedTargets, state.freshAliases);
		if (op.node.left?.type === 'Identifier') {
			const v = resolveScopeVariable(sourceCode, op.node.left);
			if (v) {
				const targets = getGuardedWindowsFromExpr(op.node.right, true, tsIR, state.freshAliases);
				if (targets.size > 0) state.freshAliases.set(v, targets);
				else state.freshAliases.delete(v);
			}
		} else {
			for (const leaf of collectPatternWriteLeaves(op.node.left)) {
				if (leaf?.type !== 'Identifier') continue;
				const v = resolveScopeVariable(sourceCode, leaf);
				if (v) state.freshAliases.delete(v);
			}
		}
	}
	return state;
}

function solveWindowSafetyCodePath(frame, tsIR, emitProblem) {
	const {fnNode, segOrder, segInfoMap, calls} = frame;
	if (calls.length === 0) return;

	const {parentMap} = tsIR;
	const edgeGrantsGuard = buildEdgeGuardChecker(tsIR);
	const tryAwaitCache = new WeakMap();
	const tryBlockHasAwait = (tryNode) => {
		if (!tryAwaitCache.has(tryNode)) {
			tryAwaitCache.set(tryNode, blockContainsDirectAwait(tryNode.block));
		}
		return tryAwaitCache.get(tryNode);
	};

	const findEnclosingTryOfHead = (headNode) => {
		if (!headNode) return null;
		const p = parentMap.get(headNode) ?? headNode.parent;
		if (headNode.type === 'CatchClause' && p?.type === 'TryStatement' && p.handler === headNode) {
			return {kind: 'catch', tryStmt: p};
		}
		if (p?.type === 'TryStatement' && p.finalizer === headNode) {
			return {kind: 'finally', tryStmt: p};
		}
		return null;
	};

	const segIn = new Map();
	const segOut = new Map();
	const stateEquals = (a, b) =>
		Boolean(
			a &&
				b &&
				a.mayAwaited === b.mayAwaited &&
				setEquals(a.guardedTargets, b.guardedTargets) &&
				aliasMapEquals(a.freshAliases, b.freshAliases),
		);

	const applySegmentOps = (entryState, seg) => {
		const info = segInfoMap.get(seg);
		let state = {
			mayAwaited: entryState.mayAwaited,
			guardedTargets: new Set(entryState.guardedTargets),
			freshAliases: cloneAliasMap(entryState.freshAliases),
		};
		for (const op of info.ops) {
			state = stepWindowSafetyOp(state, op, tsIR);
		}
		return state;
	};

	const initial = frame.codePath.initialSegment;
	for (const seg of segOrder) {
		segIn.set(seg, null);
		segOut.set(seg, null);
	}
	const initEntry = {mayAwaited: false, guardedTargets: new Set(), freshAliases: new Map()};
	segIn.set(initial, initEntry);
	segOut.set(initial, applySegmentOps(initEntry, initial));

	// Worklist / iterative fixed-point computation over ESLint CodePath segments.
	let changed = true;
	let iterations = 0;
	const maxIterations = Math.max(16, segOrder.length * 6);
	while (changed && iterations < maxIterations) {
		changed = false;
		iterations++;
		for (const seg of segOrder) {
			if (seg === initial) continue;
			const info = segInfoMap.get(seg);
			const tryEntry = findEnclosingTryOfHead(info.headNode);

			let joinedMayAwaited = false;
			const edgeTargetSets = [];
			const edgeAliasMaps = [];

			for (const prev of seg.prevSegments) {
				const prevOut = segOut.get(prev);
				if (!prevOut) continue;
				const prevInfo = segInfoMap.get(prev);

				let edgeMayAwaited = prevOut.mayAwaited;
				let edgeGuardedTargets = new Set(prevOut.guardedTargets);
				let edgeFreshAliases = cloneAliasMap(prevOut.freshAliases);

				// Throwing from a try block (even one whose happy path ends in `return` / `throw`) jumps to
				// `catch`, bypassing in-try guards and carrying post-await uncertainty from any `await` in `try`.
				if (tryEntry?.kind === 'catch') {
					if (tryBlockHasAwait(tryEntry.tryStmt)) {
						edgeMayAwaited = true;
						edgeGuardedTargets = new Set();
						edgeFreshAliases = new Map();
					} else if (nodeContains(tryEntry.tryStmt.block, prevInfo?.headNode ?? tryEntry.tryStmt.block)) {
						edgeGuardedTargets = new Set();
					}
				}

				if (tryEntry?.kind === 'finally' && seg.prevSegments.length > 1) {
					if (tryBlockHasAwait(tryEntry.tryStmt) || blockContainsDirectAwait(tryEntry.tryStmt.handler)) {
						edgeMayAwaited = true;
					}
					edgeGuardedTargets = new Set();
					edgeFreshAliases = new Map();
				}

				for (const g of edgeGrantsGuard(
					prevInfo?.headNode,
					info.headNode,
					prevInfo?.endNode,
					parentMap,
					edgeFreshAliases,
				)) {
					edgeGuardedTargets.add(g);
				}

				joinedMayAwaited = joinedMayAwaited || edgeMayAwaited;
				edgeTargetSets.push(edgeGuardedTargets);
				edgeAliasMaps.push(edgeFreshAliases);
			}

			if (edgeTargetSets.length === 0) continue;
			const nextIn = {
				mayAwaited: joinedMayAwaited,
				guardedTargets: intersectSets(edgeTargetSets),
				freshAliases: intersectAliasMaps(edgeAliasMaps),
			};
			const nextOut = applySegmentOps(nextIn, seg);
			if (!stateEquals(segIn.get(seg), nextIn) || !stateEquals(segOut.get(seg), nextOut)) {
				segIn.set(seg, nextIn);
				segOut.set(seg, nextOut);
				changed = true;
			}
		}
	}

	const fnEnclosing = tsIR.enclosingSymbol(fnNode, true);
	for (const call of calls) {
		let unsafe = false;
		for (const seg of call.activeSegments) {
			const entryState = segIn.get(seg);
			if (!entryState) continue;
			const info = segInfoMap.get(seg);
			let state = {
				mayAwaited: entryState.mayAwaited,
				guardedTargets: new Set(entryState.guardedTargets),
				freshAliases: cloneAliasMap(entryState.freshAliases),
			};
			for (let i = 0; i < call.opIndexInSeg.get(seg); i++) {
				state = stepWindowSafetyOp(state, info.ops[i], tsIR);
			}
			const isTargetGuarded = state.guardedTargets.has(call.targetKey);
			if (state.mayAwaited && !isTargetGuarded && !isPostAwaitWindowCallSwallowedByTry(call.node, tsIR)) {
				unsafe = true;
				break;
			}
		}
		if (unsafe) {
			emitProblem(
				'desktop-window-safety',
				call.line,
				call.col,
				`post-await \`${call.calleeText}()\` without \`isDestroyed()\` / \`isAliveWindow()\` guard`,
				{enclosing: fnEnclosing, target: call.calleeText},
			);
		}
	}
}

/**
 * Checks Rust files (`rust-async-blocking-fs`, `rust-eager-guard`) via shared `MaskedBracedIR`.
 * @param {{
 *   sourceUnit: import('../source-unit.mjs').SourceUnit;
 *   rules?: Set<string>;
 *   getBaselineSource?: (() => string | null) | null;
 *   emit: (diag: any) => boolean;
 * }} ctx
 */
export function runBackendRustPass({sourceUnit, rules = ALL_BACKEND_DESKTOP_RULES, getBaselineSource = null, emit}) {
	runBackendRustRoadmapPass({sourceUnit, rules, getBaselineSource, emit});
	const file = sourceUnit.repoFile;
	if (rules.has('rust-eager-guard')) {
		for (const {index, type} of eagerGuards(sourceUnit.getMaskedIR('rust').masked)) {
			const {line, col} = sourceUnit.lineColOf(index);
			const message = eagerGuardMessage(type);
			emit({
				linter: 'backend-desktop',
				rule: 'rust-eager-guard',
				line,
				col,
				enclosing: type,
				symbol: type,
				message,
				formatted: `${file}:${line}:${col}: [rust-eager-guard] ${message}`,
				ignoreKinds: ['safety-lint-ignore'],
			});
		}
	}
	if (rules.has('native-work-outside-job') && isAroundNativeWork(file)) {
		for (const work of nativeWorkOutsideJobs(sourceUnit.getMaskedIR('rust').masked)) {
			emitNativeJobProblem(sourceUnit, emit, 'native-work-outside-job', work, nativeWorkOutsideJobMessage(work));
		}
	}
	if (!rules.has('rust-async-blocking-fs')) return;
	if (/(\/tests\/|\/benches\/|tests\.rs$|_test\.rs$|_tests\.rs$|\/examples\/|\/build\.rs$|^tools\/)/.test(file)) {
		return;
	}
	const {masked, callables} = sourceUnit.getMaskedIR('rust');
	for (const {name, bodyStart, bodyMasked} of callables) {
		const blockingClosureRanges = [];
		for (const bm of bodyMasked.matchAll(/\b(?:spawn_blocking|blocking)\s*\(\s*(?:move\s*)?\|/g)) {
			const openParen = bodyMasked.indexOf('(', bm.index);
			let parenDepth = 1;
			let q = openParen + 1;
			while (q < bodyMasked.length && parenDepth > 0) {
				if (bodyMasked[q] === '(') parenDepth++;
				else if (bodyMasked[q] === ')') parenDepth--;
				q++;
			}
			blockingClosureRanges.push([openParen, q]);
		}
		for (const fsMatch of bodyMasked.matchAll(/\bstd::fs::([A-Za-z_][A-Za-z0-9_]*)/g)) {
			if (blockingClosureRanges.some(([start, end]) => fsMatch.index >= start && fsMatch.index < end)) {
				continue;
			}
			const absOffset = bodyStart + fsMatch.index;
			const line = masked.slice(0, absOffset).split('\n').length;
			const lastNl = masked.lastIndexOf('\n', absOffset);
			const col = absOffset - lastNl;
			const message = `blocking \`std::fs::${fsMatch[1]}\` inside \`async fn ${name}\` (use \`tokio::fs\` or \`spawn_blocking\`)`;
			emit({
				linter: 'backend-desktop',
				rule: 'rust-async-blocking-fs',
				line,
				col,
				enclosing: name,
				symbol: `std::fs::${fsMatch[1]}`,
				message,
				formatted: `${file}:${line}:${col}: [rust-async-blocking-fs] ${message}`,
				ignoreKinds: ['safety-lint-ignore'],
			});
		}
	}
}

function emitNativeJobProblem(sourceUnit, emit, rule, {index, callee, enclosing, reviewedText}, message) {
	const {line, col} = sourceUnit.lineColOf(index);
	emit({
		linter: 'backend-desktop',
		rule,
		line,
		col,
		enclosing,
		symbol: callee,
		target: callee,
		message,
		formatted: `${sourceUnit.repoFile}:${line}:${col}: [${rule}] ${message}`,
		ignoreKinds: ['safety-lint-ignore'],
		reviewedText,
	});
}

/** Checks the media proxy's C files (`native-decoder-limit`). */
export function runNativeShimPass({sourceUnit, rules = ALL_BACKEND_DESKTOP_RULES, emit}) {
	if (!rules.has('native-decoder-limit')) return;
	for (const decoder of unlimitedDecoders(sourceUnit.source)) {
		emitNativeJobProblem(sourceUnit, emit, 'native-decoder-limit', decoder, unlimitedDecoderMessage(decoder));
	}
}

/**
 * Checks Gleam fork tests (`gleam-fork-test-sleep`) via shared `MaskedBracedIR`.
 * @param {{
 *   sourceUnit: import('../source-unit.mjs').SourceUnit;
 *   rules?: Set<string>;
 *   emit: (diag: any) => boolean;
 * }} ctx
 */
export function runBackendGleamPass({sourceUnit, rules = ALL_BACKEND_DESKTOP_RULES, emit}) {
	if (!rules.has('gleam-fork-test-sleep')) return;
	const file = sourceUnit.repoFile;
	if (!file.startsWith('fluxer_gateway/test/') || !file.includes('fork') || !file.endsWith('.gleam')) {
		return;
	}
	const {masked, callables} = sourceUnit.getMaskedIR('gleam');
	for (const {name, bodyStart, bodyMasked} of callables) {
		for (const sleepMatch of bodyMasked.matchAll(/\bprocess\.sleep\s*\(/g)) {
			const absOffset = bodyStart + sleepMatch.index;
			const line = masked.slice(0, absOffset).split('\n').length;
			const lastNl = masked.lastIndexOf('\n', absOffset);
			const col = absOffset - lastNl;
			const message = `\`process.sleep()\` inside fork test \`${name}\` makes tests slow/flaky (synchronize on actor/monitor state instead)`;
			emit({
				linter: 'backend-desktop',
				rule: 'gleam-fork-test-sleep',
				line,
				col,
				enclosing: name,
				symbol: 'process.sleep',
				message,
				formatted: `${file}:${line}:${col}: [gleam-fork-test-sleep] ${message}`,
				ignoreKinds: ['safety-lint-ignore'],
			});
		}
	}
}

/**
 * Creates Stage 4 AST + ESLint `CodePath` CFG hooks for TypeScript/JS `backend-desktop` rules.
 * @param {{
 *   tsIR: ReturnType<import('../ir-ts.mjs').buildTsModuleIRFromSourceCode>;
 *   rules?: Set<string>;
 *   workspaceFacts?: import('../discovery.mjs').WorkspaceFacts | null;
 *   gitRef?: string | null;
 *   forkGuardedIpcChannels?: Set<string>;
 *   emit: (diag: any) => boolean;
 * }} ctx
 */
export function createBackendDesktopAstPass({
	tsIR,
	rules = ALL_BACKEND_DESKTOP_RULES,
	workspaceFacts = null,
	gitRef = null,
	isBaselinePass = false,
	onUnpinnedBaselineLookup = null,
	forkGuardedIpcChannels,
	emit,
}) {
	const {sourceUnit, ast, directives, parentMap} = tsIR;
	const file = sourceUnit.repoFile;
	const {source} = sourceUnit;
	const isTest = TEST_FILE_RE.test(file);

	const inApi = file.startsWith('fluxer_api/src/');
	const inSchema = file.startsWith('fluxer_common/js/fluxer-schema/src/domains/');
	const inDesktop = file.startsWith('fluxer_desktop/src/');
	const inDesktopMain = file.startsWith('fluxer_desktop/src/main/');

	const checkRace = (inApi || inDesktop) && !isTest && rules.has('promise-race-timeout-leak');
	const checkApiMock = inApi && isTest && !ISOLATED_API_TEST_FILES.has(file) && rules.has('api-controller-hygiene');
	const checkApiCtrl = inApi && !isTest && file.endsWith('Controller.ts') && rules.has('api-controller-hygiene');
	const checkApiViewPerm =
		inApi && !isTest && rules.has('api-controller-hygiene') && source.includes('Permissions.VIEW_CHANNEL');
	// The fakes of the tests are in `src/api/test/`.
	const checkFileStore = inApi && !isTest && !file.includes('/test/') && rules.has('api-file-store');
	const checkZod = inSchema && !isTest && rules.has('zod-schema-trap');
	const checkBranding = !isTest && !file.includes('/test/') && rules.has('upstream-branding');
	const testSleep =
		rules.has('fork-test-sleep') && isForkTestSleepCandidate(file)
			? createForkTestSleepChecker({ast, source, parentOf: (node) => parentMap.get(node) ?? node.parent})
			: null;
	const checkIpc = inDesktopMain && !isTest && rules.has('desktop-ipc-sender');
	const checkWin = inDesktopMain && !isTest && rules.has('desktop-window-safety');
	const isUpdateFile = /(Updater?|ShellSelfUpdate|DesktopUpdateGate)\.ts$/.test(file);

	const emitProblem = (rule, line, col, message, meta = {}) =>
		emit({
			linter: 'backend-desktop',
			rule,
			line,
			col,
			enclosing: meta.enclosing ?? '',
			symbol: meta.symbol,
			target: meta.target,
			message,
			formatted: `${file}:${line}:${col}: [${rule}] ${message}`,
			ignoreKinds: ['safety-lint-ignore'],
			ignoreLines: meta.ignoreLines ?? [line],
		});

	const roadmapPass = createBackendDesktopRoadmapAstPass({
		tsIR,
		rules,
		workspaceFacts,
		gitRef,
		isBaselinePass,
		onUnpinnedBaselineLookup,
		emitProblem,
	});

	const seenRoutes = [];
	const schemaStack = [];
	const ipcRegistrations = [];
	const callNodes = [];
	const codePathByFnNode = new Map();
	const codePathStack = [];

	const enter = (node) => {
		const line = node.loc?.start.line;
		const col = (node.loc?.start.column ?? 0) + 1;

		if (checkFileStore && (node.type === 'CallExpression' || node.type === 'NewExpression')) callNodes.push(node);

		// Rule: upstream-branding (tyne-chat/tyne#1018); tests may name upstream hosts.
		if (checkBranding && line) {
			const text = brandingTextOf(node, parentMap.get(node) ?? node.parent);
			if (text !== null) {
				for (const host of upstreamBrandingMatches(text)) {
					emitProblem('upstream-branding', line, col, upstreamBrandingMessage(host), {
						enclosing: tsIR.enclosingSymbol(node),
						symbol: host,
					});
				}
			}
		}

		// Rule: fork-test-sleep (tyne-chat/tyne#1019); test code only.
		if (testSleep && line) {
			const found = testSleep.check(node);
			if (found) {
				emitProblem('fork-test-sleep', found.line, found.col, found.message, {
					enclosing: tsIR.enclosingSymbol(node),
					symbol: found.symbol,
				});
			}
		}

		// Track top-level schema declarators for zod-schema-trap.
		if (checkZod && node.type === 'VariableDeclarator' && node.id?.type === 'Identifier' && node.init) {
			const varDecl = parentMap.get(node) ?? node.parent;
			const varParent = varDecl ? (parentMap.get(varDecl) ?? varDecl.parent) : undefined;
			const isTopLevel =
				varParent === ast ||
				(varParent?.type === 'ExportNamedDeclaration' && (parentMap.get(varParent) ?? varParent.parent) === ast);
			if (isTopLevel) {
				const schemaName = node.id.name;
				const isQuery = /Query(Schema)?$/i.test(schemaName);
				const isPatch = /(Update|Patch).*RequestSchema$/i.test(schemaName) || /^Patch.*Schema$/i.test(schemaName);
				if (isQuery || isPatch) {
					schemaStack.push({decl: node, schemaName, isQuery, isPatch});
				}
			}
		}

		// Rule: promise-race-timeout-leak (AST + ScopeManager timer variable tracking)
		if (
			checkRace &&
			node.type === 'CallExpression' &&
			node.callee.type === 'MemberExpression' &&
			!node.callee.computed &&
			node.callee.object?.type === 'Identifier' &&
			node.callee.object.name === 'Promise' &&
			node.callee.property?.type === 'Identifier' &&
			node.callee.property.name === 'race' &&
			line
		) {
			let fnAnc = parentMap.get(node) ?? node.parent;
			while (fnAnc && !isFunctionNode(fnAnc)) fnAnc = parentMap.get(fnAnc) ?? fnAnc.parent;
			if (promiseRaceHasLeakedTimeout(node, fnAnc ?? null, tsIR)) {
				emitProblem(
					'promise-race-timeout-leak',
					line,
					col,
					'`Promise.race` with `setTimeout` without `clearTimeout` leaks a refed timer on early completion',
					{enclosing: tsIR.enclosingSymbol(node), target: 'Promise.race'},
				);
			}
		}

		// Rule: api-controller-hygiene (non-isolated test vi.mock)
		if (
			checkApiMock &&
			node.type === 'CallExpression' &&
			node.callee.type === 'MemberExpression' &&
			!node.callee.computed &&
			node.callee.object?.type === 'Identifier' &&
			node.callee.object.name === 'vi' &&
			node.callee.property?.type === 'Identifier' &&
			(node.callee.property.name === 'mock' || node.callee.property.name === 'doMock') &&
			line &&
			!directives.forkCommentPrevLines.has(line)
		) {
			emitProblem(
				'api-controller-hygiene',
				line,
				col,
				`\`vi.${node.callee.property.name}()\` in non-isolated \`fluxer_api\` test leaks across shared module registry (use \`vi.spyOn\`; tyne-chat/tyne#126)`,
				{enclosing: tsIR.enclosingSymbol(node), target: `vi.${node.callee.property.name}()`},
			);
		}

		// Rule: api-controller-hygiene (Controller routes / OpenAPI / scopes)
		if (
			checkApiCtrl &&
			node.type === 'CallExpression' &&
			node.callee.type === 'MemberExpression' &&
			!node.callee.computed &&
			node.callee.property?.type === 'Identifier'
		) {
			const method = node.callee.property.name;
			const arg0 = node.arguments[0];
			if (
				['get', 'post', 'put', 'patch', 'delete'].includes(method) &&
				arg0?.type === 'Literal' &&
				typeof arg0.value === 'string'
			) {
				const routePath = arg0.value;
				const segs = routePath.split('/').filter(Boolean);
				const callSrc = source.slice(spanStart(node), spanEnd(node));
				const routeTarget = `${method.toUpperCase()} "${routePath}"`;
				const enclosing = tsIR.enclosingSymbol(node);

				for (const prev of seenRoutes) {
					if (prev.method !== method || prev.segs.length !== segs.length) continue;
					let shadowed = false;
					let samePrefix = true;
					for (let i = 0; i < segs.length; i++) {
						if (prev.segs[i] === segs[i]) continue;
						if (prev.segs[i].startsWith(':') && !segs[i].startsWith(':')) {
							shadowed = true;
						} else if (!prev.segs[i].startsWith(':') && !segs[i].startsWith(':')) {
							samePrefix = false;
							break;
						}
					}
					if (samePrefix && shadowed) {
						emitProblem(
							'api-controller-hygiene',
							line,
							col,
							`${method.toUpperCase()} "${routePath}" is shadowed by earlier "${prev.raw}" at line ${prev.line}`,
							{enclosing, target: routeTarget},
						);
						break;
					}
				}

				if (callSrc.includes('OpenAPI(') && !callSrc.includes('responseSchema') && !callSrc.includes('rawResponse')) {
					emitProblem(
						'api-controller-hygiene',
						line,
						col,
						`${method.toUpperCase()} "${routePath}" has \`OpenAPI()\` without \`responseSchema\` (dropped from openapi.json)`,
						{enclosing, target: routeTarget},
					);
				}

				if (
					/scopes\s*:\s*\[[^\]]+\]/.test(callSrc) &&
					routePath.includes('@me') &&
					!callSrc.includes('requireOAuth2Scope') &&
					!source.includes('requireOAuth2Scope')
				) {
					emitProblem(
						'api-controller-hygiene',
						line,
						col,
						`${method.toUpperCase()} "${routePath}" declares OpenAPI scopes without \`requireOAuth2ScopeForBearer\``,
						{enclosing, target: routeTarget},
					);
				}

				seenRoutes.push({method, segs, raw: routePath, line});
			}
		}

		// Rule: api-controller-hygiene (VIEW_CHANNEL 403 -> 404)
		if (checkApiViewPerm && node.type === 'IfStatement' && line) {
			const ifSrc = source.slice(spanStart(node), spanEnd(node));
			if (ifSrc.includes('Permissions.VIEW_CHANNEL') && ifSrc.includes('MissingPermissionsError')) {
				emitProblem(
					'api-controller-hygiene',
					line,
					col,
					'`Permissions.VIEW_CHANNEL` failure throws `MissingPermissionsError` (403) instead of `UnknownChannelError` (404)',
					{enclosing: tsIR.enclosingSymbol(node), target: 'Permissions.VIEW_CHANNEL'},
				);
			}
		}

		// Rule: zod-schema-trap
		const activeSchema = schemaStack.at(-1);
		if (activeSchema && line) {
			const {schemaName, isQuery, isPatch} = activeSchema;
			const callee = node.type === 'CallExpression' ? unwrapTsExpr(node.callee) : null;
			if (
				isQuery &&
				callee?.type === 'MemberExpression' &&
				!callee.computed &&
				callee.property?.type === 'Identifier' &&
				callee.object?.type === 'MemberExpression' &&
				!callee.object.computed &&
				callee.object.object?.type === 'Identifier' &&
				callee.object.object.name === 'z' &&
				callee.object.property?.type === 'Identifier' &&
				callee.object.property.name === 'coerce'
			) {
				if (callee.property.name === 'boolean') {
					emitProblem(
						'zod-schema-trap',
						line,
						col,
						`\`z.coerce.boolean()\` in \`${schemaName}\` turns \`"false"\` into \`true\` (use \`QueryBooleanType\`)`,
						{enclosing: schemaName, symbol: schemaName, target: 'z.coerce.boolean()'},
					);
				} else if (callee.property.name === 'number') {
					let propAnc = parentMap.get(node) ?? node.parent;
					while (propAnc && propAnc.type !== 'Property') propAnc = parentMap.get(propAnc) ?? propAnc.parent;
					const propSrc = propAnc ? source.slice(spanStart(propAnc), spanEnd(propAnc)) : '';
					const hasPositiveMin =
						/\.positive\s*\(\s*\)/.test(propSrc) ||
						[...propSrc.matchAll(/\.min\s*\(\s*([+-]?\d+)/g)].some((m) => Number(m[1]) >= 1);
					const hasEmptyGuard = /\bz\.preprocess\s*\(/.test(propSrc);
					if (!hasPositiveMin && !hasEmptyGuard) {
						emitProblem(
							'zod-schema-trap',
							line,
							col,
							`\`z.coerce.number()\` without \`min(>=1)\` in \`${schemaName}\` turns empty \`?k=\` (null) into 0 (use \`createQueryIntegerType\` or positive \`min\`; tyne-chat/tyne#200)`,
							{enclosing: schemaName, symbol: schemaName, target: 'z.coerce.number()'},
						);
					}
				}
			}

			if (
				isQuery &&
				callee?.type === 'MemberExpression' &&
				!callee.computed &&
				callee.property?.type === 'Identifier' &&
				callee.property.name === 'default'
			) {
				const innerSrc = source.slice(spanStart(callee.object), spanEnd(callee.object));
				if (/\.register\(\s*schemaMetadata\s*,\s*\{[^}]*preserveEmptyValues\s*:\s*true/.test(innerSrc)) {
					emitProblem(
						'zod-schema-trap',
						line,
						col,
						`\`preserveEmptyValues: true\` registered before \`.default()\` in \`${schemaName}\` is hidden from Validator.ts (place \`.register()\` after \`.default()\`; tyne-chat/tyne#200)`,
						{enclosing: schemaName, symbol: schemaName, target: 'preserveEmptyValues'},
					);
				}
			}

			if (
				isPatch &&
				callee?.type === 'MemberExpression' &&
				!callee.computed &&
				callee.property?.type === 'Identifier' &&
				callee.property.name === 'default'
			) {
				emitProblem(
					'zod-schema-trap',
					line,
					col,
					`\`.default()\` in Update/Patch schema \`${schemaName}\` overwrites stored values when fields are omitted`,
					{enclosing: schemaName, symbol: schemaName, target: '.default()'},
				);
			}
		}

		// Rule: desktop-ipc-sender (collect registrations for AST + CodePath CFG guard dominance in afterAst)
		if (
			checkIpc &&
			node.type === 'CallExpression' &&
			node.callee.type === 'MemberExpression' &&
			!node.callee.computed &&
			node.callee.object?.type === 'Identifier' &&
			node.callee.object.name === 'ipcMain' &&
			node.callee.property?.type === 'Identifier' &&
			(node.callee.property.name === 'handle' || node.callee.property.name === 'on') &&
			line
		) {
			const channelNode = node.arguments[0];
			const handlerNode = unwrapTsExpr(node.arguments[1]);
			if (handlerNode) {
				const isReadonlyStr =
					channelNode?.type === 'Literal' &&
					typeof channelNode.value === 'string' &&
					READONLY_SAFE_IPC_CHANNELS.has(channelNode.value);
				const chLabel = channelNode ? source.slice(spanStart(channelNode), spanEnd(channelNode)) : '<unknown>';
				const isReadonlyIdent = READONLY_SAFE_IPC_IDENTIFIERS.has(chLabel);
				const isForkGuarded =
					forkGuardedIpcChannels &&
					((channelNode?.type === 'Literal' &&
						typeof channelNode.value === 'string' &&
						forkGuardedIpcChannels.has(channelNode.value)) ||
						forkGuardedIpcChannels.has(chLabel));
				if (!isReadonlyStr && !isReadonlyIdent && !isForkGuarded) {
					ipcRegistrations.push({
						method: node.callee.property.name,
						chLabel,
						handlerNode,
						line,
						col,
						enclosing: tsIR.enclosingSymbol(node),
					});
				}
			}
		}

		// Rule: desktop-window-safety (dialog + broadcasts)
		if (checkWin && line) {
			if (
				isUpdateFile &&
				node.type === 'CallExpression' &&
				node.callee.type === 'MemberExpression' &&
				!node.callee.computed &&
				node.callee.object?.type === 'Identifier' &&
				node.callee.object.name === 'dialog' &&
				node.callee.property?.type === 'Identifier' &&
				(node.callee.property.name === 'showMessageBox' || node.callee.property.name === 'showMessageBoxSync')
			) {
				emitProblem(
					'desktop-window-safety',
					line,
					col,
					`\`dialog.${node.callee.property.name}\` in update path steals focus (use \`askQuietly\`; tyne-chat/tyne#299)`,
					{enclosing: tsIR.enclosingSymbol(node), target: `dialog.${node.callee.property.name}`},
				);
			}

			if (
				node.type === 'CallExpression' &&
				node.callee.type === 'MemberExpression' &&
				!node.callee.computed &&
				node.callee.object?.type === 'Identifier' &&
				node.callee.object.name === 'app' &&
				node.callee.property?.type === 'Identifier' &&
				node.callee.property.name === 'on'
			) {
				const cb = node.arguments[1];
				if (cb) {
					const cbSrc = source.slice(spanStart(cb), spanEnd(cb));
					if (
						cbSrc.includes('getMainWindow()') &&
						/\.webContents\.send\(/.test(cbSrc) &&
						!cbSrc.includes('getAppWindows')
					) {
						emitProblem(
							'desktop-window-safety',
							line,
							col,
							'`app.on` broadcast targets only `getMainWindow()` and skips extra windows (tyne-chat/tyne#331)',
							{enclosing: tsIR.enclosingSymbol(node), target: 'app.on'},
						);
					}
				}
			}

			if (
				node.type === 'CallExpression' &&
				node.callee.type === 'Identifier' &&
				/^observe[A-Z]/.test(node.callee.name)
			) {
				const cb = node.arguments[0];
				if (cb) {
					const cbSrc = source.slice(spanStart(cb), spanEnd(cb));
					if (
						cbSrc.includes('getMainWindow()') &&
						/\.webContents\.send\(/.test(cbSrc) &&
						!cbSrc.includes('getAppWindows')
					) {
						emitProblem(
							'desktop-window-safety',
							line,
							col,
							`\`${node.callee.name}\` broadcast targets only \`getMainWindow()\` and skips extra windows (tyne-chat/tyne#331)`,
							{enclosing: tsIR.enclosingSymbol(node), target: node.callee.name},
						);
					}
				}
			}
		}
		roadmapPass.enter(node);
	};

	const leave = (node) => {
		if (schemaStack.length > 0 && schemaStack.at(-1).decl === node) {
			schemaStack.pop();
		}
	};

	const afterAst = () => {
		roadmapPass.afterAst();
		// Rule: api-file-store (tyne-chat/tyne#322)
		if (checkFileStore) {
			const parentOf = (node) => parentMap.get(node) ?? node.parent;
			for (const store of fileStores({nodes: callNodes, sourceCode: tsIR.sourceCode, parentOf})) {
				const {line, column} = store.node.loc.start;
				emitProblem('api-file-store', line, column + 1, fileStoreMessage(store), {
					enclosing: tsIR.enclosingSymbol(store.node),
					target: store.name,
				});
			}
		}
		// Rule: desktop-ipc-sender (CodePath CFG dominance + non-local handler check)
		if (checkIpc && ipcRegistrations.length > 0) {
			const ipcHandlerFns = new Set();
			for (const reg of ipcRegistrations) {
				const fn = resolveIpcHandlerFunction(reg.handlerNode, tsIR);
				if (fn) ipcHandlerFns.add(fn);
			}
			const helperCache = new Map();
			ipcEnvByCache.set(helperCache, {
				workspaceFacts,
				gitRef,
				isBaselinePass,
				onUnpinnedBaselineLookup,
				ipcHandlerFns,
			});
			for (const reg of ipcRegistrations) {
				const targetFnNode = resolveIpcHandlerFunction(reg.handlerNode, tsIR);
				if (!targetFnNode) {
					emitProblem(
						'desktop-ipc-sender',
						reg.line,
						reg.col,
						`\`ipcMain.${reg.method}(${reg.chLabel})\` uses a non-local handler whose sender validation cannot be verified in this file`,
						{enclosing: reg.enclosing, target: reg.chLabel},
					);
					continue;
				}
				const res = solveIpcFunctionCodePath(targetFnNode, tsIR, codePathByFnNode, 0, helperCache);
				if (res.hasViolation) {
					emitProblem(
						'desktop-ipc-sender',
						reg.line,
						reg.col,
						`\`ipcMain.${reg.method}(${reg.chLabel})\` lacks renderer sender validation`,
						{enclosing: reg.enclosing, target: reg.chLabel},
					);
				}
			}
		}

		// Rule: non-atomic-index-write via shared FunctionIR.
		if (inApi && !isTest && rules.has('non-atomic-index-write')) {
			for (const fnIR of tsIR.functionList) {
				if (!fnIR.isAsync || !fnIR.node.body || fnIR.directDbWrites.length < 2) continue;
				const bodySrc = source.slice(spanStart(fnIR.node.body), spanEnd(fnIR.node.body));
				if (bodySrc.includes('BatchBuilder') || bodySrc.includes('executeGroupedBatches')) continue;
				const uniqueTables = [...new Set(fnIR.directDbWrites.map((w) => w.table))];
				if (areSiblingIndexTables(uniqueTables)) {
					const target =
						fnIR.directDbWrites.find((w) => w.table !== fnIR.directDbWrites[0].table) ?? fnIR.directDbWrites[1];
					emitProblem(
						'non-atomic-index-write',
						target.line,
						target.col,
						`separate awaited writes to [${uniqueTables.join(', ')}] without BatchBuilder risk index desync`,
						{enclosing: tsIR.enclosingSymbol(fnIR.node, true), symbol: uniqueTables.join(',')},
					);
				}
			}
		}
	};

	const codePath =
		checkWin || checkIpc
			? {
					onCodePathStart(cp, fnNode) {
						codePathStack.push({
							codePath: cp,
							fnNode,
							active: Boolean(
								(checkWin && isCoreFunctionNode(fnNode) && fnNode.async) || (checkIpc && isFunctionNode(fnNode)),
							),
							windowSafetyActive: Boolean(checkWin && isCoreFunctionNode(fnNode) && fnNode.async),
							ipcActive: Boolean(checkIpc && isFunctionNode(fnNode)),
							activeSegments: new Set(),
							segOrder: [],
							segInfoMap: new Map(),
							calls: [],
						});
					},
					onCodePathSegmentStart(seg, headNode) {
						const frame = codePathStack.at(-1);
						if (!frame?.active) return;
						frame.activeSegments.add(seg);
						if (!frame.segInfoMap.has(seg)) {
							frame.segOrder.push(seg);
							frame.segInfoMap.set(seg, {headNode, endNode: null, ops: [], ipcOps: []});
						}
					},
					onCodePathSegmentEnd(seg, endNode) {
						const frame = codePathStack.at(-1);
						if (!frame?.active) return;
						frame.activeSegments.delete(seg);
						const info = frame.segInfoMap.get(seg);
						if (info) info.endNode = endNode;
					},
					onAwaitExit(awaitNode) {
						const frame = codePathStack.at(-1);
						if (!frame?.active || frame.activeSegments.size === 0) return;
						if (frame.windowSafetyActive) {
							for (const seg of frame.activeSegments) {
								frame.segInfoMap.get(seg)?.ops.push({kind: 'await'});
							}
						}
						if (frame.ipcActive) {
							for (const seg of frame.activeSegments) {
								frame.segInfoMap.get(seg)?.ipcOps.push({kind: 'await', node: awaitNode});
							}
						}
					},
					onNewExit(newNode) {
						const frame = codePathStack.at(-1);
						if (!frame?.ipcActive || frame.activeSegments.size === 0) return;
						for (const seg of frame.activeSegments) {
							frame.segInfoMap.get(seg)?.ipcOps.push({kind: 'new', node: newNode});
						}
					},
					onImportExit(importNode) {
						const frame = codePathStack.at(-1);
						if (!frame?.ipcActive || frame.activeSegments.size === 0) return;
						for (const seg of frame.activeSegments) {
							frame.segInfoMap.get(seg)?.ipcOps.push({kind: 'import', node: importNode});
						}
					},
					onDeleteExit(deleteNode) {
						const frame = codePathStack.at(-1);
						if (!frame?.ipcActive || frame.activeSegments.size === 0) return;
						for (const seg of frame.activeSegments) {
							frame.segInfoMap.get(seg)?.ipcOps.push({kind: 'delete', node: deleteNode});
						}
					},
					onCallExit(callNode) {
						const frame = codePathStack.at(-1);
						if (!frame?.active || frame.activeSegments.size === 0) return;
						if (frame.ipcActive) {
							for (const seg of frame.activeSegments) {
								frame.segInfoMap.get(seg)?.ipcOps.push({kind: 'call', node: callNode});
							}
						}
						if (!frame.windowSafetyActive) return;
						const callee = unwrapTsExpr(callNode.callee);
						if (callee?.type !== 'MemberExpression' || callee.computed) return;
						const callText = getDottedMemberChain(callee);
						if (!callText || !WINDOW_METHOD_CALL_RE.test(callText)) return;
						const line = callNode.loc?.start.line;
						const col = (callNode.loc?.start.column ?? 0) + 1;
						if (!line) return;

						const activeList = [...frame.activeSegments];
						const opIndexInSeg = new Map();
						for (const seg of activeList) {
							const info = frame.segInfoMap.get(seg);
							opIndexInSeg.set(seg, info ? info.ops.length : 0);
						}
						const targetKey = normalizeWindowReceiverKey(callee.object);
						if (!targetKey) return;
						frame.calls.push({
							node: callNode,
							calleeText: callText,
							targetKey,
							line,
							col,
							activeSegments: activeList,
							opIndexInSeg,
						});
					},
					onReturnExit(returnNode) {
						const frame = codePathStack.at(-1);
						if (!frame?.ipcActive || frame.activeSegments.size === 0) return;
						for (const seg of frame.activeSegments) {
							frame.segInfoMap.get(seg)?.ipcOps.push({kind: 'return', node: returnNode});
						}
					},
					onAssignmentExit(assignNode) {
						const frame = codePathStack.at(-1);
						if (!frame?.active || frame.activeSegments.size === 0) return;
						if (frame.ipcActive) {
							for (const seg of frame.activeSegments) {
								frame.segInfoMap.get(seg)?.ipcOps.push({kind: 'assign', node: assignNode});
							}
						}
						if (frame.windowSafetyActive) {
							for (const seg of frame.activeSegments) {
								frame.segInfoMap.get(seg)?.ops.push({kind: 'assignAlias', node: assignNode});
							}
						}
					},
					onVariableDeclaratorExit(declNode) {
						const frame = codePathStack.at(-1);
						if (!frame?.windowSafetyActive || frame.activeSegments.size === 0) return;
						for (const seg of frame.activeSegments) {
							frame.segInfoMap.get(seg)?.ops.push({kind: 'initAlias', node: declNode});
						}
					},
					onUpdateExit(updateNode) {
						const frame = codePathStack.at(-1);
						if (!frame?.ipcActive || frame.activeSegments.size === 0) return;
						for (const seg of frame.activeSegments) {
							frame.segInfoMap.get(seg)?.ipcOps.push({kind: 'update', node: updateNode});
						}
					},
					onCodePathEnd() {
						const frame = codePathStack.pop();
						if (!frame?.active) return;
						if (frame.ipcActive) {
							codePathByFnNode.set(frame.fnNode, frame);
						}
						if (frame.windowSafetyActive) {
							solveWindowSafetyCodePath(frame, tsIR, emitProblem);
						}
					},
				}
			: undefined;

	return {enter, leave, afterAst, codePath};
}
