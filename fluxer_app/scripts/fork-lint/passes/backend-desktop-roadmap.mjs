// SPDX-License-Identifier: AGPL-3.0-or-later

// Fork: Stage 4 roadmap rules for `backend-desktop` (tyne-chat/tyne#983), covering
// TypeScript (`fluxer_api`, `fluxer_desktop`, `@fluxer/schema`), Protobuf (`fluxer_common/js/fluxer-schema/proto`),
// and Rust (`fluxer_messages`, `fluxer_common/js/fluxer-markdown-parser`, and inline test module ordering).

import {parseProtoMessages, TEST_FILE_RE} from '../discovery.mjs';
import {
	getStrictImmutableConstInit,
	identName,
	isCoreFunctionNode,
	isFunctionNode,
	logicalParent,
	resolveSameFileCallableFromIdentifier,
	resolveScopeVariable,
	spanEnd,
	spanStart,
	traverseAst,
	unwrapTsExpr,
} from '../ir-ts.mjs';
import {maskRustCommentsAndLiterals} from '../source-unit.mjs';

const NON_IDENTITY_BUILD_CHANNEL_TABLES = new Set(['CHANNEL_LOG_LEVELS', 'CHANNEL_PACKAGE_ORIGINS', 'ICON_DIR_NAMES']);
const IDENTITY_TABLE_NAME_RE =
	/(?:APP_NAME|PRODUCT_NAME|BUNDLE_ID|ENTRY_ID|SESSION_TOKEN|VELOPACK|MODEL_ID|CLSID|GUID|PROTOCOL|STORAGE_?DIR|FLAGS_CONFIG|APP_URL|DOWNLOAD_PAGE_URL)/i;
const DEFER_OR_EVENT_CALL_RE =
	/^(?:setTimeout|setInterval|setImmediate|queueMicrotask|requestAnimationFrame|nextTick|then|catch|finally|on|once|off|addListener|addEventListener|subscribe|enqueue|queue|schedule|defer|dispatch|emit|publish|retry|postLater|delay)$/;
const SYNC_ARRAY_CB_METHODS = new Set(['forEach', 'map', 'filter', 'find', 'some', 'every', 'flatMap', 'reduce']);
const PROMISE_CHAIN_METHODS = new Set(['then', 'catch', 'finally']);

const ALLOWED_IMAGE_SOURCE_FILES = new Set([
	'fluxer_api/src/api/persona/PersonaExportService.ts',
	'fluxer_api/src/api/persona/PersonaImportPlanner.ts',
	'fluxer_api/src/api/persona/PersonaService.ts',
	'fluxer_api/src/api/persona/PersonaRepository.ts',
	'fluxer_api/src/api/persona/IPersonaRepository.ts',
	'fluxer_api/src/api/persona/PersonaImageSourceStore.ts',
]);
const ALLOWED_PERSONA_SERVICE_IMAGE_METHODS = new Set(['previewImport', 'applyImport']);

// Fork code that stores a picture under the account's own keys (`prepareAssetUpload` with `entityType: 'user'`), by
// file and enclosing function. Upstream's asset deletion queue deletes such a key when the account's own picture
// changes, unless `fluxer_api/src/api/persona/PersonaAssetReferences.ts` finds the hash where this code keeps it
// (tyne-chat/tyne#377). A new place joins the list once that check covers it.
const ACCOUNT_KEY_PICTURE_STORES = new Set([
	// Persona avatars and banners: persona rows.
	'fluxer_api/src/api/user/controllers/ForkUserAccountRoutes.ts#handlePersonaAvatarUpload',
	'fluxer_api/src/api/user/controllers/ForkUserAccountRoutes.ts#handlePersonaBannerUpload',
	// Pictures imported from links (PluralKit, Tyne zips): persona rows and the display tag icon.
	'fluxer_api/src/api/persona/PersonaAvatarImporter.ts#storePersonaImage',
	// Discord history import: placeholder accounts' own rows and persona rows.
	'fluxer_api/src/api/discord_import/ImportPlan.ts#uploadAvatar',
]);

/** Whether an upload's options (an object, or a const naming one) say `entityType: 'user'`, directly or by a const. */
function storesUnderAccountKeys(optionsNode, sourceCode) {
	let options = unwrapTsExpr(optionsNode);
	if (options?.type === 'Identifier') options = getStrictImmutableConstInit(options, sourceCode);
	if (options?.type !== 'ObjectExpression') return false;
	for (const prop of options.properties ?? []) {
		if (prop.type !== 'Property' || prop.computed || identName(prop.key) !== 'entityType') continue;
		let value = unwrapTsExpr(prop.value);
		if (value?.type === 'Identifier') value = getStrictImmutableConstInit(value, sourceCode);
		return value?.type === 'Literal' && value.value === 'user';
	}
	return false;
}

const isJsonCall = (node, method) =>
	node?.type === 'CallExpression' &&
	unwrapTsExpr(node.callee)?.type === 'MemberExpression' &&
	identName(unwrapTsExpr(node.callee).object) === 'JSON' &&
	identName(unwrapTsExpr(node.callee).property) === method;

/** Whether a text comes from `JSON.stringify` in the same function or file: directly, through text methods, a plain
 * function, a template or a condition, or a variable any of whose values does. */
function comesFromStringify(node, sourceCode, seen = new Set()) {
	const u = unwrapTsExpr(node);
	if (!u || seen.has(u)) return false;
	seen.add(u);
	const from = (n) => comesFromStringify(n, sourceCode, seen);
	switch (u.type) {
		case 'CallExpression': {
			if (isJsonCall(u, 'stringify')) return true;
			const callee = unwrapTsExpr(u.callee);
			// `JSON.stringify(row).replaceAll(...)`. A method's arguments are not followed: `cache.get(JSON.stringify(key))`
			// is a lookup.
			if (callee?.type === 'MemberExpression') return from(callee.object);
			return callee?.type === 'Identifier' && (u.arguments ?? []).some(from);
		}
		case 'ChainExpression':
			return from(u.expression);
		case 'AwaitExpression':
			return from(u.argument);
		case 'ConditionalExpression':
			return from(u.consequent) || from(u.alternate);
		case 'LogicalExpression':
		case 'BinaryExpression':
			return from(u.left) || from(u.right);
		case 'TemplateLiteral':
			return u.expressions.some(from);
		case 'Identifier':
			return (resolveScopeVariable(sourceCode, u)?.references ?? []).some((r) => r.isWrite() && from(r.writeExpr));
		default:
			return false;
	}
}

const MESSAGE_REWRITE_EXEMPT_FILES = new Set([
	'fluxer_api/src/api/channel/repositories/MessageRepository.ts',
	'fluxer_api/src/api/channel/repositories/message/MessageDataRepository.ts',
	'fluxer_api/src/api/channel/repositories/message/MessageAuthorRepository.ts',
	'fluxer_api/src/api/channel/services/message/MessagePersistenceService.ts',
	'fluxer_api/src/api/channel/services/message/MessageWriteLock.ts',
]);

const RETIRED_SYNCED_PREFS_TAGS = new Set([120, 121, 122, 123, 124, 125]);
const RETIRED_ACCESSIBILITY_TAGS = new Set([66, 67, 68]);

const DIRECT_HTTP_METHOD_RE = /^(?:get|post|put|patch|delete|head|request|fetch)$/;
const DIRECT_HTTP_OBJ_RE = /^(?:http|rest|undici|axios|httpClient|apiClient)$/i;
const STORAGE_IO_METHOD_RE = /^(?:putObject|deleteObject|headObject|getObject|copyObject|uploadObject|probe\w*)$/;
const ATTACHMENT_PROBE_METHOD_RE = /^(?:isExplicitStoredMedia|classifyStoredMedia|probe\w*|fetchMetadata)$/;
const REPO_ITEM_MUTATION_RE = /^(?:create|update|delete|remove|upsert)(?!(?:All|Many|Batch)\b)[A-Z0-9_]*/;
const BOUNDED_SLICE_LIMIT = 10;
const CONTROLLER_OPENAPI_SCHEMA_FIELDS = new Set([
	'responseSchema',
	'acceptedResponseSchema',
	'requestSchema',
	'requestFormSchema',
]);
const ORDERED_PIN_AND_MSG_TABLES = new Map([
	['Messages', ['channel_id', 'bucket', 'message_id']],
	['ChannelPins', ['channel_id', 'pinned_timestamp', 'message_id']],
	['PinnedMessages', ['channel_id', 'message_id']],
]);

function exprIsBoundedSlice(recvNode, sourceCode) {
	const u = unwrapTsExpr(recvNode);
	if (
		u?.type === 'CallExpression' &&
		u.callee?.type === 'MemberExpression' &&
		!u.callee.computed &&
		u.callee.property?.type === 'Identifier' &&
		u.callee.property.name === 'slice' &&
		u.arguments?.length === 2
	) {
		const a0 = unwrapTsExpr(u.arguments[0]);
		const a1 = unwrapTsExpr(u.arguments[1]);
		if (a0?.type === 'Literal' && a0.value === 0 && a1?.type === 'Literal' && typeof a1.value === 'number') {
			return a1.value >= 0 && a1.value <= BOUNDED_SLICE_LIMIT;
		}
		if (a0?.type === 'Literal' && a0.value === 0 && a1?.type === 'Identifier' && sourceCode) {
			const v = resolveScopeVariable(sourceCode, a1);
			if (v && !v.references.some((r) => !r.init && r.isWrite())) {
				for (const def of v.defs ?? []) {
					if (def.type === 'Variable' && def.node?.init) {
						const init = unwrapTsExpr(def.node.init);
						if (init?.type === 'Literal' && typeof init.value === 'number') {
							return init.value >= 0 && init.value <= BOUNDED_SLICE_LIMIT;
						}
					}
				}
			}
		}
	}
	return false;
}

function resolveImmutableArrayExprFromArg(argNode, sourceCode) {
	const u = unwrapTsExpr(argNode);
	if (u?.type !== 'Identifier' || !sourceCode) return u;
	const v = resolveScopeVariable(sourceCode, u);
	if (!v) return u;
	if (v.references.some((r) => !r.init && r.isWrite())) return u;
	for (const def of v.defs ?? []) {
		if (def.type === 'Variable' && def.node?.init) {
			return unwrapTsExpr(def.node.init);
		}
	}
	return u;
}

