// SPDX-License-Identifier: AGPL-3.0-or-later

// Fork: two rules that keep the media proxy's native work within the memory that it has reserved (tyne-chat/tyne#885,
// `fluxer_media_proxy/AGENTS.md`). Upstream adds decoders and routes of its own, and nothing else notices one that has
// no limit before the container is out of memory.
//
// `native-decoder-limit`, in `native_shim/*.c`: every call that begins to decode what somebody sent. The ones that have
// a guard of ours are fine where the guard was called before, in the same function and for the same object. Every other
// call is reported until somebody has measured what it takes and said where that is reserved (an entry in
// `fork-lint-reviewed.json`, or a reason on the line for the fork's own code).
//
// `native-work-outside-job`, in the other Rust code of the proxy: a call into `media_process` or `native` that is not in
// the arguments of `run_native(..)`, which reserves the memory and holds the work to it. Estimates (`.._cost`) are meant
// to be made there or before.
//
// Known gaps: a guard in a branch that is not always taken, a decoder behind a function pointer or a macro, and a
// function of `src/server/` that is called from a job (it is reported, and the reason belongs on the line).

/** What begins to decode, and the guard that has to come before with the same first argument, if there is one. */
const DECODER_OPENERS = [
	[/^avcodec_open2$/, 'fluxer_fork_job_memory_decoder'],
	[/^avformat_find_stream_info$/, 'fluxer_fork_job_memory_probe'],
	[/^heif_context_read_from_\w+$/, 'fluxer_set_heif_security_limits'],
	[/^WebP(?:AnimDecoderNew|IDecode|INew\w*|Decode\w*)$/, null],
	[/^vips_(?:\w+_)?(?:thumbnail|image_new_from|call_split|\w*load)(?:_\w+)?$/, null],
	[/^(?:JxlDecoderCreate|rsvg_handle_new\w*|avfilter_graph_config)$/, null],
];
/** Makes an image of memory that is there already, or only asks which loader would open it. */
const NOT_OPENERS = new Set([
	'vips_image_new_from_memory',
	'vips_image_new_from_memory_copy',
	'vips_foreign_find_load_buffer',
	'vips_foreign_find_load',
]);
const C_CALL_RE = /\b([A-Za-z_]\w*)\s*\(/g;
const C_KEYWORDS = new Set(['if', 'for', 'while', 'switch', 'return', 'sizeof', 'do', 'else']);

const closes = {')': '(', ']': '[', '}': '{'};

/** The offset of the bracket that closes the one at `open`, or the end of the text. */
function closingBracket(masked, open) {
	let depth = 0;
	for (let i = open; i < masked.length; i++) {
		const ch = masked[i];
		if (ch === '(' || ch === '[' || ch === '{') depth++;
		else if (closes[ch] && --depth === 0) return i;
	}
	return masked.length;
}

function firstArgument(masked, open) {
	let depth = 0;
	for (let i = open; i < masked.length; i++) {
		const ch = masked[i];
		if (ch === '(' || ch === '[' || ch === '{') depth++;
		else if (closes[ch]) depth--;
		if (depth === 0 || (depth === 1 && ch === ',')) return masked.slice(open + 1, i).replace(/\s+/g, '');
	}
	return '';
}

/** C source with comments, literals and preprocessor lines blanked, each character in its place. */
export function maskC(source) {
	const blank = (text) => text.replace(/[^\n]/g, ' ');
	return source
		.replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*|"(?:\\[\s\S]|[^"\\\n])*"|'(?:\\[\s\S]|[^'\\\n])*'/g, blank)
		.replace(/^[ \t]*#(?:\\\n|[^\n])*/gm, blank);
}

/** The functions of a C file: every block at the top level that follows `name(..)`. */
function functionsOf(masked) {
	const functions = [];
	for (let i = 0; i < masked.length; i++) {
		if (masked[i] !== '{') continue;
		const end = closingBracket(masked, i);
		const before = masked.slice(0, i).trimEnd();
		if (before.endsWith(')')) {
			const header = masked.slice(functions.at(-1)?.end ?? 0, i);
			const names = Array.from(header.matchAll(C_CALL_RE), (match) => match[1]).filter(
				(name) => name !== '__attribute__',
			);
			functions.push({name: names.at(0) ?? '<function>', start: i, end: end + 1});
		}
		i = end;
	}
	return functions;
}

/**
 * @param {string} source C source
 * @returns {Array<{index: number, callee: string, enclosing: string, guard: string | null, reviewedText: string}>}
 */
