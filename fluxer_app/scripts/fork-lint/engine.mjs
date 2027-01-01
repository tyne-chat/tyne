// SPDX-License-Identifier: AGPL-3.0-or-later

// Fork: Stage 4 orchestration engine for the monorepo custom compiler-pipeline linter.
// Uses ESLint 10 programmatic single-parse `Linter` host, shared IRs, structured sorted diagnostics,
// rule-scoped directive enforcement, count-aware reviewed cataloguing, and merge-base diffing
// (tyne-chat/tyne#955).

import {spawnSync} from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import {
	evaluateReviewedForLinters,
	extractReviewedCliArgs,
	finishReviewedCheckOrNotes,
	loadReviewedCatalogOrExit,
	normalizeRepoRelPath,
	reviewedCatalogExists,
} from '../fork-lint-reviewed.mjs';
import {contextHash, createContextHasher} from './context-hash.mjs';
import {
	ALL_MONOREPO_LINTERS,
	APP_DIR,
	APP_SCRIPT_SOURCE_RE,
	APP_SKIPPED_RE,
	discoverMonorepoTargets,
	isUpstreamRefResolvable,
	REPO_ROOT,
	readGitFilesAtRef,
	TEST_FILE_RE,
	WorkspaceFacts,
} from './discovery.mjs';
import {runWithESLintTsHost} from './ir-ts.mjs';
import {
	createBackendDesktopAstPass,
	runBackendGleamPass,
	runBackendProtoPass,
	runBackendRustPass,
	runNativeShimPass,
} from './passes/backend-desktop.mjs';
import {createDeviceMediaAstPass, runDeviceMediaCssPass} from './passes/device-media.mjs';
import {isForkTestSleepCandidate, mayHoldTestSleep} from './passes/fork-test-sleep.mjs';
import {isNativeShim} from './passes/native-job-memory.mjs';
import {createPxAstPass, runPxCssPass} from './passes/px.mjs';
import {createRenderFetchAstPass} from './passes/render-fetch.mjs';
import {createStringAstPass} from './passes/string.mjs';
import {createWebSafetyAstPass, runWebSafetyCssPass} from './passes/web-safety.mjs';
import {MONOREPO_RULE_REGISTRY, RULE_OWNER, RULES_BY_LINTER, VALID_RULE_NAMES} from './rules.mjs';
import {createSourceUnit} from './source-unit.mjs';

const SCRIPT_FILE_RE = /\.(ts|tsx|js|jsx|mjs)$/;

function sortDiagnostics(diags) {
	return diags.sort(
		(a, b) =>
			a.file.localeCompare(b.file) ||
			a.line - b.line ||
			a.col - b.col ||
			(a.seq ?? 0) - (b.seq ?? 0) ||
			a.rule.localeCompare(b.rule) ||
			a.formatted.localeCompare(b.formatted),
	);
}

function diagnosticSignature(diag, sourceUnit) {
	const srcLine = sourceUnit.sourceLineAt(diag.line).trim();
	return [diag.linter, diag.rule, diag.enclosing ?? '', diag.symbol ?? '', diag.target ?? '', srcLine].join('\0');
}

function matchLineGapLcs(baseLines, bStart, bEnd, headNonForkIndices, headLines, outMap) {
	let bLo = bStart;
	let bHi = bEnd;
	let hLo = 0;
	let hHi = headNonForkIndices.length;
	while (bLo < bHi && hLo < hHi && baseLines[bLo] === headLines[headNonForkIndices[hLo]]) {
		outMap.set(headNonForkIndices[hLo] + 1, bLo + 1);
		bLo++;
		hLo++;
	}
	while (bLo < bHi && hLo < hHi && baseLines[bHi - 1] === headLines[headNonForkIndices[hHi - 1]]) {
		hHi--;
		bHi--;
		outMap.set(headNonForkIndices[hHi] + 1, bHi + 1);
	}
	const m = bHi - bLo;
	const n = hHi - hLo;
	if (m <= 0 || n <= 0) return;
	if (m * n > 2_500_000) {
		const nextBaseByText = new Map();
		for (let b = bHi - 1; b >= bLo; b--) {
			const txt = baseLines[b];
			let list = nextBaseByText.get(txt);
			if (!list) nextBaseByText.set(txt, (list = []));
			list.push(b);
		}
		let cursor = bLo;
		for (let hi = hLo; hi < hHi; hi++) {
			const list = nextBaseByText.get(headLines[headNonForkIndices[hi]]);
			if (!list) continue;
			while (list.length > 0 && list.at(-1) < cursor) list.pop();
			if (list.length > 0) {
				const b = list.pop();
				outMap.set(headNonForkIndices[hi] + 1, b + 1);
				cursor = b + 1;
			}
		}
		return;
	}
	const cols = n + 1;
	const dp = new Uint32Array((m + 1) * cols);
	for (let i = m - 1; i >= 0; i--) {
		const bTxt = baseLines[bLo + i];
		const rowOffset = i * cols;
		const nextRowOffset = (i + 1) * cols;
		for (let j = n - 1; j >= 0; j--) {
			if (bTxt === headLines[headNonForkIndices[hLo + j]]) {
				dp[rowOffset + j] = dp[nextRowOffset + j + 1] + 1;
			} else {
				const a = dp[nextRowOffset + j];
				const b = dp[rowOffset + j + 1];
				dp[rowOffset + j] = Math.max(a, b);
			}
		}
	}
	let i = 0;
	let j = 0;
	while (i < m && j < n) {
		if (baseLines[bLo + i] === headLines[headNonForkIndices[hLo + j]]) {
			outMap.set(headNonForkIndices[hLo + j] + 1, bLo + i + 1);
			i++;
			j++;
		} else if (dp[(i + 1) * cols + j] >= dp[i * cols + j + 1]) {
			i++;
		} else {
			j++;
		}
	}
}

