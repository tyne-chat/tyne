// SPDX-License-Identifier: AGPL-3.0-or-later

// Fork: which classes of a CSS module the web app reads, for `css-module-orphan-class` (tyne-chat/tyne#1213).
// A class only styles something when a component reads it from the module (`styles.headerLabel`), so a
// fork block left in a module after upstream moved the element elsewhere styles nothing.

import fs from 'node:fs';
import {createRequire} from 'node:module';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {stripCssCommentsAndStringsToLines} from './source-unit.mjs';

const FORK_LINT_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(FORK_LINT_DIR, '..', '..', '..');
const rootRequire = createRequire(path.join(REPO_ROOT, 'package.json'));
const tseslint = rootRequire('typescript-eslint');

const CSS_MODULE_RE = /\.module\.css$/;
const SCRIPT_RE = /\.(ts|tsx|js|jsx|mjs)$/;
// Tests, stories and fixtures do not style the app: a class only they read is still unused.
const NON_APP_SCRIPT_RE =
	/(\.test\.|\.spec\.|\.stories\.|\.bench\.|\/__tests__\/|\/__fixtures__\/|\/test\/|\/testing\/|\.d\.ts$)/;
const CLASS_NAME_RE = /^\.(-?[_a-zA-Z\u0080-￿][\w\u0080-￿-]*)/;

/**
 * The name a class is exported under. The app's CSS modules use `exportsConvention: 'camel-case-only'`
 * (rspack.config.mjs): webpack's `camelCase` (`lib/util/conventions.js`) without its upper-casing after digits,
 * as rspack 2.3.6 builds it (`a1b` stays `a1b`, `type_update` becomes `typeUpdate`, `myURLThing` `myUrlThing`).
 * @param {string} className
 * @returns {string}
 */
export function cssModuleExportName(className) {
	let result = className.trim();
	if (result.length === 0) return '';
	if (result.length === 1) return result.toLowerCase();
	if (result !== result.toLowerCase()) result = preserveCamelCase(result);
	return result
		.replace(/^[_.\- ]+/, '')
		.toLowerCase()
		.replace(/[_.\- ]+([\p{Alpha}\p{N}_]|$)/gu, (_, p1) => p1.toUpperCase());
}

function preserveCamelCase(input) {
	let string = input;
	let isLastCharLower = false;
	let isLastCharUpper = false;
	let isLastLastCharUpper = false;
	for (let i = 0; i < string.length; i++) {
		const character = string[i];
		if (isLastCharLower && /[\p{Lu}]/u.test(character)) {
			string = `${string.slice(0, i)}-${string.slice(i)}`;
			isLastCharLower = false;
			isLastLastCharUpper = isLastCharUpper;
			isLastCharUpper = true;
			i++;
		} else if (isLastCharUpper && isLastLastCharUpper && /[\p{Ll}]/u.test(character)) {
			string = `${string.slice(0, i - 1)}-${string.slice(i - 1)}`;
			isLastLastCharUpper = isLastCharUpper;
			isLastCharUpper = false;
			isLastCharLower = true;
		} else {
			isLastCharLower = character.toLowerCase() === character && character.toUpperCase() !== character;
			isLastLastCharUpper = isLastCharUpper;
			isLastCharUpper = character.toUpperCase() === character && character.toLowerCase() !== character;
		}
	}
	return string;
}

function lineStartsOf(text) {
	const starts = [0];
	for (let i = 0; i < text.length; i++) {
		if (text[i] === '\n') starts.push(i + 1);
	}
	return starts;
}

function lineColAt(starts, offset) {
	let low = 0;
	let high = starts.length - 1;
	while (low < high) {
		const mid = Math.ceil((low + high) / 2);
		if (starts[mid] <= offset) low = mid;
		else high = mid - 1;
	}
	return {line: low + 1, col: offset - starts[low] + 1};
}

function matchingParen(text, open) {
	let depth = 0;
	for (let i = open; i < text.length; i++) {
		if (text[i] === '(') depth++;
		else if (text[i] === ')') {
			depth--;
			if (depth === 0) return i;
		}
	}
	return text.length - 1;
}

