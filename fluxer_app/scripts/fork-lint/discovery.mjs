// SPDX-License-Identifier: AGPL-3.0-or-later

// Fork: Stage 1 of the monorepo custom compiler-pipeline linter — target discovery, git diff
// line-set & merge-base mapping, and lazy workspace-wide facts (MobX modules & Desktop IPC guards).

import {execFileSync} from 'node:child_process';
import fs from 'node:fs';
import {createRequire} from 'node:module';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {isPureSyncValidatorFunction, parseAndBuildTsModuleIR, unwrapTsExpr} from './ir-ts.mjs';
import {ALL_MONOREPO_LINTERS} from './rules.mjs';
import {createSourceUnit} from './source-unit.mjs';

const FORK_LINT_DIR = path.dirname(fileURLToPath(import.meta.url));
const SCRIPTS_DIR = path.resolve(FORK_LINT_DIR, '..');
export const APP_DIR = path.resolve(SCRIPTS_DIR, '..');
export const REPO_ROOT = path.resolve(APP_DIR, '..');

const rootRequire = createRequire(path.join(REPO_ROOT, 'package.json'));
const tseslint = rootRequire('typescript-eslint');

export {ALL_MONOREPO_LINTERS};

const APP_LINTERS = new Set(['string', 'px', 'render-fetch', 'web-safety']);

export const APP_SCRIPT_SOURCE_RE = /^src\/.*\.(ts|tsx|js|jsx|mjs)$/;
const APP_SOURCE_WITH_CSS_RE = /^src\/.*\.(ts|tsx|js|jsx|mjs|css)$/;
export const APP_SKIPPED_RE =
	/(\.test\.|\.spec\.|\.stories\.|\.bench\.|\/__tests__\/|\/__fixtures__\/|\/test\/|\/testing\/|\.d\.ts$|^src\/features\/i18n\/(?:locales|fork_locales)\/[^/]+\/messages\.mjs$)/;
export const TEST_FILE_RE = /(\.test\.|\.spec\.|\/tests\/|\/__tests__\/|\/__fixtures__\/|\/testing\/|\.d\.ts$)/;

const BACKEND_DESKTOP_DIFF_SCOPES = [
	'fluxer_api/src',
	'packages/schema/src/domains',
	'fluxer_desktop/src',
	'fluxer_gateway',
	'*.rs',
];
const BACKEND_DESKTOP_ALL_SCOPES = [
	'fluxer_api/src',
	'packages/schema/src/domains',
	'fluxer_desktop/src',
	'fluxer_gateway/test',
	'*.rs',
];

export function isUpstreamRefResolvable(repoRoot, upstream) {
	try {
		execFileSync('git', ['merge-base', 'HEAD', upstream], {
			cwd: repoRoot,
			stdio: ['ignore', 'ignore', 'ignore'],
		});
		return true;
	} catch {
		return false;
	}
}

function git(cwd, ...args) {
	return execFileSync('git', args, {cwd, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024});
}

let _supportsCatFileBatchZ = null;

const GIT_C_ENV = {...process.env, LC_ALL: 'C', LANG: 'C', LANGUAGE: 'C'};

function isUnsupportedBatchZError(err) {
	const msg = `${err?.stderr?.toString?.('utf8') ?? ''}\n${err?.message ?? String(err)}`;
	return /unknown (?:switch|option)|usage: git cat-file/i.test(msg);
}

function readGitFilesWithBatchZ(repoRoot, ref, uniqueFiles) {
	const input = Buffer.from(uniqueFiles.map((f) => `${ref}:${f}\0`).join(''), 'utf8');
	let buf;
	try {
		buf = execFileSync('git', ['cat-file', '--batch', '-Z'], {
			cwd: repoRoot,
			env: GIT_C_ENV,
			input,
			maxBuffer: 256 * 1024 * 1024,
			stdio: ['pipe', 'pipe', 'pipe'],
		});
	} catch (error) {
		if (isUnsupportedBatchZError(error)) {
			_supportsCatFileBatchZ = false;
			return null;
		}
		throw new Error(`git cat-file --batch -Z failed at ${ref}: ${error?.message ?? String(error)}`);
	}
	const results = new Map();
	let offset = 0;
	for (const repoFile of uniqueFiles) {
		const nul = buf.indexOf(0x00, offset);
		if (nul === -1) {
			throw new Error(`Truncated git cat-file --batch -Z header for ${ref}:${repoFile}`);
		}
		const header = buf.subarray(offset, nul).toString('utf8');
		offset = nul + 1;
		if (header.endsWith(' missing')) {
			results.set(repoFile, null);
			continue;
		}
		const lastSpace = header.lastIndexOf(' ');
		const size = lastSpace === -1 ? Number.NaN : Number(header.slice(lastSpace + 1));
		if (!Number.isFinite(size) || size < 0 || offset + size > buf.length) {
			throw new Error(`Invalid git cat-file --batch -Z payload for ${ref}:${repoFile}`);
		}
		results.set(repoFile, buf.subarray(offset, offset + size).toString('utf8'));
		offset += size;
		if (buf[offset] === 0x00) offset += 1;
	}
	return results;
}

