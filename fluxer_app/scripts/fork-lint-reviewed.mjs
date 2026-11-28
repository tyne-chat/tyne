// SPDX-License-Identifier: AGPL-3.0-or-later

// Fork: shared rebase-safe allowlist for upstream findings reported in `--all` scans of Tyne's
// monorepo linters (`fork-web-safety-lint.mjs`, `fork-backend-desktop-lint.mjs`,
// `fork-render-fetch-lint.mjs`, `fork-px-lint.mjs`, `fork-string-lint.mjs`).
// Aligned 1:1 with `tyne-mobile/tool/fork_lint_reviewed.dart` (`version: 1`, optional exact
// `count` matching, fork-line non-suppression, `--include-reviewed`, `--check-reviewed`, `--reviewed`).

import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {enclosingAstSymbol} from './fork-lint/ir-ts.mjs';
import {MULTI_RULE_LINTERS, VALID_REVIEWED_LINTERS, VALID_RULE_NAMES} from './fork-lint/rules.mjs';

const SCRIPTS_DIR = path.dirname(fileURLToPath(import.meta.url));
const APP_DIR = path.resolve(SCRIPTS_DIR, '..');
const REPO_ROOT = path.resolve(APP_DIR, '..');

export const DEFAULT_REVIEWED_LINT_PATH = 'fluxer_app/scripts/fork-lint-reviewed.json';

export {enclosingAstSymbol, VALID_REVIEWED_LINTERS, VALID_RULE_NAMES};

const VALID_TOP_LEVEL_KEYS = new Set(['version', 'entries']);
const VALID_ENTRY_KEYS = new Set([
	'linter',
	'file',
	'rule',
	'enclosing',
	'symbol',
	'target',
	'code',
	'count',
	'reason',
]);

/**
 * Normalizes a file path to a forward-slash repository-relative path so `fluxer_app`-relative
 * paths (`src/...`) and repo-relative paths (`fluxer_app/src/...`, `fluxer_desktop/src/...`)
 * match one canonical key in `fork-lint-reviewed.json`.
 * @param {string} file
 * @param {string} [defaultPackage]
 * @returns {string}
 */