export function unlimitedDecoders(source) {
	const masked = maskC(source);
	const found = [];
	for (const {name, start, end} of functionsOf(masked)) {
		const calls = Array.from(masked.slice(start, end).matchAll(C_CALL_RE))
			.filter((match) => !C_KEYWORDS.has(match[1]))
			.map((match) => ({
				callee: match[1],
				index: start + match.index,
				open: start + match.index + match[0].length - 1,
			}));
		for (const call of calls) {
			if (NOT_OPENERS.has(call.callee)) continue;
			const opener = DECODER_OPENERS.find(([pattern]) => pattern.test(call.callee));
			if (!opener) continue;
			const guard = opener[1];
			const object = firstArgument(masked, call.open);
			const guarded =
				guard !== null &&
				calls.some(
					(other) => other.callee === guard && other.index < call.index && firstArgument(masked, other.open) === object,
				);
			if (guarded) continue;
			// A review is of the whole function, so that a change of it makes the review due again.
			const reviewedText = masked.slice(start, end);
			found.push({index: call.index, callee: call.callee, enclosing: name, guard, reviewedText});
		}
	}
	return found;
}

export function unlimitedDecoderMessage({callee, guard}) {
	return guard
		? `\`${callee}\` without \`${guard}\` before it on the same object: this decoder is not held to its job's memory`
		: `\`${callee}\` begins to decode a file: say where the memory that it takes is reserved`;
}

const NATIVE_PATH_RE = /\b(media_process|native)\s*::\s*((?:[a-z_]\w*\s*::\s*)*)([a-z_]\w*)\s*(?:::\s*<[^>]*>\s*)?\(/g;
const NATIVE_USE_RE = /\b(?:media_process|native)\s*::\s*(?:\{([^}]*)\}|((?:\w+\s*::\s*)*[a-z_]\w*)\s*[;,}])/g;
const FN_RE = /\bfn\s+([A-Za-z_]\w*)/g;

/**
 * @param {string} masked Rust source without its comments, literals and tests
 * @returns {Array<{index: number, callee: string, enclosing: string, reviewedText: string | undefined}>}
 */
export function nativeWorkOutsideJobs(masked) {
	const jobs = Array.from(masked.matchAll(/\.\s*run_native\s*\(/g), (match) => {
		const open = match.index + match[0].length - 1;
		return [open, closingBracket(masked, open)];
	});
	const functions = Array.from(masked.matchAll(FN_RE), (match) => {
		const open = masked.indexOf('{', match.index);
		return {name: match[1], start: match.index, end: open < 0 ? masked.length : closingBracket(masked, open) + 1};
	});
	const calls = Array.from(masked.matchAll(NATIVE_PATH_RE), (match) => ({
		index: match.index,
		callee: `${match[1]}::${match[2].replace(/\s+/g, '')}${match[3]}`,
	}));
	// Names that were imported, and are then called without the path.
	const imported = new Set();
	for (const match of masked.matchAll(NATIVE_USE_RE)) {
		if (!/\buse\b[^;]*$/.test(masked.slice(0, match.index))) continue;
		for (const part of (match[1] ?? match[2]).split(',')) {
			const name = part
				.trim()
				.split(/\s+as\s+|::/)
				.at(-1)
				?.trim();
			if (name && /^[a-z_]\w*$/.test(name) && name !== 'self') imported.add(name);
		}
	}
	for (const name of imported) {
		for (const match of masked.matchAll(new RegExp(`(?<![\\w:.]\\s*|\\bfn\\s+)\\b${name}\\s*\\(`, 'g'))) {
			calls.push({index: match.index, callee: name});
		}
	}
	return calls
		.filter(
			({index, callee}) => !callee.endsWith('_cost') && !jobs.some(([start, end]) => index > start && index < end),
		)
		.map((call) => {
			const around = functions.findLast(({start, end}) => start < call.index && call.index < end);
			const reviewedText = around && masked.slice(around.start, around.end);
			return {...call, enclosing: around?.name ?? '<module>', reviewedText};
		})
		.sort((a, b) => a.index - b.index);
}

export function nativeWorkOutsideJobMessage({callee}) {
	return `\`${callee}\` is called outside \`run_native(..)\`: native work there has no memory reserved and no limit`;
}

export const isNativeShim = (file) => /^fluxer_media_proxy\/src\/(?:native_shim\/)?[^/]+\.c$/.test(file);

/** The code around the native work: not what does it, the executor that runs it, or tests. */
export const isAroundNativeWork = (file) =>
	/^fluxer_media_proxy\/src\/.+\.rs$/.test(file) &&
	!/^fluxer_media_proxy\/src\/(?:media_process|native|policy_tests|server\/native_task_executor)(?:\/|\.rs$)/.test(
		file,
	) &&
	!/(?:tests|test_fixtures)\.rs$/.test(file);