function readSingleGitBlob(repoRoot, ref, repoFile) {
	try {
		execFileSync('git', ['cat-file', '-e', `${ref}:${repoFile}`], {
			cwd: repoRoot,
			env: GIT_C_ENV,
			stdio: ['pipe', 'pipe', 'pipe'],
		});
	} catch (error) {
		const stderr = error?.stderr?.toString?.('utf8') ?? '';
		if (/(?:not a valid|invalid) object name|does not exist|exists on disk, but not in/i.test(stderr)) {
			return null;
		}
		throw new Error(`git cat-file failed for ${ref}:${repoFile}: ${error?.message ?? String(error)}`);
	}
	try {
		return execFileSync('git', ['cat-file', 'blob', `${ref}:${repoFile}`], {
			cwd: repoRoot,
			env: GIT_C_ENV,
			encoding: 'utf8',
			maxBuffer: 256 * 1024 * 1024,
			stdio: ['pipe', 'pipe', 'pipe'],
		});
	} catch (error) {
		throw new Error(`git cat-file blob failed for ${ref}:${repoFile}: ${error?.message ?? String(error)}`);
	}
}

function readGitFilesWithNewlineBatch(repoRoot, ref, uniqueFiles) {
	const results = new Map();
	const safeBatch = [];
	const newlineFiles = [];
	for (const f of uniqueFiles) {
		if (f.includes('\n') || f.includes('\r')) newlineFiles.push(f);
		else safeBatch.push(f);
	}
	if (safeBatch.length > 0) {
		const input = Buffer.from(safeBatch.map((f) => `${ref}:${f}\n`).join(''), 'utf8');
		let buf;
		try {
			buf = execFileSync('git', ['cat-file', '--batch'], {
				cwd: repoRoot,
				env: GIT_C_ENV,
				input,
				maxBuffer: 256 * 1024 * 1024,
				stdio: ['pipe', 'pipe', 'pipe'],
			});
		} catch (error) {
			throw new Error(`git cat-file --batch failed at ${ref}: ${error?.message ?? String(error)}`);
		}
		let offset = 0;
		for (const repoFile of safeBatch) {
			const nl = buf.indexOf(0x0a, offset);
			if (nl === -1) {
				throw new Error(`Truncated git cat-file --batch header for ${ref}:${repoFile}`);
			}
			const header = buf.subarray(offset, nl).toString('utf8');
			offset = nl + 1;
			if (header.endsWith(' missing')) {
				results.set(repoFile, null);
				continue;
			}
			const lastSpace = header.lastIndexOf(' ');
			const size = lastSpace === -1 ? Number.NaN : Number(header.slice(lastSpace + 1));
			if (!Number.isFinite(size) || size < 0 || offset + size > buf.length) {
				throw new Error(`Invalid git cat-file --batch payload for ${ref}:${repoFile}`);
			}
			results.set(repoFile, buf.subarray(offset, offset + size).toString('utf8'));
			offset += size;
			if (buf[offset] === 0x0a) offset += 1;
		}
	}
	for (const f of newlineFiles) {
		results.set(f, readSingleGitBlob(repoRoot, ref, f));
	}
	return results;
}

/**
 * Reads many files at a single git ref via `git cat-file --batch -Z` (Git 2.42+)
 * with automatic fallback to newline-delimited `--batch` + per-file `cat-file blob`
 * on older Git installations.
 * @param {string} repoRoot
 * @param {string} ref
 * @param {ReadonlyArray<string>} repoFiles
 * @param {{preferBatchZ?: boolean}} [options]
 * @returns {Map<string, string | null>}
 */