function classifyBackendMemberIoCall(recvName, method) {
	if (!recvName || !method) return null;
	if (DIRECT_HTTP_OBJ_RE.test(recvName) && DIRECT_HTTP_METHOD_RE.test(method)) {
		return `${recvName}.${method}()`;
	}
	if (/attachment(?:Processing)?Service/i.test(recvName) && ATTACHMENT_PROBE_METHOD_RE.test(method)) {
		return `${recvName}.${method}()`;
	}
	if (/storage(?:Service)?|s3/i.test(recvName) && STORAGE_IO_METHOD_RE.test(method)) {
		return `${recvName}.${method}()`;
	}
	if (/(?:Repository|Repo)$/.test(recvName) && REPO_ITEM_MUTATION_RE.test(method) && !method.startsWith('bulkDelete')) {
		return `${recvName}.${method}()`;
	}
	return null;
}

function collectEnclosingClassMethods(node, parentMap) {
	let anc = parentMap.get(node) ?? node.parent;
	while (anc && anc.type !== 'ClassBody') anc = parentMap.get(anc) ?? anc.parent;
	if (anc?.type !== 'ClassBody') return null;
	const methods = new Map();
	for (const el of anc.body ?? []) {
		if (
			(el.type === 'MethodDefinition' || el.type === 'PropertyDefinition') &&
			!el.computed &&
			el.key?.type === 'Identifier'
		) {
			const valFn = unwrapTsExpr(el.value);
			if (isFunctionNode(valFn)) {
				methods.set(el.key.name, valFn);
			}
		}
	}
	return methods;
}

function findUnboundedBackendIoInMapCallback(mapCallbackNode, sourceCode, methodDefsByName, visitedFns = new Set()) {
	let found = null;
	const root = mapCallbackNode.body ?? mapCallbackNode;
	// Concise arrow returning an uninvoked closure (`id => () => fetch(id)`) performs no immediate I/O during `.map`.
	if (isFunctionNode(root)) return null;
	traverseAst(root, (n) => {
		if (found) return false;
		if (n !== root && isFunctionNode(n)) return false;
		if (n.type !== 'CallExpression') return undefined;
		const callee = unwrapTsExpr(n.callee);
		if (isFunctionNode(callee) && !visitedFns.has(callee)) {
			visitedFns.add(callee);
			const sub = findUnboundedBackendIoInMapCallback(callee, sourceCode, methodDefsByName, visitedFns);
			if (sub) {
				found = sub;
				return false;
			}
		}
		if (
			callee?.type === 'MemberExpression' &&
			!callee.computed &&
			callee.property?.type === 'Identifier' &&
			PROMISE_CHAIN_METHODS.has(callee.property.name)
		) {
			for (const arg of n.arguments ?? []) {
				const cb = unwrapTsExpr(arg);
				if (isFunctionNode(cb) && !visitedFns.has(cb)) {
					visitedFns.add(cb);
					const sub = findUnboundedBackendIoInMapCallback(cb, sourceCode, methodDefsByName, visitedFns);
					if (sub) {
						found = sub;
						return false;
					}
				}
			}
		}
		if (callee?.type === 'Identifier') {
			if (callee.name === 'fetch') {
				found = 'fetch()';
				return false;
			}
			const helper = sourceCode ? resolveSameFileCallableFromIdentifier(callee, sourceCode) : null;
			if (helper && !visitedFns.has(helper)) {
				visitedFns.add(helper);
				const sub = findUnboundedBackendIoInMapCallback(helper, sourceCode, methodDefsByName, visitedFns);
				if (sub) {
					found = sub;
					return false;
				}
			}
		}
		if (callee?.type === 'MemberExpression' && !callee.computed && callee.property?.type === 'Identifier') {
			const method = callee.property.name;
			const obj = unwrapTsExpr(callee.object);
			if (obj?.type === 'ThisExpression' && methodDefsByName?.has(method)) {
				const helper = methodDefsByName.get(method);
				if (helper && !visitedFns.has(helper)) {
					visitedFns.add(helper);
					const sub = findUnboundedBackendIoInMapCallback(helper, sourceCode, methodDefsByName, visitedFns);
					if (sub) {
						found = sub;
						return false;
					}
				}
			}
			let recvName = '';
			if (obj?.type === 'Identifier') {
				recvName = obj.name;
			} else if (obj?.type === 'MemberExpression' && !obj.computed && obj.property?.type === 'Identifier') {
				recvName = obj.property.name;
			}
			const ioHit = classifyBackendMemberIoCall(recvName, method);
			if (ioHit) {
				found = ioHit;
				return false;
			}
		}
		return undefined;
	});
	return found;
}

function isNullOrUndefinedExpr(expr) {
	const u = unwrapTsExpr(expr);
	if (!u) return true;
	if (u.type === 'Literal' && u.value === null) return true;
	if (u.type === 'Identifier' && u.name === 'undefined') return true;
	return false;
}

function offsetToLineCol(text, offset) {
	const clamped = Math.max(0, Math.min(offset, text.length));
	const line = text.slice(0, clamped).split('\n').length;
	const lastNl = text.lastIndexOf('\n', clamped - 1);
	const col = clamped - lastNl;
	return {line, col};
}

function findMatchingCloseBrace(text, openIdx) {
	let depth = 1;
	let p = openIdx + 1;
	while (p < text.length && depth > 0) {
		if (text[p] === '{') depth++;
		else if (text[p] === '}') depth--;
		p++;
	}
	return depth === 0 ? p - 1 : -1;
}

function parseSerdeAttrFlags(attrLinesText) {
	let hasDefaultOrSkip = false;
	let hasCustomDeserializer = false;
	// Strip quoted strings before scanning keys so `rename = "default"` never counts as `default`.
	const noStrings = attrLinesText.replace(/"(?:\\.|[^"\\])*"/g, '""');
	for (const serdeMatch of noStrings.matchAll(/#\[\s*serde\s*\(([\s\S]*?)\)\s*\]/g)) {
		for (const rawItem of serdeMatch[1].split(',')) {
			const item = rawItem.trim();
			if (!item) continue;
			const keyMatch = /^([A-Za-z_][A-Za-z0-9_]*)\b/.exec(item);
			if (!keyMatch) continue;
			const key = keyMatch[1];
			if (key === 'default' || key === 'skip' || key === 'skip_deserializing') {
				hasDefaultOrSkip = true;
			} else if (key === 'deserialize_with' || key === 'with') {
				hasCustomDeserializer = true;
			}
		}
	}
	return {hasDefaultOrSkip, hasCustomDeserializer};
}

function baselineFieldHasCustomWithoutDefault(baseSrc, baseMasked, structName, itemKind, fieldName) {
	if (!baseSrc || !baseMasked) return false;
	const scanBody = (openBrace, closeBrace) => {
		const bRaw = baseSrc.slice(openBrace + 1, closeBrace);
		const bMask = baseMasked.slice(openBrace + 1, closeBrace);
		const bLines = bRaw.split('\n');
		const mLines = bMask.split('\n');
		let pAttr = '';
		let depth = 0;
		for (let i = 0; i < bLines.length; i++) {
			const m = mLines[i].trim();
			const r = bLines[i];
			if (!m) continue;
			if (m.startsWith('#[') || depth > 0) {
				pAttr += `\n${r}`;
				depth += (m.match(/\[/g)?.length ?? 0) - (m.match(/\]/g)?.length ?? 0);
				if (depth < 0) depth = 0;
				continue;
			}
			const fm = /^(?:pub(?:\([^)]*\))?\s+)?([a-z_][a-z0-9_]*)\s*:\s*(.+?)\s*,?\s*$/.exec(m);
			if (fm) {
				if (fm[1] === fieldName) {
					const flags = parseSerdeAttrFlags(pAttr);
					return !flags.hasDefaultOrSkip && flags.hasCustomDeserializer;
				}
				pAttr = '';
				depth = 0;
			} else {
				pAttr = '';
				depth = 0;
			}
		}
		return false;
	};
	if (itemKind === 'enum' && structName.includes('::')) {
		const [enumName, variantName] = structName.split('::');
		const escapedEnum = enumName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
		const enumRe = new RegExp(`\\benum\\s+${escapedEnum}\\b[^{]*\\{`, 'g');
		for (const em of baseMasked.matchAll(enumRe)) {
			const bOpen = baseMasked.indexOf('{', em.index);
			const bClose = bOpen === -1 ? -1 : findMatchingCloseBrace(baseMasked, bOpen);
			if (bClose === -1) continue;
			const enumBody = baseMasked.slice(bOpen + 1, bClose);
			for (const vSpan of splitTopLevelEnumVariants(bOpen + 1, enumBody)) {
				let tStart = vSpan.start;
				while (tStart < vSpan.end && /\s/.test(baseMasked[tStart])) tStart++;
				const varM = baseMasked.slice(tStart, vSpan.end);
				const vb = varM.indexOf('{');
				if (vb === -1) continue;
				const vc = findMatchingCloseBrace(baseMasked, tStart + vb);
				if (vc === -1 || vc > vSpan.end) continue;
				const head = varM.slice(0, vb).trim();
				const vm = /([A-Za-z_][A-Za-z0-9_]*)\s*$/.exec(head);
				if (vm && vm[1] === variantName) {
					if (scanBody(tStart + vb, vc)) return true;
				}
			}
		}
		return false;
	}
	const escapedName = structName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
	const structRe = new RegExp(`\\bstruct\\s+${escapedName}\\b[^{;]*\\{`, 'g');
	for (const sm of baseMasked.matchAll(structRe)) {
		const bOpen = baseMasked.indexOf('{', sm.index);
		const bClose = bOpen === -1 ? -1 : findMatchingCloseBrace(baseMasked, bOpen);
		if (bClose !== -1 && scanBody(bOpen, bClose)) return true;
	}
	return false;
}

