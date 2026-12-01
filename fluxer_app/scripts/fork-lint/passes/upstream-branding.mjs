// SPDX-License-Identifier: AGPL-3.0-or-later

// Fork: string literals naming an upstream (Fluxer) host or app ID send Tyne users to Fluxer. #541,
// #546, #558, #737, #875 and #1013 each came in with upstream code (tyne-chat/tyne#1018). Shared by
// `web-upstream-branding` (`web-safety`) and `upstream-branding` (`backend-desktop`).

/**
 * Upstream hosts with any subdomain, app IDs under `app.fluxer.`, the upstream GitHub org, and
 * Fluxer's Google Play and App Store listings.
 */
const UPSTREAM_BRANDING_RE =
	/(?<![a-z0-9-])(?:[a-z0-9-]+\.)*fluxer(?:status|static|usercontent)?\.(?:app|gg|dev|com|media|gift|tools)(?![a-z0-9-])|(?<![a-z0-9.-])app\.fluxer(?:\.[a-z0-9-]+)+|github\.com\/fluxerapp(?![a-z0-9-])|[?&]id=com\.fluxer(?:\.[a-z0-9_]+)*(?![a-z0-9_.])|apps\.apple\.com\/[^\s'"`]*id6761338365/gi;

/**
 * The distinct upstream hosts or IDs `text` names, lowercased.
 * @param {string} text
 * @returns {string[]}
 */
export function upstreamBrandingMatches(text) {
	if (!/fluxer|id6761338365/i.test(text)) return [];
	return [...new Set([...text.matchAll(UPSTREAM_BRANDING_RE)].map((m) => m[0].toLowerCase().replace(/^[?&]id=/, '')))];
}

/**
 * The text of a string literal, template chunk or JSX text node, or null for any other node, a
 * module specifier, or a literal type.
 * @param {any} node
 * @param {any} parent
 * @returns {string | null}
 */
export function brandingTextOf(node, parent) {
	let text = null;
	if (node.type === 'Literal' && typeof node.value === 'string') text = node.value;
	else if (node.type === 'TemplateElement') text = node.value?.cooked ?? node.value?.raw ?? null;
	else if (node.type === 'JSXText') text = node.value;
	if (text === null) return null;
	const isSpecifier =
		((parent?.type === 'ImportDeclaration' ||
			parent?.type === 'ExportNamedDeclaration' ||
			parent?.type === 'ExportAllDeclaration' ||
			parent?.type === 'ImportExpression') &&
			parent.source === node) ||
		parent?.type === 'TSLiteralType' ||
		parent?.type === 'TSExternalModuleReference';
	return isSpecifier ? null : text;
}

/**
 * Message for one upstream host or ID found in code.
 * @param {string} host
 */
export function upstreamBrandingMessage(host) {
	return `\`${host}\` names an upstream (Fluxer) host or ID, so it can send Tyne users to Fluxer (use the instance's own endpoints or Tyne's, or record why it is right; tyne-chat/tyne#1018)`;
}