export function readGitFilesAtRef(repoRoot, ref, repoFiles, options = {}) {
	const results = new Map();
	if (!ref || repoFiles.length === 0) return results;
	const uniqueFiles = [...new Set(repoFiles)];
	const tryBatchZ = options.preferBatchZ ?? _supportsCatFileBatchZ !== false;
	if (tryBatchZ) {
		const batchZ = readGitFilesWithBatchZ(repoRoot, ref, uniqueFiles);
		if (batchZ !== null) return batchZ;
	}
	return readGitFilesWithNewlineBatch(repoRoot, ref, uniqueFiles);
}

function walkFiles(dir, out = []) {
	if (!fs.existsSync(dir)) return out;
	for (const entry of fs.readdirSync(dir, {withFileTypes: true})) {
		const full = path.join(dir, entry.name);
		if (entry.isDirectory()) {
			walkFiles(full, out);
		} else if (entry.isFile()) {
			out.push(full);
		}
	}
	return out;
}

function walkEstree(node, visit, visitorKeys = tseslint.parser?.visitorKeys) {
	if (!node || typeof node.type !== 'string') return;
	visit(node);
	const keys = visitorKeys?.[node.type] ?? Object.keys(node);
	for (const key of keys) {
		if (key === 'parent' || key === 'loc' || key === 'range') continue;
		const val = node[key];
		if (Array.isArray(val)) {
			for (const child of val) walkEstree(child, visit, visitorKeys);
		} else if (val && typeof val === 'object' && typeof val.type === 'string') {
			walkEstree(val, visit, visitorKeys);
		}
	}
}

const mobxModulesCache = new Map();
const ipcGuardCache = new Map();

/**
 * Discovers MobX state modules under `fluxer_app/src/features` as `@app/...` specifiers.
 * Cached per resolved `appDir`.
 * @param {string} [appDir]
 * @returns {Set<string>}
 */
export function discoverMobxStateModules(appDir = APP_DIR) {
	const resolvedDir = path.resolve(appDir);
	const cached = mobxModulesCache.get(resolvedDir);
	if (cached) return cached;

	const modules = new Set();
	const featuresDir = path.join(resolvedDir, 'src', 'features');
	for (const full of walkFiles(featuresDir)) {
		const rel = path.relative(resolvedDir, full).replace(/\\/g, '/');
		if (!rel.includes('/state/') || !/\.(ts|tsx)$/.test(rel) || APP_SKIPPED_RE.test(rel)) continue;
		const src = fs.readFileSync(full, 'utf8');
		if (/\b(makeAutoObservable|makeObservable|observable)\b/.test(src)) {
			modules.add(`@app/${rel.slice('src/'.length).replace(/\.(ts|tsx)$/, '')}`);
		}
	}
	mobxModulesCache.set(resolvedDir, modules);
	return modules;
}

/**
 * Loads IPC channel names guarded by `installForkPrivilegedIpcGuard` when active in desktop main startup.
 * Cached per resolved `repoRoot`.
 * @param {string} [repoRoot]
 * @returns {Set<string>}
 */
export function loadForkGuardedDesktopIpcChannels(repoRoot = REPO_ROOT) {
	const resolvedRoot = path.resolve(repoRoot);
	const cached = ipcGuardCache.get(resolvedRoot);
	if (cached) return cached;

	const guarded = new Set();
	const guardFile = path.join(resolvedRoot, 'fluxer_desktop/src/main/ForkPrivilegedIpcGuard.ts');
	const indexFile = path.join(resolvedRoot, 'fluxer_desktop/src/main/index.ts');
	if (!fs.existsSync(guardFile) || !fs.existsSync(indexFile)) {
		ipcGuardCache.set(resolvedRoot, guarded);
		return guarded;
	}
	const indexSrc = fs.readFileSync(indexFile, 'utf8');
	const startupIdx = indexSrc.indexOf('initializeMainWindowStartup');
	if (startupIdx === -1 || !indexSrc.slice(startupIdx).includes('installForkPrivilegedIpcGuard(')) {
		ipcGuardCache.set(resolvedRoot, guarded);
		return guarded;
	}
	const guardSrc = fs.readFileSync(guardFile, 'utf8');
	const {ast: guardAst} = tseslint.parser.parseForESLint(guardSrc, {loc: false, range: true});
	walkEstree(guardAst, (node) => {
		if (
			node.type === 'VariableDeclarator' &&
			node.id?.type === 'Identifier' &&
			node.id.name === 'FORK_GUARDED_IPC_CHANNELS' &&
			node.init?.type === 'NewExpression' &&
			node.init.arguments[0]?.type === 'ArrayExpression'
		) {
			for (const el of node.init.arguments[0].elements) {
				if (!el) continue;
				if (el.type === 'Literal' && typeof el.value === 'string') guarded.add(el.value);
				else if (el.range) guarded.add(guardSrc.slice(el.range[0], el.range[1]));
			}
		}
	});
	ipcGuardCache.set(resolvedRoot, guarded);
	return guarded;
}

