// SPDX-License-Identifier: AGPL-3.0-or-later

// Fork: Stage 4 pass `device-media` (tyne-chat/tyne#1143). Phone or desktop design follows the
// device, never the window width, so every place that reads the window's size is classified:
//
// - `device-media-css`: every rule inside a size media query (`width`, `height`, `aspect-ratio`,
//   `orientation`), or a size query on upstream's `app-viewport` container (the root element), in a
//   stylesheet under `src/` is listed in
//   `scripts/build/postcss/fork-device-media.json` with the hash of the rule it was classified
//   against. `device` rules are moved under the device class by the PostCSS plugin next to it;
//   `window` rules keep a narrow window usable and stay. A rule the catalogue does not list, or one
//   that changed since, is reported until someone classifies it again; so is an entry that no
//   longer matches a rule. The catalogue is the review record for these, not
//   `fork-lint-reviewed.json`.
// - `device-media-code`: code that decides by a breakpoint: `matchMedia` with a size query, or the
//   window's size (`innerWidth`, `screen.width`, `visualViewport.width`, the root's `clientWidth`,
//   the `Window.windowSize` and `Window.designSize` stores, `getAppZoomViewportSize()` and
//   `getAppZoomDesignViewportSize()`, or a local `const` holding one of them) compared with a number.
//   Positioning and fitting arithmetic (`innerWidth - menuWidth`) is not a comparison with a
//   constant and is not reported. Findings in upstream code that fit a window are recorded in
//   `fork-lint-reviewed.json` as usual.
//
// Known gaps (static): a window size passed to a function and compared there; a breakpoint
// compared with a value computed at run time; a size taken apart (`const {width} = …`); inline scripts outside `src/`
// (`inline_scripts/boot-shell.js` decides by device since tyne-chat/tyne#1143).

import postcss from 'postcss';
import {
	collectSizeMediaRules,
	deviceMediaKey,
	FORK_DEVICE_MEDIA_CATALOGUE,
	loadDeviceMediaCatalogue,
	windowQueryText,
} from '../../build/postcss/fork-device-media.mjs';
import {contextHash} from '../context-hash.mjs';
import {resolveScopeVariable, unwrapTsExpr} from '../ir-ts.mjs';
import {ALL_DEVICE_MEDIA_RULES} from '../rules.mjs';

export {ALL_DEVICE_MEDIA_RULES};

const CATALOGUE_NAME = 'scripts/build/postcss/fork-device-media.json';

let cachedCatalogue = null;
function defaultCatalogue() {
	cachedCatalogue ??= loadDeviceMediaCatalogue(FORK_DEVICE_MEDIA_CATALOGUE);
	return cachedCatalogue;
}

/** Hash of a rule's source as the catalogue records it. */
export function deviceMediaRuleHash(text) {
	return contextHash(text);
}

/**
 * @param {{
 *   sourceUnit: any;
 *   rules?: Set<string>;
 *   emit: (diag: any) => void;
 *   catalogue?: Map<string, Map<string, any>>;
 * }} ctx
 */
export function runDeviceMediaCssPass({sourceUnit, rules = ALL_DEVICE_MEDIA_RULES, emit, catalogue}) {
	if (!rules.has('device-media-css')) return;
	const file = sourceUnit.displayFile;
	let root;
	try {
		root = postcss.parse(sourceUnit.source, {from: file});
	} catch (error) {
		report(1, file, `could not parse for size media queries: ${error.message}`);
		return;
	}
	const byKey = (catalogue ?? defaultCatalogue()).get(file) ?? new Map();
	const seen = new Set();
	for (const found of collectSizeMediaRules(root)) {
		const key = deviceMediaKey(found.media, found.selector);
		const entry = byKey.get(key);
		const where = `${windowQueryText(found.media)} { ${found.selector} }`;
		if (!entry) {
			report(
				found.line,
				where,
				`${where}: a window size query rule ${CATALOGUE_NAME} does not classify; mark it "device" (phone or desktop design: follows the device) or "window" (keeps a narrow window usable), with its hash`,
			);
			continue;
		}
		seen.add(key);
		const hash = deviceMediaRuleHash(found.text);
		if (entry.hash !== hash) {
			report(
				found.line,
				where,
				`${where}: changed since ${CATALOGUE_NAME} classified it as "${entry.kind}"; check the classification, then set its hash to ${hash}`,
			);
		}
	}
	for (const [key, entry] of byKey) {
		if (seen.has(key)) continue;
		report(
			1,
			`stale ${key}`,
			`${CATALOGUE_NAME} lists ${windowQueryText(entry.media)} { ${entry.selector} }, which this file no longer has; remove or update the entry`,
		);
	}

	function report(line, target, message) {
		emit({
			linter: 'device-media',
			rule: 'device-media-css',
			line,
			col: 1,
			target,
			message,
			formatted: `${file}:${line}: [device-media-css] ${message}`,
			ignoreKinds: ['device-media-ignore'],
		});
	}
}

