// SPDX-License-Identifier: AGPL-3.0-or-later

// Fork: Stage 4 pass `string` consuming shared ESTree `TsModuleIR` (`ScopeManager` def-use
// flow, `enclosingSymbol`, rule-scoped directive consumption).

import {identName, isCoreFunctionNode, logicalParent, rootIdentName} from '../ir-ts.mjs';
import {ALL_STRING_RULES} from '../rules.mjs';

export {ALL_STRING_RULES};

const UI_NAME_RE =
	/^(children|title|subtitle|label|placeholder|alt|description|tooltip|text|caption|heading|hint|helperText|emptyText|displayName|aria-label|aria-description|aria-valuetext|aria-roledescription|aria-placeholder)$|(Label|Title|Text|Message|Msg|Description|Placeholder|Tooltip|Hint|Caption|Heading)$/;
const NOT_UI_NAME_RE = /^(debug|log|diagnostic|persistFailure|statusText$)/;
const UI_CALL_RE =
	/^(toast|alert|confirm|prompt|announce|createSystemMessage|setError|set\w*(Error|Message|Text|Label|Title|Status))$/;
const TOAST_OBJECT_RE = /^(Toast|toast)\w*$/;
const TOAST_METHOD_RE = /^(error|success|info|warning|warn|show|message)$/;
const TRANSLATED_CALL_RE = /^(msg|t|defineMessage|plural|select|selectOrdinal|_)$/;
const NOT_SHOWN_OBJECT_RE = /^(console|logger|log|Logger|LOG|Sentry)$/;
const NOT_SHOWN_CALL_RE =
	/^(runWithResponseDeadline|cancelResponseBodyAndThrow|readBoundedResponseBlob|readBoundedResponseArrayBuffer|runAndWait|syncScreenSharePublication|refreshScreenSharePublicationSubscription|resubscribeScreenSharePublication|applyScreenShareViewerDemand|releaseScreenShareViewerDemand|mixTrackWithSelfWindowScreenShareAudio)$/;
const TRANSLATED_ELEMENTS = new Set(['Trans', 'Plural', 'Select', 'SelectOrdinal']);
const TRANSPARENT = new Set([
	'ConditionalExpression',
	'LogicalExpression',
	'BinaryExpression',
	'TSAsExpression',
	'TSSatisfiesExpression',
	'TSNonNullExpression',
	'TSTypeAssertion',
	'ParenthesizedExpression',
	'TemplateLiteral',
	'ArrayExpression',
	'SequenceExpression',
	'ChainExpression',
]);

function isUiName(name) {
	return UI_NAME_RE.test(name) && !NOT_UI_NAME_RE.test(name);
}

function isStringNode(node) {
	return (
		(node?.type === 'Literal' && typeof node.value === 'string') ||
		node?.type === 'TemplateLiteral' ||
		node?.type === 'JSXText'
	);
}

function textOf(node) {
	if (node.type === 'Literal') return String(node.value);
	if (node.type === 'JSXText') return node.value;
	return node.quasis.map((quasi) => quasi.value.cooked ?? '').join('');
}