/**
 * Local class selectors of a CSS module, with their positions. Comments and strings are masked first,
 * so attribute values (`[data-flx^='a.b']`) and URLs are not read as classes. `:global(...)` and the rest
 * of a selector after a bare `:global` are skipped; at-rule preludes (`@media`, `@container`) are not
 * selectors.
 * @param {string} source
 * @returns {Array<{name: string; line: number; col: number}>}
 */
export function extractCssModuleClassSelectors(source) {
	const {structuralLines} = stripCssCommentsAndStringsToLines(source);
	const text = structuralLines.join('\n');
	const starts = lineStartsOf(text);
	const out = [];

	const collect = (start, end) => {
		const prelude = text.slice(start, end);
		const first = prelude.search(/\S/);
		if (first === -1 || prelude[first] === '@') return;
		let globalRest = false;
		let parenDepth = 0;
		let i = first;
		while (i < prelude.length) {
			const c = prelude[i];
			if (prelude.startsWith(':global', i) && !/[\w-]/.test(prelude[i + 7] ?? '')) {
				if (prelude[i + 7] === '(') {
					i = matchingParen(prelude, i + 7) + 1;
				} else {
					globalRest = true;
					i += 7;
				}
				continue;
			}
			if (prelude.startsWith(':local', i) && !/[\w-]/.test(prelude[i + 6] ?? '')) {
				if (prelude[i + 6] !== '(') globalRest = false;
				i += 6;
				continue;
			}
			if (c === '(') parenDepth++;
			else if (c === ')') parenDepth = Math.max(0, parenDepth - 1);
			else if (c === ',' && parenDepth === 0) globalRest = false;
			else if (c === '.') {
				const m = CLASS_NAME_RE.exec(prelude.slice(i));
				if (m) {
					if (!globalRest) {
						const {line, col} = lineColAt(starts, start + i);
						out.push({name: m[1], line, col});
					}
					i += m[0].length;
					continue;
				}
			}
			i++;
		}
	};

	let preludeStart = 0;
	for (let i = 0; i < text.length; i++) {
		const ch = text[i];
		if (ch === '{') {
			collect(preludeStart, i);
			preludeStart = i + 1;
		} else if (ch === '}' || ch === ';') {
			preludeStart = i + 1;
		}
	}
	return out;
}

/**
 * `composes:` declarations of a CSS module: local ones (`composes: a b;`) and ones naming another module
 * (`composes: a from '@app/x/Y.module.css';`). `from global` composes nothing local.
 * @param {string} source
 * @returns {Array<{names: Array<string>; from: string | null}>}
 */