export function mapUnchangedHeadToBaseLines(baseSource, headSource, forkLines) {
	const baseLines = baseSource.split('\n');
	const headLines = headSource.split('\n');
	const outMap = new Map();

	const baseLineIndex = new Map();
	for (let b = 0; b < baseLines.length; b++) {
		const txt = baseLines[b];
		const prev = baseLineIndex.get(txt);
		baseLineIndex.set(txt, prev === undefined ? b : -2);
	}
	const headLineIndex = new Map();
	for (let h = 0; h < headLines.length; h++) {
		if (forkLines?.has(h + 1)) continue;
		const txt = headLines[h];
		const prev = headLineIndex.get(txt);
		headLineIndex.set(txt, prev === undefined ? h : -2);
	}

	const pairs = [];
	for (const [txt, h] of headLineIndex) {
		if (h < 0) continue;
		const b = baseLineIndex.get(txt);
		if (b !== undefined && b >= 0) {
			pairs.push([b, h]);
		}
	}
	pairs.sort((a, b) => a[1] - b[1]);

	const anchors = [];
	if (pairs.length > 0) {
		const tailIdx = [];
		const prevAnchor = new Int32Array(pairs.length).fill(-1);
		for (let i = 0; i < pairs.length; i++) {
			const bVal = pairs[i][0];
			let lo = 0;
			let hi = tailIdx.length;
			while (lo < hi) {
				const mid = (lo + hi) >> 1;
				if (pairs[tailIdx[mid]][0] < bVal) lo = mid + 1;
				else hi = mid;
			}
			if (lo > 0) prevAnchor[i] = tailIdx[lo - 1];
			tailIdx[lo] = i;
		}
		let cur = tailIdx.length > 0 ? tailIdx.at(-1) : -1;
		while (cur !== -1) {
			anchors.push(pairs[cur]);
			cur = prevAnchor[cur];
		}
		anchors.reverse();
	}

	let prevB = -1;
	let prevH = -1;
	for (const [b, h] of anchors) {
		const nonForkGap = [];
		for (let k = prevH + 1; k < h; k++) {
			if (!forkLines?.has(k + 1)) nonForkGap.push(k);
		}
		matchLineGapLcs(baseLines, prevB + 1, b, nonForkGap, headLines, outMap);
		outMap.set(h + 1, b + 1);
		prevB = b;
		prevH = h;
	}
	const tailNonForkGap = [];
	for (let k = prevH + 1; k < headLines.length; k++) {
		if (!forkLines?.has(k + 1)) tailNonForkGap.push(k);
	}
	matchLineGapLcs(baseLines, prevB + 1, baseLines.length, tailNonForkGap, headLines, outMap);
	return outMap;
}

function backendDesktopNeedsAst(repoFile) {
	const isTest = TEST_FILE_RE.test(repoFile);
	if (repoFile.startsWith('fluxer_api/src/')) return true;
	// Fork: test code anywhere, for `fork-test-sleep` only (tyne-chat/tyne#1019).
	if (isForkTestSleepCandidate(repoFile)) return true;
	if (!isTest && repoFile.startsWith('fluxer_common/js/fluxer-schema/src/domains/')) return true;
	if (!isTest && repoFile.startsWith('fluxer_desktop/src/')) return true;
	// Fork: other packages' sources, for `upstream-branding` only (tyne-chat/tyne#1018).
	if (!isTest && BRANDING_ONLY_PACKAGE_RE.test(repoFile)) return true;
	return false;
}

const BRANDING_ONLY_PACKAGE_RE =
	/^fluxer_common\/js\/(?!fluxer-schema\/src\/domains\/)[^/]+\/src\/.*\.(?:ts|tsx|mjs|js)$/;

/**
 * The `backend-desktop` rules that run on `repoFile`: only `fork-test-sleep` on test code outside the
 * API, and only `upstream-branding` in other packages.
 */
function backendDesktopRulesFor(repoFile, rules) {
	if (!repoFile.startsWith('fluxer_api/src/') && isForkTestSleepCandidate(repoFile)) {
		return new Set([...rules].filter((rule) => rule === 'fork-test-sleep'));
	}
	if (!repoFile.startsWith('fluxer_common/js/') || repoFile.startsWith('fluxer_common/js/fluxer-schema/src/domains/'))
		return rules;
	return new Set([...rules].filter((rule) => rule === 'upstream-branding'));
}

function isRuleEnabledForSweep(rule, sourceUnit, line, options) {
	const meta = MONOREPO_RULE_REGISTRY[rule];
	if (!meta) return true;
	const {
		isCssFile = false,
		isAllUnfiltered = false,
		explicitRules = false,
		explicitLinters = false,
		hasReviewedCss = false,
	} = options;

	if (!isAllUnfiltered || explicitRules || sourceUnit.unknownProvenance) return true;
	if (meta.forkOnlyInAllSweep && !explicitLinters && !sourceUnit.isForkLine(line)) {
		return false;
	}
	if (
		isCssFile &&
		meta.cssForkOnlyInAllSweep &&
		!(rule === 'px-lint' && explicitLinters) &&
		!hasReviewedCss &&
		!sourceUnit.isForkLine(line)
	) {
		return false;
	}
	return true;
}

function dedupeDiagnostics(list) {
	const seenKeys = new Set();
	const out = [];
	for (const d of list) {
		if (d.dedupeKey) {
			if (seenKeys.has(d.dedupeKey)) continue;
			seenKeys.add(d.dedupeKey);
		}
		out.push(d);
	}
	return out;
}