export function normalizeRepoRelPath(file, defaultPackage = 'fluxer_app') {
	const norm = file.replace(/\\/g, '/').replace(/^\.\//, '');
	if (norm.startsWith('src/') && defaultPackage) {
		return `${defaultPackage}/${norm}`;
	}
	return norm;
}

function requireNonEmptyString(map, key, index) {
	const value = map[key];
	if (typeof value !== 'string' || value.trim().length === 0) {
		throw new Error(`Entry #${index} in reviewed lint catalog must have a non-empty \`${key}\`.`);
	}
	return value.trim();
}

function optionalNonEmptyString(map, key, index) {
	if (!Object.hasOwn(map, key) || map[key] === null || map[key] === undefined) {
		return undefined;
	}
	const value = map[key];
	if (typeof value !== 'string' || value.trim().length === 0) {
		throw new Error(`Entry #${index} \`${key}\` in reviewed lint catalog must be a non-empty string when provided.`);
	}
	return value.trim();
}

function optionalPositiveInteger(map, key, index) {
	if (!Object.hasOwn(map, key) || map[key] === null || map[key] === undefined) {
		return undefined;
	}
	const value = map[key];
	if (!Number.isInteger(value) || value < 1) {
		throw new Error(`Entry #${index} \`${key}\` in reviewed lint catalog must be an integer >= 1 when provided.`);
	}
	return value;
}

export class ReviewedLintEntry {
	/**
	 * @param {{
	 *   linter: string;
	 *   file: string;
	 *   reason: string;
	 *   rule?: string;
	 *   enclosing?: string;
	 *   symbol?: string;
	 *   target?: string;
	 *   code?: string;
	 *   count?: number;
	 * }} fields
	 */
	constructor({linter, file, reason, rule, enclosing, symbol, target, code, count}) {
		this.linter = linter;
		this.file = file;
		this.reason = reason;
		this.rule = rule;
		this.enclosing = enclosing;
		this.symbol = symbol;
		this.target = target;
		this.code = code;
		this.count = count;
	}

	/** Expected match count when verifying catalogue coverage (defaults to `1`). */
	get expectedCount() {
		return this.count ?? 1;
	}

	static fromJson(raw, index) {
		if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
			throw new Error(`Entry #${index} in reviewed lint catalog must be a JSON object.`);
		}
		for (const key of Object.keys(raw)) {
			if (!VALID_ENTRY_KEYS.has(key)) {
				throw new Error(`Unknown key \`${key}\` in entry #${index} of reviewed lint catalog.`);
			}
		}

		const linter = requireNonEmptyString(raw, 'linter', index);
		if (!VALID_REVIEWED_LINTERS.has(linter)) {
			throw new Error(
				`Entry #${index} has invalid linter \`${linter}\` (expected one of: ${[...VALID_REVIEWED_LINTERS].join(', ')}).`,
			);
		}

		const file = requireNonEmptyString(raw, 'file', index);
		if (file.startsWith('/') || file.includes('\\')) {
			throw new Error(`Entry #${index} \`file\` must be a repository-relative forward-slash path: \`${file}\`.`);
		}

		const reason = requireNonEmptyString(raw, 'reason', index);
		const rule = optionalNonEmptyString(raw, 'rule', index);
		const enclosing = optionalNonEmptyString(raw, 'enclosing', index);
		const symbol = optionalNonEmptyString(raw, 'symbol', index);
		const target = optionalNonEmptyString(raw, 'target', index);
		const code = optionalNonEmptyString(raw, 'code', index);
		const count = optionalPositiveInteger(raw, 'count', index);

		const allowedRules = VALID_RULE_NAMES[linter];
		if (target === '*' && linter !== 'string') {
			throw new Error(`Entry #${index} (\`${file}\`): wildcard \`target: "*"\` is only supported for \`string\`.`);
		}
		if (MULTI_RULE_LINTERS.has(linter)) {
			if (!rule || !allowedRules.has(rule)) {
				throw new Error(
					`Entry #${index} for \`${linter}\` must specify a valid \`rule\` (${[...allowedRules].join(', ')}).`,
				);
			}
			if (!enclosing && !symbol && !target && !code) {
				throw new Error(
					`Entry #${index} (\`${file}\`) must narrow matches with \`enclosing\`, \`symbol\`, \`target\`, or \`code\`.`,
				);
			}
		} else {
			if (rule && !allowedRules.has(rule)) {
				throw new Error(`Entry #${index} has invalid \`rule\` \`${rule}\` for linter \`${linter}\`.`);
			}
			if (!enclosing && !symbol && !target && !code) {
				throw new Error(
					`Entry #${index} (\`${file}\`) must narrow matches with \`enclosing\`, \`symbol\`, \`target\`, or \`code\`.`,
				);
			}
		}

		return new ReviewedLintEntry({linter, file, reason, rule, enclosing, symbol, target, code, count});
	}

	/**
	 * @param {{
	 *   linter: string;
	 *   rule?: string;
	 *   file: string;
	 *   enclosing?: string;
	 *   symbol?: string;
	 *   target?: string;
	 *   sourceLine: string;
	 *   isForkLine?: boolean;
	 * }} candidate
	 * @returns {boolean}
	 */
	matches(candidate) {
		if (candidate.linter !== this.linter || candidate.file !== this.file) {
			return false;
		}
		if (this.rule !== undefined && candidate.rule !== this.rule) {
			return false;
		}
		if (this.enclosing !== undefined && (candidate.enclosing ?? '') !== this.enclosing) {
			return false;
		}
		if (this.symbol !== undefined) {
			const candidateSymbol = candidate.symbol ?? '';
			if (this.symbol.endsWith('.*')) {
				const prefix = this.symbol.slice(0, -1);
				if (!candidateSymbol.startsWith(prefix)) {
					return false;
				}
			} else if (candidateSymbol !== this.symbol) {
				return false;
			}
		}
		if (this.target !== undefined && this.target !== '*' && (candidate.target ?? '') !== this.target) {
			return false;
		}
		if (this.code !== undefined && !candidate.sourceLine.includes(this.code)) {
			return false;
		}
		return true;
	}

	describe() {
		const parts = [`linter=${this.linter}`, `file=${this.file}`];
		if (this.rule) parts.push(`rule=${this.rule}`);
		if (this.enclosing) parts.push(`enclosing=${this.enclosing}`);
		if (this.symbol) parts.push(`symbol=${this.symbol}`);
		if (this.target) parts.push(`target=${this.target}`);
		if (this.code) parts.push(`code=${this.code}`);
		if (this.count !== undefined) parts.push(`count=${this.count}`);
		return parts.join(' ');
	}
}