export function extractCssComposes(source) {
	const {codeLines} = stripCssCommentsAndStringsToLines(source);
	const text = codeLines.join('\n');
	const out = [];
	for (const m of text.matchAll(/(?:^|[;{\s])composes\s*:\s*([^;}]+)/g)) {
		const value = m[1].trim();
		const fromMatch = /^(.*?)\s+from\s+(?:(['"])(.*?)\2|(global))\s*$/s.exec(value);
		if (fromMatch) {
			if (fromMatch[4]) continue;
			out.push({names: fromMatch[1].trim().split(/\s+/).filter(Boolean), from: fromMatch[3]});
		} else {
			out.push({names: value.split(/\s+/).filter(Boolean), from: null});
		}
	}
	return out;
}

/**
 * Resolves a CSS module import to its repo path (`fluxer_app/src/...`), or null outside the app.
 * @param {string} fromRepoFile repo path of the importing file
 * @param {string} specifier
 * @returns {string | null}
 */
export function resolveCssModuleSpecifier(fromRepoFile, specifier) {
	if (typeof specifier !== 'string' || !CSS_MODULE_RE.test(specifier)) return null;
	let target = null;
	if (specifier.startsWith('@app/')) target = `fluxer_app/src/${specifier.slice('@app/'.length)}`;
	else if (specifier.startsWith('./') || specifier.startsWith('../')) {
		target = path.posix.join(path.posix.dirname(fromRepoFile), specifier);
	}
	if (!target) return null;
	const normalized = path.posix.normalize(target);
	return normalized.startsWith('fluxer_app/src/') ? normalized : null;
}

function walkWithParent(node, parent, visit) {
	if (!node || typeof node.type !== 'string') return;
	visit(node, parent);
	const keys = tseslint.parser.visitorKeys?.[node.type] ?? Object.keys(node);
	for (const key of keys) {
		if (key === 'parent' || key === 'loc' || key === 'range') continue;
		const val = node[key];
		if (Array.isArray(val)) {
			for (const child of val) walkWithParent(child, node, visit);
		} else if (val && typeof val.type === 'string') {
			walkWithParent(val, node, visit);
		}
	}
}

/**
 * The CSS module classes one script reads, by module. A module counts as `open` when the script reads it
 * in a way that cannot be resolved to names: an index that is not a string literal (`styles[size]`), or
 * the whole object passed on (`clsx(styles)`, `{...styles}`, `styles={styles}`). Known gap: a local
 * variable shadowing the import's name is read as the import.
 * @param {string} repoFile
 * @param {string} source
 * @returns {Map<string, {reads: Set<string>; open: Array<string>}>}
 */
export function collectCssModuleReads(repoFile, source) {
	const result = new Map();
	if (!source.includes('.module.css')) return result;
	let ast;
	try {
		ast = tseslint.parser.parseForESLint(source, {
			range: true,
			loc: true,
			jsx: /\.(tsx|jsx)$/.test(repoFile),
			comment: false,
		}).ast;
	} catch {
		// Unparseable: every module it imports counts as read, so a parse failure never reports a class.
		for (const m of source.matchAll(/from\s+(['"])([^'"]+\.module\.css)\1/g)) {
			const cssPath = resolveCssModuleSpecifier(repoFile, m[2]);
			if (cssPath) result.set(cssPath, {reads: new Set(), open: ['unparseable importer']});
		}
		return result;
	}

	const byLocal = new Map();
	const entryFor = (cssPath) => {
		if (!result.has(cssPath)) result.set(cssPath, {reads: new Set(), open: []});
		return result.get(cssPath);
	};
	for (const stmt of ast.body) {
		if (stmt.type !== 'ImportDeclaration' || stmt.importKind === 'type') continue;
		const cssPath = resolveCssModuleSpecifier(repoFile, stmt.source?.value);
		if (!cssPath) continue;
		const entry = entryFor(cssPath);
		for (const spec of stmt.specifiers) {
			if (spec.type === 'ImportDefaultSpecifier' || spec.type === 'ImportNamespaceSpecifier') {
				byLocal.set(spec.local.name, entry);
			} else if (spec.type === 'ImportSpecifier') {
				const imported = spec.imported.type === 'Identifier' ? spec.imported.name : spec.imported.value;
				if (imported === 'default') byLocal.set(spec.local.name, entry);
				else entry.reads.add(imported);
			}
		}
	}
	if (byLocal.size === 0) return result;

	walkWithParent(ast, null, (node, parent) => {
		if (node.type !== 'Identifier' || !byLocal.has(node.name) || !parent) return;
		const entry = byLocal.get(node.name);
		const loc = `${repoFile}:${node.loc.start.line}`;
		if (
			parent.type === 'ImportDefaultSpecifier' ||
			parent.type === 'ImportNamespaceSpecifier' ||
			parent.type === 'ImportSpecifier'
		) {
			return;
		}
		if (parent.type === 'MemberExpression' && parent.property === node && !parent.computed) return;
		if (parent.type === 'Property' && parent.key === node && !parent.computed && !parent.shorthand) return;
		if (parent.type === 'TSQualifiedName' || parent.type === 'TSTypeQuery') return;
		if (parent.type === 'MemberExpression' && parent.object === node) {
			if (!parent.computed && parent.property.type === 'Identifier') {
				entry.reads.add(parent.property.name);
				return;
			}
			if (parent.computed && parent.property.type === 'Literal' && typeof parent.property.value === 'string') {
				entry.reads.add(parent.property.value);
				return;
			}
			if (parent.computed && parent.property.type === 'TemplateLiteral' && parent.property.expressions.length === 0) {
				entry.reads.add(parent.property.quasis[0].value.cooked);
				return;
			}
			entry.open.push(`${loc}: index that is not a string literal`);
			return;
		}
		entry.open.push(`${loc}: the whole module object is passed on`);
	});
	return result;
}

/**
 * Lazily built index of every CSS module's readers across `fluxer_app/src`, shared by one lint run.
 */
export class CssModuleUsageIndex {
	/**
	 * @param {{repoRoot?: string; sources?: Map<string, string> | null}} [options]
	 *   `sources`: repo path -> source of the app's scripts and CSS modules, used instead of the disk (tests).
	 */
	constructor({repoRoot = REPO_ROOT, sources = null} = {}) {
		this.repoRoot = repoRoot;
		this.sources = sources;
		this._files = null;
		this._readsByScript = new Map();
		this._composedByModule = null;
		this._usage = new Map();
	}

	_listFiles() {
		if (this._files) return this._files;
		const files = [];
		if (this.sources) {
			for (const [repoFile, source] of this.sources) files.push({repoFile, source});
		} else {
			const srcDir = path.join(this.repoRoot, 'fluxer_app', 'src');
			const walk = (dir) => {
				if (!fs.existsSync(dir)) return;
				for (const entry of fs.readdirSync(dir, {withFileTypes: true})) {
					const full = path.join(dir, entry.name);
					if (entry.isDirectory()) walk(full);
					else if (entry.isFile() && (SCRIPT_RE.test(entry.name) || CSS_MODULE_RE.test(entry.name))) {
						const repoFile = path.relative(this.repoRoot, full).split(path.sep).join('/');
						files.push({repoFile, source: null, full});
					}
				}
			};
			walk(srcDir);
		}
		this._files = files;
		return files;
	}

	_sourceOf(file) {
		if (file.source === null) file.source = fs.readFileSync(file.full, 'utf8');
		return file.source;
	}

	_composed() {
		if (this._composedByModule) return this._composedByModule;
		const composed = new Map();
		for (const file of this._listFiles()) {
			if (!CSS_MODULE_RE.test(file.repoFile)) continue;
			const source = this._sourceOf(file);
			if (!source.includes('composes')) continue;
			for (const {names, from} of extractCssComposes(source)) {
				const target = from === null ? file.repoFile : resolveCssModuleSpecifier(file.repoFile, from);
				if (!target) continue;
				if (!composed.has(target)) composed.set(target, new Set());
				for (const name of names) composed.get(target).add(cssModuleExportName(name));
			}
		}
		this._composedByModule = composed;
		return composed;
	}

	/**
	 * @param {string} cssRepoPath `fluxer_app/src/...module.css`
	 * @returns {{known: boolean; importers: Array<string>; reads: Set<string>; open: Array<string>; composed: Set<string>}}
	 *   `known`: the module is one of the workspace's files, so its importers can be counted at all.
	 */
	getUsage(cssRepoPath) {
		if (this._usage.has(cssRepoPath)) return this._usage.get(cssRepoPath);
		const baseName = path.posix.basename(cssRepoPath);
		const usage = {
			known: this._listFiles().some((file) => file.repoFile === cssRepoPath),
			importers: [],
			reads: new Set(),
			open: [],
			composed: this._composed().get(cssRepoPath) ?? new Set(),
		};
		for (const file of this._listFiles()) {
			if (!SCRIPT_RE.test(file.repoFile) || NON_APP_SCRIPT_RE.test(file.repoFile)) continue;
			const source = this._sourceOf(file);
			if (!source.includes(baseName)) continue;
			let reads = this._readsByScript.get(file.repoFile);
			if (!reads) {
				reads = collectCssModuleReads(file.repoFile, source);
				this._readsByScript.set(file.repoFile, reads);
			}
			const entry = reads.get(cssRepoPath);
			if (!entry) continue;
			usage.importers.push(file.repoFile);
			for (const name of entry.reads) usage.reads.add(name);
			usage.open.push(...entry.open);
		}
		this._usage.set(cssRepoPath, usage);
		return usage;
	}
}
