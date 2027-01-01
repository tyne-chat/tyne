// SPDX-License-Identifier: AGPL-3.0-or-later

// Fork: single source of truth for monorepo custom linter & rule metadata (tyne-chat/tyne#955).

export const ALL_MONOREPO_LINTERS = Object.freeze([
	'string',
	'px',
	'render-fetch',
	'web-safety',
	'backend-desktop',
	// Fork: phone or desktop design follows the device, not the window width (tyne-chat/tyne#1143).
	'device-media',
]);

/**
 * Canonical rule registry mapping each rule name to its owning linter and sweep metadata.
 * `forkOnlyInAllSweep`: skipped in unfiltered default `--all` / `--check-reviewed` / `--audit-json` sweeps,
 * but active in `--upstream` diff gates, single-file API calls, or explicit `--linter` / `--rule` runs.
 */
export const MONOREPO_RULE_REGISTRY = Object.freeze({
	'string-lint': Object.freeze({linter: 'string', forkOnlyInAllSweep: false, cssForkOnlyInAllSweep: false}),
	'px-lint': Object.freeze({linter: 'px', forkOnlyInAllSweep: true, cssForkOnlyInAllSweep: true}),
	'render-fetch': Object.freeze({linter: 'render-fetch', forkOnlyInAllSweep: false, cssForkOnlyInAllSweep: false}),
	'effect-no-deps-fetch': Object.freeze({
		linter: 'render-fetch',
		forkOnlyInAllSweep: false,
		cssForkOnlyInAllSweep: false,
	}),
	'missing-observer': Object.freeze({linter: 'web-safety', forkOnlyInAllSweep: false, cssForkOnlyInAllSweep: false}),
	'mobx-stale-memo': Object.freeze({linter: 'web-safety', forkOnlyInAllSweep: false, cssForkOnlyInAllSweep: false}),
	'uncaptured-timer': Object.freeze({linter: 'web-safety', forkOnlyInAllSweep: false, cssForkOnlyInAllSweep: false}),
	'effect-missing-cleanup': Object.freeze({
		linter: 'web-safety',
		forkOnlyInAllSweep: false,
		cssForkOnlyInAllSweep: false,
	}),
	'raw-web-storage': Object.freeze({linter: 'web-safety', forkOnlyInAllSweep: false, cssForkOnlyInAllSweep: false}),
	'web-upstream-branding': Object.freeze({
		linter: 'web-safety',
		forkOnlyInAllSweep: false,
		cssForkOnlyInAllSweep: false,
	}),
	'messages-untracked-read': Object.freeze({
		linter: 'web-safety',
		forkOnlyInAllSweep: false,
		cssForkOnlyInAllSweep: false,
	}),
	'zoom-blind-viewport': Object.freeze({
		linter: 'web-safety',
		forkOnlyInAllSweep: false,
		cssForkOnlyInAllSweep: true,
	}),
	// Fork: sizes that ignore the desktop app's zoom: Floating UI offsets in screen px, a canvas with no CSS size
	// (tyne-chat/tyne#1298, passes/web-safety-zoom.mjs).
	'zoom-blind-popover-offset': Object.freeze({
		linter: 'web-safety',
		forkOnlyInAllSweep: false,
		cssForkOnlyInAllSweep: false,
	}),
	'zoom-blind-canvas': Object.freeze({linter: 'web-safety', forkOnlyInAllSweep: false, cssForkOnlyInAllSweep: false}),
	// Fork: a text that calls this app Fluxer (tyne-chat/tyne#1401, passes/web-safety-app-name.mjs).
	'upstream-app-name': Object.freeze({linter: 'web-safety', forkOnlyInAllSweep: false, cssForkOnlyInAllSweep: false}),
	// Fork: a middle click that scrolls instead, on Windows (tyne-chat/tyne#1311, passes/web-safety-middle-click.mjs).
	'middle-click-scrolls': Object.freeze({
		linter: 'web-safety',
		forkOnlyInAllSweep: false,
		cssForkOnlyInAllSweep: false,
	}),
	// Fork: a class on the fork's lines of a CSS module that nothing reads, as when upstream moves the element the
	// fork's block styles into another component (tyne-chat/tyne#1213). Upstream's own unused classes are upstream's.
	'css-module-orphan-class': Object.freeze({
		linter: 'web-safety',
		forkOnlyInAllSweep: true,
		cssForkOnlyInAllSweep: true,
	}),
	// Fork: a CSS module read whose class name, written out or built at run time, matches none of the names the build
	// exports (camelCase only), as the activity log's `type_${kind}` did (tyne-chat/tyne#1215). Upstream's reads too.
	'css-module-unknown-class': Object.freeze({
		linter: 'web-safety',
		forkOnlyInAllSweep: false,
		cssForkOnlyInAllSweep: false,
	}),
	// Fork: a CSS module's class in a selector without `CSS.escape`, which matches nothing in a real build
	// (tyne-chat/tyne#1372, passes/web-safety-css-selector.mjs).
	'css-module-unescaped-selector': Object.freeze({
		linter: 'web-safety',
		forkOnlyInAllSweep: false,
		cssForkOnlyInAllSweep: false,
	}),
	'effect-async-stale-write': Object.freeze({
		linter: 'web-safety',
		forkOnlyInAllSweep: false,
		cssForkOnlyInAllSweep: false,
	}),
	'web-unbounded-parallel-io': Object.freeze({
		linter: 'web-safety',
		forkOnlyInAllSweep: false,
		cssForkOnlyInAllSweep: false,
	}),
	'synced-field-proto-parity': Object.freeze({
		linter: 'web-safety',
		forkOnlyInAllSweep: false,
		cssForkOnlyInAllSweep: false,
	}),
	'lexical-transform-ime-guard': Object.freeze({
		linter: 'web-safety',
		forkOnlyInAllSweep: false,
		cssForkOnlyInAllSweep: false,
	}),
	'lexical-dollar-and-pill-hygiene': Object.freeze({
		linter: 'web-safety',
		forkOnlyInAllSweep: false,
		cssForkOnlyInAllSweep: false,
	}),
	'web-persona-hygiene': Object.freeze({
		linter: 'web-safety',
		forkOnlyInAllSweep: false,
		cssForkOnlyInAllSweep: false,
	}),
	'non-atomic-index-write': Object.freeze({
		linter: 'backend-desktop',
		forkOnlyInAllSweep: false,
		cssForkOnlyInAllSweep: false,
	}),
	'zod-schema-trap': Object.freeze({
		linter: 'backend-desktop',
		forkOnlyInAllSweep: false,
		cssForkOnlyInAllSweep: false,
	}),
	'promise-race-timeout-leak': Object.freeze({
		linter: 'backend-desktop',
		forkOnlyInAllSweep: false,
		cssForkOnlyInAllSweep: false,
	}),
	'desktop-ipc-sender': Object.freeze({
		linter: 'backend-desktop',
		forkOnlyInAllSweep: false,
		cssForkOnlyInAllSweep: false,
	}),
	'desktop-window-safety': Object.freeze({
		linter: 'backend-desktop',
		forkOnlyInAllSweep: false,
		cssForkOnlyInAllSweep: false,
	}),
	'api-controller-hygiene': Object.freeze({
		linter: 'backend-desktop',
		forkOnlyInAllSweep: false,
		cssForkOnlyInAllSweep: false,
	}),
	'rust-async-blocking-fs': Object.freeze({
		linter: 'backend-desktop',
		forkOnlyInAllSweep: false,
		cssForkOnlyInAllSweep: false,
	}),
	// Fork: every place that stores a file where others can get it (tyne-chat/tyne#322, passes/api-file-store.mjs).
	'api-file-store': Object.freeze({
		linter: 'backend-desktop',
		forkOnlyInAllSweep: false,
		cssForkOnlyInAllSweep: false,
	}),
	// Fork: the media proxy's decoders and native jobs have a memory limit (tyne-chat/tyne#885, passes/native-job-memory.mjs).
	'native-decoder-limit': Object.freeze({
		linter: 'backend-desktop',
		forkOnlyInAllSweep: false,
		cssForkOnlyInAllSweep: false,
	}),
	'native-work-outside-job': Object.freeze({
		linter: 'backend-desktop',
		forkOnlyInAllSweep: false,
		cssForkOnlyInAllSweep: false,
	}),
	// Fork: a guard that is made and dropped where it was not wanted (tyne-chat/tyne#885, passes/rust-eager-guard.mjs).
	'rust-eager-guard': Object.freeze({
		linter: 'backend-desktop',
		forkOnlyInAllSweep: false,
		cssForkOnlyInAllSweep: false,
	}),
	'gleam-fork-test-sleep': Object.freeze({
		linter: 'backend-desktop',
		forkOnlyInAllSweep: false,
		cssForkOnlyInAllSweep: false,
	}),
	'upstream-branding': Object.freeze({
		linter: 'backend-desktop',
		forkOnlyInAllSweep: false,
		cssForkOnlyInAllSweep: false,
	}),
	// Fork: upstream's tests are upstream's to pace (tyne-chat/tyne#1019).
	'fork-test-sleep': Object.freeze({
		linter: 'backend-desktop',
		forkOnlyInAllSweep: true,
		cssForkOnlyInAllSweep: false,
	}),
	'unbounded-parallel-io': Object.freeze({
		linter: 'backend-desktop',
		forkOnlyInAllSweep: false,
		cssForkOnlyInAllSweep: false,
	}),
	'api-persona-and-message-hygiene': Object.freeze({
		linter: 'backend-desktop',
		forkOnlyInAllSweep: false,
		cssForkOnlyInAllSweep: false,
	}),
	'api-json-row-copy': Object.freeze({
		linter: 'backend-desktop',
		forkOnlyInAllSweep: false,
		cssForkOnlyInAllSweep: false,
	}),
	'desktop-build-channel-override': Object.freeze({
		linter: 'backend-desktop',
		forkOnlyInAllSweep: false,
		cssForkOnlyInAllSweep: false,
	}),
	'desktop-import-boundaries': Object.freeze({
		linter: 'backend-desktop',
		forkOnlyInAllSweep: false,
		cssForkOnlyInAllSweep: false,
	}),
	'proto-retired-fields': Object.freeze({
		linter: 'backend-desktop',
		forkOnlyInAllSweep: false,
		cssForkOnlyInAllSweep: false,
	}),
	'rust-fork-serde-default': Object.freeze({
		linter: 'backend-desktop',
		forkOnlyInAllSweep: false,
		cssForkOnlyInAllSweep: false,
	}),
	'markdown-fork-binary-tag-range': Object.freeze({
		linter: 'backend-desktop',
		forkOnlyInAllSweep: false,
		cssForkOnlyInAllSweep: false,
	}),
	// Fork: upstream's size media queries and breakpoints are checked too: a new one has to be
	// classified (tyne-chat/tyne#1143).
	'device-media-css': Object.freeze({linter: 'device-media', forkOnlyInAllSweep: false, cssForkOnlyInAllSweep: false}),
	'device-media-code': Object.freeze({linter: 'device-media', forkOnlyInAllSweep: false, cssForkOnlyInAllSweep: false}),
});