function inspectRustStructFieldsForDefault({
	structName,
	itemKind = 'struct',
	openBrace,
	closeBrace,
	itemHeaderStart,
	source,
	masked,
	sourceUnit,
	getBaselineMasked,
	getBaselineSource,
	file,
	emit,
}) {
	const startLine = offsetToLineCol(source, itemHeaderStart).line;
	const endLine = offsetToLineCol(source, closeBrace).line;
	const linesArr = source.split('\n');
	let allForkLines = sourceUnit.changeKind === 'added';
	if (!allForkLines) {
		allForkLines = true;
		for (let ln = startLine; ln <= endLine; ln++) {
			const trimmed = linesArr[ln - 1]?.trim() ?? '';
			if (!trimmed) continue;
			// A new fork struct/enum directly adjacent to an upstream item can share its closing `}` line in git diffs.
			if (ln === endLine && /^[}\],;]+$/.test(trimmed)) continue;
			if (!sourceUnit.isForkLine(ln)) {
				allForkLines = false;
				break;
			}
		}
	}
	if (allForkLines && sourceUnit.changeKind !== 'added' && typeof getBaselineMasked === 'function') {
		const baseMasked = getBaselineMasked();
		if (baseMasked) {
			if (itemKind === 'enum' && structName.includes('::')) {
				const [enumName, variantName] = structName.split('::');
				const escapedEnum = enumName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
				const escapedVariant = variantName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
				const enumRe = new RegExp(`\\benum\\s+${escapedEnum}\\b[^{]*\\{`, 'g');
				for (const em of baseMasked.matchAll(enumRe)) {
					const bOpen = baseMasked.indexOf('{', em.index);
					const bClose = bOpen === -1 ? -1 : findMatchingCloseBrace(baseMasked, bOpen);
					if (bClose !== -1) {
						const enumBaseBody = baseMasked.slice(bOpen + 1, bClose);
						for (const vSpan of splitTopLevelEnumVariants(0, enumBaseBody)) {
							const seg = enumBaseBody.slice(vSpan.start, vSpan.end).trim();
							let pos = 0;
							while (pos < seg.length) {
								while (pos < seg.length && /\s/.test(seg[pos])) pos++;
								if (seg.startsWith('#[', pos)) {
									let d = 0;
									pos++;
									for (; pos < seg.length; pos++) {
										if (seg[pos] === '[') d++;
										else if (seg[pos] === ']') {
											d--;
											if (d === 0) {
												pos++;
												break;
											}
										}
									}
									continue;
								}
								break;
							}
							const vHead = seg.slice(pos).split('{', 1)[0].split('(', 1)[0].split('=', 1)[0];
							if (new RegExp(`\\b${escapedVariant}\\b`).test(vHead)) {
								allForkLines = false;
								break;
							}
						}
					}
					if (!allForkLines) break;
				}
			} else {
				const escapedName = structName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
				const declKind = itemKind === 'enum' ? 'enum' : 'struct';
				if (new RegExp(`\\b${declKind}\\s+${escapedName}\\b`).test(baseMasked)) {
					allForkLines = false;
				}
			}
		}
	}
	if (allForkLines) return;

	const headerAttrs = parseSerdeAttrFlags(source.slice(itemHeaderStart, openBrace));
	if (headerAttrs.hasDefaultOrSkip) return;

	const bodyRaw = source.slice(openBrace + 1, closeBrace);
	const bodyMasked = masked.slice(openBrace + 1, closeBrace);
	const bodyStartLine = source.slice(0, openBrace + 1).split('\n').length;
	const bodyLines = bodyRaw.split('\n');
	const maskedLines = bodyMasked.split('\n');

	let pendingAttrSrc = '';
	let pendingAttrHasForkLine = false;
	let attrBracketDepth = 0;
	for (let idx = 0; idx < bodyLines.length; idx++) {
		const ln = bodyStartLine + idx;
		const mLine = maskedLines[idx].trim();
		const rLine = bodyLines[idx];
		if (!mLine) {
			continue;
		}
		if (mLine.startsWith('#[') || attrBracketDepth > 0) {
			pendingAttrSrc += `\n${rLine}`;
			if (sourceUnit.isForkLine(ln)) pendingAttrHasForkLine = true;
			attrBracketDepth += (mLine.match(/\[/g)?.length ?? 0) - (mLine.match(/\]/g)?.length ?? 0);
			if (attrBracketDepth < 0) attrBracketDepth = 0;
			continue;
		}
		const fieldDeclMatch = /^(?:pub(?:\([^)]*\))?\s+)?([a-z_][a-z0-9_]*)\s*:\s*(.+?)\s*,?\s*$/.exec(mLine);
		if (fieldDeclMatch) {
			const fieldName = fieldDeclMatch[1];
			const fieldType = fieldDeclMatch[2].trim();
			const isOptionType = /^(?:(?:core|std)::option::)?Option\s*</.test(fieldType);
			const fieldAttrs = parseSerdeAttrFlags(pendingAttrSrc);
			const needsDefault = !fieldAttrs.hasDefaultOrSkip && (!isOptionType || fieldAttrs.hasCustomDeserializer);
			let attrOnlyCustomOption = pendingAttrHasForkLine && isOptionType && fieldAttrs.hasCustomDeserializer;
			if (
				attrOnlyCustomOption &&
				!sourceUnit.isForkLine(ln) &&
				typeof getBaselineSource === 'function' &&
				typeof getBaselineMasked === 'function'
			) {
				if (
					baselineFieldHasCustomWithoutDefault(
						getBaselineSource(),
						getBaselineMasked(),
						structName,
						itemKind,
						fieldName,
					)
				) {
					attrOnlyCustomOption = false;
				}
			}
			if ((sourceUnit.isForkLine(ln) || attrOnlyCustomOption) && needsDefault) {
				const col = bodyLines[idx].indexOf(fieldName) + 1;
				const reason = isOptionType
					? '`Option<T>` with custom `deserialize_with`/`with` still requires `#[serde(default)]` when field is absent'
					: 'lacks `#[serde(default)]`';
				const message = `fork-added field \`${structName}.${fieldName}\` on \`Deserialize\` type ${reason} (breaks rolling NATS/stored-row deserialization; \`fluxer_messages/AGENTS.md\`)`;
				emit({
					linter: 'backend-desktop',
					rule: 'rust-fork-serde-default',
					line: ln,
					col: Math.max(1, col),
					enclosing: structName,
					symbol: `${structName}.${fieldName}`,
					target: fieldName,
					message,
					formatted: `${file}:${ln}:${Math.max(1, col)}: [rust-fork-serde-default] ${message}`,
					ignoreKinds: ['safety-lint-ignore'],
				});
			}
			pendingAttrSrc = '';
			pendingAttrHasForkLine = false;
			attrBracketDepth = 0;
		} else {
			pendingAttrSrc = '';
			pendingAttrHasForkLine = false;
			attrBracketDepth = 0;
		}
	}
}

function splitTopLevelEnumVariants(bodyStartOffset, enumBodyMasked) {
	const variants = [];
	let paren = 0;
	let bracket = 0;
	let brace = 0;
	let angle = 0;
	let segStart = 0;
	for (let i = 0; i < enumBodyMasked.length; i++) {
		const c = enumBodyMasked[i];
		const next = enumBodyMasked[i + 1];
		if ((c === '-' || c === '=') && next === '>') {
			i++;
			continue;
		}
		if (c === '<') angle++;
		else if (c === '>' && angle > 0) angle--;
		else if (c === '(') paren++;
		else if (c === ')' && paren > 0) paren--;
		else if (c === '[') bracket++;
		else if (c === ']' && bracket > 0) bracket--;
		else if (c === '{') brace++;
		else if (c === '}' && brace > 0) brace--;
		else if (c === ',' && paren === 0 && bracket === 0 && brace === 0 && angle === 0) {
			variants.push({start: bodyStartOffset + segStart, end: bodyStartOffset + i});
			segStart = i + 1;
		}
	}
	if (segStart < enumBodyMasked.length) {
		variants.push({start: bodyStartOffset + segStart, end: bodyStartOffset + enumBodyMasked.length});
	}
	return variants;
}

/**
 * Checks `.proto` files under `fluxer_common/js/fluxer-schema/proto/` for reuse of the fork's retired field numbers.
 */
export function runBackendProtoPass({sourceUnit, rules, emit}) {
	if (!rules.has('proto-retired-fields')) return;
	const file = sourceUnit.repoFile;
	if (!file.startsWith('fluxer_common/js/fluxer-schema/proto/') || !file.endsWith('.proto')) return;

	const messages = parseProtoMessages(sourceUnit.source, file);
	for (const msg of new Set(messages.values())) {
		for (const f of msg.wireFields) {
			const srcLine = sourceUnit.sourceLineAt(f.line);
			const is64BitProtoType = /\b(?:double|fixed64|sfixed64)\b/.test(srcLine);
			let violation = null;
			if (msg.name === 'SyncedPreferences' && RETIRED_SYNCED_PREFS_TAGS.has(f.number)) {
				violation = `field \`${msg.name}.${f.protoName} = ${f.number}\` reuses retired fork tag ${f.number} stripped by \`RetiredSyncedPreferenceFields.ts\` (tyne-chat/tyne#125, #127)`;
			} else if (
				msg.name === 'AccessibilitySettings' &&
				RETIRED_ACCESSIBILITY_TAGS.has(f.number) &&
				(sourceUnit.isForkLine(f.line) || is64BitProtoType)
			) {
				violation = `field \`${msg.name}.${f.protoName} = ${f.number}\` reuses retired 64-bit fork tag ${f.number} stripped by \`RetiredSyncedPreferenceFields.ts\` (tyne-chat/tyne#125, #127)`;
			}
			// A field on a `reserved` number or name is left to `buf`, which refuses it at both gates
			// (`@fluxer/schema generate`; tyne-chat/tyne#990).
			if (violation) {
				emit({
					linter: 'backend-desktop',
					rule: 'proto-retired-fields',
					line: f.line,
					col: f.col,
					enclosing: msg.name,
					symbol: `${msg.name}.${f.protoName}`,
					target: String(f.number),
					message: violation,
					formatted: `${file}:${f.line}:${f.col}: [proto-retired-fields] ${violation}`,
					ignoreKinds: ['safety-lint-ignore'],
				});
			}
		}
	}
}

/**
 * Checks Rust roadmap rules (`rust-fork-serde-default`, `markdown-fork-binary-tag-range`) using
 * `MaskedBracedIR`. Clippy's own `items_after_test_module` needs no rule here (tyne-chat/tyne#990).
 */