export class ReviewedLintCatalog {
	constructor(entries, sourcePath = DEFAULT_REVIEWED_LINT_PATH) {
		this.entries = Object.freeze([...entries]);
		this.sourcePath = sourcePath;
		this._matchCounts = new Map();
		this._suppressedByLinter = new Map();
	}

	static empty(sourcePath = DEFAULT_REVIEWED_LINT_PATH) {
		return new ReviewedLintCatalog([], sourcePath);
	}

	static fromEntries(entries, sourcePath = DEFAULT_REVIEWED_LINT_PATH) {
		return new ReviewedLintCatalog(entries, sourcePath);
	}

	static fromJsonString(raw, sourcePath = DEFAULT_REVIEWED_LINT_PATH) {
		const decoded = JSON.parse(raw);
		if (!decoded || typeof decoded !== 'object' || Array.isArray(decoded)) {
			throw new Error(`Reviewed lint catalog \`${sourcePath}\` must contain a JSON object.`);
		}
		for (const key of Object.keys(decoded)) {
			if (!VALID_TOP_LEVEL_KEYS.has(key)) {
				throw new Error(`Unknown top-level key \`${key}\` in reviewed lint catalog \`${sourcePath}\`.`);
			}
		}
		if (decoded.version !== 1) {
			throw new Error(`Reviewed lint catalog \`${sourcePath}\` must specify \`"version": 1\`.`);
		}
		if (!Array.isArray(decoded.entries)) {
			throw new Error(`Reviewed lint catalog \`${sourcePath}\` must have an \`"entries"\` list.`);
		}
		const parsed = decoded.entries.map((entry, idx) => ReviewedLintEntry.fromJson(entry, idx));
		return ReviewedLintCatalog.fromEntries(parsed, sourcePath);
	}

	static load(reviewedPath = DEFAULT_REVIEWED_LINT_PATH) {
		const resolved = resolveCatalogPath(reviewedPath);
		if (!resolved.exists) {
			return ReviewedLintCatalog.empty(resolved.displayPath);
		}
		return ReviewedLintCatalog.fromJsonString(fs.readFileSync(resolved.diskPath, 'utf8'), resolved.displayPath);
	}

	matches(candidate) {
		// Reviewed upstream allowlist entries must never suppress fork-introduced/fork-modified lines.
		if (candidate.isForkLine) {
			return false;
		}
		let suppressed = false;
		for (let i = 0; i < this.entries.length; i++) {
			const entry = this.entries[i];
			if (entry.matches(candidate)) {
				const nextCount = (this._matchCounts.get(i) ?? 0) + 1;
				this._matchCounts.set(i, nextCount);
				if (nextCount <= entry.expectedCount) {
					suppressed = true;
				}
			}
		}
		if (suppressed) {
			this._suppressedByLinter.set(candidate.linter, (this._suppressedByLinter.get(candidate.linter) ?? 0) + 1);
		}
		return suppressed;
	}

