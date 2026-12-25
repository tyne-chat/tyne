// SPDX-License-Identifier: AGPL-3.0-or-later

// Fork: which CSS module a name in a script stands for, for the rules that read `styles.x`:
// `css-module-unknown-class` (tyne-chat/tyne#1215) and `css-module-unescaped-selector` (tyne-chat/tyne#1372).

import {resolveCssModuleSpecifier} from './css-module-usage.mjs';
import {getStrictImmutableConstInit, identName, resolveScopeVariable} from './ir-ts.mjs';

const MAX_ALIAS_DEPTH = 4;

/**
 * A function giving the repo path of the CSS module an identifier names: the import's binding, or a `const` alias
 * of it (`const s = styles`), never a local that shadows the name. `null` for a file that imports none.
 * @param {any} tsIR
 * @returns {((ident: any) => string | undefined) | null}
 */
export function createCssModuleResolver({sourceUnit, sourceCode, ast}) {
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
	const cssModuleOf = (ident, depth = 0) => {
		const variable = resolveScopeVariable(sourceCode, ident);
		if (variable?.defs.length !== 1) return undefined;
		const def = variable.defs[0];
		if (def.type === 'ImportBinding') return moduleByLocal.get(def.name);
		const init = depth < MAX_ALIAS_DEPTH ? getStrictImmutableConstInit(ident, sourceCode) : null;
		return init?.type === 'Identifier' ? cssModuleOf(init, depth + 1) : undefined;
	};
	return (ident) => cssModuleOf(ident);
}