function runSinglePassOnSourceUnit(sourceUnit, options) {
	const {
		activeLinters,
		rulesByLinter = null,
		workspaceFacts = new WorkspaceFacts(),
		reviewed = null,
		isAllUnfiltered = false,
		explicitRules = false,
		explicitLinters = false,
		hasReviewedCss = false,
		skipDedupe = false,
		onParse,
	} = options;

	const diagnosticsByLinter = new Map();
	for (const linter of activeLinters) {
		diagnosticsByLinter.set(linter, []);
	}
	if (sourceUnit.isGenerated) {
		return {diagnosticsByLinter, parseCount: 0};
	}

	const effectiveReviewed = sourceUnit.unknownProvenance ? null : reviewed;
	const rulesFor = (linter) => rulesByLinter?.get(linter) ?? RULES_BY_LINTER[linter];
	const file = sourceUnit.displayFile;
	const repoFile = sourceUnit.repoFile;
	const isCssFile = file.endsWith('.css');
	const ranRulesByLinter = new Map();
	let activeDirectives = null;
	/** Hash of the code a finding on a line is reviewed against (`context-hash.mjs`); set once parsed. */
	let lineContextHasher = null;
	let nextSeq = 0;
	const suppressedDedupeKeys = new Set();
	const emittedDedupeKeys = new Set();

	const sweepOpts = {
		isCssFile,
		isAllUnfiltered,
		explicitRules,
		explicitLinters,
		hasReviewedCss,
	};

	const emitDiagnostic = (rawDiag) => {
		const list = diagnosticsByLinter.get(rawDiag.linter);
		if (!list) return false;
		if (!sourceUnit.isLineEnabled(rawDiag.line)) {
			return false;
		}

		// Consume matching inline directives before sweep scoping drops an upstream finding,
		// so valid ignores over upstream lines in fork-modified files never trigger [unused-ignore].
		const directives = activeDirectives ?? sourceUnit.getDirectives();
		const ignoreKinds = rawDiag.ignoreKinds ?? [];
		const ignoreLines = rawDiag.ignoreLines ?? [rawDiag.line];
		if (ignoreKinds.length > 0 && directives.consume(ignoreKinds, rawDiag.rule, ...ignoreLines)) {
			return false;
		}

		if (!isRuleEnabledForSweep(rawDiag.rule, sourceUnit, rawDiag.line, sweepOpts)) {
			return false;
		}

		const isFork = sourceUnit.isForkLine(rawDiag.line);
		if (!skipDedupe && rawDiag.dedupeKey) {
			if (!isFork && suppressedDedupeKeys.has(rawDiag.dedupeKey)) {
				return false;
			}
			if (emittedDedupeKeys.has(rawDiag.dedupeKey)) {
				return false;
			}
		}

		const catalogFile = rawDiag.linter === 'backend-desktop' ? repoFile : normalizeRepoRelPath(file, 'fluxer_app');
		const sourceLine = sourceUnit.sourceLineAt(rawDiag.line).trim();
		// Where no syntax tree says what is around the line, a rule can say it itself (`reviewedText`).
		const diagContextHash = lineContextHasher
			? lineContextHasher(rawDiag.line)
			: contextHash(rawDiag.reviewedText ?? sourceLine);
		if (
			effectiveReviewed?.matches({
				linter: rawDiag.linter,
				rule: rawDiag.rule,
				file: catalogFile,
				enclosing: rawDiag.enclosing ?? '',
				symbol: rawDiag.symbol,
				target: rawDiag.target,
				sourceLine,
				contextHash: diagContextHash,
				isForkLine: isFork,
			})
		) {
			if (!skipDedupe && rawDiag.dedupeKey && !isFork) {
				suppressedDedupeKeys.add(rawDiag.dedupeKey);
			}
			return false;
		}

		if (!skipDedupe && rawDiag.dedupeKey) {
			emittedDedupeKeys.add(rawDiag.dedupeKey);
		}
		list.push({
			linter: rawDiag.linter,
			rule: rawDiag.rule,
			file: rawDiag.linter === 'backend-desktop' ? repoFile : file,
			line: rawDiag.line,
			col: rawDiag.col ?? 1,
			seq: nextSeq++,
			enclosing: rawDiag.enclosing ?? '',
			symbol: rawDiag.symbol,
			target: rawDiag.target,
			dedupeKey: rawDiag.dedupeKey,
			catalogFile,
			sourceLine,
			contextHash: diagContextHash,
			isFork,
			message: rawDiag.message,
			formatted: rawDiag.formatted,
		});
		return true;
	};

	const emitDirectiveDiagnostics = () => {
		const directives = activeDirectives ?? sourceUnit.getDirectives();
		const directiveProblems = directives.collectDirectiveProblems({
			isLineEnabled: (ln) => sourceUnit.isLineEnabled(ln),
			isRuleEnabledForLine: (rule, ln) => isRuleEnabledForSweep(rule, sourceUnit, ln, sweepOpts),
			activeLinters,
			ranRulesByLinter,
			explicitRules,
			isCssFile,
		});
		for (const p of directiveProblems) {
			const diagFile = p.linter === 'backend-desktop' ? repoFile : file;
			const list = diagnosticsByLinter.get(p.linter);
			if (!list) continue;
			list.push({
				linter: p.linter,
				rule: p.rule,
				file: diagFile,
				line: p.line,
				col: p.col,
				seq: nextSeq++,
				enclosing: '',
				symbol: p.target,
				target: p.target,
				message: p.message,
				formatted: `${diagFile}:${p.line}:${p.col}: [${p.rule}] ${p.message}`,
			});
		}
	};

	// CSS sources (`.css` under `fluxer_app/src`).
	if (isCssFile) {
		if (!file.startsWith('src/')) {
			return {diagnosticsByLinter, parseCount: 0};
		}
		activeDirectives = sourceUnit.getDirectives();
		if (activeLinters.has('px')) {
			const pxRules = rulesFor('px');
			ranRulesByLinter.set('px', pxRules);
			runPxCssPass({sourceUnit, rules: pxRules, emit: emitDiagnostic});
		}
		if (activeLinters.has('device-media')) {
			const dmRules = rulesFor('device-media');
			ranRulesByLinter.set('device-media', dmRules);
			runDeviceMediaCssPass({sourceUnit, rules: dmRules, emit: emitDiagnostic});
		}
		if (activeLinters.has('web-safety')) {
			const wsRules = rulesFor('web-safety');
			const ranWs = new Set();
			if (
				wsRules.has('zoom-blind-viewport') &&
				(!isAllUnfiltered ||
					explicitRules ||
					hasReviewedCss ||
					sourceUnit.forkLines !== null ||
					sourceUnit.unknownProvenance)
			) {
				ranWs.add('zoom-blind-viewport');
			}
			// Fork: a CSS module's unread classes, on the fork's lines (tyne-chat/tyne#1213).
			if (wsRules.has('css-module-orphan-class')) ranWs.add('css-module-orphan-class');
			ranRulesByLinter.set('web-safety', ranWs);
			runWebSafetyCssPass({sourceUnit, rules: wsRules, workspaceFacts, emit: emitDiagnostic});
		}
		emitDirectiveDiagnostics();
		for (const list of diagnosticsByLinter.values()) sortDiagnostics(list);
		return {diagnosticsByLinter, parseCount: 0};
	}

	// Rust / Gleam / Proto sources, and the media proxy's C (`backend-desktop`).
	if (file.endsWith('.rs') || file.endsWith('.gleam') || file.endsWith('.proto') || isNativeShim(repoFile)) {
		if (!activeLinters.has('backend-desktop')) {
			return {diagnosticsByLinter, parseCount: 0};
		}
		activeDirectives = sourceUnit.getDirectives();
		const bdRules = rulesFor('backend-desktop');
		ranRulesByLinter.set('backend-desktop', bdRules);
		if (file.endsWith('.rs')) {
			const getBaselineSource = () => {
				if (options.isBaselinePass) return null;
				if (options.mergeBaseSource !== undefined && options.mergeBaseSource !== null) {
					return options.mergeBaseSource;
				}
				if (typeof options.getMergeBaseSource === 'function') {
					return options.getMergeBaseSource();
				}
				if (options.mergeBaseRef) {
					return readGitFilesAtRef(REPO_ROOT, options.mergeBaseRef, [repoFile]).get(repoFile) ?? null;
				}
				return null;
			};
			runBackendRustPass({sourceUnit, rules: bdRules, getBaselineSource, emit: emitDiagnostic});
		} else if (file.endsWith('.c')) {
			runNativeShimPass({sourceUnit, rules: bdRules, emit: emitDiagnostic});
		} else if (file.endsWith('.gleam')) {
			runBackendGleamPass({sourceUnit, rules: bdRules, emit: emitDiagnostic});
		} else {
			runBackendProtoPass({sourceUnit, rules: bdRules, emit: emitDiagnostic});
		}
		emitDirectiveDiagnostics();
		sortDiagnostics(diagnosticsByLinter.get('backend-desktop'));
		return {diagnosticsByLinter, parseCount: 0};
	}

	if (!SCRIPT_FILE_RE.test(file) || file.endsWith('.d.ts')) {
		return {diagnosticsByLinter, parseCount: 0};
	}

	// Determine which JS/TS passes apply to this file before parsing.
	// Fork: app tests reach here only for `fork-test-sleep`, never for the app's linters (tyne-chat/tyne#1019).
	const isAppScript = APP_SCRIPT_SOURCE_RE.test(file) && !APP_SKIPPED_RE.test(file);
	const wantString = isAppScript && activeLinters.has('string');
	const wantPx = isAppScript && activeLinters.has('px');
	const wantRenderFetch = isAppScript && activeLinters.has('render-fetch');
	const wantWebSafety = isAppScript && activeLinters.has('web-safety');
	const wantDeviceMedia = isAppScript && activeLinters.has('device-media');
	const wantBackendDesktop =
		activeLinters.has('backend-desktop') &&
		backendDesktopNeedsAst(repoFile) &&
		(repoFile.startsWith('fluxer_api/src/') ||
			!isForkTestSleepCandidate(repoFile) ||
			mayHoldTestSleep(sourceUnit.source));

	if (!wantString && !wantPx && !wantRenderFetch && !wantWebSafety && !wantBackendDesktop && !wantDeviceMedia) {
		return {diagnosticsByLinter, parseCount: 0};
	}

	if (wantString) ranRulesByLinter.set('string', rulesFor('string'));
	if (wantPx) ranRulesByLinter.set('px', rulesFor('px'));
	if (wantRenderFetch) ranRulesByLinter.set('render-fetch', rulesFor('render-fetch'));
	if (wantWebSafety) ranRulesByLinter.set('web-safety', rulesFor('web-safety'));
	if (wantDeviceMedia) ranRulesByLinter.set('device-media', rulesFor('device-media'));
	if (wantBackendDesktop) {
		ranRulesByLinter.set('backend-desktop', backendDesktopRulesFor(repoFile, rulesFor('backend-desktop')));
	}

	// Stage 3 + Stage 4: Single ESLint 10 `Linter` parse + shared TsModuleIR + single pass walk.
	const hostResult = runWithESLintTsHost(sourceUnit, {
		mobxStateModules: wantWebSafety ? workspaceFacts.getMobxStateModules() : undefined,
		onParse,
		createPasses(tsIR) {
			activeDirectives = tsIR.directives;
			lineContextHasher = createContextHasher(tsIR.sourceCode);
			const passes = [];
			if (wantString) {
				passes.push(createStringAstPass({tsIR, rules: rulesFor('string'), emit: emitDiagnostic}));
			}
			if (wantPx) {
				passes.push(createPxAstPass({tsIR, rules: rulesFor('px'), emit: emitDiagnostic}));
			}
			if (wantRenderFetch) {
				passes.push(createRenderFetchAstPass({tsIR, rules: rulesFor('render-fetch'), emit: emitDiagnostic}));
			}
			if (wantDeviceMedia) {
				passes.push(createDeviceMediaAstPass({tsIR, rules: rulesFor('device-media'), emit: emitDiagnostic}));
			}
			if (wantWebSafety) {
				passes.push(
					createWebSafetyAstPass({
						tsIR,
						rules: rulesFor('web-safety'),
						workspaceFacts,
						gitRef: options.gitRef ?? null,
						isBaselinePass: options.isBaselinePass === true,
						onUnpinnedBaselineLookup: options.onUnpinnedBaselineLookup ?? null,
						emit: emitDiagnostic,
					}),
				);
			}
			if (wantBackendDesktop) {
				passes.push(
					createBackendDesktopAstPass({
						tsIR,
						rules: backendDesktopRulesFor(repoFile, rulesFor('backend-desktop')),
						workspaceFacts,
						gitRef: options.gitRef ?? null,
						isBaselinePass: options.isBaselinePass === true,
						onUnpinnedBaselineLookup: options.onUnpinnedBaselineLookup ?? null,
						forkGuardedIpcChannels: workspaceFacts.getForkGuardedIpcChannels(),
						emit: emitDiagnostic,
					}),
				);
			}
			return passes;
		},
	});

	if (hostResult.parseError) {
		let firstLinter = 'backend-desktop';
		if (wantWebSafety) firstLinter = 'web-safety';
		else if (wantRenderFetch) firstLinter = 'render-fetch';
		else if (wantString) firstLinter = 'string';
		else if (wantPx) firstLinter = 'px';
		else if (wantDeviceMedia) firstLinter = 'device-media';
		const errPath = firstLinter === 'backend-desktop' ? repoFile : file;
		diagnosticsByLinter.get(firstLinter)?.push({
			linter: firstLinter,
			rule: 'parse-error',
			file: errPath,
			line: 1,
			col: 1,
			enclosing: '',
			target: errPath,
			message: `could not parse: ${hostResult.parseError}`,
			formatted: `${errPath}: could not parse: ${hostResult.parseError}`,
		});
		return {diagnosticsByLinter, parseCount: 1};
	}

	emitDirectiveDiagnostics();
	for (const list of diagnosticsByLinter.values()) sortDiagnostics(list);
	return {diagnosticsByLinter, parseCount: 1};
}