function resolveDesktopHelperModuleRepoPath(fromRepoFile, specifier) {
	if (typeof specifier !== 'string' || !specifier) return null;
	let rawRel = null;
	if (specifier.startsWith('@electron/')) {
		rawRel = `fluxer_desktop/src/${specifier.slice('@electron/'.length)}`;
	} else if (
		(specifier.startsWith('./') || specifier.startsWith('../')) &&
		typeof fromRepoFile === 'string' &&
		fromRepoFile.startsWith('fluxer_desktop/src/')
	) {
		rawRel = path.posix.join(path.posix.dirname(fromRepoFile), specifier);
	}
	if (!rawRel) return null;
	let normalized = path.posix.normalize(rawRel);
	if (!normalized.startsWith('fluxer_desktop/src/') || normalized.includes('..')) return null;
	if (!normalized.endsWith('.ts')) normalized = `${normalized}.ts`;
	if (normalized.endsWith('.d.ts') || TEST_FILE_RE.test(normalized)) return null;
	return normalized;
}

const STATIC_MODULE_SPECIFIER_RE = /\bfrom\s*(?:\/\*[\s\S]*?\*\/\s*)*['"]([^'"]+)['"]/g;

/**
 * Finds all `fluxer_desktop/src` TypeScript source files that transitively import any modified
 * or deleted `fluxer_desktop/src` module so `--upstream` diff runs re-evaluate cross-file helper purity.
 * @param {string} repoRoot
 * @param {Iterable<string>} changedRepoFiles
 * @param {string | null} [mergeBase]
 * @returns {Array<string>}
 */
export function collectAffectedDesktopImporters(repoRoot, changedRepoFiles, mergeBase = null) {
	const seeds = new Set();
	for (const repoFile of changedRepoFiles) {
		if (typeof repoFile === 'string' && repoFile.startsWith('fluxer_desktop/src/')) {
			seeds.add(repoFile);
		}
	}
	if (mergeBase) {
		try {
			for (const deletedFile of git(
				repoRoot,
				'-c',
				'core.quotePath=false',
				'diff',
				'--name-only',
				'-z',
				'--no-ext-diff',
				'--no-renames',
				'--diff-filter=D',
				mergeBase,
				'--',
				'fluxer_desktop/src',
			)
				.split('\0')
				.filter(Boolean)) {
				if (deletedFile.startsWith('fluxer_desktop/src/')) {
					seeds.add(deletedFile);
				}
			}
		} catch {
			// Best-effort when running outside a full git repository in unit tests.
		}
	}
	if (seeds.size === 0) return [];

	const candidateFiles = new Set();
	for (const f of git(repoRoot, 'ls-files', '-z', '--', 'fluxer_desktop/src').split('\0').filter(Boolean)) {
		if (f.endsWith('.ts') && !f.endsWith('.d.ts') && !TEST_FILE_RE.test(f)) candidateFiles.add(f);
	}
	for (const f of git(repoRoot, 'ls-files', '-z', '--others', '--exclude-standard', '--', 'fluxer_desktop/src')
		.split('\0')
		.filter(Boolean)) {
		if (f.endsWith('.ts') && !f.endsWith('.d.ts') && !TEST_FILE_RE.test(f)) candidateFiles.add(f);
	}

	const importersByTarget = new Map();
	for (const importer of candidateFiles) {
		const abs = path.join(repoRoot, importer);
		if (!fs.existsSync(abs)) continue;
		const src = fs.readFileSync(abs, 'utf8');
		STATIC_MODULE_SPECIFIER_RE.lastIndex = 0;
		for (let m = STATIC_MODULE_SPECIFIER_RE.exec(src); m !== null; m = STATIC_MODULE_SPECIFIER_RE.exec(src)) {
			const target = resolveDesktopHelperModuleRepoPath(importer, m[1]);
			if (!target) continue;
			let set = importersByTarget.get(target);
			if (!set) {
				set = new Set();
				importersByTarget.set(target, set);
			}
			set.add(importer);
		}
	}

	const affected = new Set();
	const queue = [...seeds];
	const visited = new Set(seeds);
	while (queue.length > 0) {
		const cur = queue.shift();
		const importers = importersByTarget.get(cur);
		if (!importers) continue;
		for (const imp of importers) {
			affected.add(imp);
			if (!visited.has(imp)) {
				visited.add(imp);
				queue.push(imp);
			}
		}
	}
	return [...affected].sort();
}

