// SPDX-License-Identifier: AGPL-3.0-or-later

// Fork: Stage 1 of the monorepo custom compiler-pipeline linter — target discovery, git diff
// line-set & merge-base mapping, and lazy workspace-wide facts (MobX modules & Desktop IPC guards).

import {execFileSync} from 'node:child_process';
import fs from 'node:fs';
import {createRequire} from 'node:module';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {CssModuleUsageIndex} from './css-module-usage.mjs';
import {
	identName,
	isFunctionNode,
	isPureSyncValidatorFunction,
	parseAndBuildTsModuleIR,
	resolveSameFileCallableFromIdentifier,
	traverseAst,
	unwrapTsExpr,
} from './ir-ts.mjs';
import {isForkTestSleepCandidate} from './passes/fork-test-sleep.mjs';
import {ALL_MONOREPO_LINTERS} from './rules.mjs';
import {createSourceUnit} from './source-unit.mjs';

const FORK_LINT_DIR = path.dirname(fileURLToPath(import.meta.url));
const SCRIPTS_DIR = path.resolve(FORK_LINT_DIR, '..');
export const APP_DIR = path.resolve(SCRIPTS_DIR, '..');
export const REPO_ROOT = path.resolve(APP_DIR, '..');

const rootRequire = createRequire(path.join(REPO_ROOT, 'package.json'));
const tseslint = rootRequire('typescript-eslint');

export {ALL_MONOREPO_LINTERS};

const APP_LINTERS = new Set(['string', 'px', 'render-fetch', 'web-safety', 'device-media']);

export const APP_SCRIPT_SOURCE_RE = /^src\/.*\.(ts|tsx|js|jsx|mjs)$/;
const APP_SOURCE_WITH_CSS_RE = /^src\/.*\.(ts|tsx|js|jsx|mjs|css)$/;
export const APP_SKIPPED_RE =
	/(\.test\.|\.spec\.|\.stories\.|\.bench\.|\/__tests__\/|\/__fixtures__\/|\/test\/|\/testing\/|\.d\.ts$|^src\/features\/i18n\/(?:locales|fork_locales)\/[^/]+\/messages\.mjs$)/;
export const TEST_FILE_RE = /(\.test\.|\.spec\.|\/tests\/|\/__tests__\/|\/__fixtures__\/|\/testing\/|\.d\.ts$)/;

// Fork: the web app's test code, for `fork-test-sleep` only (git's `*` crosses `/`; tyne-chat/tyne#1019).
const APP_TEST_SCOPES = [
	'fluxer_app/src/*.test.*',
	'fluxer_app/src/*.spec.*',
	'fluxer_app/src/*/test/*',
	'fluxer_app/src/*/tests/*',
	'fluxer_app/src/*/__tests__/*',
	'fluxer_app/src/*/testing/*',
];

const BACKEND_DESKTOP_DIFF_SCOPES = [
	...APP_TEST_SCOPES,
	'fluxer_api/src',
	'fluxer_common/js/fluxer-schema/src/domains',
	// Fork: for `upstream-branding` only (tyne-chat/tyne#1018).
	'fluxer_common/js/*/src/*',
	'fluxer_common/js/fluxer-schema/proto',
	'fluxer_desktop/src',
	'fluxer_gateway',
	'*.rs',
	// Fork: for `native-decoder-limit` (tyne-chat/tyne#885).
	'fluxer_media_proxy/src/*.c',
];
const BACKEND_DESKTOP_ALL_SCOPES = [
	...APP_TEST_SCOPES,
	'fluxer_api/src',
	'fluxer_common/js/fluxer-schema/src/domains',
	// Fork: for `upstream-branding` only (tyne-chat/tyne#1018).
	'fluxer_common/js/*/src/*',
	'fluxer_common/js/fluxer-schema/proto',
	'fluxer_desktop/src',
	'fluxer_gateway/test',
	'*.rs',
	// Fork: for `native-decoder-limit` (tyne-chat/tyne#885).
	'fluxer_media_proxy/src/*.c',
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
		const headerParts = header.split(' ');
		const objType = headerParts.length >= 2 ? headerParts.at(-2) : '';
		const size = Number(headerParts.at(-1));
		if (!Number.isFinite(size) || size < 0 || offset + size > buf.length) {
			throw new Error(`Invalid git cat-file --batch -Z payload for ${ref}:${repoFile}`);
		}
		if (objType === 'blob') {
			results.set(repoFile, buf.subarray(offset, offset + size).toString('utf8'));
		} else {
			results.set(repoFile, null);
		}
		offset += size;
		if (buf[offset] === 0x00) offset += 1;
	}
	return results;
}