export function runBackendRustRoadmapPass({sourceUnit, rules, getBaselineSource = null, emit}) {
	const file = sourceUnit.repoFile;
	if (!file.endsWith('.rs')) return;
	const {source} = sourceUnit;
	const {masked} = sourceUnit.getMaskedIR('rust');

	// 1. rust-fork-serde-default (structs and enum struct-variants in fluxer_messages/src/)
	if (rules.has('rust-fork-serde-default') && file.startsWith('fluxer_messages/src/')) {
		let cachedBaselineMasked;
		const getBaselineMasked = () => {
			if (cachedBaselineMasked !== undefined) return cachedBaselineMasked;
			const baseSrc = typeof getBaselineSource === 'function' ? getBaselineSource() : null;
			cachedBaselineMasked = typeof baseSrc === 'string' ? maskRustCommentsAndLiterals(baseSrc) : null;
			return cachedBaselineMasked;
		};
		const deriveItemRe =
			/#\[\s*derive\s*\(([^)]*\bDeserialize\b[^)]*)\)\s*\](?:\s*#\[[^\]]*\])*\s*(?:pub(?:\([^)]*\))?\s+)?(struct|enum)\s+([A-Za-z_][A-Za-z0-9_]*)\s*(?:<[^>]*>)?\s*\{/g;
		for (const m of masked.matchAll(deriveItemRe)) {
			const kind = m[2];
			const itemName = m[3];
			const openBrace = masked.indexOf('{', m.index + m[0].length - 1);
			const closeBrace = openBrace === -1 ? -1 : findMatchingCloseBrace(masked, openBrace);
			if (closeBrace === -1) continue;

			if (kind === 'struct') {
				inspectRustStructFieldsForDefault({
					structName: itemName,
					itemKind: 'struct',
					openBrace,
					closeBrace,
					itemHeaderStart: m.index,
					source,
					masked,
					sourceUnit,
					getBaselineMasked,
					getBaselineSource,
					file,
					emit,
				});
			} else {
				// `enum` with named-field struct variants (e.g. `pub enum MessageRequest`).
				const enumAttrs = parseSerdeAttrFlags(source.slice(m.index, openBrace));
				if (enumAttrs.hasDefaultOrSkip) continue;
				const enumBody = masked.slice(openBrace + 1, closeBrace);
				for (const vSpan of splitTopLevelEnumVariants(openBrace + 1, enumBody)) {
					let trimStart = vSpan.start;
					while (trimStart < vSpan.end && /\s/.test(masked[trimStart])) trimStart++;
					const varMasked = masked.slice(trimStart, vSpan.end);
					const varBrace = varMasked.indexOf('{');
					if (varBrace === -1) continue;
					const varClose = findMatchingCloseBrace(masked, trimStart + varBrace);
					if (varClose === -1 || varClose > vSpan.end) continue;
					const headerBeforeBrace = varMasked.slice(0, varBrace);
					const varNameMatch = /([A-Za-z_][A-Za-z0-9_]*)\s*$/.exec(headerBeforeBrace.trim());
					if (!varNameMatch) continue;
					inspectRustStructFieldsForDefault({
						structName: `${itemName}::${varNameMatch[1]}`,
						itemKind: 'enum',
						openBrace: trimStart + varBrace,
						closeBrace: varClose,
						itemHeaderStart: trimStart,
						source,
						masked,
						sourceUnit,
						getBaselineMasked,
						getBaselineSource,
						file,
						emit,
					});
				}
			}
		}
	}

	// 2. markdown-fork-binary-tag-range (constants + literal write discriminants / read arms)
	if (
		rules.has('markdown-fork-binary-tag-range') &&
		file === 'fluxer_common/js/fluxer-markdown-parser/rust/src/binary.rs'
	) {
		const reportedLines = new Set();
		const emitTagViolation = (line, col, symbol, valStr, valNum) => {
			if (reportedLines.has(line)) return;
			reportedLines.add(line);
			const message = `fork markdown binary tag \`${symbol} = ${valStr}\` (${valNum}) must count down from \`255\` (\`240..=255\`), never taking upstream sequential values (tyne-chat/tyne#135)`;
			emit({
				linter: 'backend-desktop',
				rule: 'markdown-fork-binary-tag-range',
				line,
				col,
				enclosing: '',
				symbol,
				target: valStr,
				message,
				formatted: `${file}:${line}:${col}: [markdown-fork-binary-tag-range] ${message}`,
				ignoreKinds: ['safety-lint-ignore'],
			});
		};

		const constRe = /\bconst\s+([A-Z0-9_]+)\s*:\s*u8\s*=\s*(0x[0-9a-fA-F]+|\d+)\s*;/g;
		for (const m of masked.matchAll(constRe)) {
			const constName = m[1];
			const val = m[2].startsWith('0x') ? Number.parseInt(m[2].slice(2), 16) : Number(m[2]);
			const {line, col} = offsetToLineCol(masked, m.index);
			const isForkConst = /FORK|PERSONA/i.test(constName) || sourceUnit.isForkLine(line);
			if (isForkConst && (val < 240 || val > 255)) {
				emitTagViolation(line, col, constName, m[2], val);
			}
		}

		// Inspect literal discriminants inside write_node/write_mention arms and read_node/read_mention match arms.
		const fnRe = /\bfn\s+(write_node|write_mention|read_node|read_mention)\s*\(/g;
		for (const fm of masked.matchAll(fnRe)) {
			const fnName = fm[1];
			const openBrace = masked.indexOf('{', fm.index);
			const closeBrace = openBrace === -1 ? -1 : findMatchingCloseBrace(masked, openBrace);
			if (closeBrace === -1) continue;
			const fnMasked = masked.slice(openBrace + 1, closeBrace);
			if (fnName.startsWith('write_')) {
				const extractWriteDiscriminantPushes = (fnBodyMasked, fnBodyOffset) => {
					const found = [];
					const matchRe = /\bmatch\s+[^{]+\{/g;
					for (const mm of fnBodyMasked.matchAll(matchRe)) {
						const mOpen = mm.index + mm[0].length - 1;
						const mClose = findMatchingCloseBrace(fnBodyMasked, mOpen);
						if (mClose === -1) continue;
						const mBody = fnBodyMasked.slice(mOpen + 1, mClose);
						const collectFirstPushPerBranch = (segStart, segText, patKey) => {
							const pushRe = /\b([A-Za-z_][A-Za-z0-9_]*)\.push\s*\(\s*(0x[0-9a-fA-F]+|\d+)\s*\)/g;
							let depth = 0;
							const firstAtDepth0 = [];
							for (let idx = 0; idx < segText.length; idx++) {
								if (segText[idx] === '{') depth++;
								else if (segText[idx] === '}') depth = Math.max(0, depth - 1);
								if (depth === 0) {
									pushRe.lastIndex = idx;
									const pm = pushRe.exec(segText);
									if (pm && pm.index === idx) {
										firstAtDepth0.push({
											off: fnBodyOffset + segStart + pm.index + pm[0].indexOf(pm[2]),
											str: pm[2],
											armKey: patKey,
										});
										break;
									}
								}
							}
							if (firstAtDepth0.length > 0) {
								found.push(...firstAtDepth0);
								return;
							}
							// When the arm has no top-level push before an `if` / `if let`, check first push in each `{ ... }` branch.
							const ifRe = /\b(?:else\s+if|if(?:\s+let)?|else)\b[^{;]*\{/g;
							const branchCounts = new Map();
							let sawPlainCondition = false;
							let chainConds = [];
							let chainStartOff = null;
							let scanIdx = 0;
							for (const im of segText.matchAll(ifRe)) {
								if (im.index < scanIdx) continue;
								const bOpen = im.index + im[0].length - 1;
								const bClose = findMatchingCloseBrace(segText, bOpen);
								if (bClose === -1) continue;
								const branchHdr = im[0].slice(0, -1).replace(/\s+/g, ' ').trim();
								if (branchHdr.startsWith('if')) {
									chainConds = [branchHdr];
									chainStartOff = fnBodyOffset + segStart + im.index;
								} else if (branchHdr.startsWith('else if')) {
									chainConds.push(branchHdr);
								}
								const isPlainCond = /\bif\s+let\s+None\b|\.\s*is_none\s*\(/.test(branchHdr);
								if (isPlainCond) sawPlainCondition = true;
								const isPlainFallback = isPlainCond || (branchHdr === 'else' && !sawPlainCondition);
								const effHdr =
									branchHdr === 'else' && chainConds.length > 0 ? `else!(${chainConds.join(' || ')})` : branchHdr;
								const branchOrd = branchCounts.get(effHdr) ?? 0;
								branchCounts.set(effHdr, branchOrd + 1);
								const branchKey = `${patKey}::${effHdr}${branchOrd > 0 ? `#${branchOrd}` : ''}`;
								const bInner = segText.slice(bOpen + 1, bClose);
								pushRe.lastIndex = 0;
								const bpm = pushRe.exec(bInner);
								if (bpm) {
									found.push({
										off: fnBodyOffset + segStart + bOpen + 1 + bpm.index + bpm[0].indexOf(bpm[2]),
										hdrOff: chainStartOff ?? fnBodyOffset + segStart + im.index,
										str: bpm[2],
										armKey: branchKey,
										parentArmKey: patKey,
										isPlainFallback,
									});
								}
								scanIdx = bClose + 1;
							}
						};
						let paren = 0;
						let bracket = 0;
						let brace = 0;
						let armStart = 0;
						let sawArmArrow = false;
						let armBodyIsBlock = false;
						const processArm = (aStart, aEnd) => {
							const armText = mBody.slice(aStart, aEnd);
							let dParen = 0;
							let dBracket = 0;
							let dBrace = 0;
							let arrowIdx = -1;
							for (let k = 0; k < armText.length - 1; k++) {
								const c = armText[k];
								if (c === '(') dParen++;
								else if (c === ')') dParen = Math.max(0, dParen - 1);
								else if (c === '[') dBracket++;
								else if (c === ']') dBracket = Math.max(0, dBracket - 1);
								else if (c === '{') dBrace++;
								else if (c === '}') dBrace = Math.max(0, dBrace - 1);
								else if (c === '=' && armText[k + 1] === '>' && dParen === 0 && dBracket === 0 && dBrace === 0) {
									arrowIdx = k + 2;
									break;
								}
							}
							if (arrowIdx === -1) return;
							const patKey = armText
								.slice(0, arrowIdx - 2)
								.replace(/^[,\s]+/, '')
								.replace(/[{(].*$/, '')
								.replace(/\s+/g, '');
							let rhsStart = arrowIdx;
							while (rhsStart < armText.length && /\s/.test(armText[rhsStart])) rhsStart++;
							if (armText[rhsStart] === '{') {
								const rClose = findMatchingCloseBrace(armText, rhsStart);
								const innerEnd = rClose === -1 ? armText.length : rClose;
								collectFirstPushPerBranch(
									mOpen + 1 + aStart + rhsStart + 1,
									armText.slice(rhsStart + 1, innerEnd),
									patKey,
								);
							} else {
								const pm = /\b([A-Za-z_][A-Za-z0-9_]*)\.push\s*\(\s*(0x[0-9a-fA-F]+|\d+)\s*\)/.exec(
									armText.slice(rhsStart),
								);
								if (pm) {
									found.push({
										off: fnBodyOffset + mOpen + 1 + aStart + rhsStart + pm.index + pm[0].indexOf(pm[2]),
										str: pm[2],
										armKey: patKey,
									});
								}
							}
						};
						for (let i = 0; i < mBody.length; i++) {
							const ch = mBody[i];
							if (ch === '=' && mBody[i + 1] === '>' && paren === 0 && bracket === 0 && brace === 0 && !sawArmArrow) {
								sawArmArrow = true;
								let j = i + 2;
								while (j < mBody.length && /\s/.test(mBody[j])) j++;
								armBodyIsBlock = mBody[j] === '{';
								i++;
								continue;
							}
							if (ch === '(') paren++;
							else if (ch === ')') paren = Math.max(0, paren - 1);
							else if (ch === '[') bracket++;
							else if (ch === ']') bracket = Math.max(0, bracket - 1);
							else if (ch === '{') brace++;
							else if (ch === '}') {
								brace = Math.max(0, brace - 1);
								if (brace === 0 && paren === 0 && bracket === 0 && sawArmArrow && armBodyIsBlock) {
									processArm(armStart, i + 1);
									armStart = i + 1;
									sawArmArrow = false;
									armBodyIsBlock = false;
								}
							} else if (ch === ',' && paren === 0 && bracket === 0 && brace === 0) {
								if (sawArmArrow) processArm(armStart, i);
								armStart = i + 1;
								sawArmArrow = false;
								armBodyIsBlock = false;
							}
						}
						if (sawArmArrow && armStart < mBody.length) processArm(armStart, mBody.length);
					}
					return found;
				};

				const pushCalls = extractWriteDiscriminantPushes(fnMasked, openBrace + 1);
				const pushSlotKey = (pc, val) => `${pc.armKey}=${val}`;
				const headValCounts = new Map();
				for (const pc of pushCalls) {
					const val = pc.str.startsWith('0x') ? Number.parseInt(pc.str.slice(2), 16) : Number(pc.str);
					const k = pushSlotKey(pc, val);
					headValCounts.set(k, (headValCounts.get(k) ?? 0) + 1);
				}
				let baseValCounts = null;
				for (const pc of pushCalls) {
					const {line, col} = offsetToLineCol(masked, pc.off);
					const hdrLine = pc.hdrOff != null ? offsetToLineCol(masked, pc.hdrOff).line : line;
					if (!sourceUnit.isForkLine(line) && !sourceUnit.isForkLine(hdrLine)) continue;
					const val = pc.str.startsWith('0x') ? Number.parseInt(pc.str.slice(2), 16) : Number(pc.str);
					if (val < 240 || val > 255) {
						if (val < 240 && baseValCounts === null && typeof getBaselineSource === 'function') {
							baseValCounts = new Map();
							const baseRaw = getBaselineSource();
							if (baseRaw) {
								const baseMasked = maskRustCommentsAndLiterals(baseRaw);
								const bMatch = new RegExp(`\\bfn\\s+${fnName}\\s*\\(`).exec(baseMasked);
								const bOpen = bMatch ? baseMasked.indexOf('{', bMatch.index) : -1;
								const bClose = bOpen === -1 ? -1 : findMatchingCloseBrace(baseMasked, bOpen);
								if (bClose !== -1) {
									for (const bpc of extractWriteDiscriminantPushes(baseMasked.slice(bOpen + 1, bClose), bOpen + 1)) {
										const bv = bpc.str.startsWith('0x') ? Number.parseInt(bpc.str.slice(2), 16) : Number(bpc.str);
										const bk = pushSlotKey(bpc, bv);
										baseValCounts.set(bk, (baseValCounts.get(bk) ?? 0) + 1);
									}
								}
							}
						}
						const k = pushSlotKey(pc, val);
						const baseCount = baseValCounts?.get(k) ?? 0;
						const headCount = headValCounts.get(k) ?? 0;
						if (baseCount > 0 && headCount <= baseCount) continue;
						if (pc.isPlainFallback && baseCount === 0 && pc.parentArmKey) {
							const parentKey = `${pc.parentArmKey}=${val}`;
							const unbranchedBase = baseValCounts?.get(parentKey) ?? 0;
							const plainHeadCount = pushCalls.filter((x) => {
								if (x.parentArmKey !== pc.parentArmKey || !x.isPlainFallback) return false;
								const xv = x.str.startsWith('0x') ? Number.parseInt(x.str.slice(2), 16) : Number(x.str);
								return xv === val;
							}).length;
							if (unbranchedBase > 0 && plainHeadCount <= unbranchedBase) continue;
						}
						emitTagViolation(line, col, `${fnName}.push`, pc.str, val);
					}
				}
			} else {
				const armRe = /(?:^|[\n{,])\s*(0x[0-9a-fA-F]+|\d+)\s*=>/g;
				for (const am of fnMasked.matchAll(armRe)) {
					const absOff = openBrace + 1 + am.index + am[0].indexOf(am[1]);
					const {line, col} = offsetToLineCol(masked, absOff);
					if (!sourceUnit.isForkLine(line)) continue;
					const val = am[1].startsWith('0x') ? Number.parseInt(am[1].slice(2), 16) : Number(am[1]);
					if (val < 240 || val > 255) {
						emitTagViolation(line, col, `${fnName}.arm`, am[1], val);
					}
				}
			}
		}
	}
}

function evalForkIdentityIfBranch(testExpr, topConstBoolMap, source) {
	const u = unwrapTsExpr(testExpr);
	if (!u) return 'unknown';
	if (u.type === 'UnaryExpression' && u.operator === '!') {
		const inner = evalForkIdentityIfBranch(u.argument, topConstBoolMap, source);
		if (inner === 'fork_true') return 'fork_false';
		if (inner === 'fork_false') return 'fork_true';
		return 'unknown';
	}
	if (u.type === 'Identifier' && topConstBoolMap.has(u.name)) {
		return topConstBoolMap.get(u.name);
	}
	if (u.type === 'LogicalExpression') {
		const lSrc = source.slice(spanStart(u.left), spanEnd(u.left)).trim();
		const rSrc = source.slice(spanStart(u.right), spanEnd(u.right)).trim();
		const isEnvObjGuard = (s) => /^typeof\s+process\.env\s*===?\s*['"]object['"]$/.test(s);
		const l = evalForkIdentityIfBranch(u.left, topConstBoolMap, source);
		const r = evalForkIdentityIfBranch(u.right, topConstBoolMap, source);
		if (u.operator === '&&') {
			if (isEnvObjGuard(lSrc) && r !== 'unknown') return r;
			if (isEnvObjGuard(rSrc) && l !== 'unknown') return l;
			if (l === 'fork_false' || r === 'fork_false') return 'fork_false';
			if (l === 'fork_true' && r === 'fork_true') return 'fork_true';
			return 'unknown';
		}
		if (u.operator === '||') {
			if (l === 'fork_true' || r === 'fork_true') return 'fork_true';
			if (l === 'fork_false' && r === 'fork_false') return 'fork_false';
			return 'unknown';
		}
		return 'unknown';
	}
	if (u.type === 'BinaryExpression') {
		const src = source.slice(spanStart(u), spanEnd(u));
		if (/FLUXER_FORK_IDENTITY/.test(src)) {
			if (/!==?\s*['"]1['"]/.test(src)) return 'fork_false';
			if (/===?\s*['"]1['"]/.test(src)) return 'fork_true';
		}
	}
	return 'unknown';
}

function isTopLevelForkActiveAssign(assignNode, parentMap, topConstBoolMap, source) {
	let cur = assignNode;
	while (cur) {
		if (isFunctionNode(cur)) return false;
		const p = parentMap.get(cur) ?? cur.parent;
		if (p?.type === 'IfStatement') {
			const branch = evalForkIdentityIfBranch(p.test, topConstBoolMap, source);
			if (p.consequent === cur && branch !== 'fork_true') return false;
			if (p.alternate === cur && branch !== 'fork_false') return false;
		}
		cur = p;
	}
	return true;
}

/**
 * Creates Stage 4 AST hooks for TypeScript `backend-desktop` roadmap rules.
 */
export function createBackendDesktopRoadmapAstPass({
	tsIR,
	rules,
	workspaceFacts = null,
	gitRef = null,
	isBaselinePass = false,
	onUnpinnedBaselineLookup = null,
	emitProblem,
}) {
	const {sourceUnit, ast, sourceCode, parentMap} = tsIR;
	const file = sourceUnit.repoFile;
	const {source} = sourceUnit;
	const isTest = TEST_FILE_RE.test(file);

	const inApi = file.startsWith('fluxer_api/src/api/');
	const inApiPersona = file.startsWith('fluxer_api/src/api/persona/');
	const inDesktop = file.startsWith('fluxer_desktop/src/');
	const inDesktopMain = file.startsWith('fluxer_desktop/src/main/');
	const isApiCtrl = inApi && !isTest && file.endsWith('Controller.ts');
	const isPersonaServiceFile = file === 'fluxer_api/src/api/persona/PersonaService.ts';

	const schemaImports = new Map();
	const personaImageImportVars = new Set();
	const personaImageNamespaceVars = new Set();
	const localTopLevelValueDecls = new Set();
	const topLevelConstStrings = new Map();
	const topLevelForkIdentityBools = new Map();
	const buildChannelTypeAliases = new Set();
	const buildChannelTables = [];
	const stableAssignNodesByVar = new Map();
	const messageRewrites = [];
	const withFreshMessageCallbacks = [];

	// Pre-scan top-level declarations once for controller schema resolution and BuildChannel metadata.
	for (const stmt of ast.body ?? []) {
		if (stmt.type === 'ImportDeclaration' && stmt.importKind !== 'type') {
			const specSource = stmt.source?.value ?? '';
			for (const spec of stmt.specifiers ?? []) {
				if (spec.type === 'ImportSpecifier' && spec.importKind !== 'type' && spec.local?.type === 'Identifier') {
					const importedName =
						spec.imported?.type === 'Identifier' ? spec.imported.name : String(spec.imported?.value ?? '');
					schemaImports.set(spec.local.name, {importedName, source: specSource});
					if (importedName === 'loadPersonaImageSources') {
						const v = sourceCode.getDeclaredVariables(spec)[0] ?? resolveScopeVariable(sourceCode, spec.local);
						if (v) personaImageImportVars.add(v);
					}
				} else if (spec.type === 'ImportNamespaceSpecifier' && spec.local?.type === 'Identifier') {
					const v = sourceCode.getDeclaredVariables(spec)[0] ?? resolveScopeVariable(sourceCode, spec.local);
					if (v) personaImageNamespaceVars.add(v);
				}
			}
		}
		const unwrappedDecl = stmt.type === 'ExportNamedDeclaration' ? stmt.declaration : stmt;
		if (unwrappedDecl?.type === 'VariableDeclaration') {
			for (const d of unwrappedDecl.declarations ?? []) {
				if (d.id?.type === 'Identifier') {
					localTopLevelValueDecls.add(d.id.name);
					const init = unwrapTsExpr(d.init);
					if (init?.type === 'Literal' && typeof init.value === 'string') {
						topLevelConstStrings.set(d.id.name, init.value);
					} else if (init) {
						const br = evalForkIdentityIfBranch(init, topLevelForkIdentityBools, source);
						if (br !== 'unknown') {
							topLevelForkIdentityBools.set(d.id.name, br);
						}
					}
				}
			}
		} else if (unwrappedDecl?.type === 'TSTypeAliasDeclaration' && unwrappedDecl.id?.type === 'Identifier') {
			const aliasSrc = source.slice(spanStart(unwrappedDecl.typeAnnotation), spanEnd(unwrappedDecl.typeAnnotation));
			if (/\bRecord\s*<\s*BuildChannel\s*,/.test(aliasSrc)) {
				buildChannelTypeAliases.add(unwrappedDecl.id.name);
			}
		}
	}

	const isIdentityBuildChannelTable = (declarator) => {
		const tableName = declarator.id.name;
		if (NON_IDENTITY_BUILD_CHANNEL_TABLES.has(tableName)) return false;
		return IDENTITY_TABLE_NAME_RE.test(tableName);
	};

	const checkControllerSchemaExpr = (exprNode, contextDesc, fallbackLine, fallbackCol, enclosing) => {
		const unwrapped = unwrapTsExpr(exprNode);
		// Anything but a name is left to `pnpm openapi:generate`, which rejects an inline schema (and a
		// `null` where none is allowed) at both gates. A local or aliased name it rejects too, unless the
		// name is also an exported schema's: then it documents that one instead, without a word, so
		// those two stay here (tyne-chat/tyne#990).
		if (unwrapped?.type !== 'Identifier') return;
		const line = unwrapped.loc?.start.line ?? fallbackLine;
		const col = (unwrapped.loc?.start.column ?? fallbackCol - 1) + 1;
		const name = unwrapped.name;
		if (localTopLevelValueDecls.has(name)) {
			emitProblem(
				'api-controller-hygiene',
				line,
				col,
				`controller-local schema \`${name}\` in \`${contextDesc}\` fails \`pnpm openapi:generate\` as "Unknown OpenAPI schema" (export from \`fluxer_common/js/fluxer-schema/src/domains/\` instead)`,
				{enclosing, symbol: name, target: name},
			);
			return;
		}
		const imp = schemaImports.get(name);
		if (imp && imp.importedName !== name) {
			emitProblem(
				'api-controller-hygiene',
				line,
				col,
				`aliased schema import \`${imp.importedName} as ${name}\` in \`${contextDesc}\` fails \`RouteExtractor\` during \`pnpm openapi:generate\``,
				{enclosing, symbol: name, target: name},
			);
		}
	};

	const enter = (node) => {
		if (isTest) return;
		const line = node.loc?.start.line;
		const col = (node.loc?.start.column ?? 0) + 1;
		if (!line) return;

		// 1. desktop-import-boundaries
		if (rules.has('desktop-import-boundaries') && inDesktopMain && node.type === 'ImportDeclaration') {
			const spec = typeof node.source?.value === 'string' ? node.source.value : '';
			if (file === 'fluxer_desktop/src/main/ShellDownloadFormats.ts' && spec !== '@electron/common/BuildChannel') {
				emitProblem(
					'desktop-import-boundaries',
					line,
					col,
					`\`ShellDownloadFormats.ts\` is evaluated in a restricted \`vm\` by \`fork-release-assets.mjs\` and may only import \`@electron/common/BuildChannel\` (found \`${spec}\`)`,
					{enclosing: '', symbol: spec, target: spec},
				);
			}
			const isSplashImport =
				node.importKind !== 'type' &&
				!file.endsWith('/Bootstrap.ts') &&
				!file.endsWith('/SplashWindow.ts') &&
				(workspaceFacts
					? workspaceFacts.isDesktopSplashReachableImport(file, spec, {
							gitRef,
							isBaselinePass,
							onUnpinnedBaselineLookup,
						})
					: /(?:^|\/)SplashWindow(?:\.ts)?$/.test(spec));
			if (isSplashImport) {
				emitProblem(
					'desktop-import-boundaries',
					line,
					col,
					`\`MainApp\` module reaches \`SplashWindow\` via \`${spec}\`; fork desktop builds omit the splash/module system (\`fluxer_desktop/AGENTS.md\`)`,
					{enclosing: '', symbol: 'SplashWindow', target: spec},
				);
			}
		}

		// 2. desktop-build-channel-override
		if (rules.has('desktop-build-channel-override') && inDesktop) {
			if (node.type === 'VariableDeclarator' && node.id?.type === 'Identifier' && node.id.typeAnnotation) {
				const varDecl = parentMap.get(node) ?? node.parent;
				const declParent = varDecl ? (parentMap.get(varDecl) ?? varDecl.parent) : null;
				const isTopLevel =
					declParent === ast ||
					(declParent?.type === 'ExportNamedDeclaration' && (parentMap.get(declParent) ?? declParent.parent) === ast);
				if (isTopLevel) {
					const typeSrc = source.slice(spanStart(node.id.typeAnnotation), spanEnd(node.id.typeAnnotation));
					const isRecordBuildChannel =
						/\bRecord\s*<\s*BuildChannel\s*,/.test(typeSrc) ||
						[...buildChannelTypeAliases].some((alias) => new RegExp(`\\b${alias}\\b`).test(typeSrc));
					if (isRecordBuildChannel && isIdentityBuildChannelTable(node)) {
						buildChannelTables.push({
							name: node.id.name,
							varObj: sourceCode.getDeclaredVariables(node)[0] ?? null,
							line,
							col,
						});
					}
				}
			}
			if (
				node.type === 'AssignmentExpression' &&
				node.left?.type === 'MemberExpression' &&
				node.left.object?.type === 'Identifier'
			) {
				let propName = '';
				if (node.left.computed) {
					if (node.left.property?.type === 'Literal') {
						propName = String(node.left.property.value);
					}
				} else {
					propName = identName(node.left.property);
				}
				if (propName === 'stable') {
					const tblVar = resolveScopeVariable(sourceCode, node.left.object);
					if (tblVar && isTopLevelForkActiveAssign(node, parentMap, topLevelForkIdentityBools, source)) {
						if (!stableAssignNodesByVar.has(tblVar)) stableAssignNodesByVar.set(tblVar, []);
						stableAssignNodesByVar.get(tblVar).push(node);
					}
				}
			}
		}

		// 3. unbounded-parallel-io (API & Desktop)
		if (
			rules.has('unbounded-parallel-io') &&
			(inApi || inDesktop) &&
			node.type === 'CallExpression' &&
			node.callee?.type === 'MemberExpression' &&
			!node.callee.computed &&
			node.callee.object?.type === 'Identifier' &&
			node.callee.object.name === 'Promise' &&
			node.callee.property?.type === 'Identifier' &&
			(node.callee.property.name === 'all' || node.callee.property.name === 'allSettled')
		) {
			const arg0 = resolveImmutableArrayExprFromArg(node.arguments?.[0], sourceCode);
			if (
				arg0?.type === 'CallExpression' &&
				arg0.callee?.type === 'MemberExpression' &&
				!arg0.callee.computed &&
				arg0.callee.property?.type === 'Identifier' &&
				arg0.callee.property.name === 'map'
			) {
				const isBoundedSlice = exprIsBoundedSlice(arg0.callee.object, sourceCode);
				let mapCb = unwrapTsExpr(arg0.arguments?.[0]);
				let directTearOffIoDesc = null;
				if (!isBoundedSlice && mapCb?.type === 'Identifier') {
					if (mapCb.name === 'fetch') {
						directTearOffIoDesc = 'fetch()';
					} else {
						mapCb = resolveSameFileCallableFromIdentifier(mapCb, sourceCode) ?? mapCb;
					}
				} else if (
					!isBoundedSlice &&
					mapCb?.type === 'MemberExpression' &&
					!mapCb.computed &&
					mapCb.property?.type === 'Identifier'
				) {
					const obj = unwrapTsExpr(mapCb.object);
					const propName = mapCb.property.name;
					if (obj?.type === 'ThisExpression') {
						let anc = parentMap.get(node) ?? node.parent;
						while (anc && anc.type !== 'ClassBody') anc = parentMap.get(anc) ?? anc.parent;
						if (anc?.type === 'ClassBody') {
							for (const el of anc.body ?? []) {
								if (
									(el.type === 'MethodDefinition' || el.type === 'PropertyDefinition') &&
									!el.computed &&
									el.key?.type === 'Identifier' &&
									el.key.name === propName
								) {
									const valFn = unwrapTsExpr(el.value);
									if (isFunctionNode(valFn)) {
										mapCb = valFn;
										break;
									}
								}
							}
						}
					} else {
						let recvName = '';
						if (obj?.type === 'Identifier') recvName = obj.name;
						else if (obj?.type === 'MemberExpression' && !obj.computed && obj.property?.type === 'Identifier') {
							recvName = obj.property.name;
						}
						directTearOffIoDesc = classifyBackendMemberIoCall(recvName, propName);
					}
				}
				if (!isBoundedSlice && (directTearOffIoDesc || isFunctionNode(mapCb))) {
					const classMethods = collectEnclosingClassMethods(node, parentMap);
					const ioDesc = directTearOffIoDesc ?? findUnboundedBackendIoInMapCallback(mapCb, sourceCode, classMethods);
					if (ioDesc) {
						emitProblem(
							'unbounded-parallel-io',
							line,
							col,
							`unbounded \`Promise.${node.callee.property.name}(...map(...))\` over \`${ioDesc}\` fires unthrottled per-item I/O (use \`mapWithConcurrency\` or batch query; tyne-chat/tyne#886)`,
							{enclosing: tsIR.enclosingSymbol(node), symbol: ioDesc, target: `Promise.${node.callee.property.name}`},
						);
					}
				}
			}
		}

		// 4. Extended `api-controller-hygiene`: RouteExtractor static schema traps
		if (isApiCtrl && rules.has('api-controller-hygiene') && node.type === 'CallExpression') {
			const callee = unwrapTsExpr(node.callee);
			if (callee?.type === 'Identifier' && callee.name === 'Validator' && node.arguments?.length >= 2) {
				checkControllerSchemaExpr(node.arguments[1], 'Validator', line, col, tsIR.enclosingSymbol(node));
			} else if (callee?.type === 'Identifier' && callee.name === 'GatedJsonValidator' && node.arguments?.length >= 2) {
				checkControllerSchemaExpr(
					node.arguments[0],
					'GatedJsonValidator(control)',
					line,
					col,
					tsIR.enclosingSymbol(node),
				);
			} else if (callee?.type === 'Identifier' && callee.name === 'OpenAPI' && node.arguments?.length >= 1) {
				const metaObj = unwrapTsExpr(node.arguments[0]);
				if (metaObj?.type === 'ObjectExpression') {
					for (const prop of metaObj.properties ?? []) {
						if (prop.type !== 'Property') continue;
						let fieldName = null;
						if (prop.computed) {
							if (prop.key?.type === 'Literal' && typeof prop.key.value === 'string') {
								fieldName = prop.key.value;
							}
						} else {
							fieldName = identName(prop.key);
						}
						if (fieldName && CONTROLLER_OPENAPI_SCHEMA_FIELDS.has(fieldName)) {
							checkControllerSchemaExpr(prop.value, `OpenAPI.${fieldName}`, line, col, tsIR.enclosingSymbol(node));
						}
					}
				}
			}
		}

		// `api-json-row-copy` (tyne-chat/tyne#1358): a stored row copied through JSON. Not seen: a text that comes from
		// another function's return value, a method's argument, a property or a parameter.
		if (rules.has('api-json-row-copy') && file.startsWith('fluxer_api/src/') && !isTest && isJsonCall(node, 'parse')) {
			if (comesFromStringify(node.arguments?.[0], sourceCode)) {
				emitProblem(
					'api-json-row-copy',
					line,
					col,
					'`JSON.parse(JSON.stringify(...))` turns the dates of what it copies into text and its sets and maps into `{}`; a message row stored that way made the messages service refuse its whole page of history (copy with `structuredClone`, or walk it as `replaced()` in `discord_import/ImportMove.ts` does; tyne-chat/tyne#1358)',
					{enclosing: tsIR.enclosingSymbol(node), symbol: 'JSON.parse', target: 'JSON.stringify'},
				);
			}
		}

		// 5. api-persona-and-message-hygiene
		if (rules.has('api-persona-and-message-hygiene') && inApi) {
			if (inApiPersona && node.type === 'CallExpression' && identName(node.callee) === 'generateSnowflake') {
				emitProblem(
					'api-persona-and-message-hygiene',
					line,
					col,
					'`generateSnowflake()` in `api/persona/` breaks ms-ordered PluralKit export IDs (use `PersonaIdGenerator`; `api/persona/AGENTS.md`)',
					{enclosing: tsIR.enclosingSymbol(node), symbol: 'generateSnowflake', target: 'generateSnowflake'},
				);
			}

			// tyne-chat/tyne#377: a fork picture under the account's keys needs the deletion queue to know of it.
			if (!isTest && node.type === 'CallExpression' && sourceUnit.isForkLine(line)) {
				const callee = unwrapTsExpr(node.callee);
				const method =
					callee?.type === 'MemberExpression' && !callee.computed ? identName(callee.property) : identName(callee);
				if (method === 'prepareAssetUpload' && storesUnderAccountKeys(node.arguments?.[0], sourceCode)) {
					const enclosing = tsIR.enclosingSymbol(node);
					if (!ACCOUNT_KEY_PICTURE_STORES.has(`${file}#${enclosing}`)) {
						emitProblem(
							'api-persona-and-message-hygiene',
							line,
							col,
							`\`prepareAssetUpload({entityType: 'user'})\` in \`${enclosing}\` stores a picture under the account's own keys: upstream's asset deletion queue deletes it when the account's picture changes unless \`persona/PersonaAssetReferences.ts\` finds where its hash is kept (tyne-chat/tyne#377; then list it in \`ACCOUNT_KEY_PICTURE_STORES\`)`,
							{enclosing, symbol: 'prepareAssetUpload', target: 'prepareAssetUpload'},
						);
					}
				}
			}

			const isPersonaImageCallee = (() => {
				if (node.type !== 'CallExpression') return false;
				const c = unwrapTsExpr(node.callee);
				if (c?.type === 'Identifier') {
					const cv = resolveScopeVariable(sourceCode, c);
					return (cv && personaImageImportVars.has(cv)) || c.name === 'loadPersonaImageSources';
				}
				if (c?.type === 'MemberExpression' && !c.computed && identName(c.property) === 'loadPersonaImageSources') {
					const obj = unwrapTsExpr(c.object);
					const ov = obj?.type === 'Identifier' ? resolveScopeVariable(sourceCode, obj) : null;
					return Boolean(ov && personaImageNamespaceVars.has(ov));
				}
				return false;
			})();

			if (!ALLOWED_IMAGE_SOURCE_FILES.has(file)) {
				if (
					node.type === 'ImportSpecifier' &&
					node.importKind !== 'type' &&
					identName(node.imported) === 'loadPersonaImageSources'
				) {
					emitProblem(
						'api-persona-and-message-hygiene',
						line,
						col,
						'`loadPersonaImageSources` imported outside persona export / import-preview modules risks leaking external PluralKit links (`api/persona/AGENTS.md`)',
						{enclosing: '', symbol: 'loadPersonaImageSources', target: 'loadPersonaImageSources'},
					);
				} else if (isPersonaImageCallee) {
					emitProblem(
						'api-persona-and-message-hygiene',
						line,
						col,
						'`loadPersonaImageSources()` called outside persona export / import-preview modules (`api/persona/AGENTS.md`)',
						{
							enclosing: tsIR.enclosingSymbol(node),
							symbol: 'loadPersonaImageSources',
							target: 'loadPersonaImageSources',
						},
					);
				}
			} else if (isPersonaServiceFile && isPersonaImageCallee) {
				const enclosingSym = tsIR.enclosingSymbol(node);
				const methodName = enclosingSym.includes('.') ? enclosingSym.split('.').at(-1) : enclosingSym;
				if (!ALLOWED_PERSONA_SERVICE_IMAGE_METHODS.has(methodName)) {
					emitProblem(
						'api-persona-and-message-hygiene',
						line,
						col,
						`\`loadPersonaImageSources()\` called in \`${enclosingSym}\` outside import preview/apply flows (\`api/persona/AGENTS.md\`)`,
						{
							enclosing: enclosingSym,
							symbol: 'loadPersonaImageSources',
							target: 'loadPersonaImageSources',
						},
					);
				}
			}

			if (
				node.type === 'CallExpression' &&
				node.callee?.type === 'MemberExpression' &&
				!node.callee.computed &&
				node.callee.property?.type === 'Identifier'
			) {
				const method = node.callee.property.name;
				if (method === 'withFreshMessage') {
					for (const arg of node.arguments ?? []) {
						const u = unwrapTsExpr(arg);
						if (isFunctionNode(u)) {
							withFreshMessageCallbacks.push(u);
						}
					}
				}

				if (!MESSAGE_REWRITE_EXEMPT_FILES.has(file) && !file.startsWith('fluxer_api/src/api/discord_import/')) {
					const objSrc = source.slice(spanStart(node.callee.object), spanEnd(node.callee.object));
					const isMessagesUpsertRewrite =
						method === 'upsertMessage' &&
						/(?:^|\.)messages$/.test(objSrc) &&
						node.arguments?.length >= 2 &&
						!isNullOrUndefinedExpr(node.arguments[1]);
					const isPersistenceUpdate = method === 'updateMessage' && /persistenceService/i.test(objSrc);
					if (isMessagesUpsertRewrite || isPersistenceUpdate) {
						messageRewrites.push({
							node,
							desc: isPersistenceUpdate ? 'persistenceService.updateMessage()' : 'messages.upsertMessage(row, oldRow)',
							line,
							col,
							enclosing: tsIR.enclosingSymbol(node),
						});
					}
				}

				if (
					(method === 'select' || method === 'selectCql' || method === 'selectPaged') &&
					node.callee.object?.type === 'Identifier' &&
					ORDERED_PIN_AND_MSG_TABLES.has(node.callee.object.name)
				) {
					const table = node.callee.object.name;
					const requiredPk = ORDERED_PIN_AND_MSG_TABLES.get(table);
					const callSrc = source.slice(spanStart(node), spanEnd(node));
					const isExistenceProbe =
						file.endsWith('/MessageDeletionRepository.ts') &&
						table === 'Messages' &&
						callSrc.includes("columns: ['message_id']");
					if (!isExistenceProbe && !callSrc.includes('orderBy')) {
						const takesSubset = /\blimit\b/.test(callSrc) || /\.where\.lte?\s*\(/.test(callSrc);
						const fullyKeyed = requiredPk.every((colName) => callSrc.includes(`where.eq('${colName}')`));
						if (takesSubset && !fullyKeyed) {
							emitProblem(
								'api-persona-and-message-hygiene',
								line,
								col,
								`\`${table}.${method}(...)\` takes limited/cursored rows without \`orderBy\`, returning oldest rows first on Postgres (\`api/channel/AGENTS.md\`)`,
								{enclosing: tsIR.enclosingSymbol(node), symbol: `${table}.${method}`, target: table},
							);
						}
					}
				}
			}
		}
	};

	const afterAst = () => {
		if (isTest) return;

		if (rules.has('desktop-build-channel-override') && buildChannelTables.length > 0) {
			for (const tbl of buildChannelTables) {
				const assigns = tbl.varObj ? (stableAssignNodesByVar.get(tbl.varObj) ?? []) : [];
				let ok = assigns.length > 0;
				if (ok && tbl.varObj) {
					const minAssignEnd = Math.min(...assigns.map((a) => spanEnd(a)));
					for (const ref of tbl.varObj.references) {
						if (ref.init || ref.isWrite()) continue;
						const refAnc = logicalParent(ref.identifier, parentMap);
						// Allow the `.stable = ...` mutation target itself and references inside functions.
						if (
							refAnc?.type === 'MemberExpression' &&
							refAnc.object === ref.identifier &&
							logicalParent(refAnc, parentMap)?.type === 'AssignmentExpression' &&
							logicalParent(refAnc, parentMap).left === refAnc
						) {
							continue;
						}
						let inFn = false;
						let c = ref.identifier;
						while (c) {
							if (isFunctionNode(c)) {
								inFn = true;
								break;
							}
							c = parentMap.get(c) ?? c.parent;
						}
						if (!inFn && spanStart(ref.identifier) < minAssignEnd) {
							ok = false;
							break;
						}
					}
				}
				if (!ok) {
					emitProblem(
						'desktop-build-channel-override',
						tbl.line,
						tbl.col,
						`\`Record<BuildChannel, ...>\` table \`${tbl.name}\` has no active top-level \`${tbl.name}.stable = ...\` fork identity override before module reads (\`fluxer_desktop/AGENTS.md\`)`,
						{enclosing: '', symbol: tbl.name, target: tbl.name},
					);
				}
			}
		}

		if (rules.has('api-persona-and-message-hygiene') && messageRewrites.length > 0) {
			// Per-call-path lock tracking: a closure holds lock only if it is a direct `withFreshMessage`
			// callback, an IIFE inside a locked context, an awaited `.map` inside `Promise.all`, or
			// a private/unexported helper whose EVERY reference is a synchronous call from a locked context.
			const methodDefsByName = new Map();
			const publicMethodNames = new Set();
			const methodCallsByName = new Map(); // methodName -> Array<{callNode, refIdent, enclosingFnNode}>
			const lockCallbackSet = new Set(withFreshMessageCallbacks);

			const enclosingCoreFnOf = (n) => {
				let cur = parentMap.get(n) ?? n.parent;
				while (cur) {
					if (isCoreFunctionNode(cur)) return cur;
					cur = parentMap.get(cur) ?? cur.parent;
				}
				return null;
			};

			const VERIFIED_LOCK_WRAPPER_NAMES = new Set([
				'withFreshMessage',
				'withPublishedEditBudget',
				'withRetryingLock',
				'transaction',
				'inTransaction',
				'runInTransaction',
				'withTransaction',
			]);
			const isSyncReturnInFn = (fnNode) => {
				if (!fnNode?.body) return false;
				if (fnNode.body.type !== 'BlockStatement') return true;
				let sawValueReturn = false;
				traverseAst(fnNode.body, (n) => {
					if (isCoreFunctionNode(n)) return false;
					if (n.type === 'ReturnStatement' && n.argument) {
						sawValueReturn = true;
						return false;
					}
					return undefined;
				});
				return sawValueReturn;
			};
			const isPromiseAllSettledMapCb = (fnNode) => {
				const fnParent = logicalParent(fnNode, parentMap);
				if (
					fnParent?.type === 'CallExpression' &&
					fnParent.callee?.type === 'MemberExpression' &&
					identName(fnParent.callee.property) === 'map' &&
					fnParent.arguments?.[0] === fnNode
				) {
					const outerCall = logicalParent(fnParent, parentMap);
					if (
						outerCall?.type === 'CallExpression' &&
						outerCall.callee?.type === 'MemberExpression' &&
						identName(outerCall.callee.object) === 'Promise' &&
						identName(outerCall.callee.property) === 'allSettled'
					) {
						const joinOuter = logicalParent(outerCall, parentMap);
						const joinEncFn = enclosingCoreFnOf(outerCall);
						if (
							joinOuter?.type === 'AwaitExpression' ||
							joinOuter?.type === 'ReturnStatement' ||
							joinOuter === joinEncFn
						) {
							return true;
						}
						if (joinOuter?.type === 'VariableDeclarator' && joinOuter.id?.type === 'Identifier') {
							const decl = parentMap.get(joinOuter) ?? joinOuter.parent;
							if (decl?.type === 'VariableDeclaration' && decl.kind === 'const') {
								const v = sourceCode.getDeclaredVariables(joinOuter)[0];
								if (v) {
									return v.references.some((r) => {
										if (r.init || r.identifier === joinOuter.id) return false;
										if (enclosingCoreFnOf(r.identifier) !== joinEncFn) return false;
										const rp = logicalParent(r.identifier, parentMap);
										return rp?.type === 'AwaitExpression' || rp?.type === 'ReturnStatement' || rp === joinEncFn;
									});
								}
							}
						}
					}
				}
				return false;
			};

			traverseAst(ast, (n) => {
				if (n.type === 'MethodDefinition' && n.key?.type === 'Identifier' && isFunctionNode(n.value)) {
					methodDefsByName.set(n.key.name, n.value);
					if (n.accessibility !== 'private') {
						publicMethodNames.add(n.key.name);
					}
				} else if (
					n.type === 'MemberExpression' &&
					!n.computed &&
					n.object?.type === 'ThisExpression' &&
					n.property?.type === 'Identifier'
				) {
					const mName = n.property.name;
					const p = logicalParent(n, parentMap);
					const isWithFreshArg =
						p?.type === 'CallExpression' &&
						p.callee?.type === 'MemberExpression' &&
						identName(p.callee.property) === 'withFreshMessage' &&
						p.arguments?.includes(n);
					const isDirectCall = isWithFreshArg || (p?.type === 'CallExpression' && unwrapTsExpr(p.callee) === n);
					const callOuter = !isWithFreshArg && p?.type === 'CallExpression' ? logicalParent(p, parentMap) : null;
					const callEnc = enclosingCoreFnOf(n);
					const isDiscardedCall =
						callOuter?.type === 'ExpressionStatement' ||
						(callOuter?.type === 'UnaryExpression' && callOuter.operator === 'void');
					const entry = {
						isDirectCall,
						isWithFreshArg,
						isDiscardedCall,
						isAwaitedCall: callOuter?.type === 'AwaitExpression',
						isReturnedOrConcise: callOuter?.type === 'ReturnStatement' || callOuter === callEnc,
						enclosingFnNode: callEnc,
					};
					if (!methodCallsByName.has(mName)) methodCallsByName.set(mName, []);
					methodCallsByName.get(mName).push(entry);
				}
			});

			const candidateHelpers = []; // { kind: 'fn' | 'method', fnNode, name, isPrivate, callSites }
			for (const [mName, mFnNode] of methodDefsByName) {
				candidateHelpers.push({
					kind: 'method',
					fnNode: mFnNode,
					name: mName,
					isPrivate: !publicMethodNames.has(mName),
					callSites: methodCallsByName.get(mName) ?? [],
				});
			}

			// File-local function declarations / const arrow functions.
			traverseAst(ast, (n) => {
				if (n.type !== 'FunctionDeclaration' && n.type !== 'VariableDeclarator') return;
				let fnNode = null;
				if (n.type === 'FunctionDeclaration') {
					fnNode = n;
				} else if (n.init && isFunctionNode(unwrapTsExpr(n.init))) {
					fnNode = unwrapTsExpr(n.init);
				}
				if (!fnNode || !n.id || n.id.type !== 'Identifier') return;
				const p = parentMap.get(n) ?? n.parent;
				const pp = p ? (parentMap.get(p) ?? p.parent) : null;
				const isExported =
					p?.type === 'ExportNamedDeclaration' ||
					p?.type === 'ExportDefaultDeclaration' ||
					pp?.type === 'ExportNamedDeclaration';
				const vars = sourceCode.getDeclaredVariables(n);
				const v = vars[0];
				if (!v) return;
				const refs = v.references.filter((r) => !r.init && r.identifier !== n.id);
				const callSites = refs.map((r) => {
					const rp = logicalParent(r.identifier, parentMap);
					const isWithFreshArg =
						rp?.type === 'CallExpression' &&
						rp.callee?.type === 'MemberExpression' &&
						identName(rp.callee.property) === 'withFreshMessage' &&
						rp.arguments?.includes(r.identifier);
					const isDirectCall =
						isWithFreshArg || (rp?.type === 'CallExpression' && unwrapTsExpr(rp.callee) === r.identifier);
					const callOuter = !isWithFreshArg && rp?.type === 'CallExpression' ? logicalParent(rp, parentMap) : null;
					const callEnc = enclosingCoreFnOf(r.identifier);
					const isDiscardedCall =
						callOuter?.type === 'ExpressionStatement' ||
						(callOuter?.type === 'UnaryExpression' && callOuter.operator === 'void');
					return {
						isDirectCall,
						isWithFreshArg,
						isDiscardedCall,
						isAwaitedCall: callOuter?.type === 'AwaitExpression',
						isReturnedOrConcise: callOuter?.type === 'ReturnStatement' || callOuter === callEnc,
						enclosingFnNode: callEnc,
					};
				});
				candidateHelpers.push({
					kind: 'fn',
					fnNode,
					name: n.id.name,
					isPrivate: !isExported,
					callSites,
				});
			});

			const lockedFnSet = new Set(lockCallbackSet);
			const isSyncWrappedCallback = (fnNode) => {
				const p = logicalParent(fnNode, parentMap);
				if (p?.type !== 'CallExpression' || !p.arguments?.includes(fnNode)) return false;
				const callee = unwrapTsExpr(p.callee);
				const methodName = identName(callee);
				if (!methodName || DEFER_OR_EVENT_CALL_RE.test(methodName)) return false;
				if (isPromiseAllSettledMapCb(fnNode)) return true;
				if (SYNC_ARRAY_CB_METHODS.has(methodName)) {
					if (fnNode.async) return false;
					const arrOuter = logicalParent(p, parentMap);
					if (
						arrOuter?.type === 'CallExpression' &&
						arrOuter.callee?.type === 'MemberExpression' &&
						identName(arrOuter.callee.object) === 'Promise'
					) {
						return false;
					}
					if ((methodName === 'map' || methodName === 'flatMap') && isSyncReturnInFn(fnNode)) {
						return false;
					}
					return true;
				}
				if (!VERIFIED_LOCK_WRAPPER_NAMES.has(methodName)) return false;
				const outer = logicalParent(p, parentMap);
				const encFn = enclosingCoreFnOf(fnNode);
				return outer?.type === 'AwaitExpression' || outer?.type === 'ReturnStatement' || outer === encFn;
			};
			const isFnCurrentlyLocked = (fnNode) => {
				if (!fnNode) return false;
				if (lockedFnSet.has(fnNode)) return true;
				const p = logicalParent(fnNode, parentMap);
				if (p?.type === 'CallExpression' && p.callee === fnNode) {
					return isFnCurrentlyLocked(enclosingCoreFnOf(fnNode));
				}
				if (isSyncWrappedCallback(fnNode)) {
					return isFnCurrentlyLocked(enclosingCoreFnOf(fnNode));
				}
				return false;
			};
			const enclosingFnAdoptsPromise = (fnNode) => {
				if (!fnNode) return false;
				if (lockedFnSet.has(fnNode) || isPromiseAllSettledMapCb(fnNode)) return true;
				const p = logicalParent(fnNode, parentMap);
				if (p?.type !== 'CallExpression') return false;
				if (p.callee === fnNode) return true;
				const mName = identName(unwrapTsExpr(p.callee));
				return Boolean(mName && VERIFIED_LOCK_WRAPPER_NAMES.has(mName) && p.arguments?.includes(fnNode));
			};

			let changed = true;
			while (changed) {
				changed = false;
				for (const h of candidateHelpers) {
					if (lockedFnSet.has(h.fnNode)) continue;
					if (!h.isPrivate || h.callSites.length === 0) continue;
					const allCallersLocked = h.callSites.every(
						(cs) =>
							cs.isDirectCall &&
							(!h.fnNode.async ||
								cs.isWithFreshArg ||
								cs.isAwaitedCall ||
								(cs.isReturnedOrConcise && enclosingFnAdoptsPromise(cs.enclosingFnNode))) &&
							(cs.isWithFreshArg || isFnCurrentlyLocked(cs.enclosingFnNode)),
					);
					if (allCallersLocked) {
						lockedFnSet.add(h.fnNode);
						changed = true;
					}
				}
			}

			for (const rw of messageRewrites) {
				const encFn = enclosingCoreFnOf(rw.node);
				if (!isFnCurrentlyLocked(encFn)) {
					emitProblem(
						'api-persona-and-message-hygiene',
						rw.line,
						rw.col,
						`rewriting existing message via \`${rw.desc}\` outside \`withFreshMessage(...)\` (or in a helper/timer also reachable without the lock) risks lost concurrent updates (\`api/channel/AGENTS.md\`)`,
						{enclosing: rw.enclosing, symbol: rw.desc, target: 'withFreshMessage'},
					);
				}
			}
		}
	};

	return {enter, afterAst};
}
