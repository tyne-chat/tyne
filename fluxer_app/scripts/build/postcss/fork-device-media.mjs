// SPDX-License-Identifier: AGPL-3.0-or-later

// Fork: phone or desktop design follows the device, never the window width (tyne-chat/tyne#1143).
//
// Upstream's CSS switches some rules to phone styling with width media queries, so a narrow
// desktop window got phone styles: chat headings shrank at 768 px (tyne-chat/tyne#1051). The fork
// decides phone or desktop by the device alone: `<html>` has the class `mobile-layout` on phones
// and tablets, and never on a computer, whatever its width (`features/ui/state/MobileLayout.ts`).
//
// `fork-device-media.json` lists, per CSS file, the rules inside width media queries and what each
// is for. Upstream also asks for the window's size with container queries on `app-viewport`, the
// root element (`html { container: app-viewport / size }` in `globals.css`, in rem so they follow
// the app zoom); those count as width media queries here, and the catalogue spells them with the
// container's name: `app-viewport (max-width: 48rem)`.
// - `device`: phone (or desktop) design. This plugin moves the rule out of its media query and puts
//   it under the device class instead, at the same place in the file. The selector gains no
//   specificity (`:where`), so it wins and loses against the same rules as before.
// - `window`: keeps content fitting a narrow or short window (the desktop app has no minimum
//   width, tyne-chat/tyne#232). It stays as upstream wrote it.
// Upstream's files stay untouched, so the nightly rebase has nothing of ours to conflict with. The
// `device-media` lint (`scripts/fork-lint.mjs`) keeps the catalogue complete: a width query it does
// not list, or whose rule changed since it was classified, fails the check until someone looks.

import {readFileSync, statSync} from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const FORK_DEVICE_MEDIA_APP_ROOT = path.resolve(HERE, '../../..');
export const FORK_DEVICE_MEDIA_CATALOGUE = path.join(HERE, 'fork-device-media.json');

const DEVICE_CLASS = 'mobile-layout';
const ROOT_TOKEN_RE = /^(:root|html)(?![\w-])/i;

/** Media query text as the catalogue spells it: whitespace collapsed, lower case. */
export function normalizeMedia(params) {
	return params.replace(/\s+/g, ' ').trim().toLowerCase();
}

/** A selector as the catalogue spells it: whitespace collapsed. */
export function normalizeSelector(selector) {
	return selector.replace(/\s+/g, ' ').trim();
}

/** Key of a rule inside a media query: the query and the rule's selector (for media nested in a rule, that rule's). */
export function deviceMediaKey(media, selector) {
	return `${normalizeMedia(media)} | ${normalizeSelector(selector)}`;
}

/** A media query that depends on the window's size or shape. */
export const SIZE_MEDIA_RE = /\b(?:width|height|aspect-ratio|orientation)\b/i;

/** A container query on the root element, which is the window (`app-viewport`); other containers are an element's own size. */
export const WINDOW_CONTAINER_RE = /^app-viewport\b/i;

/** An at-rule that asks for the window's size: a size media query, or a size query on the `app-viewport` container. */
export function isWindowSizeQuery(node) {
	if (node?.type !== 'atrule') return false;
	if (node.name === 'media') return SIZE_MEDIA_RE.test(node.params);
	return node.name === 'container' && WINDOW_CONTAINER_RE.test(node.params.trim()) && SIZE_MEDIA_RE.test(node.params);
}

/** A catalogue query as the stylesheet writes it: `@media (…)` or `@container app-viewport (…)`. */
export function windowQueryText(media) {
	return `${WINDOW_CONTAINER_RE.test(media.trim()) ? '@container' : '@media'} ${media}`;
}

/**
 * Every rule inside a size media query or window container query, as the catalogue keys it: the query, the rule's selector
 * (for a query nested in a rule, that rule's), and the source text the lint hashes. Children that
 * are not rules (an at-rule inside the query) come back with `selector` naming them, so the
 * catalogue has to classify them too.
 * @param {import('postcss').Root} root
 * @returns {Array<{media: string; selector: string; line: number; text: string; nested: boolean}>}
 */