function readSingleGitBlob(repoRoot, ref, repoFile) {
	let objType = '';
	try {
		objType = execFileSync('git', ['cat-file', '-t', `${ref}:${repoFile}`], {
			cwd: repoRoot,
			env: GIT_C_ENV,
			encoding: 'utf8',
			stdio: ['pipe', 'pipe', 'pipe'],
		}).trim();
	} catch (error) {
		const stderr = error?.stderr?.toString?.('utf8') ?? '';
		if (/(?:not a valid|invalid) object name|does not exist|exists on disk, but not in/i.test(stderr)) {
			return null;
		}
		throw new Error(`git cat-file failed for ${ref}:${repoFile}: ${error?.message ?? String(error)}`);
	}
	if (objType !== 'blob') return null;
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
			const headerParts = header.split(' ');
			const objType = headerParts.length >= 2 ? headerParts.at(-2) : '';
			const size = Number(headerParts.at(-1));
			if (!Number.isFinite(size) || size < 0 || offset + size > buf.length) {
				throw new Error(`Invalid git cat-file --batch payload for ${ref}:${repoFile}`);
			}
			if (objType === 'blob') {
				results.set(repoFile, buf.subarray(offset, offset + size).toString('utf8'));
			} else {
				results.set(repoFile, null);
			}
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
const protoMessagesCache = new Map();

function snakeToLowerCamel(name) {
	return name.replace(/_([a-zA-Z0-9])/g, (_, c) => c.toUpperCase());
}

const PROTO_MAX_FIELD_NUMBER = 536870911;

function stripProtoCommentsPreservingOffsets(rawSource) {
	const chars = rawSource.split('');
	let i = 0;
	while (i < chars.length) {
		const ch = chars[i];
		const next = chars[i + 1];
		if (ch === '"' || ch === "'") {
			const q = ch;
			i++;
			while (i < chars.length && chars[i] !== q) {
				if (chars[i] === '\\' && i + 1 < chars.length) {
					i += 2;
					continue;
				}
				i++;
			}
			if (i < chars.length) i++;
			continue;
		}
		if (ch === '/' && next === '/') {
			while (i < chars.length && chars[i] !== '\n') chars[i++] = ' ';
			continue;
		}
		if (ch === '/' && next === '*') {
			chars[i++] = ' ';
			chars[i++] = ' ';
			while (i < chars.length && !(chars[i] === '*' && chars[i + 1] === '/')) {
				if (chars[i] !== '\n') chars[i] = ' ';
				i++;
			}
			if (i + 1 < chars.length) {
				chars[i++] = ' ';
				chars[i++] = ' ';
			}
			continue;
		}
		i++;
	}
	return chars.join('');
}

function buildLineStarts(text) {
	const starts = [0];
	for (let i = 0; i < text.length; i++) {
		if (text[i] === '\n') starts.push(i + 1);
	}
	return starts;
}

function offsetToLineCol(lineStarts, offset) {
	let lo = 0;
	let hi = lineStarts.length - 1;
	while (lo <= hi) {
		const mid = (lo + hi) >> 1;
		if (lineStarts[mid] <= offset) lo = mid + 1;
		else hi = mid - 1;
	}
	const lineIdx = Math.max(0, hi);
	return {line: lineIdx + 1, col: offset - lineStarts[lineIdx] + 1};
}

function recordProtoStatementIntoMessage(stmtRaw, stmtStartOffset, lineStarts, topFrame) {
	const {entry, kind} = topFrame;
	const leadingWs = stmtRaw.length - stmtRaw.trimStart().length;
	const trimmed = stmtRaw.trim();
	if (!trimmed || trimmed.startsWith('option ')) return;

	if (kind === 'message' && /^reserved\b/.test(trimmed)) {
		const body = trimmed.slice('reserved'.length).trim();
		for (const strMatch of body.matchAll(/"([^"]+)"|'([^']+)'/g)) {
			entry.reservedNames.add(strMatch[1] ?? strMatch[2]);
		}
		if (!body.includes('"') && !body.includes("'")) {
			for (const item of body.split(',')) {
				const rangeMatch = /^\s*(\d+)\s+to\s+(max|\d+)\s*$/.exec(item);
				if (rangeMatch) {
					const lo = Number(rangeMatch[1]);
					const hi = rangeMatch[2] === 'max' ? PROTO_MAX_FIELD_NUMBER : Number(rangeMatch[2]);
					if (lo <= hi) entry.reservedRanges.push([lo, hi]);
				} else if (/^\s*\d+\s*$/.test(item)) {
					const n = Number(item.trim());
					entry.reservedRanges.push([n, n]);
				}
			}
		}
		return;
	}

	const fieldMatch =
		/^(?:(?:optional|repeated|required)\s+)?(?:map\s*<[^>]+>|[A-Za-z0-9_.]+)\s+([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(\d+)\b/s.exec(
			trimmed,
		);
	if (fieldMatch) {
		const protoName = fieldMatch[1];
		const number = Number(fieldMatch[2]);
		const nameOffsetInTrimmed = fieldMatch.index + fieldMatch[0].indexOf(protoName);
		const {line, col} = offsetToLineCol(lineStarts, stmtStartOffset + leadingWs + nameOffsetInTrimmed);
		const fieldInfo = {
			protoName,
			camelName: snakeToLowerCamel(protoName),
			number,
			line,
			col,
			isOneofArm: kind === 'oneof',
		};
		entry.wireFields.push(fieldInfo);
		if (kind === 'message') {
			entry.fields.push(fieldInfo);
		}
	}
}

/**
 * Parses protobuf `message` definitions with comment-aware, multiline statement scanning
 * and balanced-brace scoping (recording both normal fields and `oneof` arm wire tags, plus
 * inclusive `reserved` intervals without truncation).
 * @param {string} rawSource
 * @param {string} [repoFile]
 * @returns {Map<string, {name: string; shortName: string; repoFile: string; fields: Array<any>; wireFields: Array<any>; reservedRanges: Array<[number, number]>; hasReservedNumber: (n: number) => boolean; reservedNames: Set<string>}>}
 */
export function parseProtoMessages(rawSource, repoFile = '') {
	const stripped = stripProtoCommentsPreservingOffsets(rawSource);
	const lineStarts = buildLineStarts(stripped);
	const messages = new Map();
	const stack = [];

	let stmtStart = 0;
	let inQuote = null;
	for (let i = 0; i < stripped.length; i++) {
		const ch = stripped[i];
		if (inQuote) {
			if (ch === '\\' && i + 1 < stripped.length) {
				i++;
				continue;
			}
			if (ch === inQuote) inQuote = null;
			continue;
		}
		if (ch === '"' || ch === "'") {
			inQuote = ch;
			continue;
		}
		if (ch === '{') {
			const headerRaw = stripped.slice(stmtStart, i);
			const leadingWs = headerRaw.length - headerRaw.trimStart().length;
			const header = headerRaw.trim();
			const msgMatch = /\bmessage\s+([A-Za-z_][A-Za-z0-9_]*)$/.exec(header);
			const enumMatch = /\benum\s+([A-Za-z_][A-Za-z0-9_]*)$/.exec(header);
			const oneofMatch = /\boneof\s+([A-Za-z_][A-Za-z0-9_]*)$/.exec(header);
			if (msgMatch) {
				const parentPrefix = stack
					.filter((s) => s.kind === 'message')
					.map((s) => s.shortName)
					.join('_');
				const shortName = msgMatch[1];
				const fullName = parentPrefix ? `${parentPrefix}_${shortName}` : shortName;
				const reservedRanges = [];
				const msgEntry = {
					name: fullName,
					shortName,
					repoFile,
					fields: [],
					wireFields: [],
					reservedRanges,
					hasReservedNumber(num) {
						return reservedRanges.some(([lo, hi]) => num >= lo && num <= hi);
					},
					reservedNames: new Set(),
				};
				messages.set(fullName, msgEntry);
				if (!parentPrefix) {
					messages.set(shortName, msgEntry);
				}
				stack.push({kind: 'message', shortName, entry: msgEntry});
			} else if (enumMatch) {
				stack.push({kind: 'enum', shortName: enumMatch[1]});
			} else if (oneofMatch) {
				const topMsg = stack.at(-1)?.kind === 'message' ? stack.at(-1).entry : null;
				if (topMsg) {
					const nameOffset = stmtStart + leadingWs + header.lastIndexOf(oneofMatch[1]);
					const {line, col} = offsetToLineCol(lineStarts, nameOffset);
					topMsg.fields.push({
						protoName: oneofMatch[1],
						camelName: snakeToLowerCamel(oneofMatch[1]),
						number: -1,
						line,
						col,
						isOneof: true,
					});
					stack.push({kind: 'oneof', shortName: oneofMatch[1], entry: topMsg});
				} else {
					stack.push({kind: 'other'});
				}
			} else {
				stack.push({kind: 'other'});
			}
			stmtStart = i + 1;
		} else if (ch === ';') {
			const top = stack.at(-1);
			if (top && (top.kind === 'message' || top.kind === 'oneof')) {
				recordProtoStatementIntoMessage(stripped.slice(stmtStart, i), stmtStart, lineStarts, top);
			}
			stmtStart = i + 1;
		} else if (ch === '}') {
			const top = stack.at(-1);
			if (top && (top.kind === 'message' || top.kind === 'oneof')) {
				const rem = stripped.slice(stmtStart, i);
				if (rem.trim()) {
					recordProtoStatementIntoMessage(rem, stmtStart, lineStarts, top);
				}
			}
			stack.pop();
			stmtStart = i + 1;
		}
	}
	return messages;
}

/**
 * Loads all protobuf message definitions under `fluxer_common/js/fluxer-schema/proto/`.
 * Cached per resolved `repoRoot`.
 * @param {string} [repoRoot]
 */
export function loadProtoMessagesMap(repoRoot = REPO_ROOT) {
	const resolvedRoot = path.resolve(repoRoot);
	const cached = protoMessagesCache.get(resolvedRoot);
	if (cached) return cached;

	const combined = new Map();
	const protoDir = path.join(resolvedRoot, 'fluxer_common', 'js', 'fluxer-schema', 'proto');
	for (const full of walkFiles(protoDir)) {
		if (!full.endsWith('.proto')) continue;
		const repoFile = path.relative(resolvedRoot, full).replace(/\\/g, '/');
		const src = fs.readFileSync(full, 'utf8');
		for (const [msgName, msgEntry] of parseProtoMessages(src, repoFile)) {
			combined.set(msgName, msgEntry);
		}
	}
	protoMessagesCache.set(resolvedRoot, combined);
	return combined;
}

function loadProtoMessagesMapAtRef(repoRoot, gitRef) {
	const combined = new Map();
	if (!gitRef) return combined;
	let protoFiles = [];
	try {
		protoFiles = git(
			repoRoot,
			'ls-tree',
			'-r',
			'-z',
			'--name-only',
			gitRef,
			'--',
			'fluxer_common/js/fluxer-schema/proto',
		)
			.split('\0')
			.filter((f) => f.endsWith('.proto'));
	} catch {
		return combined;
	}
	if (protoFiles.length === 0) return combined;
	const blobs = readGitFilesAtRef(repoRoot, gitRef, protoFiles);
	for (const repoFile of protoFiles) {
		const src = blobs.get(repoFile);
		if (typeof src !== 'string') continue;
		for (const [msgName, msgEntry] of parseProtoMessages(src, repoFile)) {
			combined.set(msgName, msgEntry);
		}
	}
	return combined;
}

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

function toSourceMap(val) {
	if (val instanceof Map) return val;
	if (val && typeof val === 'object') return new Map(Object.entries(val));
	return null;
}

function resolveAppModuleCandidates(fromDisplayFile, specifier) {
	if (typeof specifier !== 'string' || !specifier) return [];
	let base = null;
	if (specifier.startsWith('@app/')) {
		base = `fluxer_app/src/${specifier.slice('@app/'.length)}`;
	} else if ((specifier.startsWith('./') || specifier.startsWith('../')) && typeof fromDisplayFile === 'string') {
		const normalizedFrom = fromDisplayFile.startsWith('fluxer_app/')
			? fromDisplayFile
			: `fluxer_app/${fromDisplayFile}`;
		base = path.posix.join(path.posix.dirname(normalizedFrom), specifier);
	}
	if (!base) return [];
	const normalized = path.posix.normalize(base);
	if (!normalized.startsWith('fluxer_app/src/') || normalized.includes('..')) return [];
	const stripped = normalized.replace(/\.(ts|tsx|js|jsx|mjs)$/, '');
	const raw = [normalized, `${stripped}.ts`, `${stripped}.tsx`, `${stripped}/index.ts`, `${stripped}/index.tsx`];
	return [...new Set(raw)].filter((f) => !f.endsWith('.d.ts') && !APP_SKIPPED_RE.test(f));
}

function findExportedFnNode(modIR, exportName) {
	for (const stmt of modIR.ast.body ?? []) {
		if (stmt.type !== 'ExportNamedDeclaration' || stmt.source || stmt.exportKind === 'type') continue;
		const decl = stmt.declaration;
		if (decl?.type === 'FunctionDeclaration' && decl.id?.name === exportName) {
			return decl;
		}
		if (decl?.type === 'VariableDeclaration') {
			for (const d of decl.declarations ?? []) {
				if (d?.id?.type === 'Identifier' && d.id.name === exportName && d.init) {
					const fn = unwrapTsExpr(d.init);
					if (isFunctionNode(fn)) return fn;
				}
			}
		}
		for (const spec of stmt.specifiers ?? []) {
			if (spec.exportKind !== 'type' && identName(spec.exported) === exportName && spec.local?.type === 'Identifier') {
				return resolveSameFileCallableFromIdentifier(spec.local, modIR.sourceCode);
			}
		}
	}
	return null;
}

function collectIdentsFromCodecFn(fnNode, sourceCode, outIdents, visitedFns = new Set()) {
	if (!fnNode || visitedFns.has(fnNode)) return;
	visitedFns.add(fnNode);
	traverseAst(fnNode.body ?? fnNode, (n) => {
		// Ignore no-op `void m.field` expressions so dead reads do not satisfy parity.
		if (n.type === 'UnaryExpression' && n.operator === 'void') {
			return false;
		}
		if (n.type === 'Identifier') {
			outIdents.add(n.name);
		} else if (n.type === 'Property' && !n.computed && identName(n.key)) {
			outIdents.add(identName(n.key));
		} else if (n.type === 'CallExpression') {
			const callee = unwrapTsExpr(n.callee);
			if (callee?.type === 'Identifier') {
				const helperFn = resolveSameFileCallableFromIdentifier(callee, sourceCode);
				if (helperFn && !visitedFns.has(helperFn)) {
					collectIdentsFromCodecFn(helperFn, sourceCode, outIdents, visitedFns);
				}
			}
		}
	});
}

function collectWriteKeysFromCodecFn(fnNode, sourceCode, outKeys, visitedFns = new Set()) {
	if (!fnNode || visitedFns.has(fnNode)) return;
	visitedFns.add(fnNode);
	traverseAst(fnNode.body ?? fnNode, (n) => {
		// Destructuring patterns ({foo} = src or param ({foo}) => ...) read keys rather than writing them.
		if (n.type === 'ObjectPattern' || n.type === 'ArrayPattern') return false;
		if (n.type === 'Property' && !n.computed && identName(n.key)) {
			outKeys.add(identName(n.key));
		} else if (
			n.type === 'AssignmentExpression' &&
			n.operator === '=' &&
			n.left?.type === 'MemberExpression' &&
			!n.left.computed &&
			identName(n.left.property)
		) {
			outKeys.add(identName(n.left.property));
		} else if (n.type === 'CallExpression') {
			const callee = unwrapTsExpr(n.callee);
			if (callee?.type === 'Identifier') {
				const helperFn = resolveSameFileCallableFromIdentifier(callee, sourceCode);
				if (helperFn && !visitedFns.has(helperFn)) {
					collectWriteKeysFromCodecFn(helperFn, sourceCode, outKeys, visitedFns);
				}
			}
		}
	});
}

function readDesktopModuleAtMode(repoRoot, repoFilesMap, repoFile, {gitRef = null, isBaselinePass = false} = {}) {
	let overrideKey = repoFile;
	if (gitRef) overrideKey = `${gitRef}:${repoFile}`;
	else if (isBaselinePass) overrideKey = `BASE:${repoFile}`;
	if (repoFilesMap?.has(overrideKey)) return repoFilesMap.get(overrideKey) ?? null;
	if (gitRef) {
		return readGitFilesAtRef(repoRoot, gitRef, [repoFile]).get(repoFile) ?? null;
	}
	const allowedRoot = path.resolve(repoRoot, 'fluxer_desktop/src');
	const abs = path.resolve(repoRoot, repoFile);
	if ((abs === allowedRoot || abs.startsWith(`${allowedRoot}${path.sep}`)) && fs.existsSync(abs)) {
		const realAllowed = fs.existsSync(allowedRoot) ? fs.realpathSync(allowedRoot) : allowedRoot;
		const realAbs = fs.realpathSync(abs);
		if (realAbs.startsWith(`${realAllowed}${path.sep}`) && fs.statSync(realAbs).isFile()) {
			return fs.readFileSync(realAbs, 'utf8');
		}
	}
	return null;
}

function extractDesktopStaticRuntimeImports(fromRepoFile, src) {
	const targets = [];
	const unit = createSourceUnit({repoFile: fromRepoFile, displayFile: fromRepoFile, source: src, lines: 'all'});
	const modIR = parseAndBuildTsModuleIR(unit);
	if (modIR.parseError) return targets;
	for (const stmt of modIR.ast.body ?? []) {
		let spec = null;
		if (stmt.type === 'ImportDeclaration' && stmt.importKind !== 'type') {
			spec = stmt.source?.value;
		} else if (
			(stmt.type === 'ExportNamedDeclaration' || stmt.type === 'ExportAllDeclaration') &&
			stmt.exportKind !== 'type' &&
			stmt.source
		) {
			spec = stmt.source?.value;
		}
		if (typeof spec === 'string') {
			const resolved = resolveDesktopHelperModuleRepoPath(fromRepoFile, spec);
			if (resolved) targets.push(resolved);
		}
	}
	return targets;
}

/**
 * Lazily resolved workspace-wide facts shared across all files in a pipeline run.
 */
export class WorkspaceFacts {
	/**
	 * @param {{
	 *   repoRoot?: string;
	 *   appDir?: string;
	 *   mobxStateModules?: Set<string>;
	 *   forkGuardedIpcChannels?: Set<string>;
	 *   desktopModuleSources?: Map<string, string> | Record<string, string> | null;
	 *   webModuleSources?: Map<string, string> | Record<string, string> | null;
	 *   protoMessagesMap?: Map<string, any> | null;
	 *   baseProtoMessagesMap?: Map<string, any> | null;
	 *   cssModuleSources?: Map<string, string> | Record<string, string> | null;
	 * }} [options]
	 */
	constructor(options = {}) {
		this.repoRoot = path.resolve(options.repoRoot ?? REPO_ROOT);
		this.appDir = path.resolve(options.appDir ?? path.join(this.repoRoot, 'fluxer_app'));
		this._mobxStateModules = options.mobxStateModules ?? null;
		this._forkGuardedIpcChannels = options.forkGuardedIpcChannels ?? null;
		this._protoMessagesMap = options.protoMessagesMap ?? null;
		this._baseProtoMessagesMap = options.baseProtoMessagesMap ?? null;
		this._protoMessagesByRef = new Map();
		this._desktopModuleSources = toSourceMap(options.desktopModuleSources);
		this._webModuleSources = toSourceMap(options.webModuleSources);
		this._pureDesktopExportCache = new Map();
		this._webCodecIdentCache = new Map();
		this._webCodecWriteKeyCache = new Map();
		this._desktopSplashGraphCache = new Map();
		this._cssModuleSources = toSourceMap(options.cssModuleSources);
		this._cssModuleUsage = null;
	}

	/**
	 * Who reads which classes of a CSS module (`css-module-orphan-class`, tyne-chat/tyne#1213).
	 * @param {string} cssRepoPath
	 */
	getCssModuleUsage(cssRepoPath) {
		if (!this._cssModuleUsage) {
			this._cssModuleUsage = new CssModuleUsageIndex({repoRoot: this.repoRoot, sources: this._cssModuleSources});
		}
		return this._cssModuleUsage.getUsage(cssRepoPath);
	}

	/**
	 * The names the build exports for a CSS module, or `null` outside the workspace (`css-module-unknown-class`,
	 * tyne-chat/tyne#1215).
	 * @param {string} cssRepoPath
	 * @returns {Set<string> | null}
	 */
	getCssModuleExports(cssRepoPath) {
		if (!this._cssModuleUsage) {
			this._cssModuleUsage = new CssModuleUsageIndex({repoRoot: this.repoRoot, sources: this._cssModuleSources});
		}
		return this._cssModuleUsage.getExports(cssRepoPath);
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
	 * Returns parsed protobuf message definitions, pinned to `gitRef` during baseline comparison.
	 * @param {{gitRef?: string | null; isBaselinePass?: boolean; onUnpinnedBaselineLookup?: (() => void) | null}} [options]
	 * @returns {ReturnType<typeof loadProtoMessagesMap>}
	 */
	getProtoMessagesMap({gitRef = null, isBaselinePass = false, onUnpinnedBaselineLookup = null} = {}) {
		if (isBaselinePass && !gitRef) {
			if (this._baseProtoMessagesMap) return this._baseProtoMessagesMap;
			onUnpinnedBaselineLookup?.();
			return new Map();
		}
		if (gitRef) {
			if (this._baseProtoMessagesMap && isBaselinePass) return this._baseProtoMessagesMap;
			if (!this._protoMessagesByRef.has(gitRef)) {
				this._protoMessagesByRef.set(gitRef, loadProtoMessagesMapAtRef(this.repoRoot, gitRef));
			}
			return this._protoMessagesByRef.get(gitRef);
		}
		if (!this._protoMessagesMap) {
			this._protoMessagesMap = loadProtoMessagesMap(this.repoRoot);
		}
		return this._protoMessagesMap;
	}

	_resolveExportedWebCodecFnNode(
		fromDisplayFile,
		specifier,
		exportName,
		cache,
		collector,
		{gitRef = null, isBaselinePass = false, onUnpinnedBaselineLookup = null} = {},
	) {
		const candidates = resolveAppModuleCandidates(fromDisplayFile, specifier);
		if (candidates.length === 0 || typeof exportName !== 'string' || !exportName) return null;

		if (isBaselinePass && !gitRef) {
			const hasPinnedBase = candidates.some((c) => this._webModuleSources?.has(`BASE:${c}`));
			if (!hasPinnedBase) {
				onUnpinnedBaselineLookup?.();
				return null;
			}
		}

		const mode = gitRef ?? (isBaselinePass ? 'BASE_OVERRIDE' : 'WORKTREE');
		const cacheKey = `${mode}\0${candidates[0]}\0${exportName}`;
		if (cache.has(cacheKey)) {
			return cache.get(cacheKey);
		}

		let targetFile = null;
		let modSrc = null;
		for (const cand of candidates) {
			let key = cand;
			if (gitRef) key = `${gitRef}:${cand}`;
			else if (isBaselinePass) key = `BASE:${cand}`;
			if (this._webModuleSources?.has(key)) {
				targetFile = cand;
				modSrc = this._webModuleSources.get(key) ?? null;
				break;
			}
		}
		if (modSrc === null && !isBaselinePass && !gitRef) {
			for (const cand of candidates) {
				const allowedRoot = path.resolve(this.repoRoot, 'fluxer_app/src');
				const abs = path.resolve(this.repoRoot, cand);
				if ((abs === allowedRoot || abs.startsWith(`${allowedRoot}${path.sep}`)) && fs.existsSync(abs)) {
					const realAllowed = fs.existsSync(allowedRoot) ? fs.realpathSync(allowedRoot) : allowedRoot;
					const realAbs = fs.realpathSync(abs);
					if (realAbs.startsWith(`${realAllowed}${path.sep}`) && fs.statSync(realAbs).isFile()) {
						targetFile = cand;
						modSrc = fs.readFileSync(realAbs, 'utf8');
						break;
					}
				}
			}
		}
		if (modSrc === null && gitRef) {
			const blobs = readGitFilesAtRef(this.repoRoot, gitRef, candidates);
			for (const cand of candidates) {
				const text = blobs.get(cand);
				if (typeof text === 'string') {
					targetFile = cand;
					modSrc = text;
					break;
				}
			}
		}

		let result = null;
		if (targetFile && typeof modSrc === 'string') {
			const display = targetFile.startsWith('fluxer_app/') ? targetFile.slice('fluxer_app/'.length) : targetFile;
			const unit = createSourceUnit({repoFile: targetFile, displayFile: display, source: modSrc, lines: 'all'});
			const modIR = parseAndBuildTsModuleIR(unit);
			if (!modIR.parseError) {
				const fnNode = findExportedFnNode(modIR, exportName);
				if (fnNode) {
					result = new Set();
					collector(fnNode, modIR.sourceCode, result);
				}
			}
		}
		cache.set(cacheKey, result);
		return result;
	}

	/**
	 * Resolves an exported helper function from a `fluxer_app/src/` module (pinned to `gitRef` in
	 * baseline runs) and returns the identifier names reachable inside its body and local helpers.
	 * Returns `null` if the module or export cannot be inspected statically.
	 * @param {string} fromDisplayFile
	 * @param {string} specifier
	 * @param {string} exportName
	 * @param {{gitRef?: string | null; isBaselinePass?: boolean; onUnpinnedBaselineLookup?: (() => void) | null}} [options]
	 * @returns {Set<string> | null}
	 */
	getExportedWebCodecIdents(fromDisplayFile, specifier, exportName, options = {}) {
		return this._resolveExportedWebCodecFnNode(
			fromDisplayFile,
			specifier,
			exportName,
			this._webCodecIdentCache,
			collectIdentsFromCodecFn,
			options,
		);
	}

	/**
	 * Resolves an exported encoder helper from `fluxer_app/src/` and returns property/assignment keys written by it.
	 * @param {string} fromDisplayFile
	 * @param {string} specifier
	 * @param {string} exportName
	 * @param {{gitRef?: string | null; isBaselinePass?: boolean; onUnpinnedBaselineLookup?: (() => void) | null}} [options]
	 * @returns {Set<string> | null}
	 */
	getExportedWebCodecWriteKeys(fromDisplayFile, specifier, exportName, options = {}) {
		return this._resolveExportedWebCodecFnNode(
			fromDisplayFile,
			specifier,
			exportName,
			this._webCodecWriteKeyCache,
			collectWriteKeysFromCodecFn,
			options,
		);
	}

	/**
	 * Checks whether importing `specifier` from `fromRepoFile` introduces or participates in a
	 * static runtime path from `fluxer_desktop/src/main/index.ts` to `SplashWindow.ts`.
	 * Bootstrap-only modules such as `ShellUpdateSplash.ts` return `false`.
	 * @param {string} fromRepoFile
	 * @param {string} specifier
	 * @param {{gitRef?: string | null; isBaselinePass?: boolean; onUnpinnedBaselineLookup?: (() => void) | null}} [options]
	 * @returns {boolean}
	 */
	isDesktopSplashReachableImport(
		fromRepoFile,
		specifier,
		{gitRef = null, isBaselinePass = false, onUnpinnedBaselineLookup = null} = {},
	) {
		const targetFile = resolveDesktopHelperModuleRepoPath(fromRepoFile, specifier);
		if (!targetFile) return false;
		const splashFile = 'fluxer_desktop/src/main/SplashWindow.ts';
		const entryFile = 'fluxer_desktop/src/main/index.ts';

		if (isBaselinePass && !gitRef && !this._desktopModuleSources?.has(`BASE:${entryFile}`)) {
			onUnpinnedBaselineLookup?.();
			return false;
		}

		const cacheMode = gitRef ?? (isBaselinePass ? 'BASE_OVERRIDE' : 'WORKTREE');
		let graph = this._desktopSplashGraphCache.get(cacheMode);
		if (!graph) {
			const forwardEdges = new Map();
			const reverseEdges = new Map();
			const visitedFromEntry = new Set();
			const queue = [entryFile];
			while (queue.length > 0) {
				const cur = queue.pop();
				if (visitedFromEntry.has(cur)) continue;
				visitedFromEntry.add(cur);
				const src = readDesktopModuleAtMode(this.repoRoot, this._desktopModuleSources, cur, {gitRef, isBaselinePass});
				if (typeof src !== 'string') continue;
				const imports = extractDesktopStaticRuntimeImports(cur, src);
				forwardEdges.set(cur, imports);
				for (const next of imports) {
					if (!reverseEdges.has(next)) reverseEdges.set(next, new Set());
					reverseEdges.get(next).add(cur);
					if (!visitedFromEntry.has(next)) queue.push(next);
				}
			}
			// Walk backward from SplashWindow through desktop main files to catch re-export chains too.
			const canReachSplash = new Set([splashFile]);
			if (!visitedFromEntry.has(fromRepoFile) && targetFile !== splashFile) {
				// Also inspect targetFile's own local closure lazily when fromRepoFile is checked directly.
				const tQueue = [targetFile];
				const tVisited = new Set();
				while (tQueue.length > 0) {
					const cur = tQueue.pop();
					if (tVisited.has(cur)) continue;
					tVisited.add(cur);
					const src = readDesktopModuleAtMode(this.repoRoot, this._desktopModuleSources, cur, {gitRef, isBaselinePass});
					if (typeof src !== 'string') continue;
					for (const next of extractDesktopStaticRuntimeImports(cur, src)) {
						if (!reverseEdges.has(next)) reverseEdges.set(next, new Set());
						reverseEdges.get(next).add(cur);
						if (!tVisited.has(next)) tQueue.push(next);
					}
				}
			}
			const rQueue = [splashFile];
			while (rQueue.length > 0) {
				const cur = rQueue.pop();
				for (const caller of reverseEdges.get(cur) ?? []) {
					if (!canReachSplash.has(caller)) {
						canReachSplash.add(caller);
						rQueue.push(caller);
					}
				}
			}
			graph = {
				visitedFromEntry,
				canReachSplash,
				parsedImports: new Map(forwardEdges),
				extraReach: new Map(),
			};
			this._desktopSplashGraphCache.set(cacheMode, graph);
		}

		if (targetFile === splashFile) {
			return graph.visitedFromEntry.has(fromRepoFile);
		}
		if (!graph.visitedFromEntry.has(fromRepoFile)) return false;
		if (graph.canReachSplash.has(targetFile)) return true;
		if (graph.visitedFromEntry.has(targetFile)) return false;
		if (graph.extraReach.has(targetFile)) return graph.extraReach.get(targetFile);

		// Lazy check if targetFile reaches SplashWindow outside main/index closure in synthetic tests.
		const tQueue = [targetFile];
		const tVisited = new Set();
		let reachesSplash = false;
		while (tQueue.length > 0) {
			const cur = tQueue.pop();
			if (cur === splashFile) {
				reachesSplash = true;
				break;
			}
			if (graph.canReachSplash.has(cur)) {
				reachesSplash = true;
				break;
			}
			if (graph.visitedFromEntry.has(cur) || tVisited.has(cur)) continue;
			tVisited.add(cur);
			let imports = graph.parsedImports.get(cur);
			if (!imports) {
				const src = readDesktopModuleAtMode(this.repoRoot, this._desktopModuleSources, cur, {gitRef, isBaselinePass});
				imports = typeof src === 'string' ? extractDesktopStaticRuntimeImports(cur, src) : [];
				graph.parsedImports.set(cur, imports);
			}
			for (const next of imports) {
				if (next === splashFile || graph.canReachSplash.has(next)) {
					reachesSplash = true;
					break;
				}
				if (!graph.visitedFromEntry.has(next) && !tVisited.has(next)) tQueue.push(next);
			}
			if (reachesSplash) break;
		}
		graph.extraReach.set(targetFile, reachesSplash);
		return reachesSplash;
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
function collectAffectedSyncedFieldStores(repoRoot, mergeBase) {
	if (!mergeBase) return [];
	const changedProtoFiles = new Set();
	const deletedProtoFiles = new Set();
	const changedAppScripts = new Set();
	const deletedAppScripts = new Set();
	try {
		for (const f of git(
			repoRoot,
			'-c',
			'core.quotePath=false',
			'diff',
			'--name-only',
			'-z',
			'--no-ext-diff',
			'--no-renames',
			'--diff-filter=AM',
			mergeBase,
			'--',
			'fluxer_common/js/fluxer-schema/proto',
		)
			.split('\0')
			.filter(Boolean)) {
			if (f.endsWith('.proto')) changedProtoFiles.add(f);
		}
		for (const f of git(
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
			'fluxer_common/js/fluxer-schema/proto',
		)
			.split('\0')
			.filter(Boolean)) {
			if (f.endsWith('.proto')) deletedProtoFiles.add(f);
		}
		for (const f of git(
			repoRoot,
			'ls-files',
			'-z',
			'--others',
			'--exclude-standard',
			'--',
			'fluxer_common/js/fluxer-schema/proto',
		)
			.split('\0')
			.filter(Boolean)) {
			if (f.endsWith('.proto')) changedProtoFiles.add(f);
		}
		for (const f of git(
			repoRoot,
			'-c',
			'core.quotePath=false',
			'diff',
			'--name-only',
			'-z',
			'--no-ext-diff',
			'--no-renames',
			'--diff-filter=AM',
			mergeBase,
			'--',
			'fluxer_app/src',
		)
			.split('\0')
			.filter(Boolean)) {
			changedAppScripts.add(f);
		}
		for (const f of git(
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
			'fluxer_app/src',
		)
			.split('\0')
			.filter(Boolean)) {
			deletedAppScripts.add(f);
		}
		for (const f of git(repoRoot, 'ls-files', '-z', '--others', '--exclude-standard', '--', 'fluxer_app/src')
			.split('\0')
			.filter(Boolean)) {
			changedAppScripts.add(f);
		}
	} catch {
		return [];
	}

	const changedProtoMsgNames = new Set();
	for (const f of changedProtoFiles) {
		const abs = path.join(repoRoot, f);
		if (fs.existsSync(abs)) {
			for (const name of parseProtoMessages(fs.readFileSync(abs, 'utf8'), f).keys()) {
				changedProtoMsgNames.add(name);
			}
		}
	}
	const baseProtoFiles = [...changedProtoFiles, ...deletedProtoFiles];
	if (baseProtoFiles.length > 0) {
		try {
			const blobs = readGitFilesAtRef(repoRoot, mergeBase, baseProtoFiles);
			for (const f of baseProtoFiles) {
				const src = blobs.get(f);
				if (typeof src === 'string') {
					for (const name of parseProtoMessages(src, f).keys()) {
						changedProtoMsgNames.add(name);
					}
				}
			}
		} catch {
			// Best-effort outside full git history in unit tests.
		}
	}

	const affectedHelpers = new Set([...changedAppScripts, ...deletedAppScripts]);
	if (changedProtoMsgNames.size === 0 && affectedHelpers.size === 0) return [];

	let appFiles = [];
	try {
		appFiles = [
			...git(repoRoot, 'ls-files', '-z', '--', 'fluxer_app/src').split('\0').filter(Boolean),
			...git(repoRoot, 'ls-files', '-z', '--others', '--exclude-standard', '--', 'fluxer_app/src')
				.split('\0')
				.filter(Boolean),
		];
	} catch {
		return [];
	}

	const out = [];
	for (const repoFile of appFiles) {
		const appFile = repoFile.startsWith('fluxer_app/') ? repoFile.slice('fluxer_app/'.length) : repoFile;
		if (!APP_SCRIPT_SOURCE_RE.test(appFile) || APP_SKIPPED_RE.test(appFile)) continue;
		const abs = path.join(repoRoot, repoFile);
		if (!fs.existsSync(abs)) continue;
		const src = fs.readFileSync(abs, 'utf8');
		if (!src.includes('makeSyncedField')) continue;

		let matchesChangedProto = false;
		if (changedProtoMsgNames.size > 0) {
			for (const schemaMatch of src.matchAll(/\bschema\s*:\s*([A-Za-z_][A-Za-z0-9_]*)Schema\b/g)) {
				if (changedProtoMsgNames.has(schemaMatch[1])) {
					matchesChangedProto = true;
					break;
				}
			}
		}
		let importsChangedHelper = false;
		if (!matchesChangedProto && affectedHelpers.size > 0) {
			STATIC_MODULE_SPECIFIER_RE.lastIndex = 0;
			for (let m = STATIC_MODULE_SPECIFIER_RE.exec(src); m !== null; m = STATIC_MODULE_SPECIFIER_RE.exec(src)) {
				for (const cand of resolveAppModuleCandidates(appFile, m[1])) {
					if (affectedHelpers.has(cand)) {
						importsChangedHelper = true;
						break;
					}
				}
				if (importsChangedHelper) break;
			}
		}
		if (matchesChangedProto || importsChangedHelper) {
			out.push(repoFile);
		}
	}
	return [...new Set(out)].sort();
}

/**
 * Discovers lint targets and fork-change provenance across the monorepo.
 * @param {{
 *   repoRoot?: string;
 *   appDir?: string;
 *   upstream?: string;
 *   all?: boolean;
 *   activeLinters: Set<string>;
 *   givenArgs?: string[];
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
		if (wantApp && forkInfo.mergeBase) {
			for (const affectedStore of collectAffectedSyncedFieldStores(resolvedRoot, forkInfo.mergeBase)) {
				if (entryMap.has(affectedStore)) continue;
				entryMap.set(affectedStore, {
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
			if (!APP_SOURCE_WITH_CSS_RE.test(desc.appFile)) continue;
			// Fork: app test code only for `backend-desktop`'s `fork-test-sleep` (tyne-chat/tyne#1019).
			if (APP_SKIPPED_RE.test(desc.appFile) && !(wantBackendDesktop && isForkTestSleepCandidate(repoFile))) continue;
		} else if (!wantBackendDesktop) {
			continue;
		}
		descriptors.push(desc);
	}
	return descriptors;
}