function looksLikeProse(text) {
	const trimmed = text.trim();
	if (!/\p{L}{2,}/u.test(trimmed)) return false;
	if (/^(https?:|mailto:|\/|#|\.)/.test(trimmed)) return false;
	if (/^\p{Lu}\p{Ll}+(\p{Lu}\p{Ll}*)+$/u.test(trimmed)) return false;
	return /\s/.test(trimmed) || /^\p{Lu}\p{Ll}/u.test(trimmed);
}

function isTechnicalToken(text) {
	const trimmed = text.trim();
	if (/^@(everyone|here)$/.test(trimmed)) return true;
	if (/^(https?:|mailto:|\/)/.test(trimmed)) return true;
	if (/^[a-z0-9-]+(\.[a-z0-9-]+)+$/i.test(trimmed)) return true;
	return false;
}

function isConstantIdentityMap(objExpr) {
	if (objExpr?.type !== 'ObjectExpression' || objExpr.properties.length < 2) return false;
	for (const prop of objExpr.properties) {
		if (
			prop.type !== 'Property' ||
			prop.computed ||
			prop.method ||
			prop.key?.type !== 'Identifier' ||
			prop.value?.type !== 'Literal' ||
			typeof prop.value.value !== 'string' ||
			prop.value.value !== prop.key.name
		) {
			return false;
		}
	}
	return true;
}

function holderLine(node, line, parentMap) {
	let cur = parentMap.get(node) ?? node.parent;
	while (cur) {
		if (
			/(Statement|Declaration|Declarator)$/.test(cur.type) ||
			cur.type === 'Property' ||
			cur.type === 'JSXAttribute' ||
			cur.type === 'PropertyDefinition'
		) {
			return line - cur.loc.start.line <= 3 ? cur.loc.start.line : -1;
		}
		cur = parentMap.get(cur) ?? cur.parent;
	}
	return -1;
}

function isExcluded(literal, parentMap, {stopAtFunction = false} = {}) {
	const chain = [];
	let anc = parentMap.get(literal) ?? literal.parent;
	while (anc) {
		if (stopAtFunction && isCoreFunctionNode(anc)) break;
		chain.push(anc);
		anc = parentMap.get(anc) ?? anc.parent;
	}
	// Walk top-down (Program -> literal's parent) so `<Trans>` inner container slicing matches.
	chain.reverse();
	for (let index = 0; index < chain.length; index++) {
		const node = chain[index];
		if (!stopAtFunction && node.type === 'JSXElement' && TRANSLATED_ELEMENTS.has(identName(node.openingElement.name))) {
			const containers = chain.slice(index + 1).filter((inner) => inner.type === 'JSXExpressionContainer');
			if (containers.length === 0) return true;
			if (containers.length === 1 && chain.at(-1) === containers[0]) return true;
			continue;
		}
		if (node.type === 'TaggedTemplateExpression') return true;
		if (node.type === 'CallExpression' || node.type === 'NewExpression') {
			const callee = identName(node.callee);
			if (TRANSLATED_CALL_RE.test(callee ?? '')) return true;
			if (NOT_SHOWN_OBJECT_RE.test(rootIdentName(node.callee) ?? '')) return true;
			if (NOT_SHOWN_CALL_RE.test(callee ?? '')) return true;
			if (node.type === 'NewExpression' && /Error$/.test(callee ?? '')) return true;
		}
		if (node.type === 'TSLiteralType' || node.type === 'TSEnumMember' || node.type === 'ImportDeclaration') return true;
	}
	return false;
}

function sinkOf(literal, tsIR) {
	const {parentMap} = tsIR;
	let child = literal;
	let parent = parentMap.get(literal) ?? literal.parent;
	while (parent && TRANSPARENT.has(parent.type)) {
		if (parent.type === 'ConditionalExpression' && parent.test === child) return undefined;
		if (parent.type === 'BinaryExpression' && parent.operator !== '+') return undefined;
		child = parent;
		parent = parentMap.get(parent) ?? parent.parent;
	}
	if (!parent) return undefined;
	const loose = literal.type === 'JSXText' || child !== literal;
	switch (parent.type) {
		case 'JSXElement':
		case 'JSXFragment':
			return 'JSX text';
		case 'JSXExpressionContainer': {
			const holder = logicalParent(parent, parentMap);
			if (holder?.type === 'JSXElement' || holder?.type === 'JSXFragment') return 'JSX child';
			if (holder?.type === 'JSXAttribute' && isUiName(identName(holder.name) ?? '')) {
				return `prop ${identName(holder.name)}`;
			}
			return undefined;
		}
		case 'JSXAttribute':
			return isUiName(identName(parent.name) ?? '') && (loose || looksLikeProse(textOf(literal)))
				? `prop ${identName(parent.name)}`
				: undefined;
		case 'VariableDeclarator':
			if (parent.init !== child || !isUiName(identName(parent.id) ?? '')) return undefined;
			if (tsIR.localVarFlowsOnlyTo(parent, (refNode) => isExcluded(refNode, parentMap, {stopAtFunction: true}))) {
				return undefined;
			}
			return `variable ${identName(parent.id)}`;
		case 'AssignmentExpression':
			return parent.right === child && parent.left.type === 'Identifier' && isUiName(parent.left.name)
				? `variable ${identName(parent.left)}`
				: undefined;
		case 'Property':
			if (parent.value !== child || parent.computed || parent.method) return undefined;
			if (isConstantIdentityMap(logicalParent(parent, parentMap))) return undefined;
			return isUiName(identName(parent.key) ?? '') ? `key ${identName(parent.key)}` : undefined;
		case 'CallExpression': {
			if (!parent.arguments.includes(child)) return undefined;
			const callee = identName(parent.callee) ?? '';
			if (UI_CALL_RE.test(callee)) return `${callee}()`;
			if (TOAST_METHOD_RE.test(callee) && TOAST_OBJECT_RE.test(rootIdentName(parent.callee) ?? '')) {
				return `${rootIdentName(parent.callee)}.${callee}()`;
			}
			return undefined;
		}
		default:
			return undefined;
	}
}

/**
 * Creates Stage 4 AST hooks for `string-lint`.
 * @param {{
 *   tsIR: ReturnType<import('../ir-ts.mjs').buildTsModuleIRFromSourceCode>;
 *   rules?: Set<string>;
 *   emit: (diag: any) => void;
 * }} ctx
 */
export function createStringAstPass({tsIR, rules = ALL_STRING_RULES, emit}) {
	if (!rules.has('string-lint')) return {};
	const {sourceUnit, parentMap} = tsIR;
	const {displayFile} = sourceUnit;

	return {
		enter(node) {
			if (!isStringNode(node)) return;
			const parent = parentMap.get(node) ?? node.parent;
			if (parent?.type === 'JSXAttribute' && node.type === 'Literal') {
				// Attribute string literals are checked below unless nested in an expression.
			}
			const nested = node.type !== 'JSXText' && parent?.type === 'TemplateLiteral';
			if (nested) return;
			const text = textOf(node);
			const line = node.loc?.start.line;
			if (!line || !/\p{L}/u.test(text) || isTechnicalToken(text)) return;

			const sink = sinkOf(node, tsIR);
			const strict = sink?.startsWith('key ') || sink?.startsWith('variable ') || sink?.endsWith('()');
			if (sink && !(strict && !looksLikeProse(text)) && !isExcluded(node, parentMap)) {
				const col = (node.loc?.start.column ?? 0) + 1;
				const shown = text.trim().replace(/\s+/g, ' ');
				const hLine = holderLine(node, line, parentMap);
				emit({
					linter: 'string',
					rule: 'string-lint',
					line,
					col,
					enclosing: tsIR.enclosingSymbol(node),
					symbol: shown,
					target: sink,
					message: `${sink}: ${JSON.stringify(shown)}`,
					formatted: `${displayFile}:${line}:${col}: ${sink}: ${JSON.stringify(shown)}`,
					ignoreKinds: ['i18n-ignore'],
					ignoreLines: hLine > 0 ? [line, hLine] : [line],
				});
			}
		},
	};
}
