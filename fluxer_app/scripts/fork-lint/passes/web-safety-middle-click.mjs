// SPDX-License-Identifier: AGPL-3.0-or-later

// Fork: `web-safety` rule for middle clicks that never arrive (tyne-chat/tyne#1311). On Windows, Chromium
// starts its own scrolling when the middle button goes down in anything that scrolls, and then sends no
// `auxclick`. It spares links (`<a>`); most of the app's items are not links, so a middle click on a
// channel opened no tab.
//
// - `middle-click-scrolls`: an element with `onAuxClick` that is not an `<a>`, and no `onMouseDown` (or
//   its capture form) on it or on an element around it in the same JSX. Give it
//   `onMouseDown={preventMiddleScroll}` (ForkAppWindows.ts) or `{keepMiddleClickForTab}`
//   (OpenInLocationTab.ts), or spread `locationTabLinkProps(route)`, which does it.
//
// Known gaps (static): a component that hands `onAuxClick` on to an element (`<ChannelItem onAuxClick>`:
// checked where that component renders the element, and not at all when it only spreads its props); what
// the `onMouseDown` does is not read; a spread is trusted unless it is written out; an `auxclick` listener
// added by hand.

import {getStrictImmutableConstInit, identName, unwrapTsExpr} from '../ir-ts.mjs';

const AUX_CLICK = new Set(['onAuxClick', 'onAuxClickCapture']);
const MOUSE_DOWN = new Set(['onMouseDown', 'onMouseDownCapture', 'onPointerDown', 'onPointerDownCapture']);

/** The object literals an expression can give (`{...}`, `on ? {...} : {}`, `on && {...}`), null if it can give another. */
function writtenObjects(node) {
	const cur = unwrapTsExpr(node);
	if (cur?.type === 'ObjectExpression') return [cur];
	if (cur?.type === 'ConditionalExpression') {
		const [yes, no] = [writtenObjects(cur.consequent), writtenObjects(cur.alternate)];
		return yes && no ? [...yes, ...no] : null;
	}
	if (cur?.type === 'LogicalExpression' && cur.operator === '&&') return writtenObjects(cur.right);
	return null;
}

/** Whether the element has one of these props, written out or in a spread; `unknownSpread` for a spread nobody can read here. */
function hasProp(opening, names, unknownSpread) {
	return opening.attributes.some((attr) => {
		if (attr.type === 'JSXAttribute') return names.has(identName(attr.name));
		const objects = writtenObjects(attr.argument);
		if (!objects) return unknownSpread;
		return objects.some((object) =>
			object.properties.some((prop) => (prop.type === 'Property' ? names.has(identName(prop.key)) : unknownSpread)),
		);
	});
}

/** The HTML tags an expression can name (`'a'`, `on ? 'button' : 'span'`), null if it can name anything else. */
function writtenTags(node) {
	const cur = unwrapTsExpr(node);
	if (cur?.type === 'Literal' && typeof cur.value === 'string') return [cur.value];
	if (cur?.type !== 'ConditionalExpression') return null;
	const [yes, no] = [writtenTags(cur.consequent), writtenTags(cur.alternate)];
	return yes && no ? [...yes, ...no] : null;
}

/** The HTML tags a JSX name stands for: itself, or those of a `const Component = on ? 'button' : 'span'`. */
function elementTags(name, sourceCode) {
	if (name.type !== 'JSXIdentifier') return null;
	if (/^[a-z]/.test(name.name)) return [name.name];
	const init = getStrictImmutableConstInit({type: 'Identifier', name: name.name, parent: name.parent}, sourceCode);
	return init ? writtenTags(init) : null;
}

/** Whether an element around this one, in the same JSX, sees its mouse presses. */
function pressIsHandledAround(opening) {
	for (let cur = opening.parent?.parent; cur; cur = cur.parent) {
		if (cur.type === 'JSXElement' && hasProp(cur.openingElement, MOUSE_DOWN, false)) return true;
	}
	return false;
}

/**
 * @param {{tsIR: any; rules: Set<string>; emitProblem: (rule: string, line: number, col: number, message: string, meta?: any) => void}} ctx
 */
export function createWebSafetyMiddleClickAstPass({tsIR, rules, emitProblem}) {
	const wanted = rules.has('middle-click-scrolls');
	const {sourceCode} = tsIR;
	return {
		enter(node) {
			if (!wanted || node.type !== 'JSXOpeningElement' || !hasProp(node, AUX_CLICK, false)) return;
			const tags = elementTags(node.name, sourceCode);
			if (!tags || tags.every((tag) => tag === 'a')) return;
			if (hasProp(node, MOUSE_DOWN, true) || pressIsHandledAround(node)) return;
			const target = `<${tags.find((tag) => tag !== 'a')}>`;
			emitProblem(
				'middle-click-scrolls',
				node.loc.start.line,
				node.loc.start.column + 1,
				`\`onAuxClick\` on a \`${target}\`: on Windows the middle button starts to scroll there and its click never comes (add \`onMouseDown={preventMiddleScroll}\`; tyne-chat/tyne#1311)`,
				{enclosing: tsIR.enclosingSymbol(node), target},
			);
		},
	};
}
