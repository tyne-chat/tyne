// SPDX-License-Identifier: AGPL-3.0-or-later

// Fork: `api-file-store` (tyne-chat/tyne#322). What somebody uploads is stored without its metadata, or not at all.
// Nothing in the code tells an uploaded file from one that the server made, so this is a closed list: every call in the
// API that writes a file where others can get it is reported, until somebody has looked at where the file comes from and
// said so (an entry in `fork-lint-reviewed.json`, which a change of that function makes due again, or a reason on the
// line for the fork's own code). Not reported: a copy within one bucket, whose file is there already, and the buckets
// that are not for everybody.
//
// Known gaps: a write method that is not called where it is named (`const {uploadObject} = storage`), a file that gets
// there without `IStorageService` or the S3 client, and a change of a function that passes the file on to a reviewed
// one: tests say what each of those stores. `ForkFileStoreLint.test.ts` compares the methods below with the interface.

import {
	getStrictImmutableConstInit,
	isFunctionNode,
	resolveScopeVariable,
	spanEnd,
	spanStart,
	unwrapTsExpr,
} from '../ir-ts.mjs';

/** The methods of `IStorageService` that write a file, or let somebody write one. */
export const FILE_STORE_METHODS = new Set([
	'uploadObject',
	'uploadObjectFromFile',
	'copyObject',
	'uploadAvatar',
	'getPresignedUploadURL',
	'createMultipartUpload',
]);
const S3_WRITES = new Set(['PutObjectCommand', 'CopyObjectCommand', 'CreateMultipartUploadCommand', 'Upload']);
const PUBLIC_BUCKET = 'cdn';
/**
 * An upload waits in `uploads` for its message, and is stripped when that is sent. Stream previews are there too, for a
 * day: the apps draw them.
 */
const SERVER_BUCKETS = new Set(['uploads', 'reports', 'harvests']);

function nameOf(key, computed) {
	if (computed) return null;
	if (key?.type === 'Identifier') return key.name;
	return typeof key?.value === 'string' ? key.value : null;
}

function propertyOf(object, name) {
	if (object?.type !== 'ObjectExpression') return null;
	// A later spread may replace it.
	if (object.properties.some((property) => property.type !== 'Property')) return null;
	return object.properties.find((property) => nameOf(property.key, property.computed) === name)?.value ?? null;
}

/** Whether this is `Config.s3.buckets`, or a constant that holds it. */
function isBuckets(expr, sourceCode) {
	const node = unwrapTsExpr(expr);
	if (node?.type === 'Identifier') {
		const init = getStrictImmutableConstInit(node, sourceCode);
		return Boolean(init && isBuckets(init, sourceCode));
	}
	return (
		node?.type === 'MemberExpression' &&
		nameOf(node.property, node.computed) === 'buckets' &&
		node.object?.type === 'MemberExpression' &&
		nameOf(node.object.property, node.object.computed) === 's3'
	);
}

/** The name in `Config.s3.buckets` that `expr` stands for, or null. */
function bucketOf(expr, sourceCode) {
	const node = unwrapTsExpr(expr);
	if (node?.type === 'MemberExpression') {
		return isBuckets(node.object, sourceCode) ? nameOf(node.property, node.computed) : null;
	}
	if (node?.type !== 'Identifier') return null;
	const init = getStrictImmutableConstInit(node, sourceCode);
	if (init) return bucketOf(init, sourceCode);
	// `const {cdn} = Config.s3.buckets`
	const variable = resolveScopeVariable(sourceCode, node);
	const [def] = variable?.defs ?? [];
	if (variable?.defs.length !== 1 || def.parent?.kind !== 'const' || def.node.id?.type !== 'ObjectPattern') return null;
	if (!isBuckets(def.node.init, sourceCode)) return null;
	const property = def.node.id.properties.find((entry) => entry.type === 'Property' && entry.value === def.name);
	return property ? nameOf(property.key, property.computed) : null;
}

function enclosing(node, parentOf, matches) {
	for (let cur = parentOf(node); cur; cur = parentOf(cur)) if (matches(cur)) return cur;
	return null;
}