const DIRECTIVE_PROBLEM_RULES = new Set(['unscoped-ignore', 'unused-ignore', 'invalid-ignore']);

function baseSiteBudgetKey(baseLine, diag) {
	return `${baseLine}\0${diag.col ?? 1}\0${diag.linter}\0${diag.rule}\0${diag.symbol ?? ''}\0${diag.target ?? ''}`;
}

function applyReviewedAndDedupe(list, reviewed, unknownProvenance, baseReviewedBudget = null) {
	const effectiveReviewed = unknownProvenance ? null : reviewed;
	const suppressedDedupeKeys = new Set();
	const emittedDedupeKeys = new Set();
	const out = [];
	for (const diag of list) {
		const isDirective = DIRECTIVE_PROBLEM_RULES.has(diag.rule);
		if (!isDirective && diag.dedupeKey) {
			if (!diag.isFork && suppressedDedupeKeys.has(diag.dedupeKey)) {
				continue;
			}
			if (emittedDedupeKeys.has(diag.dedupeKey)) {
				continue;
			}
		}
		let eligibleBaseRuleKey = null;
		let eligibleForReviewed = !isDirective && !diag.isFork && Boolean(effectiveReviewed);
		if (eligibleForReviewed && baseReviewedBudget !== null) {
			const baseLine = baseReviewedBudget.headToBaseLine.get(diag.line);
			if (baseLine === undefined) {
				eligibleForReviewed = false;
			} else {
				eligibleBaseRuleKey = baseSiteBudgetKey(baseLine, diag);
				if ((baseReviewedBudget.baseRuleCountsByLine.get(eligibleBaseRuleKey) ?? 0) <= 0) {
					eligibleForReviewed = false;
				}
			}
		}
		if (
			eligibleForReviewed &&
			effectiveReviewed.matches({
				linter: diag.linter,
				rule: diag.rule,
				file: diag.catalogFile,
				enclosing: diag.enclosing ?? '',
				symbol: diag.symbol,
				target: diag.target,
				sourceLine: diag.sourceLine,
				contextHash: diag.contextHash,
				isForkLine: diag.isFork,
			})
		) {
			if (eligibleBaseRuleKey !== null) {
				const rem = baseReviewedBudget.baseRuleCountsByLine.get(eligibleBaseRuleKey) ?? 0;
				baseReviewedBudget.baseRuleCountsByLine.set(eligibleBaseRuleKey, rem - 1);
			}
			if (diag.dedupeKey && !diag.isFork) {
				suppressedDedupeKeys.add(diag.dedupeKey);
			}
			continue;
		}
		if (!isDirective && diag.dedupeKey) {
			emittedDedupeKeys.add(diag.dedupeKey);
		}
		out.push(diag);
	}
	return out;
}