export function collectSizeMediaRules(root) {
	const out = [];
	root.walkAtRules((atRule) => {
		if (!isWindowSizeQuery(atRule)) return;
		const line = (node) => node.source?.start?.line ?? 1;
		if (atRule.parent?.type === 'rule') {
			out.push({
				media: atRule.params,
				selector: atRule.parent.selector,
				line: line(atRule),
				text: atRule.toString(),
				nested: true,
			});
			return;
		}
		for (const child of atRule.nodes ?? []) {
			if (child.type === 'comment' || (child.type === 'atrule' && (child.name === 'media' || isWindowSizeQuery(child))))
				continue;
			const selector =
				child.type === 'rule' ? child.selector : `@${child.name ?? child.type} ${child.params ?? ''}`.trim();
			out.push({media: atRule.params, selector, line: line(child), text: child.toString(), nested: false});
		}
	});
	return out;
}

function wrapGlobal(text, isModule) {
	return isModule ? `:global(${text})` : text;
}

/** Selector text for "on this device", with no specificity of its own. */
function deviceCondition(on, isModule) {
	const cls = wrapGlobal(`.${DEVICE_CLASS}`, isModule);
	return on === 'mobile' ? `:where(:root${cls})` : `:where(:root:not(${cls}))`;
}

/** The same condition, to append to a compound that already selects the root (`:root`, `html`). */
function deviceRootSuffix(on, isModule) {
	const cls = wrapGlobal(`.${DEVICE_CLASS}`, isModule);
	return on === 'mobile' ? `:where(${cls})` : `:where(:not(${cls}))`;
}

/**
 * Rewrites one selector of a rule moved out of a media query so that it applies on the device
 * `on` ('mobile' or 'desktop') only.
 * @returns {string}
 */
export function rewriteSelectorForDevice(selector, on, isModule) {
	const trimmed = selector.trim();
	const root = ROOT_TOKEN_RE.exec(trimmed);
	if (root) {
		return `${root[1]}${deviceRootSuffix(on, isModule)}${trimmed.slice(root[1].length)}`;
	}
	if (/^:global\b/i.test(trimmed) || trimmed.startsWith('&')) {
		// A global class first may sit on <html> itself (a theme or platform class), where a
		// descendant condition would never match; `&` has no meaning outside a rule.
		throw new Error(
			`fork-device-media: cannot place "${trimmed}" under the device class; convert this rule by hand or mark it "window"`,
		);
	}
	return `${deviceCondition(on, isModule)} ${trimmed}`;
}

/**
 * The catalogue's JSON as a lookup.
 * @returns {Map<string, Map<string, {kind: string; on?: string}>>} file (relative to fluxer_app, with `/`) → rule key → entry
 */
export function deviceMediaCatalogueFromJson(data) {
	const byFile = new Map();
	for (const [cssFile, entries] of Object.entries(data.files ?? {})) {
		const byKey = new Map();
		for (const entry of entries) {
			if (entry.kind === 'device' && entry.on !== 'mobile' && entry.on !== 'desktop') {
				throw new Error(
					`fork-device-media: ${cssFile} "${entry.selector}": a device entry needs "on": "mobile" or "desktop"`,
				);
			}
			byKey.set(deviceMediaKey(entry.media, entry.selector), entry);
		}
		byFile.set(cssFile, byKey);
	}
	return byFile;
}

export function loadDeviceMediaCatalogue(file = FORK_DEVICE_MEDIA_CATALOGUE) {
	return deviceMediaCatalogueFromJson(JSON.parse(readFileSync(file, 'utf8')));
}

function convertTopLevelMedia(atRule, byKey, isModule) {
	// Split the block into runs of rules that stay in the query and rules that move out, so
	// everything keeps its place in the file.
	const media = atRule.params;
	const pieces = [];
	let kept = null;
	for (const child of [...atRule.nodes]) {
		const entry = child.type === 'rule' ? byKey.get(deviceMediaKey(media, child.selector)) : undefined;
		if (entry?.kind === 'device' && entry.properties) {
			// Only some declarations are phone or desktop design (`properties`); the others keep a
			// narrow window usable and stay in the query.
			const only = new Set(entry.properties);
			const staying = child.clone();
			staying.each((node) => {
				if (node.type === 'decl' && only.has(node.prop)) node.remove();
			});
			const moved = child.clone();
			moved.each((node) => {
				if (node.type !== 'decl' || !only.has(node.prop)) node.remove();
			});
			moved.selectors = child.selectors.map((selector) => rewriteSelectorForDevice(selector, entry.on, isModule));
			if (!kept) {
				kept = atRule.clone({nodes: []});
				pieces.push(kept);
			}
			kept.append(staying);
			kept = null;
			pieces.push(moved);
		} else if (entry?.kind === 'device') {
			kept = null;
			const moved = child.clone();
			moved.selectors = child.selectors.map((selector) => rewriteSelectorForDevice(selector, entry.on, isModule));
			// `(max-width: 840px) and (pointer: coarse)`: the size part follows the device, the rest stays.
			pieces.push(entry.andMedia ? atRule.clone({params: entry.andMedia, nodes: []}).append(moved) : moved);
			if (entry.orMedia) {
				// `(pointer: coarse), (max-width: 767px)`: the size half follows the device, the other
				// half stays a query of its own.
				pieces.push(atRule.clone({params: entry.orMedia, nodes: []}).append(child.clone()));
			}
		} else {
			if (!kept) {
				kept = atRule.clone({nodes: []});
				pieces.push(kept);
			}
			kept.append(child.clone());
		}
	}
	if (pieces.length === 1 && pieces[0].type === 'atrule') return;
	atRule.replaceWith(...pieces);
}

