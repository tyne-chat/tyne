// SPDX-License-Identifier: AGPL-3.0-or-later

// Fork: Stage 4 pass `render-fetch` consuming `TsModuleIR` (`runsInRender` covering component
// bodies, hooks, `.map`/collection callbacks, `useMemo`, IIFEs, and `useState` lazy initializers)
// plus `renderFetchMode` for `effect-no-deps-fetch`.

import {identName, isCoreFunctionNode, rootIdentName} from '../ir-ts.mjs';
import {ALL_RENDER_FETCH_RULES} from '../rules.mjs';

export {ALL_RENDER_FETCH_RULES};

const HTTP_OBJECT_RE = /^(http|instanceHttp|restClient|apiClient)$/i;
const HTTP_METHOD_RE = /^(get|post|put|patch|delete|head|request)$/;
const FETCH_METHOD_RE = /^fetch[A-Z]\w*$/;

function describeNetworkCall(callNode) {
	const callee = callNode.callee;
	if (!callee) return undefined;
	if (callee.type === 'Identifier') {
		if (callee.name === 'fetch' || FETCH_METHOD_RE.test(callee.name)) {
			return `${callee.name}()`;
		}
		return undefined;
	}
	const prop = identName(callee);
	const obj = rootIdentName(callee);
	if (!obj || !prop) return undefined;
	if (HTTP_OBJECT_RE.test(obj) && HTTP_METHOD_RE.test(prop)) {
		return `${obj}.${prop}()`;
	}
	if (FETCH_METHOD_RE.test(prop) && /(Commands|Store|Service|Client|API|Directory)$/.test(obj)) {
		return `${obj}.${prop}()`;
	}
	return undefined;
}

/**
 * Creates Stage 4 AST hooks for `render-fetch` and `effect-no-deps-fetch`.
 * @param {{
 *   tsIR: ReturnType<import('../ir-ts.mjs').buildTsModuleIRFromSourceCode>;
 *   rules?: Set<string>;
 *   emit: (diag: any) => void;
 * }} ctx
 */
export function createRenderFetchAstPass({tsIR, rules = ALL_RENDER_FETCH_RULES, emit}) {
	const {sourceUnit} = tsIR;
	const {displayFile} = sourceUnit;
	const modeStack = ['other'];

	return {
		enter(node) {
			if (isCoreFunctionNode(node)) {
				const fnIR = tsIR.functionIRMap.get(node);
				let mode = 'other';
				if (fnIR?.renderFetchMode === 'effect-no-deps') mode = 'effect-no-deps';
				else if (fnIR?.runsInRender || fnIR?.renderFetchMode === 'render') mode = 'render';
				modeStack.push(mode);
			}
			if (node.type === 'CallExpression') {
				const mode = modeStack.at(-1);
				let rule = null;
				if (mode === 'render') rule = 'render-fetch';
				else if (mode === 'effect-no-deps') rule = 'effect-no-deps-fetch';
				if (!rule || !rules.has(rule)) return;

				const desc = describeNetworkCall(node);
				const line = node.loc?.start.line;
				if (!desc || !line) return;

				const col = (node.loc?.start.column ?? 0) + 1;
				const message =
					rule === 'render-fetch'
						? `network call \`${desc}\` inside React render/hook body (move into useEffect with deps or an event handler; tyne-chat/tyne#114)`
						: `network call \`${desc}\` inside useEffect without a dependency array (runs after every render; tyne-chat/tyne#114)`;
				emit({
					linter: 'render-fetch',
					rule,
					line,
					col,
					enclosing: tsIR.enclosingSymbol(node),
					target: desc,
					message,
					formatted: `${displayFile}:${line}:${col}: [${rule}] ${message}`,
					ignoreKinds: ['render-fetch-ignore'],
				});
			}
		},
		leave(node) {
			if (isCoreFunctionNode(node)) {
				modeStack.pop();
			}
		},
	};
}