/**
 * Runs active compiler-pipeline lint passes against a `SourceUnit`.
 * In `!all` git-diff mode on fork-modified upstream files with `mergeBase`, compares full-file
 * `HEAD` diagnostics against `mergeBase` lazily (reading & parsing `mergeBase` only when `HEAD`
 * reports a non-directive finding on a non-fork line) to catch regressions anchored on unmodified
 * upstream lines while subtracting pre-existing upstream findings.
 * @param {import('./source-unit.mjs').SourceUnit} sourceUnit
 * @param {{
 *   activeLinters: Set<string>;
 *   rulesByLinter?: Map<string, Set<string>>;
 *   workspaceFacts?: WorkspaceFacts;
 *   reviewed?: import('../fork-lint-reviewed.mjs').ReviewedLintCatalog | null;
 *   isAllUnfiltered?: boolean;
 *   explicitRules?: boolean;
 *   explicitLinters?: boolean;
 *   hasReviewedCss?: boolean;
 *   mergeBaseSource?: string | null;
 *   getMergeBaseSource?: (() => string | null) | null;
 *   onParse?: (displayFile: string) => void;
 * }} options
 * @returns {{
 *   problemsByLinter: Map<string, Array<string>>;
 *   diagnosticsByLinter: Map<string, Array<any>>;
 *   parseCount: number;
 * }}
 */
export function lintSourceUnitWithPipeline(sourceUnit, options) {
	const hasLazyBase = typeof options.getMergeBaseSource === 'function';
	const hasEagerBase = options.mergeBaseSource !== undefined && options.mergeBaseSource !== null;
	if (!options.isAllMode && (hasLazyBase || hasEagerBase) && sourceUnit.forkLines instanceof Set) {
		const headAllUnit = createSourceUnit({
			repoFile: sourceUnit.repoFile,
			displayFile: sourceUnit.displayFile,
			source: sourceUnit.source,
			lines: 'all',
			forkLines: sourceUnit.forkLines,
			unknownProvenance: sourceUnit.unknownProvenance,
		});

		const headRes = runSinglePassOnSourceUnit(headAllUnit, {
			...options,
			reviewed: null,
			isAllUnfiltered: false,
			skipDedupe: true,
		});

		let hasNonForkDiagnostic = false;
		for (const list of headRes.diagnosticsByLinter.values()) {
			for (const diag of list) {
				if (!headAllUnit.isForkLine(diag.line)) {
					hasNonForkDiagnostic = true;
					break;
				}
			}
			if (hasNonForkDiagnostic) break;
		}

		let mergeBaseSource = null;
		if (hasNonForkDiagnostic) {
			mergeBaseSource = hasLazyBase ? options.getMergeBaseSource() : options.mergeBaseSource;
		}

		const baseCounts = new Map();
		const baseRuleCountsByLine = new Map();
		let headToBaseLine = null;
		let baseUnit = null;
		if (mergeBaseSource !== null) {
			headToBaseLine = mapUnchangedHeadToBaseLines(mergeBaseSource, sourceUnit.source, sourceUnit.forkLines);
			baseUnit = createSourceUnit({
				repoFile: sourceUnit.repoFile,
				displayFile: sourceUnit.displayFile,
				source: mergeBaseSource,
				lines: 'all',
				forkLines: null,
			});
			let unpinnedBaselineCrossFileLookup = false;
			const baseRes = runSinglePassOnSourceUnit(baseUnit, {
				...options,
				reviewed: null,
				isAllUnfiltered: false,
				skipDedupe: true,
				gitRef: options.mergeBaseRef ?? null,
				isBaselinePass: true,
				onUnpinnedBaselineLookup: () => {
					unpinnedBaselineCrossFileLookup = true;
				},
				onParse: undefined,
			});
			for (const [linter, list] of baseRes.diagnosticsByLinter.entries()) {
				if (unpinnedBaselineCrossFileLookup && (linter === 'backend-desktop' || linter === 'web-safety')) {
					continue;
				}
				for (const diag of list) {
					const key = `${diag.line}\0${diag.col ?? 0}\0${diagnosticSignature(diag, baseUnit)}`;
					baseCounts.set(key, (baseCounts.get(key) ?? 0) + 1);
					if (!DIRECTIVE_PROBLEM_RULES.has(diag.rule)) {
						const ruleKey = baseSiteBudgetKey(diag.line, diag);
						baseRuleCountsByLine.set(ruleKey, (baseRuleCountsByLine.get(ruleKey) ?? 0) + 1);
					}
				}
			}
		} else if (hasNonForkDiagnostic && !hasEagerBase) {
			throw new Error(`Unable to read baseline blob for \`${sourceUnit.repoFile}\`.`);
		}

		const diagnosticsByLinter = new Map();
		const problemsByLinter = new Map();
		const baseReviewedBudget =
			baseUnit !== null && headToBaseLine !== null ? {headToBaseLine, baseRuleCountsByLine} : null;
		for (const [linter, list] of headRes.diagnosticsByLinter) {
			const kept = [];
			for (const diag of list) {
				if (headAllUnit.isForkLine(diag.line) || baseUnit === null || headToBaseLine === null) {
					kept.push(diag);
					continue;
				}
				const baseLine = headToBaseLine.get(diag.line);
				if (baseLine !== undefined) {
					const key = `${baseLine}\0${diag.col ?? 0}\0${diagnosticSignature(diag, headAllUnit)}`;
					const avail = baseCounts.get(key) ?? 0;
					if (avail > 0) {
						baseCounts.set(key, avail - 1);
						if (!DIRECTIVE_PROBLEM_RULES.has(diag.rule)) {
							const ruleKey = baseSiteBudgetKey(baseLine, diag);
							const rAvail = baseRuleCountsByLine.get(ruleKey) ?? 0;
							if (rAvail > 0) baseRuleCountsByLine.set(ruleKey, rAvail - 1);
						}
						continue;
					}
				}
				kept.push(diag);
			}
			const finalList = applyReviewedAndDedupe(
				kept,
				options.reviewed ?? null,
				sourceUnit.unknownProvenance,
				baseReviewedBudget,
			);
			diagnosticsByLinter.set(linter, finalList);
			problemsByLinter.set(
				linter,
				finalList.map((d) => d.formatted),
			);
		}
		return {diagnosticsByLinter, problemsByLinter, parseCount: headRes.parseCount};
	}

	const {diagnosticsByLinter, parseCount} = runSinglePassOnSourceUnit(sourceUnit, options);
	const problemsByLinter = new Map();
	for (const [linter, list] of diagnosticsByLinter) {
		const finalList = dedupeDiagnostics(list);
		diagnosticsByLinter.set(linter, finalList);
		problemsByLinter.set(
			linter,
			finalList.map((d) => d.formatted),
		);
	}
	return {problemsByLinter, diagnosticsByLinter, parseCount};
}