export const VALID_REVIEWED_LINTERS = new Set(ALL_MONOREPO_LINTERS);
export const MULTI_RULE_LINTERS = new Set(['web-safety', 'backend-desktop', 'render-fetch', 'device-media']);

export const RULES_BY_LINTER = Object.freeze(
	Object.fromEntries(
		ALL_MONOREPO_LINTERS.map((linter) => [
			linter,
			new Set(
				Object.entries(MONOREPO_RULE_REGISTRY)
					.filter(([, meta]) => meta.linter === linter)
					.map(([rule]) => rule),
			),
		]),
	),
);

export const VALID_RULE_NAMES = RULES_BY_LINTER;

export const RULE_OWNER = (() => {
	const map = new Map();
	for (const [rule, meta] of Object.entries(MONOREPO_RULE_REGISTRY)) {
		map.set(rule, meta.linter);
	}
	return map;
})();

export const ALL_STRING_RULES = RULES_BY_LINTER.string;
export const ALL_PX_RULES = RULES_BY_LINTER.px;
export const ALL_RENDER_FETCH_RULES = RULES_BY_LINTER['render-fetch'];
export const ALL_WEB_SAFETY_RULES = RULES_BY_LINTER['web-safety'];
export const ALL_BACKEND_DESKTOP_RULES = RULES_BY_LINTER['backend-desktop'];
export const ALL_DEVICE_MEDIA_RULES = RULES_BY_LINTER['device-media'];