/**
 * Lazily resolved workspace-wide facts shared across all files in a pipeline run.
 */
export class WorkspaceFacts {
	/**
	 * @param {{repoRoot?: string; appDir?: string; mobxStateModules?: Set<string>; forkGuardedIpcChannels?: Set<string>; desktopModuleSources?: Map<string, string> | Record<string, string> | null}} [options]
	 */
	constructor(options = {}) {
		this.repoRoot = path.resolve(options.repoRoot ?? REPO_ROOT);
		this.appDir = path.resolve(options.appDir ?? path.join(this.repoRoot, 'fluxer_app'));
		this._mobxStateModules = options.mobxStateModules ?? null;
		this._forkGuardedIpcChannels = options.forkGuardedIpcChannels ?? null;
		if (options.desktopModuleSources instanceof Map) {
			this._desktopModuleSources = options.desktopModuleSources;
		} else if (options.desktopModuleSources && typeof options.desktopModuleSources === 'object') {
			this._desktopModuleSources = new Map(Object.entries(options.desktopModuleSources));
		} else {
			this._desktopModuleSources = null;
		}
		this._pureDesktopExportCache = new Map();
	}

	/** @returns {Set<string>} */
	getMobxStateModules() {
		if (!this._mobxStateModules) {
			this._mobxStateModules = discoverMobxStateModules(this.appDir);
		}
		return this._mobxStateModules;
	}

	/** @returns {Set<string>} */
	getForkGuardedIpcChannels() {
		if (!this._forkGuardedIpcChannels) {
			this._forkGuardedIpcChannels = loadForkGuardedDesktopIpcChannels(this.repoRoot);
		}
		return this._forkGuardedIpcChannels;
	}