const WINDOW_SIZE_PROPS = new Set(['innerWidth', 'innerHeight', 'outerWidth', 'outerHeight']);
const SCREEN_SIZE_PROPS = new Set(['width', 'height', 'availWidth', 'availHeight']);
const ROOT_SIZE_PROPS = new Set(['clientWidth', 'clientHeight']);
// The app's window-size store: `Window.windowSize`, and since fluxerapp/fluxer#4835 `Window.designSize`
// and the zoom helpers, which give the same size in rem at the app zoom.
const WINDOW_STORE_SIZE_PROPS = new Set(['windowSize', 'designSize']);
const ZOOM_VIEWPORT_SIZE_FUNCTIONS = new Set(['getAppZoomViewportSize', 'getAppZoomDesignViewportSize']);
const COMPARISONS = new Set(['<', '<=', '>', '>=']);

function memberName(node) {
	const cur = unwrapTsExpr(node);
	if (cur?.type !== 'MemberExpression') return null;
	if (!cur.computed && cur.property.type === 'Identifier') return cur.property.name;
	if (cur.computed && cur.property.type === 'Literal' && typeof cur.property.value === 'string')
		return cur.property.value;
	return null;
}

function isGlobalIdent(node, name, sourceCode) {
	const cur = unwrapTsExpr(node);
	if (cur?.type !== 'Identifier' || cur.name !== name) return false;
	const variable = resolveScopeVariable(sourceCode, cur);
	return !variable || variable.defs.length === 0;
}

function isWindowObject(node, sourceCode) {
	const cur = unwrapTsExpr(node);
	return (
		isGlobalIdent(cur, 'window', sourceCode) ||
		isGlobalIdent(cur, 'globalThis', sourceCode) ||
		isGlobalIdent(cur, 'self', sourceCode)
	);
}

/** `screen`, `window.screen`, `visualViewport`, `window.visualViewport`. */
function isGlobalObjectNamed(node, name, sourceCode) {
	const cur = unwrapTsExpr(node);
	if (isGlobalIdent(cur, name, sourceCode)) return true;
	return memberName(cur) === name && isWindowObject(cur.object, sourceCode);
}

/** `getAppZoomViewportSize()`, `getAppZoomDesignViewportSize(document)`, also through a namespace import. */
function isZoomViewportSizeCall(node) {
	const cur = unwrapTsExpr(node);
	if (cur?.type !== 'CallExpression') return false;
	const callee = unwrapTsExpr(cur.callee);
	const name = callee?.type === 'Identifier' ? callee.name : memberName(callee);
	return ZOOM_VIEWPORT_SIZE_FUNCTIONS.has(name);
}

/** `document.documentElement`, `document.body`. */
function isDocumentRoot(node, sourceCode) {
	const cur = unwrapTsExpr(node);
	const name = memberName(cur);
	if (name !== 'documentElement' && name !== 'body') return false;
	const doc = unwrapTsExpr(cur.object);
	return (
		isGlobalIdent(doc, 'document', sourceCode) ||
		(memberName(doc) === 'document' && isWindowObject(doc.object, sourceCode))
	);
}