/**
 * Programmatic single-file helper backing `lint*Source` and `ForkLintPipeline.test.ts`.
 * @param {string} filePath
 * @param {string} source
 * @param {'all' | Set<number>} [lines]
 * @param {{
 *   linters?: Iterable<string>;
 *   rulesByLinter?: Map<string, Set<string>>;
 *   rules?: Set<string>;
 *   forkLines?: 'all' | Set<number> | null;
 *   mergeBaseSource?: string | null;
 *   mergeBaseRef?: string | null;
 *   mobxStateModules?: Set<string>;
 *   forkGuardedIpcChannels?: Set<string>;
 *   desktopModuleSources?: Map<string, string> | Record<string, string>;
 *   webModuleSources?: Map<string, string> | Record<string, string>;
 *   cssModuleSources?: Map<string, string> | Record<string, string>;
 *   protoMessagesMap?: Map<string, any>;
 *   baseProtoMessagesMap?: Map<string, any>;
 *   reviewed?: import('../fork-lint-reviewed.mjs').ReviewedLintCatalog | null | undefined;
 *   defaultPackage?: string;
 *   onParse?: (displayFile: string) => void;
 * }} [options]
 */
export function lintFileWithPipeline(filePath, source, lines = 'all', options = {}) {
	const linters = new Set(options.linters ?? ALL_MONOREPO_LINTERS);
	const normalizedDisplay = filePath.replace(/\\/g, '/');
	const defaultPkg =
		options.defaultPackage ?? (linters.size === 1 && linters.has('backend-desktop') ? '' : 'fluxer_app');
	const repoFile = normalizeRepoRelPath(normalizedDisplay, defaultPkg);
	const unit = createSourceUnit({
		repoFile,
		displayFile: normalizedDisplay,
		source,
		lines,
		forkLines: options.forkLines ?? (lines === 'all' ? null : lines),
	});
	const rulesByLinter = options.rulesByLinter ? new Map(options.rulesByLinter) : new Map();
	if (options.rules && linters.size === 1) {
		const [only] = [...linters];
		rulesByLinter.set(only, options.rules);
	}
	const workspaceFacts = new WorkspaceFacts({
		mobxStateModules: options.mobxStateModules,
		forkGuardedIpcChannels: options.forkGuardedIpcChannels,
		desktopModuleSources: options.desktopModuleSources,
		webModuleSources: options.webModuleSources,
		cssModuleSources: options.cssModuleSources,
		protoMessagesMap: options.protoMessagesMap,
		baseProtoMessagesMap: options.baseProtoMessagesMap,
	});

	const {problemsByLinter, diagnosticsByLinter, parseCount} = lintSourceUnitWithPipeline(unit, {
		activeLinters: linters,
		rulesByLinter,
		workspaceFacts,
		reviewed: options.reviewed ?? null,
		explicitRules: Boolean(options.rules || options.rulesByLinter),
		explicitLinters: linters.size < ALL_MONOREPO_LINTERS.length,
		mergeBaseSource: options.mergeBaseSource ?? null,
		mergeBaseRef: options.mergeBaseRef ?? null,
		onParse: options.onParse,
	});

	const problems = [];
	const diagnostics = [];
	for (const linter of linters) {
		problems.push(...(problemsByLinter.get(linter) ?? []));
		diagnostics.push(...(diagnosticsByLinter.get(linter) ?? []));
	}
	return {problems, problemsByLinter, diagnostics, diagnosticsByLinter, parseCount};
}

function optionValue(args, name, fallback) {
	const index = args.indexOf(name);
	return index === -1 ? fallback : args[index + 1];
}

function parseLintSelection(args, defaultLinters) {
	const rawLinters = optionValue(args, '--linter', '');
	const rawRules = optionValue(args, '--rule', '');

	let selectedLinters;
	if (rawLinters) {
		selectedLinters = new Set(
			rawLinters
				.split(',')
				.map((s) => s.trim())
				.filter(Boolean),
		);
		for (const l of selectedLinters) {
			if (!ALL_MONOREPO_LINTERS.includes(l)) {
				console.error(`Unknown linter: ${l}. Available: ${ALL_MONOREPO_LINTERS.join(', ')}`);
				process.exit(2);
			}
		}
	}

	const rulesByLinter = new Map();
	let inferredFromRules = null;
	if (rawRules) {
		const chosenRules = rawRules
			.split(',')
			.map((s) => s.trim())
			.filter(Boolean);
		inferredFromRules = new Set();
		for (const r of chosenRules) {
			const owner = RULE_OWNER.get(r);
			if (!owner || (selectedLinters && !selectedLinters.has(owner))) {
				const allowed = selectedLinters
					? [...selectedLinters].flatMap((l) => [...(VALID_RULE_NAMES[l] ?? [])])
					: [...RULE_OWNER.keys()];
				console.error(`Unknown rule: ${r}. Available: ${allowed.join(', ')}`);
				process.exit(2);
			}
			inferredFromRules.add(owner);
			if (!rulesByLinter.has(owner)) rulesByLinter.set(owner, new Set());
			rulesByLinter.get(owner).add(r);
		}
	}

	const activeLinters = selectedLinters ?? inferredFromRules ?? new Set(defaultLinters);
	return {
		activeLinters,
		rulesByLinter,
		explicitRules: Boolean(rawRules),
		explicitLinters: Boolean(rawLinters) || defaultLinters.length < ALL_MONOREPO_LINTERS.length,
	};
}