	/**
	 * Verifies whether an imported desktop module symbol is a pure synchronous validator
	 * exported directly as `export function ...` or `export const ... = (...) => ...`.
	 * Reads at `gitRef` when supplied so `--upstream` baseline subtraction evaluates the baseline helper.
	 * @param {string} fromRepoFile
	 * @param {string} specifier
	 * @param {string} exportName
	 * @param {{gitRef?: string | null; isBaselinePass?: boolean; onUnpinnedBaselineLookup?: (() => void) | null}} [options]
	 * @returns {boolean}
	 */
	isExportedPureDesktopHelper(
		fromRepoFile,
		specifier,
		exportName,
		{gitRef = null, isBaselinePass = false, onUnpinnedBaselineLookup = null} = {},
	) {
		if (typeof exportName !== 'string' || !exportName) return false;
		const targetRepoFile = resolveDesktopHelperModuleRepoPath(fromRepoFile, specifier);
		if (!targetRepoFile) return false;

		if (isBaselinePass && !gitRef) {
			const baseOverrideKey = `BASE:${targetRepoFile}`;
			if (!this._desktopModuleSources?.has(baseOverrideKey)) {
				onUnpinnedBaselineLookup?.();
				return false;
			}
		}

		const cacheMode = gitRef ?? (isBaselinePass ? 'BASE_OVERRIDE' : 'WORKTREE');
		const cacheKey = `${cacheMode}\0${targetRepoFile}`;
		const cached = this._pureDesktopExportCache.get(cacheKey);
		if (cached) return cached.has(exportName);

		let modSrc = null;
		let overrideKey = targetRepoFile;
		if (gitRef) {
			overrideKey = `${gitRef}:${targetRepoFile}`;
		} else if (isBaselinePass) {
			overrideKey = `BASE:${targetRepoFile}`;
		}
		if (this._desktopModuleSources?.has(overrideKey)) {
			modSrc = this._desktopModuleSources.get(overrideKey) ?? null;
		} else if (gitRef) {
			modSrc = readGitFilesAtRef(this.repoRoot, gitRef, [targetRepoFile]).get(targetRepoFile) ?? null;
		} else {
			const allowedRoot = path.resolve(this.repoRoot, 'fluxer_desktop/src');
			const abs = path.resolve(this.repoRoot, targetRepoFile);
			if ((abs === allowedRoot || abs.startsWith(`${allowedRoot}${path.sep}`)) && fs.existsSync(abs)) {
				const realAllowed = fs.existsSync(allowedRoot) ? fs.realpathSync(allowedRoot) : allowedRoot;
				const realAbs = fs.realpathSync(abs);
				if (realAbs.startsWith(`${realAllowed}${path.sep}`)) {
					modSrc = fs.readFileSync(realAbs, 'utf8');
				}
			}
		}

		const pureExports = new Set();
		if (typeof modSrc === 'string') {
			const unit = createSourceUnit({
				repoFile: targetRepoFile,
				displayFile: targetRepoFile,
				source: modSrc,
				lines: 'all',
			});
			const modIR = parseAndBuildTsModuleIR(unit);
			if (!modIR.parseError) {
				for (const stmt of modIR.ast.body ?? []) {
					if (stmt.type !== 'ExportNamedDeclaration' || stmt.source || stmt.exportKind === 'type') continue;
					const decl = stmt.declaration;
					if (decl?.type === 'FunctionDeclaration' && decl.id?.type === 'Identifier') {
						if (isPureSyncValidatorFunction(decl, modIR.sourceCode)) {
							pureExports.add(decl.id.name);
						}
					} else if (decl?.type === 'VariableDeclaration' && decl.kind === 'const') {
						for (const d of decl.declarations ?? []) {
							if (d?.type !== 'VariableDeclarator' || d.id?.type !== 'Identifier' || !d.init) continue;
							const vars = modIR.sourceCode.getDeclaredVariables(d);
							if (vars.some((v) => v.references.some((r) => !r.init && r.isWrite()))) continue;
							const fn = unwrapTsExpr(d.init);
							if (isPureSyncValidatorFunction(fn, modIR.sourceCode)) {
								pureExports.add(d.id.name);
							}
						}
					}
				}
			}
		}
		this._pureDesktopExportCache.set(cacheKey, pureExports);
		return pureExports.has(exportName);
	}
}

function decodeGitCQuotedPath(raw) {
	if (!raw.startsWith('"') || !raw.endsWith('"')) return raw;
	const inner = raw.slice(1, -1);
	const bytes = [];
	for (let i = 0; i < inner.length; i++) {
		if (inner[i] !== '\\') {
			bytes.push(...Buffer.from(inner[i], 'utf8'));
			continue;
		}
		const next = inner[++i];
		if (next === undefined) break;
		if (next >= '0' && next <= '7') {
			let oct = next;
			while (oct.length < 3 && i + 1 < inner.length && inner[i + 1] >= '0' && inner[i + 1] <= '7') {
				oct += inner[++i];
			}
			bytes.push(Number.parseInt(oct, 8));
			continue;
		}
		const escapes = {a: 7, b: 8, f: 12, n: 10, r: 13, t: 9, v: 11, '\\': 92, '"': 34};
		if (next in escapes) {
			bytes.push(escapes[next]);
		} else {
			bytes.push(...Buffer.from(next, 'utf8'));
		}
	}
	return Buffer.from(bytes).toString('utf8');
}

function parseDiffHeaderRepoPath(headerLine) {
	const raw = headerLine.slice('+++ '.length).replace(/\t.*$/, '');
	if (raw === '/dev/null') return undefined;
	const unquoted = decodeGitCQuotedPath(raw);
	return unquoted.startsWith('b/') ? unquoted.slice(2) : unquoted;
}