function convertNestedMedia(atRule, parentSelector, byKey, isModule, Rule) {
	// `.a { @media (…) { decls } }`: the declarations apply to `.a`, so the query becomes a nested
	// rule `<device condition> &`, which the nesting plugin turns into `<device condition> .a`.
	const entry = byKey.get(deviceMediaKey(atRule.params, parentSelector));
	if (entry?.kind !== 'device') return;
	if (entry.properties) {
		throw new Error(
			`fork-device-media: "properties" is only supported for rules inside a query, not a query nested in "${parentSelector}"`,
		);
	}
	const parentIsRoot = atRule.parent.selectors.every((selector) => ROOT_TOKEN_RE.test(selector.trim()));
	const selector = parentIsRoot
		? `&${deviceRootSuffix(entry.on, isModule)}`
		: `${deviceCondition(entry.on, isModule)} &`;
	const {before, between, after, semicolon} = atRule.raws;
	const rule = new Rule({selector, raws: {before, between: between ?? ' ', after, semicolon}, source: atRule.source});
	rule.append(...atRule.nodes.map((node) => node.clone()));
	const placed = entry.andMedia ? atRule.clone({params: entry.andMedia, nodes: []}).append(rule) : rule;
	if (entry.orMedia) {
		atRule.replaceWith(placed, atRule.clone({params: entry.orMedia}));
	} else {
		atRule.replaceWith(placed);
	}
}

/**
 * @param {{catalogue?: Map<string, Map<string, {kind: string; on?: string}>>; appRoot?: string}} [options]
 */
export function forkDeviceMedia(options = {}) {
	const appRoot = options.appRoot ?? FORK_DEVICE_MEDIA_APP_ROOT;
	let loaded = options.catalogue ?? null;
	let loadedMtime = -1;
	const catalogue = () => {
		if (options.catalogue) return options.catalogue;
		// Read again when it changes, so a dev server picks up a newly classified rule.
		const mtime = statSync(FORK_DEVICE_MEDIA_CATALOGUE).mtimeMs;
		if (mtime !== loadedMtime) {
			loaded = loadDeviceMediaCatalogue();
			loadedMtime = mtime;
		}
		return loaded;
	};
	return {
		postcssPlugin: 'fork-device-media',
		Once(root, {Rule, result}) {
			const from = root.source?.input?.file;
			if (!from) return;
			if (!options.catalogue) {
				// Every stylesheet depends on the catalogue: a new entry may name any of them.
				result.messages.push({
					type: 'dependency',
					plugin: 'fork-device-media',
					file: FORK_DEVICE_MEDIA_CATALOGUE,
					parent: from,
				});
			}
			const relative = path.relative(appRoot, from).split(path.sep).join('/');
			const byKey = catalogue().get(relative);
			if (!byKey) return;
			const isModule = from.endsWith('.module.css');
			const medias = [];
			root.walkAtRules((atRule) => {
				if (atRule.name === 'media' || isWindowSizeQuery(atRule)) medias.push(atRule);
			});
			for (const atRule of medias) {
				if (atRule.parent?.type === 'rule') {
					convertNestedMedia(atRule, atRule.parent.selector, byKey, isModule, Rule);
				} else {
					convertTopLevelMedia(atRule, byKey, isModule);
				}
			}
		},
	};
}
forkDeviceMedia.postcss = true;

export default forkDeviceMedia;