/**
 * Shared CLI entry point powering `fork-lint.mjs` and all 5 legacy wrapper scripts.
 * @param {ReadonlyArray<string>} argv
 * @param {{defaultLinters?: ReadonlyArray<string>; failureFooter?: string}} [config]
 */
export function runForkLintCli(argv = process.argv.slice(2), config = {}) {
	const defaultLinters = config.defaultLinters ?? ALL_MONOREPO_LINTERS;
	const {reviewedPath, includeReviewed, checkReviewed, updateReviewedHashes, restArgs} = extractReviewedCliArgs(argv);
	const auditJson = restArgs.includes('--audit-json');
	const explicitAll = restArgs.includes('--all') || auditJson || updateReviewedHashes;
	const all = explicitAll || checkReviewed;
	const upstream = optionValue(restArgs, '--upstream', 'upstream/main');
	const {activeLinters, rulesByLinter, explicitRules, explicitLinters} = parseLintSelection(restArgs, defaultLinters);

	const givenArgs = restArgs.filter(
		(arg, i, args) =>
			!arg.startsWith('--') && args[i - 1] !== '--upstream' && args[i - 1] !== '--rule' && args[i - 1] !== '--linter',
	);

	// In `--audit-json`, always load the reviewed catalog (never bypass via `--include-reviewed`).
	const catalog = loadReviewedCatalogOrExit(reviewedPath, {
		includeReviewed: auditJson || updateReviewedHashes ? false : includeReviewed,
		checkReviewed: checkReviewed || auditJson || updateReviewedHashes,
	});

	const hasReviewedCss = Boolean(catalog?.entries.some((e) => e.linter === 'web-safety' && e.file.endsWith('.css')));
	let targets;
	try {
		targets = discoverMonorepoTargets({
			repoRoot: REPO_ROOT,
			appDir: APP_DIR,
			upstream,
			all,
			activeLinters,
			givenArgs,
		});
	} catch (error) {
		console.error(error?.message ?? String(error));
		process.exit(2);
	}
	const workspaceFacts = new WorkspaceFacts({repoRoot: REPO_ROOT, appDir: APP_DIR});

	const allProblemsByLinter = new Map();
	for (const l of activeLinters) allProblemsByLinter.set(l, []);

	// Batch-read merge-base blobs on demand only when a modified file produces a non-fork finding.
	const mergeBaseCacheByRef = new Map();
	const pendingTargetsByRef = new Map();
	if (!all) {
		for (const target of targets) {
			if (target.changeKind === 'modified' && target.mergeBase) {
				if (!pendingTargetsByRef.has(target.mergeBase)) pendingTargetsByRef.set(target.mergeBase, []);
				pendingTargetsByRef.get(target.mergeBase).push(target.repoFile);
			}
		}
	}
	const getMergeBaseSourceForTarget = (target) => {
		const ref = target.mergeBase;
		if (!ref) return null;
		let cacheForRef = mergeBaseCacheByRef.get(ref);
		if (!cacheForRef) {
			cacheForRef = new Map();
			mergeBaseCacheByRef.set(ref, cacheForRef);
		}
		if (!cacheForRef.has(target.repoFile)) {
			const toRead = pendingTargetsByRef.has(ref)
				? [...new Set([...pendingTargetsByRef.get(ref), target.repoFile])]
				: [target.repoFile];
			pendingTargetsByRef.delete(ref);
			for (const [k, v] of readGitFilesAtRef(REPO_ROOT, ref, toRead)) {
				cacheForRef.set(k, v);
			}
		}
		const sourceText = cacheForRef.get(target.repoFile) ?? null;
		if (sourceText === null) {
			throw new Error(`Unable to read baseline blob ${ref}:${target.repoFile}.`);
		}
		return sourceText;
	};

	const anyUnknownProvenance = targets.some((t) => t.unknownProvenance);
	if ((checkReviewed || auditJson) && (anyUnknownProvenance || !isUpstreamRefResolvable(REPO_ROOT, upstream))) {
		console.error(`Cannot verify reviewed lint catalog without resolving upstream ref \`${upstream}\`.`);
		process.exit(2);
	}

	try {
		for (const target of targets) {
			const source = fs.readFileSync(target.absPath, 'utf8');
			const unit = createSourceUnit({
				repoFile: target.repoFile,
				displayFile: target.displayFile,
				source,
				lines: target.lines,
				forkLines: target.forkLines,
				unknownProvenance: target.unknownProvenance,
			});
			const hasDiffBaseline = !all && target.changeKind === 'modified' && Boolean(target.mergeBase);
			const hasRustHeaderBase =
				target.repoFile.endsWith('.rs') && target.changeKind === 'modified' && Boolean(target.mergeBase);
			const hasMergeBase = hasDiffBaseline || hasRustHeaderBase;
			const {problemsByLinter} = lintSourceUnitWithPipeline(unit, {
				activeLinters,
				rulesByLinter,
				workspaceFacts,
				reviewed: catalog,
				isAllMode: all,
				isAllUnfiltered: all && givenArgs.length === 0,
				explicitRules,
				explicitLinters,
				hasReviewedCss,
				mergeBaseRef: hasMergeBase ? target.mergeBase : null,
				getMergeBaseSource: hasMergeBase ? () => getMergeBaseSourceForTarget(target) : null,
			});
			for (const [linter, list] of problemsByLinter) {
				if (list.length > 0) allProblemsByLinter.get(linter).push(...list);
			}
		}
	} catch (error) {
		console.error(error?.message ?? String(error));
		process.exit(2);
	}

	const orderedLinters = ALL_MONOREPO_LINTERS.filter((l) => activeLinters.has(l));
	const allProblems = orderedLinters.flatMap((l) => allProblemsByLinter.get(l) ?? []);

	// Single-pass audit JSON output for automated audits (`--audit-json`).
	if (auditJson) {
		const {byLinter} = evaluateReviewedForLinters(catalog, orderedLinters, rulesByLinter);
		const lintersJson = {};
		for (const l of orderedLinters) {
			const stats = byLinter.get(l);
			lintersJson[l] = {
				violations: allProblemsByLinter.get(l) ?? [],
				staleReviewed: stats?.staleDescriptions ?? [],
				suppressed: stats?.suppressed ?? 0,
				entryCount: stats?.entryCount ?? 0,
			};
		}
		console.log(JSON.stringify({linters: lintersJson}));
		process.exit(0);
	}

	// Single-linter legacy wrapper or `--check-reviewed` without `--all`.
	if (checkReviewed && !explicitAll) {
		if (anyUnknownProvenance) {
			console.error(`Cannot verify reviewed lint catalog without resolving upstream ref \`${upstream}\`.`);
			process.exit(2);
		}
		if (orderedLinters.length === 1) {
			const only = orderedLinters[0];
			finishReviewedCheckOrNotes({
				linter: only,
				catalog,
				reviewedPath,
				checkReviewed: true,
				reportAllSummary: true,
				allFilesScanned: givenArgs.length === 0,
				rules: rulesByLinter.get(only) ?? null,
			});
		} else {
			if (!reviewedCatalogExists(reviewedPath)) {
				console.error(`Reviewed lint catalog \`${catalog.sourcePath}\` does not exist.`);
				process.exit(2);
			}
			const {byLinter, allStaleDescriptions} = evaluateReviewedForLinters(catalog, orderedLinters, rulesByLinter);
			if (allStaleDescriptions.length > 0) {
				for (const desc of allStaleDescriptions) {
					console.error(desc);
				}
				console.error(
					`\n${allStaleDescriptions.length} stale or count-mismatched reviewed entry/entries in \`${catalog.sourcePath}\`. Update entries to match current upstream code.`,
				);
				process.exit(1);
			}
			for (const l of orderedLinters) {
				const {entryCount, suppressed} = byLinter.get(l);
				console.log(
					`${catalog.sourcePath} (${l}): all ${entryCount} reviewed entry/entries matched (${suppressed} finding(s) suppressed).`,
				);
			}
			process.exit(0);
		}
	}

	// `--update-reviewed-hashes`: after re-checking the findings, record the hash of the code each
	// entry now names (tyne-chat/tyne#990). Entries that name nothing keep theirs and stay stale.
	if (updateReviewedHashes && catalog?.diskPath) {
		const {text, updated, ambiguous} = catalog.withUpdatedHashes();
		fs.writeFileSync(catalog.diskPath, formatCatalogue(text, catalog.diskPath));
		console.log(`${catalog.sourcePath}: recorded hashes for ${updated} entry/entries.`);
		if (ambiguous.length > 0) {
			for (const description of ambiguous) console.error(`Left as it was: ${description}`);
			console.error(
				`\n${ambiguous.length} entry/entries left as they were: a finding whose code changed is named by more than one of them, so which one it belongs to is for you to say. Check it, then set the right entry's \`hash\` by hand (tyne-chat/tyne#1198).`,
			);
			process.exit(1);
		}
		process.exit(0);
	}

	// `--all` combined with `--check-reviewed` verifies BOTH stale entries AND unreviewed violations.
	let hasStale = false;
	if (all && catalog) {
		if (checkReviewed) {
			if (anyUnknownProvenance) {
				console.error(`Cannot verify reviewed lint catalog without resolving upstream ref \`${upstream}\`.`);
				process.exit(2);
			}
			if (!reviewedCatalogExists(reviewedPath)) {
				console.error(`Reviewed lint catalog \`${catalog.sourcePath}\` does not exist.`);
				process.exit(2);
			}
			const {byLinter, allStaleDescriptions} = evaluateReviewedForLinters(catalog, orderedLinters, rulesByLinter);
			if (allStaleDescriptions.length > 0) {
				hasStale = true;
				for (const desc of allStaleDescriptions) {
					console.error(desc);
				}
				console.error(
					`\n${allStaleDescriptions.length} stale or count-mismatched reviewed entry/entries in \`${catalog.sourcePath}\`. Update entries to match current upstream code.`,
				);
			} else if (allProblems.length === 0) {
				for (const l of orderedLinters) {
					const {entryCount, suppressed} = byLinter.get(l);
					console.log(
						`${catalog.sourcePath} (${l}): all ${entryCount} reviewed entry/entries matched (${suppressed} finding(s) suppressed).`,
					);
				}
			}
		} else if (orderedLinters.length === 1) {
			const only = orderedLinters[0];
			finishReviewedCheckOrNotes({
				linter: only,
				catalog,
				reviewedPath,
				checkReviewed: false,
				reportAllSummary: true,
				allFilesScanned: givenArgs.length === 0,
				rules: rulesByLinter.get(only) ?? null,
			});
		} else {
			const {totalSuppressed, allStaleDescriptions} = evaluateReviewedForLinters(
				catalog,
				orderedLinters,
				rulesByLinter,
			);
			if (totalSuppressed > 0) {
				console.error(
					`Suppressed ${totalSuppressed} reviewed upstream finding(s) via ${catalog.sourcePath} (pass --include-reviewed to list all).`,
				);
			}
			if (givenArgs.length === 0 && allStaleDescriptions.length > 0) {
				console.error(
					`Note: ${allStaleDescriptions.length} reviewed entry/entries in \`${catalog.sourcePath}\` did not match expected count (run --check-reviewed to inspect).`,
				);
			}
		}
	}

	for (const problem of allProblems) console.log(problem);
	if (allProblems.length > 0) {
		const footer =
			config.failureFooter ??
			`\n${allProblems.length} fork lint violation(s). Fix the issue, add the domain's inline rule-scoped ignore comment with a reason on fork lines, or record reviewed upstream entries in \`fluxer_app/scripts/fork-lint-reviewed.json\`.`;
		console.error(typeof footer === 'function' ? footer(allProblems.length) : footer);
		process.exit(1);
	}
	if (hasStale) {
		process.exit(1);
	}
}

/**
 * The catalogue as the repository's Biome lays it out (one-line hash lists where they fit), so an
 * update changes only the hashes; the text as given when Biome is not installed (tyne-chat/tyne#1198).
 * @param {string} text
 * @param {string} diskPath
 */
function formatCatalogue(text, diskPath) {
	const biome = path.join(REPO_ROOT, 'node_modules', '.bin', 'biome');
	if (!fs.existsSync(biome)) return text;
	const formatted = spawnSync(biome, ['format', `--stdin-file-path=${path.relative(REPO_ROOT, diskPath)}`], {
		cwd: REPO_ROOT,
		input: text,
		encoding: 'utf8',
	});
	return formatted.status === 0 && formatted.stdout ? formatted.stdout : text;
}