function constInit(identifier, sourceCode) {
	const variable = resolveScopeVariable(sourceCode, identifier);
	const def = variable?.defs?.[0];
	if (variable?.defs?.length !== 1 || !def) return null;
	if (def.type === 'Variable' && def.parent?.kind === 'const') return def.node.init ?? null;
	if (def.type === 'FunctionName') return def.node;
	return null;
}

/** What a function given as a `const` arrow or a declaration returns, when it is one expression. */
function soleReturnedExpression(fn) {
	const cur = unwrapTsExpr(fn);
	if (
		cur?.type !== 'ArrowFunctionExpression' &&
		cur?.type !== 'FunctionExpression' &&
		cur?.type !== 'FunctionDeclaration'
	) {
		return null;
	}
	if (cur.params.length > 0) return null;
	if (cur.body.type !== 'BlockStatement') return cur.body;
	const statements = cur.body.body;
	return statements.length === 1 && statements[0].type === 'ReturnStatement' ? statements[0].argument : null;
}

/**
 * A read of the window's size: directly, through a local `const` that holds one, or through a
 * same-file function without parameters that returns one (`const getWidth = () => window.innerWidth`).
 */
export function isWindowSizeRead(node, sourceCode, depth = 0) {
	const cur = unwrapTsExpr(node);
	if (!cur) return false;
	if (cur.type === 'CallExpression' && cur.arguments.length === 0 && depth <= 2) {
		const callee = unwrapTsExpr(cur.callee);
		if (callee?.type !== 'Identifier') return false;
		const returned = soleReturnedExpression(constInit(callee, sourceCode));
		return returned ? isWindowSizeRead(returned, sourceCode, depth + 1) : false;
	}
	if (cur.type === 'Identifier') {
		if (WINDOW_SIZE_PROPS.has(cur.name) && isGlobalIdent(cur, cur.name, sourceCode)) return true;
		if (depth > 2) return false;
		const variable = resolveScopeVariable(sourceCode, cur);
		const def = variable?.defs?.[0];
		if (variable?.defs?.length === 1 && def.type === 'Variable' && def.parent?.kind === 'const' && def.node.init) {
			return isWindowSizeRead(def.node.init, sourceCode, depth + 1);
		}
		return false;
	}
	const name = memberName(cur);
	if (!name) return false;
	if (WINDOW_SIZE_PROPS.has(name)) return isWindowObject(cur.object, sourceCode);
	if (SCREEN_SIZE_PROPS.has(name)) {
		// Through a local alias too: `const size = Window.windowSize; size.width`.
		let object = unwrapTsExpr(cur.object);
		if (object?.type === 'Identifier' && depth <= 2) object = unwrapTsExpr(constInit(object, sourceCode)) ?? object;
		if (isGlobalObjectNamed(object, 'screen', sourceCode)) return true;
		if ((name === 'width' || name === 'height') && isGlobalObjectNamed(object, 'visualViewport', sourceCode))
			return true;
		// The app's window-size store: `Window.windowSize.width`, `Window.designSize.width`,
		// `getAppZoomDesignViewportSize().width`.
		if ((name === 'width' || name === 'height') && WINDOW_STORE_SIZE_PROPS.has(memberName(object))) return true;
		if ((name === 'width' || name === 'height') && isZoomViewportSizeCall(object)) return true;
	}
	if (ROOT_SIZE_PROPS.has(name)) return isDocumentRoot(cur.object, sourceCode);
	return false;
}