const isStorageService = (node) =>
	(node.type === 'ClassDeclaration' || node.type === 'ClassExpression') &&
	(node.implements ?? []).some((type) => nameOf(type.expression, false) === 'IStorageService');

/** The stores that one call makes: none, or why it is one. */
function storeOf(node, sourceCode) {
	if (node.type === 'NewExpression') {
		const name = nameOf(node.callee, false);
		return S3_WRITES.has(name) ? {name, bucket: null} : null;
	}
	const callee = unwrapTsExpr(node.callee);
	if (callee?.type !== 'MemberExpression') return null;
	const name = nameOf(callee.property, callee.computed);
	if (!FILE_STORE_METHODS.has(name)) return null;
	if (name === 'uploadAvatar') {
		// `AvatarService` has a method of this name too. It strips, and its own store is reported.
		const owner = unwrapTsExpr(callee.object);
		const ownerName =
			owner?.type === 'MemberExpression' ? nameOf(owner.property, owner.computed) : nameOf(owner, false);
		return /avatarService$/i.test(ownerName ?? '') ? null : {name, bucket: PUBLIC_BUCKET};
	}
	const [params] = node.arguments;
	if (name !== 'copyObject') return {name, bucket: bucketOf(propertyOf(params, 'bucket'), sourceCode)};
	const to = propertyOf(params, 'destinationBucket');
	const from = propertyOf(params, 'sourceBucket');
	const bucket = bucketOf(to, sourceCode);
	if (bucket ? bucketOf(from, sourceCode) === bucket : isSameConstant(from, to, sourceCode)) return null;
	return {name, bucket};
}

/** Whether both are written the same way: `deps.cdn` twice. */
function isSameConstant(a, b, sourceCode) {
	if (!a || !b) return false;
	const textOf = (node) => sourceCode.text.slice(spanStart(node), spanEnd(node));
	return /^[\w.]+$/.test(textOf(a)) && textOf(a) === textOf(b);
}

/**
 * The function of this file that only passes a store on, with its calls, if each names the bucket: `uploadCapped` in
 * `FavoritesService.ts`. The calls are looked at in its place.
 */
function callsOfPassingFunction(store, sourceCode, parentOf) {
	const fn = enclosing(store, parentOf, isFunctionNode);
	if (fn?.type !== 'FunctionDeclaration' || !fn.id || parentOf(fn)?.type !== 'Program') return null;
	const variable = resolveScopeVariable(sourceCode, fn.id);
	const calls = (variable?.references ?? []).map((reference) => {
		const call = parentOf(reference.identifier);
		if (call?.type !== 'CallExpression' || call.callee !== reference.identifier) return null;
		const object = call.arguments.find((argument) => propertyOf(argument, 'bucket'));
		return object && {node: call, name: fn.id.name, bucket: bucketOf(propertyOf(object, 'bucket'), sourceCode)};
	});
	return calls.length > 0 && calls.every(Boolean) ? calls : null;
}

/**
 * @param {{nodes: ReadonlyArray<any>; sourceCode: any; parentOf: (node: any) => any}} module `nodes` holds the calls
 *   and `new` expressions of the file.
 * @returns {Array<{node: any; name: string; bucket: string | null}>}
 */
export function fileStores({nodes, sourceCode, parentOf}) {
	const found = new Map();
	for (const node of nodes) {
		const store = storeOf(node, sourceCode);
		if (!store || enclosing(node, parentOf, isStorageService)) continue;
		const calls = store.bucket === null ? callsOfPassingFunction(node, sourceCode, parentOf) : null;
		for (const entry of calls ?? [{node, ...store}]) {
			if (!SERVER_BUCKETS.has(entry.bucket)) found.set(entry.node, entry);
		}
	}
	return Array.from(found.values()).sort((a, b) => spanStart(a.node) - spanStart(b.node));
}

export function fileStoreMessage({name, bucket}) {
	const where = bucket ? `the public bucket \`${bucket}\`` : 'a bucket that is not named here';
	return `\`${name}\` writes a file to ${where}: one that somebody uploaded must be stripped first (\`IMediaService.stripObjectMetadata\`, and not stored if that fails); say where this one comes from (tyne-chat/tyne#322)`;
}