	suppressedCount(linter) {
		return this._suppressedByLinter.get(linter) ?? 0;
	}

	entryCountFor(linter, rules = null) {
		return this.entries.filter((e) => e.linter === linter && (!e.rule || !rules || rules.has(e.rule))).length;
	}

	/**
	 * Formats a stale/count-mismatched entry message. Keeps `Stale reviewed entry` prefix for audit automation.
	 * @param {number} index
	 * @returns {string}
	 */
	formatStaleEntry(index) {
		const entry = this.entries[index];
		const matched = this._matchCounts.get(index) ?? 0;
		const expected = entry.expectedCount;
		if (matched === 0) {
			return `Stale reviewed entry: ${entry.describe()}`;
		}
		return `Stale reviewed entry (expected count=${expected}, matched=${matched}): ${entry.describe()}`;
	}

	unmatchedEntries(linter, rules = null) {
		const stale = [];
		for (let i = 0; i < this.entries.length; i++) {
			const entry = this.entries[i];
			if (entry.linter !== linter) continue;
			if (entry.rule && rules && !rules.has(entry.rule)) continue;
			const matched = this._matchCounts.get(i) ?? 0;
			if (matched !== entry.expectedCount) {
				stale.push(entry);
			}
		}
		return stale;
	}

	staleDescriptions(linter, rules = null) {
		const descriptions = [];
		for (let i = 0; i < this.entries.length; i++) {
			const entry = this.entries[i];
			if (entry.linter !== linter) continue;
			if (entry.rule && rules && !rules.has(entry.rule)) continue;
			const matched = this._matchCounts.get(i) ?? 0;
			if (matched !== entry.expectedCount) {
				descriptions.push(this.formatStaleEntry(i));
			}
		}
		return descriptions;
	}
}

function resolveCatalogPath(reviewedPath) {
	if (reviewedPath === DEFAULT_REVIEWED_LINT_PATH) {
		const defaultDisk = path.join(SCRIPTS_DIR, 'fork-lint-reviewed.json');
		return {
			diskPath: defaultDisk,
			displayPath: DEFAULT_REVIEWED_LINT_PATH,
			exists: fs.existsSync(defaultDisk),
		};
	}
	const cwdResolved = path.resolve(process.cwd(), reviewedPath);
	if (fs.existsSync(cwdResolved)) {
		return {diskPath: cwdResolved, displayPath: reviewedPath, exists: true};
	}
	const repoResolved = path.resolve(REPO_ROOT, reviewedPath);
	if (fs.existsSync(repoResolved)) {
		return {diskPath: repoResolved, displayPath: reviewedPath, exists: true};
	}
	return {diskPath: cwdResolved, displayPath: reviewedPath, exists: false};
}

/**
 * Strips `--include-reviewed`, `--check-reviewed`, and `--reviewed <path>` from CLI argv.
 * @param {ReadonlyArray<string>} args
 */
export function extractReviewedCliArgs(args) {
	let reviewedPath = DEFAULT_REVIEWED_LINT_PATH;
	let includeReviewed = false;
	let checkReviewed = false;
	const restArgs = [];

	for (let i = 0; i < args.length; i++) {
		const arg = args[i];
		if (arg === '--include-reviewed') {
			includeReviewed = true;
		} else if (arg === '--check-reviewed') {
			checkReviewed = true;
		} else if (arg === '--reviewed') {
			if (i + 1 >= args.length) {
				console.error('--reviewed requires a path argument.');
				process.exit(2);
			}
			reviewedPath = args[++i];
		} else {
			restArgs.push(arg);
		}
	}

	return {reviewedPath, includeReviewed, checkReviewed, restArgs};
}

/**
 * Loads the reviewed catalog from `reviewedPath`, or returns `null` when `--include-reviewed`
 * disables allowlist filtering (and `--check-reviewed` was not requested).
 */