function collectForkChanges(repoRoot, upstream, scopes) {
	const mergeBase = git(repoRoot, 'merge-base', 'HEAD', upstream).trim();
	const addedSet = new Set(
		git(
			repoRoot,
			'-c',
			'core.quotePath=false',
			'diff',
			'--name-only',
			'-z',
			'--no-ext-diff',
			'--no-renames',
			'--diff-filter=A',
			mergeBase,
			'--',
			...scopes,
		)
			.split('\0')
			.filter(Boolean),
	);
	const changes = new Map();
	let current;
	for (const line of git(
		repoRoot,
		'-c',
		'core.quotePath=false',
		'-c',
		'diff.mnemonicPrefix=false',
		'-c',
		'diff.noprefix=false',
		'diff',
		'-U0',
		'--no-color',
		'--no-ext-diff',
		'--src-prefix=a/',
		'--dst-prefix=b/',
		'--no-renames',
		'--diff-filter=AM',
		mergeBase,
		'--',
		...scopes,
	).split('\n')) {
		if (line.startsWith('+++ ')) {
			current = parseDiffHeaderRepoPath(line);
			if (current) {
				changes.set(current, addedSet.has(current) ? 'all' : new Set());
			}
		} else if (current && line.startsWith('@@')) {
			const lineSet = changes.get(current);
			if (lineSet === 'all') continue;
			const match = /\+(\d+)(?:,(\d+))?/.exec(line);
			const start = Number(match[1]);
			const count = match[2] === undefined ? 1 : Number(match[2]);
			for (let i = 0; i < count; i++) lineSet.add(start + i);
		}
	}
	for (const file of git(repoRoot, 'ls-files', '-z', '--others', '--exclude-standard', '--', ...scopes)
		.split('\0')
		.filter(Boolean)) {
		changes.set(file, 'all');
	}
	return {mergeBase, changes};
}

function resolveGivenRepoPath(arg, repoRoot, appDir) {
	if (path.isAbsolute(arg)) {
		return path.relative(repoRoot, arg).replace(/\\/g, '/');
	}
	const cwdCandidate = path.resolve(process.cwd(), arg);
	if (fs.existsSync(cwdCandidate)) {
		return path.relative(repoRoot, cwdCandidate).replace(/\\/g, '/');
	}
	return path.relative(repoRoot, path.resolve(appDir, arg)).replace(/\\/g, '/');
}

function changeKindOf(forkEntry, unknownProvenance = false) {
	if (unknownProvenance) return 'unknown';
	if (forkEntry === 'all') return 'added';
	return forkEntry ? 'modified' : 'upstream';
}

function toTargetDescriptor(repoFile, {lines, forkLines, changeKind, mergeBase, unknownProvenance = false}, repoRoot) {
	const isApp = repoFile.startsWith('fluxer_app/src/');
	const appFile = isApp ? repoFile.slice('fluxer_app/'.length) : undefined;
	return {
		repoFile,
		appFile,
		displayFile: appFile ?? repoFile,
		absPath: path.join(repoRoot, repoFile),
		domain: isApp ? 'app' : 'backend-desktop',
		lines,
		forkLines: unknownProvenance ? null : forkLines,
		changeKind,
		mergeBase,
		unknownProvenance,
	};
}

/**
 * Discovers target files, fork-modified line sets, and merge-base metadata once across all active linters.
 * @param {{
 *   repoRoot?: string;
 *   appDir?: string;
 *   upstream?: string;
 *   all?: boolean;
 *   activeLinters: Set<string>;
 *   givenArgs?: Array<string>;
 * }} options
 */
