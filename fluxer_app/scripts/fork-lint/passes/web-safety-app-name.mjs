// SPDX-License-Identifier: AGPL-3.0-or-later

// Fork: `web-safety` rule for texts that call this app Fluxer (tyne-chat/tyne#1401). Upstream writes its
// own name into many texts ("Restart Fluxer?"), and each new one reaches Tyne users with the next rebase.
// The phone's lint has the same rule (`upstream-brand-string`, tyne-chat/tyne#1067).
//
// - `upstream-app-name`: a translatable text that names Fluxer: the `message` of `msg({...})`,
//   `defineMessage({...})` or `i18n._({...})`, a `msg`, `t` or `defineMessage` template, a `plural`,
//   `select` or `selectOrdinal` branch, and the text and branches of `<Trans>`, `<Plural>`, `<Select>` and
//   `<SelectOrdinal>`. Translator comments and contexts are not shown, so they may name it. Say Tyne under
//   a `// Fork:` comment and translate it as a fork string, or record in `fork-lint-reviewed.json` why the
//   name is right or never seen on Tyne.
//
// Known gaps (static): a text that is not translatable (`string` reports those on fork lines), a name put
// together at run time, and the desktop app's own fallback texts (`fluxer_desktop/src/main/MainI18n.ts`,
// which repeat texts of `DesktopLocaleBridge.ts` that this rule does see).

import {identName, unwrapTsExpr} from '../ir-ts.mjs';

const APP_NAME_RE = /\bFluxer\b/;
const DESCRIPTOR_CALLS = new Set(['msg', 'defineMessage', 't', '_']);
const TEMPLATE_TAGS = new Set(['msg', 'defineMessage', 't']);
const BRANCH_CALLS = new Set(['plural', 'select', 'selectOrdinal']);
const TEXT_ELEMENTS = new Set(['Trans', 'Plural', 'Select', 'SelectOrdinal']);
const BRANCH_ELEMENTS = new Set(['Plural', 'Select', 'SelectOrdinal']);
const NOT_SHOWN_PROPS = new Set(['comment', 'context', 'id', 'render', 'component', 'value', 'data-flx']);

/** The name a call or tag goes by: `msg`, or `_` for `i18n._`. */
function calledName(callee) {
	const cur = unwrapTsExpr(callee);
	if (cur?.type === 'MemberExpression') return cur.computed ? null : identName(cur.property);
	return cur?.type === 'Identifier' ? cur.name : null;
}

/** Whether an expression's written text names Fluxer: a literal, a template, `a + b`, `on ? a : b`, `a ?? b`. */
function namesApp(node) {
	const cur = unwrapTsExpr(node);
	if (cur?.type === 'Literal') return typeof cur.value === 'string' && APP_NAME_RE.test(cur.value);
	if (cur?.type === 'TemplateLiteral') return cur.quasis.some((quasi) => APP_NAME_RE.test(quasi.value.cooked ?? ''));
	if (cur?.type === 'BinaryExpression' || cur?.type === 'LogicalExpression') {
		return namesApp(cur.left) || namesApp(cur.right);
	}
	if (cur?.type === 'ConditionalExpression') return namesApp(cur.consequent) || namesApp(cur.alternate);
	return false;
}

/** The translated element whose text `node` is part of, or null; `<strong>` and the like in between are part of it. */
function textElementAround(node) {
	for (let cur = node.parent; cur; cur = cur.parent) {
		if (cur.type === 'JSXAttribute') return null;
		if (cur.type === 'JSXElement' && TEXT_ELEMENTS.has(identName(cur.openingElement.name))) return cur;
	}
	return null;
}

/**
 * @param {{tsIR: any; rules: Set<string>; emitProblem: (rule: string, line: number, col: number, message: string, meta?: any) => void}} ctx
 */
export function createWebSafetyAppNameAstPass({tsIR, rules, emitProblem}) {
	const wanted = rules.has('upstream-app-name');
	const report = (node) =>
		emitProblem(
			'upstream-app-name',
			node.loc.start.line,
			node.loc.start.column + 1,
			"this text calls the app Fluxer, so Tyne users read the wrong app's name (say Tyne under a `// Fork:` comment and translate it as a fork string, or record why the name is right or never seen on Tyne; tyne-chat/tyne#1401)",
			{enclosing: tsIR.enclosingSymbol(node), symbol: 'Fluxer'},
		);
	const reportProps = (object, wants) => {
		const cur = unwrapTsExpr(object);
		if (cur?.type !== 'ObjectExpression') return;
		for (const prop of cur.properties) {
			if (prop.type === 'Property' && wants(identName(prop.key)) && namesApp(prop.value)) report(prop.value);
		}
	};
	return {
		enter(node) {
			if (!wanted) return;
			if (node.type === 'CallExpression') {
				const name = calledName(node.callee);
				if (DESCRIPTOR_CALLS.has(name)) reportProps(node.arguments[0], (key) => key === 'message');
				else if (BRANCH_CALLS.has(name)) reportProps(node.arguments[1], () => true);
			} else if (node.type === 'TaggedTemplateExpression') {
				if (TEMPLATE_TAGS.has(calledName(node.tag)) && namesApp(node.quasi)) report(node.quasi);
			} else if (node.type === 'JSXText') {
				if (APP_NAME_RE.test(node.value) && textElementAround(node)) report(node);
			} else if (node.type === 'JSXExpressionContainer') {
				if (node.parent?.type !== 'JSXAttribute' && namesApp(node.expression) && textElementAround(node)) report(node);
			} else if (node.type === 'JSXAttribute') {
				if (!BRANCH_ELEMENTS.has(identName(node.parent?.name)) || NOT_SHOWN_PROPS.has(identName(node.name))) return;
				const value = node.value?.type === 'JSXExpressionContainer' ? node.value.expression : node.value;
				if (value && namesApp(value)) report(node);
			}
		},
	};
}