/** A number known when the code is written: a literal, or a `const` holding one. */
export function isConstantNumber(node, sourceCode, depth = 0) {
	const cur = unwrapTsExpr(node);
	if (!cur) return false;
	if (cur.type === 'Literal' && typeof cur.value === 'number') return true;
	if (cur.type === 'UnaryExpression' && (cur.operator === '-' || cur.operator === '+')) {
		return isConstantNumber(cur.argument, sourceCode, depth);
	}
	if (cur.type === 'BinaryExpression' && ['*', '/', '+', '-'].includes(cur.operator)) {
		return isConstantNumber(cur.left, sourceCode, depth) && isConstantNumber(cur.right, sourceCode, depth);
	}
	// `enabled ? DISABLE_AT : ENABLE_AT`: either way a breakpoint.
	if (cur.type === 'ConditionalExpression') {
		return isConstantNumber(cur.consequent, sourceCode, depth) && isConstantNumber(cur.alternate, sourceCode, depth);
	}
	if (cur.type === 'Identifier' && depth <= 2) {
		const variable = resolveScopeVariable(sourceCode, cur);
		const def = variable?.defs?.[0];
		if (variable?.defs?.length === 1 && def.type === 'Variable' && def.parent?.kind === 'const' && def.node.init) {
			return isConstantNumber(def.node.init, sourceCode, depth + 1);
		}
	}
	return false;
}

const SIZE_QUERY_RE = /\b(?:width|height|aspect-ratio|orientation)\b/i;

function mediaQueryText(arg, sourceCode, depth = 0) {
	const cur = unwrapTsExpr(arg);
	if (cur?.type === 'Literal' && typeof cur.value === 'string') return cur.value;
	if (cur?.type === 'TemplateLiteral') return cur.quasis.map((q) => q.value.cooked ?? q.value.raw).join('<expr>');
	if (cur?.type === 'Identifier' && depth <= 2) {
		const init = constInit(cur, sourceCode);
		return init ? mediaQueryText(init, sourceCode, depth + 1) : null;
	}
	return null;
}

/**
 * Creates Stage 4 AST hooks for `device-media-code` on JS/TS/JSX/TSX using shared `TsModuleIR`.
 * @param {{tsIR: any; rules?: Set<string>; emit: (diag: any) => void}} ctx
 */
export function createDeviceMediaAstPass({tsIR, rules = ALL_DEVICE_MEDIA_RULES, emit}) {
	if (!rules.has('device-media-code')) return {};
	const {sourceCode, sourceUnit} = tsIR;
	const {displayFile} = sourceUnit;
	const report = (node, target, message) => {
		const line = node.loc?.start?.line ?? sourceUnit.lineColOf(node.range?.[0] ?? 0).line;
		emit({
			linter: 'device-media',
			rule: 'device-media-code',
			line,
			col: (node.loc?.start?.column ?? 0) + 1,
			target,
			message,
			formatted: `${displayFile}:${line}: [device-media-code] ${message}`,
			ignoreKinds: ['device-media-ignore'],
		});
	};
	return {
		enter(node) {
			if (node.type === 'CallExpression') {
				const callee = unwrapTsExpr(node.callee);
				const isMatchMedia =
					isGlobalIdent(callee, 'matchMedia', sourceCode) ||
					(memberName(callee) === 'matchMedia' && isWindowObject(callee.object, sourceCode));
				if (!isMatchMedia || node.arguments.length === 0) return;
				const query = mediaQueryText(node.arguments[0], sourceCode);
				if (query !== null && !SIZE_QUERY_RE.test(query)) return;
				report(
					node,
					`matchMedia ${query ?? '<computed>'}`,
					`matchMedia(${JSON.stringify(query ?? '<computed>')}) decides by the window's size: phone or desktop design follows the device (MobileLayout.enabled); fitting a narrow window may stay (record it in fork-lint-reviewed.json)`,
				);
				return;
			}
			if (node.type === 'BinaryExpression' && COMPARISONS.has(node.operator)) {
				const leftSize = isWindowSizeRead(node.left, sourceCode);
				const rightSize = isWindowSizeRead(node.right, sourceCode);
				if (leftSize === rightSize) return;
				const other = leftSize ? node.right : node.left;
				if (!isConstantNumber(other, sourceCode)) return;
				const text = sourceCode.getText(node);
				report(
					node,
					text,
					`\`${text}\` compares the window's size with a breakpoint: phone or desktop design follows the device (MobileLayout.enabled); fitting a narrow window may stay (record it in fork-lint-reviewed.json)`,
				);
			}
		},
	};
}