export function loadReviewedCatalogOrExit(reviewedPath, {includeReviewed, checkReviewed}) {
	if (includeReviewed && !checkReviewed) {
		return null;
	}
	try {
		return ReviewedLintCatalog.load(reviewedPath);
	} catch (error) {
		console.error(`Invalid reviewed lint catalog: ${error.message}`);
		process.exit(2);
	}
}

/**
 * Handles `--check-reviewed` exit behavior or prints reviewed suppression/staleness notes
 * during `--all` scans.
 */
export function finishReviewedCheckOrNotes({
	linter,
	catalog,
	reviewedPath,
	checkReviewed,
	reportAllSummary,
	allFilesScanned,
	rules = null,
}) {
	if (!catalog) return;

	if (checkReviewed) {
		const resolved = resolveCatalogPath(reviewedPath);
		if (!resolved.exists) {
			console.error(`Reviewed lint catalog \`${catalog.sourcePath}\` does not exist.`);
			process.exit(2);
		}
		const staleDescriptions = catalog.staleDescriptions(linter, rules);
		if (staleDescriptions.length > 0) {
			for (const desc of staleDescriptions) console.error(desc);
			console.error(
				`\n${staleDescriptions.length} stale or count-mismatched reviewed entry/entries in \`${catalog.sourcePath}\` for \`${linter}\`. Update entries to match current upstream code.`,
			);
			process.exit(1);
		}
		const entryCount = catalog.entryCountFor(linter, rules);
		const suppressed = catalog.suppressedCount(linter);
		console.log(
			`${catalog.sourcePath} (${linter}): all ${entryCount} reviewed entry/entries matched (${suppressed} finding(s) suppressed).`,
		);
		process.exit(0);
	}

	if (!reportAllSummary) return;

	const suppressed = catalog.suppressedCount(linter);
	if (suppressed > 0) {
		console.error(
			`Suppressed ${suppressed} reviewed upstream finding(s) via ${catalog.sourcePath} (pass --include-reviewed to list all).`,
		);
	}
	if (allFilesScanned) {
		const stale = catalog.staleDescriptions(linter, rules);
		if (stale.length > 0) {
			console.error(
				`Note: ${stale.length} reviewed entry/entries in \`${catalog.sourcePath}\` for \`${linter}\` did not match expected count (run --check-reviewed to inspect).`,
			);
		}
	}
}

/**
 * Evaluates reviewed catalog match and staleness stats across multiple linters without exiting.
 * @param {ReviewedLintCatalog | null} catalog
 * @param {Iterable<string>} linters
 * @param {Map<string, Set<string>> | null} [rulesByLinter]
 */
export function evaluateReviewedForLinters(catalog, linters, rulesByLinter = null) {
	const byLinter = new Map();
	const allStaleEntries = [];
	const allStaleDescriptions = [];
	let totalSuppressed = 0;

	if (!catalog) {
		return {byLinter, totalSuppressed, allStaleEntries, allStaleDescriptions};
	}

	for (const linter of linters) {
		const rules = rulesByLinter?.get(linter) ?? null;
		const entryCount = catalog.entryCountFor(linter, rules);
		const suppressed = catalog.suppressedCount(linter);
		const staleEntries = catalog.unmatchedEntries(linter, rules);
		const staleDescriptions = catalog.staleDescriptions(linter, rules);
		byLinter.set(linter, {entryCount, suppressed, staleEntries, staleDescriptions});
		totalSuppressed += suppressed;
		allStaleEntries.push(...staleEntries);
		allStaleDescriptions.push(...staleDescriptions);
	}

	return {byLinter, totalSuppressed, allStaleEntries, allStaleDescriptions};
}

/**
 * Resolves whether the catalog file for `reviewedPath` exists on disk.
 * @param {string} reviewedPath
 * @returns {boolean}
 */
export function reviewedCatalogExists(reviewedPath = DEFAULT_REVIEWED_LINT_PATH) {
	return resolveCatalogPath(reviewedPath).exists;
}
