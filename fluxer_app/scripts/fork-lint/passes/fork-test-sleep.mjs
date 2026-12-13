// SPDX-License-Identifier: AGPL-3.0-or-later

// Fork: `fork-test-sleep` (tyne-chat/tyne#1019). A test that sleeps in real time is slow, and on a
// busy machine the pause is too short and the test fails. The mobile app's rule of the same name and
// `gleam-fork-test-sleep` cover Dart and Gleam; this covers the monorepo's TypeScript and JavaScript
// tests. It reports, on fork lines only:
// - a timer that resolves a promise: `new Promise((resolve) => setTimeout(resolve, 50))`, also with
//   the timer's callback calling `resolve`, and a sleep helper written that way;
// - `setTimeout(ms)` and `scheduler.wait(ms)` from `node:timers/promises`.
// A delay of 0 (or none) is an event-loop turn and allowed. Any other delay, a variable included, is
// reported. A file that switches to fake timers (`vi.useFakeTimers()`, `jest.useFakeTimers()`) is
// left alone: its timers run on the fake clock. Known gap: the check is per file, so real sleeps in a
// file that also uses fake timers elsewhere are not reported.

const TEST_ROOT_RE = /^(?:fluxer_app\/src|fluxer_api\/src|fluxer_desktop\/src|fluxer_common\/js\/[^/]+\/src)\//;
const TEST_PATH_RE = /(?:\.test\.|\.spec\.|\/tests?\/|\/__tests__\/|\/testing\/)/;
const SCRIPT_RE = /\.(?:ts|tsx|mts|cts|js|jsx|mjs|cjs)$/;
const TIMERS_PROMISES_RE = /^(?:node:)?timers\/promises$/;
const FAKE_TIMERS_RE = /\b(?:vi|jest)\s*\.\s*useFakeTimers\s*\(/;
const GLOBAL_OBJECTS = new Set(['globalThis', 'window', 'global', 'self']);

/** Test code `fork-test-sleep` checks: tests and their support files, not lint fixtures. */
export function isForkTestSleepCandidate(repoFile) {
	return (
		TEST_ROOT_RE.test(repoFile) &&
		TEST_PATH_RE.test(repoFile) &&
		SCRIPT_RE.test(repoFile) &&
		!repoFile.endsWith('.d.ts') &&
		!repoFile.includes('/__fixtures__/')
	);
}

/** Whether `source` could hold a sleep at all; files that cannot are not parsed. */
export function mayHoldTestSleep(source) {
	return source.includes('setTimeout') || /timers\/promises/.test(source);
}

/**
 * Checker for one parsed file: `check(node)` returns the problem a node is, or null.
 * @param {{ast: any, source: string, parentOf: (node: any) => any}} input
 */
export function createForkTestSleepChecker({ast, source, parentOf}) {
	if (FAKE_TIMERS_RE.test(source)) return {check: () => null};

	// Local names bound to `node:timers/promises`: its `setTimeout`, its `scheduler`, or the module.
	const promiseSleepNames = new Set();
	const schedulerNames = new Set();
	const moduleNames = new Set();
	for (const statement of ast.body ?? []) {
		if (statement.type !== 'ImportDeclaration' || !TIMERS_PROMISES_RE.test(String(statement.source?.value))) continue;
		for (const specifier of statement.specifiers ?? []) {
			const local = specifier.local?.name;
			if (!local) continue;
			if (specifier.type === 'ImportSpecifier') {
				const imported = specifier.imported?.name ?? specifier.imported?.value;
				if (imported === 'setTimeout') promiseSleepNames.add(local);
				else if (imported === 'scheduler') schedulerNames.add(local);
			} else {
				moduleNames.add(local);
			}
		}
	}

	const check = (node) => {
		if (node.type !== 'CallExpression') return null;
		const callee = unwrap(node.callee);

		// `setTimeout(ms)` / `scheduler.wait(ms)` from `node:timers/promises`.
		const promiseSleep = promiseSleepKind(callee, promiseSleepNames, schedulerNames, moduleNames);
		if (promiseSleep) {
			return isZeroDelay(node.arguments[0])
				? null
				: problem(node, `${promiseSleep}(${delayText(node.arguments[0], source)})`);
		}

		// A global `setTimeout` that resolves the promise whose executor it runs in.
		if (!isGlobalSetTimeout(callee, promiseSleepNames)) return null;
		if (isZeroDelay(node.arguments[1])) return null;
		const resolve = executorResolveName(node, parentOf);
		if (resolve === null || !callbackResolves(node.arguments[0], resolve)) return null;
		return problem(node, `setTimeout(${resolve}, ${delayText(node.arguments[1], source)})`);
	};

	return {check};
}

function problem(node, shape) {
	return {
		line: node.loc.start.line,
		col: node.loc.start.column + 1,
		symbol: shape.replace(/\(.*$/, ''),
		message: `\`${shape}\` sleeps in real time in a test; wait for the result instead (an awaited promise, \`vi.waitFor\`) or use fake timers (\`vi.useFakeTimers\`) (tyne-chat/tyne#1019)`,
	};
}

function unwrap(node) {
	let current = node;
	while (
		current &&
		(current.type === 'TSAsExpression' ||
			current.type === 'TSNonNullExpression' ||
			current.type === 'TSSatisfiesExpression' ||
			current.type === 'ChainExpression' ||
			current.type === 'ParenthesizedExpression')
	) {
		current = current.expression;
	}
	return current;
}

function propertyName(member) {
	if (member?.type !== 'MemberExpression') return null;
	if (!member.computed && member.property?.type === 'Identifier') return member.property.name;
	if (member.computed && member.property?.type === 'Literal' && typeof member.property.value === 'string') {
		return member.property.value;
	}
	return null;
}

function promiseSleepKind(callee, promiseSleepNames, schedulerNames, moduleNames) {
	if (callee?.type === 'Identifier' && promiseSleepNames.has(callee.name)) return callee.name;
	if (callee?.type !== 'MemberExpression') return null;
	const object = unwrap(callee.object);
	const name = propertyName(callee);
	// `timers.setTimeout(ms)`
	if (object?.type === 'Identifier' && moduleNames.has(object.name) && name === 'setTimeout') {
		return `${object.name}.setTimeout`;
	}
	// `scheduler.wait(ms)`, `timers.scheduler.wait(ms)`
	if (name !== 'wait') return null;
	if (object?.type === 'Identifier' && schedulerNames.has(object.name)) return `${object.name}.wait`;
	const inner = unwrap(object?.object);
	if (object?.type === 'MemberExpression' && propertyName(object) === 'scheduler' && inner?.type === 'Identifier') {
		return moduleNames.has(inner.name) ? `${inner.name}.scheduler.wait` : null;
	}
	return null;
}

function isGlobalSetTimeout(callee, promiseSleepNames) {
	if (callee?.type === 'Identifier') return callee.name === 'setTimeout' && !promiseSleepNames.has('setTimeout');
	const object = unwrap(callee?.object);
	return propertyName(callee) === 'setTimeout' && object?.type === 'Identifier' && GLOBAL_OBJECTS.has(object.name);
}

/** No delay, or a literal 0: one event-loop turn, not a sleep. Anything else fails closed. */
function isZeroDelay(arg) {
	if (arg === undefined) return true;
	const value = unwrap(arg);
	return value?.type === 'Literal' && value.value === 0;
}

function delayText(arg, source) {
	if (arg === undefined) return '';
	const text = source.slice(arg.range?.[0] ?? arg.start, arg.range?.[1] ?? arg.end);
	return text.length > 24 ? `${text.slice(0, 21)}...` : text;
}

const FUNCTION_TYPES = new Set(['ArrowFunctionExpression', 'FunctionExpression', 'FunctionDeclaration']);

/**
 * The name of the `resolve` parameter of the `new Promise(executor)` whose executor `call` runs in
 * (through nested callbacks), or null when it runs in no promise executor.
 */
function executorResolveName(call, parentOf) {
	let node = parentOf(call);
	while (node) {
		if (FUNCTION_TYPES.has(node.type)) {
			const parent = parentOf(node);
			if (
				parent?.type === 'NewExpression' &&
				unwrap(parent.callee)?.type === 'Identifier' &&
				unwrap(parent.callee).name === 'Promise' &&
				parent.arguments[0] === node
			) {
				const first = node.params[0];
				return first?.type === 'Identifier' ? first.name : null;
			}
		}
		node = parentOf(node);
	}
	return null;
}

/** Whether the timer's callback is `resolve`, or a function that calls it. */
function callbackResolves(callback, resolve) {
	const value = unwrap(callback);
	if (!value) return false;
	if (value.type === 'Identifier') return value.name === resolve;
	if (!FUNCTION_TYPES.has(value.type)) return false;
	let found = false;
	const visit = (node) => {
		if (found || !node || typeof node.type !== 'string') return;
		if (node.type === 'CallExpression' && unwrap(node.callee)?.type === 'Identifier') {
			if (unwrap(node.callee).name === resolve) {
				found = true;
				return;
			}
		}
		for (const key of Object.keys(node)) {
			if (key === 'parent' || key === 'loc' || key === 'range') continue;
			const child = node[key];
			if (Array.isArray(child)) for (const item of child) visit(item);
			else if (child && typeof child === 'object' && typeof child.type === 'string') visit(child);
		}
	};
	visit(value.body);
	return found;
}