export function discoverMonorepoTargets({
	repoRoot = REPO_ROOT,
	appDir = APP_DIR,
	upstream = 'upstream/main',
	all = false,
	activeLinters,
	givenArgs = [],
}) {
	const resolvedRoot = path.resolve(repoRoot);
	const resolvedAppDir = path.resolve(appDir);
	const wantApp = [...activeLinters].some((l) => APP_LINTERS.has(l));
	const wantBackendDesktop = activeLinters.has('backend-desktop');

	const activeScopes = [];
	if (wantApp) activeScopes.push('fluxer_app/src');
	if (wantBackendDesktop) activeScopes.push(...(all ? BACKEND_DESKTOP_ALL_SCOPES : BACKEND_DESKTOP_DIFF_SCOPES));

	let forkInfo = {mergeBase: '', changes: new Map(), unknownProvenance: false};
	if (activeScopes.length > 0) {
		try {
			forkInfo = {...collectForkChanges(resolvedRoot, upstream, activeScopes), unknownProvenance: false};
		} catch (error) {
			if (!all) {
				const detail = error?.stderr?.toString?.('utf8')?.trim() || error?.message || String(error);
				throw new Error(`Unable to resolve git diff against upstream ref \`${upstream}\`: ${detail}`);
			}
			console.error(`Warning: unable to resolve upstream ref \`${upstream}\`; provenance is unknown for this scan.`);
			forkInfo = {mergeBase: '', changes: new Map(), unknownProvenance: true};
		}
	}

	const {unknownProvenance} = forkInfo;
	const entryMap = new Map();
	if (all) {
		if (givenArgs.length > 0) {
			for (const arg of givenArgs) {
				const repoFile = resolveGivenRepoPath(arg, resolvedRoot, resolvedAppDir);
				const forkEntry = forkInfo.changes.get(repoFile) ?? null;
				entryMap.set(repoFile, {
					lines: 'all',
					forkLines: forkEntry,
					changeKind: changeKindOf(forkEntry, unknownProvenance),
					mergeBase: forkInfo.mergeBase,
					unknownProvenance,
				});
			}
		} else {
			const trackedScopes = [];
			if (wantApp) trackedScopes.push('fluxer_app/src');
			if (wantBackendDesktop) trackedScopes.push(...BACKEND_DESKTOP_ALL_SCOPES);
			const files = new Set();
			if (trackedScopes.length > 0) {
				for (const file of git(resolvedRoot, 'ls-files', '-z', '--', ...trackedScopes)
					.split('\0')
					.filter(Boolean)) {
					files.add(file);
				}
				for (const file of git(resolvedRoot, 'ls-files', '-z', '--others', '--exclude-standard', '--', ...trackedScopes)
					.split('\0')
					.filter(Boolean)) {
					files.add(file);
				}
			}
			for (const repoFile of files) {
				const forkEntry = forkInfo.changes.get(repoFile) ?? null;
				entryMap.set(repoFile, {
					lines: 'all',
					forkLines: forkEntry,
					changeKind: changeKindOf(forkEntry, unknownProvenance),
					mergeBase: forkInfo.mergeBase,
					unknownProvenance,
				});
			}
		}
	} else if (givenArgs.length > 0) {
		for (const arg of givenArgs) {
			const repoFile = resolveGivenRepoPath(arg, resolvedRoot, resolvedAppDir);
			const forkEntry = forkInfo.changes.get(repoFile);
			const lines = unknownProvenance ? 'all' : (forkEntry ?? new Set());
			entryMap.set(repoFile, {
				lines,
				forkLines: forkEntry ?? null,
				changeKind: changeKindOf(forkEntry, unknownProvenance),
				mergeBase: forkInfo.mergeBase,
				unknownProvenance,
			});
		}
	} else {
		for (const [repoFile, forkEntry] of forkInfo.changes) {
			entryMap.set(repoFile, {
				lines: forkEntry,
				forkLines: forkEntry,
				changeKind: forkEntry === 'all' ? 'added' : 'modified',
				mergeBase: forkInfo.mergeBase,
				unknownProvenance: false,
			});
		}
		if (wantBackendDesktop && forkInfo.mergeBase) {
			for (const affectedImporter of collectAffectedDesktopImporters(
				resolvedRoot,
				forkInfo.changes.keys(),
				forkInfo.mergeBase,
			)) {
				if (entryMap.has(affectedImporter)) continue;
				entryMap.set(affectedImporter, {
					lines: new Set(),
					forkLines: new Set(),
					changeKind: 'modified',
					mergeBase: forkInfo.mergeBase,
					unknownProvenance: false,
				});
			}
		}
	}

	const descriptors = [];
	const sortedEntries = [...entryMap].sort(([a], [b]) => a.localeCompare(b));
	for (const [repoFile, meta] of sortedEntries) {
		const desc = toTargetDescriptor(repoFile, meta, resolvedRoot);
		if (!fs.existsSync(desc.absPath)) continue;
		if (desc.domain === 'app') {
			if (!APP_SOURCE_WITH_CSS_RE.test(desc.appFile) || APP_SKIPPED_RE.test(desc.appFile)) continue;
		} else if (!wantBackendDesktop) {
			continue;
		}
		descriptors.push(desc);
	}
	return descriptors;
}
