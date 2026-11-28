// SPDX-License-Identifier: AGPL-3.0-or-later

// Fork: tests of scripts/fork-backend-desktop-lint.mjs (tyne-chat/tyne#947).

import fs from 'node:fs';
import path from 'node:path';
import {describe, expect, it} from 'vitest';
import {lintBackendDesktopFile} from '../../../../scripts/fork-backend-desktop-lint.mjs';
import {ReviewedLintCatalog, ReviewedLintEntry} from '../../../../scripts/fork-lint-reviewed.mjs';

const lint = (
	relFile: string,
	source: string,
	lines: 'all' | Set<number> = 'all',
	reviewed?: ReviewedLintCatalog,
	forkGuardedIpcChannels?: Set<string>,
): Array<string> => lintBackendDesktopFile(relFile, source, lines, {reviewed, forkGuardedIpcChannels});

describe('fork-backend-desktop-lint', () => {
	it('flags non-atomic-index-write across base and *By* index tables without BatchBuilder', () => {
		const problems = lint(
			'fluxer_api/src/api/user/ExampleRepo.ts',
			[
				'export class ExampleRepo {',
				'\tasync bad(id: string) {',
				'\t\tawait upsertOne(Users.upsertAll({id}));',
				'\t\tawait upsertOne(UsersByName.upsertAll({id}));',
				'\t}',
				'\tasync good(id: string) {',
				'\t\tconst batch = new BatchBuilder();',
				'\t\tbatch.addPrepared(Users.upsertAll({id}));',
				'\t\tbatch.addPrepared(UsersByName.upsertAll({id}));',
				'\t\tawait batch.execute();',
				'\t}',
				'}',
			].join('\n'),
		);
		expect(problems).toEqual([
			'fluxer_api/src/api/user/ExampleRepo.ts:4:3: [non-atomic-index-write] separate awaited writes to [Users, UsersByName] without BatchBuilder risk index desync',
		]);
	});

	it('flags zod-schema-trap for coercive query traps, metadata order, and patch defaults', () => {
		const problems = lint(
			'packages/schema/src/domains/persona/ExampleSchemas.ts',
			[
				'export const BadQuerySchema = z.object({',
				'\toffset: z.coerce.number().int().min(0).optional().default(0),',
				'\tflag: z.coerce.boolean().optional(),',
				"\tq: z.string().register(schemaMetadata, {preserveEmptyValues: true}).optional().default(''),",
				'});',
				'export const BadUpdateRequestSchema = z.object({',
				"\tvisibility: z.enum(['public', 'private']).optional().default('private'),",
				'});',
				'export const GoodQuerySchema = z.object({',
				'\tlimit: createQueryIntegerType({defaultValue: 10, minValue: 1, maxValue: 100}),',
				'\tbounded: z.coerce.number().int().min(1).max(1000).optional().default(100),',
				"\tq: z.string().optional().default('').register(schemaMetadata, {preserveEmptyValues: true}),",
				'});',
			].join('\n'),
		);
		expect(problems).toEqual([
			'packages/schema/src/domains/persona/ExampleSchemas.ts:2:10: [zod-schema-trap] `z.coerce.number()` without `min(>=1)` in `BadQuerySchema` turns empty `?k=` (null) into 0 (use `createQueryIntegerType` or positive `min`; tyne-chat/tyne#200)',
			'packages/schema/src/domains/persona/ExampleSchemas.ts:3:8: [zod-schema-trap] `z.coerce.boolean()` in `BadQuerySchema` turns `"false"` into `true` (use `QueryBooleanType`)',
			'packages/schema/src/domains/persona/ExampleSchemas.ts:4:5: [zod-schema-trap] `preserveEmptyValues: true` registered before `.default()` in `BadQuerySchema` is hidden from Validator.ts (place `.register()` after `.default()`; tyne-chat/tyne#200)',
			'packages/schema/src/domains/persona/ExampleSchemas.ts:7:14: [zod-schema-trap] `.default()` in Update/Patch schema `BadUpdateRequestSchema` overwrites stored values when fields are omitted',
		]);
	});

	it('flags promise-race-timeout-leak unless clearTimeout or .unref() is used', () => {
		const problems = lint(
			'fluxer_api/src/api/search/ExampleTracker.ts',
			[
				'export async function bad(p: Promise<void>) {',
				'\tawait Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error("t")), 5000))]);',
				'}',
				'export async function goodCleared(p: Promise<void>) {',
				'\tlet t: NodeJS.Timeout | undefined;',
				'\ttry {',
				'\t\tawait Promise.race([p, new Promise((_, rej) => { t = setTimeout(() => rej(new Error("t")), 5000); })]);',
				'\t} finally { clearTimeout(t); }',
				'}',
				'export async function goodUnref(p: Promise<void>) {',
				'\tawait Promise.race([p, new Promise((_, rej) => { const t = setTimeout(() => rej(new Error("t")), 5000); t.unref(); })]);',
				'}',
			].join('\n'),
		);
		expect(problems).toEqual([
			'fluxer_api/src/api/search/ExampleTracker.ts:2:8: [promise-race-timeout-leak] `Promise.race` with `setTimeout` without `clearTimeout` leaks a refed timer on early completion',
		]);
	});

	it('flags desktop-ipc-sender and desktop-window-safety patterns', () => {
		const ipcProblems = lint(
			'fluxer_desktop/src/main/ExampleIpc.ts',
			[
				'export function reg() {',
				"\tipcMain.handle('get-desktop-info', () => ({}));",
				"\tipcMain.handle('danger-relaunch', () => relaunch());",
				"\tipcMain.handle('safe-op', (event) => { requirePrivilegedRendererDocumentSender(event, 'safe-op'); });",
				'}',
			].join('\n'),
		);
		expect(ipcProblems).toEqual([
			"fluxer_desktop/src/main/ExampleIpc.ts:3:2: [desktop-ipc-sender] `ipcMain.handle('danger-relaunch')` lacks renderer sender validation",
		]);

		const winProblems = lint(
			'fluxer_desktop/src/main/ForkShellUpdate.ts',
			[
				'export async function run(window: BrowserWindow) {',
				'\tawait dialog.showMessageBox(window, {});',
				"\twindow.webContents.send('done');",
				'}',
				'export function wire() {',
				"\tobserveDesktopUpdateState((s) => { const mw = getMainWindow(); if (mw && !mw.isDestroyed()) mw.webContents.send('u', s); });",
				'}',
			].join('\n'),
		);
		expect(winProblems).toEqual([
			'fluxer_desktop/src/main/ForkShellUpdate.ts:2:8: [desktop-window-safety] `dialog.showMessageBox` in update path steals focus (use `askQuietly`; tyne-chat/tyne#299)',
			'fluxer_desktop/src/main/ForkShellUpdate.ts:3:2: [desktop-window-safety] post-await `window.webContents.send()` without `isDestroyed()` / `isAliveWindow()` guard',
			'fluxer_desktop/src/main/ForkShellUpdate.ts:6:2: [desktop-window-safety] `observeDesktopUpdateState` broadcast targets only `getMainWindow()` and skips extra windows (tyne-chat/tyne#331)',
		]);
	});

	it('flags api-controller-hygiene (shadowing, missing responseSchema, 403 VIEW_CHANNEL, non-isolated vi.mock)', () => {
		expect(
			lint(
				'fluxer_api/src/api/persona/ExampleController.ts',
				[
					"app.get('/:id', handler);",
					"app.get('/search', OpenAPI({scopes: ['personas.read']}), handler);",
					'export async function check(hasPermission: (p: bigint) => Promise<boolean>) {',
					'\tif (!(await hasPermission(Permissions.VIEW_CHANNEL))) throw new MissingPermissionsError();',
					'}',
				].join('\n'),
			),
		).toEqual([
			'fluxer_api/src/api/persona/ExampleController.ts:2:1: [api-controller-hygiene] GET "/search" is shadowed by earlier "/:id" at line 1',
			'fluxer_api/src/api/persona/ExampleController.ts:2:1: [api-controller-hygiene] GET "/search" has `OpenAPI()` without `responseSchema` (dropped from openapi.json)',
			'fluxer_api/src/api/persona/ExampleController.ts:4:2: [api-controller-hygiene] `Permissions.VIEW_CHANNEL` failure throws `MissingPermissionsError` (403) instead of `UnknownChannelError` (404)',
		]);

		expect(
			lint(
				'fluxer_api/src/api/persona/Example.test.ts',
				["vi.mock('@app/api/Logger');", '// Fork: intentionally tested under spy', "vi.spyOn(obj, 'fn');"].join('\n'),
			),
		).toEqual([
			'fluxer_api/src/api/persona/Example.test.ts:1:1: [api-controller-hygiene] `vi.mock()` in non-isolated `fluxer_api` test leaks across shared module registry (use `vi.spyOn`; tyne-chat/tyne#126)',
		]);
	});

	it('flags rust-async-blocking-fs only in async fn and ignores sync fn and #[cfg(test)]', () => {
		const problems = lint(
			'fluxer_app_proxy/src/example.rs',
			[
				'fn sync_helper(p: &str) { let _ = std::fs::read(p); }',
				'async fn bad_handler(p: &str) {',
				'    let _ = std::fs::read(p);',
				'}',
				'#[cfg(test)]',
				'mod tests {',
				'    async fn ok_test() { let _ = std::fs::read("x"); }',
				'}',
			].join('\n'),
		);
		expect(problems).toEqual([
			'fluxer_app_proxy/src/example.rs:3:13: [rust-async-blocking-fs] blocking `std::fs::read` inside `async fn bad_handler` (use `tokio::fs` or `spawn_blocking`)',
		]);
	});

	it('allows std::fs inside blocking(move || ...) and spawn_blocking closures while flagging async eager args', () => {
		const problems = lint(
			'fluxer_media_proxy/src/example.rs',
			[
				'async fn ok_blocking(root: PathBuf) {',
				'    let _ = blocking(move || {',
				'        let f = std::fs::File::open(&root);',
				'        std::fs::read(&root)',
				'    }).await;',
				'}',
				'async fn ok_spawn_blocking(p: PathBuf) {',
				'    let _ = tokio::task::spawn_blocking(move || std::fs::read(&p)).await;',
				'}',
				'async fn bad_eager_arg(p: PathBuf) {',
				'    let _ = blocking(std::fs::read(&p)).await;',
				'}',
			].join('\n'),
		);
		expect(problems).toEqual([
			'fluxer_media_proxy/src/example.rs:11:22: [rust-async-blocking-fs] blocking `std::fs::read` inside `async fn bad_eager_arg` (use `tokio::fs` or `spawn_blocking`)',
		]);
	});

	it('flags gleam-fork-test-sleep inside fork *_test() while allowing mock helper functions', () => {
		const problems = lint(
			'fluxer_gateway/test/fluxer_gateway/fork/example_test.gleam',
			[
				'fn slow_api_helper() {',
				'  process.sleep(500)',
				'}',
				'pub fn bad_wait_test() {',
				'  process.sleep(50)',
				'  // safety-lint-ignore[gleam-fork-test-sleep]: intentional fake clock probe',
				'  process.sleep(10)',
				'}',
			].join('\n'),
		);
		expect(problems).toEqual([
			'fluxer_gateway/test/fluxer_gateway/fork/example_test.gleam:5:3: [gleam-fork-test-sleep] `process.sleep()` inside fork test `bad_wait_test` makes tests slow/flaky (synchronize on actor/monitor state instead)',
		]);
	});

	it('suppresses reviewed backend/desktop exceptions across line shifts without affecting unreviewed ones', () => {
		const catalog = ReviewedLintCatalog.fromEntries([
			new ReviewedLintEntry({
				linter: 'backend-desktop',
				rule: 'desktop-ipc-sender',
				file: 'fluxer_desktop/src/main/ExampleIpc.ts',
				enclosing: 'registerHandlers',
				target: "'reviewed-channel'",
				reason: 'audited channel',
			}),
		]);

		const source = [
			'export function registerHandlers() {',
			"\tipcMain.handle('reviewed-channel', () => doReviewed());",
			"\tipcMain.handle('unreviewed-channel', () => doOther());",
			'}',
		].join('\n');

		expect(lint('fluxer_desktop/src/main/ExampleIpc.ts', `\n\n${source}`, 'all', catalog)).toEqual([
			"fluxer_desktop/src/main/ExampleIpc.ts:5:2: [desktop-ipc-sender] `ipcMain.handle('unreviewed-channel')` lacks renderer sender validation",
		]);
		expect(catalog.unmatchedEntries('backend-desktop')).toEqual([]);
	});

	it('recognizes 2-hop IPC sender helpers, webContents equality, read-only identifiers, and ForkPrivilegedIpcGuard coverage', () => {
		const problems = lint(
			'fluxer_desktop/src/main/ExampleGuards.ts',
			[
				'function innerCheck(event: Electron.IpcMainEvent) {',
				'\treturn isPrivilegedRendererDocumentSender(event);',
				'}',
				'function middleCheck(event: Electron.IpcMainEvent) {',
				'\treturn innerCheck(event);',
				'}',
				'export function reg(harvestWindow: BrowserWindow) {',
				"\tipcMain.on('two-hop', (event) => { if (!middleCheck(event)) return; });",
				"\tipcMain.handle('harvest', (event) => { if (event.sender !== harvestWindow.webContents) throw new Error(); });",
				'\tipcMain.on(DESKTOP_CAPABILITY_MANIFEST_CHANNEL, () => {});',
				"\tipcMain.handle('guarded-by-fork', () => {});",
				"\tipcMain.handle('unguarded-custom', () => {});",
				'}',
			].join('\n'),
			'all',
			undefined,
			new Set(['guarded-by-fork']),
		);
		expect(problems).toEqual([
			"fluxer_desktop/src/main/ExampleGuards.ts:12:2: [desktop-ipc-sender] `ipcMain.handle('unguarded-custom')` lacks renderer sender validation",
		]);
	});

	it('allows z.coerce.number().min(0) when wrapped in z.preprocess while flagging unguarded coerce', () => {
		const problems = lint(
			'packages/schema/src/domains/guild/ExampleSchemas.ts',
			[
				'export const QuerySchema = z.object({',
				'\tsafeOffset: z.preprocess(rejectEmptyQueryNumber, z.coerce.number().int().min(0).optional()),',
				'\tbadOffset: z.coerce.number().int().min(0).optional(),',
				'});',
			].join('\n'),
			'all',
		);
		expect(problems).toEqual([
			'packages/schema/src/domains/guild/ExampleSchemas.ts:3:13: [zod-schema-trap] `z.coerce.number()` without `min(>=1)` in `QuerySchema` turns empty `?k=` (null) into 0 (use `createQueryIntegerType` or positive `min`; tyne-chat/tyne#200)',
		]);
	});

	it('flags near-miss adversarial shapes across IPC sender, CFG window safety, and Promise.race fixtures', () => {
		const fixturesDir = path.resolve(import.meta.dirname, '../../../../scripts/fork-lint/__fixtures__');

		const ipcFixture = fs.readFileSync(path.join(fixturesDir, 'desktop_ipc_sender.ts.fixture'), 'utf8');
		const ipcProblems = lint(
			'fluxer_desktop/src/main/desktop_ipc_sender.fixture.ts',
			ipcFixture,
			'all',
			undefined,
			new Set(),
		);
		expect(ipcProblems).toEqual([
			"fluxer_desktop/src/main/desktop_ipc_sender.fixture.ts:8:2: [desktop-ipc-sender] `ipcMain.handle('example:capture-sources')` lacks renderer sender validation",
			"fluxer_desktop/src/main/desktop_ipc_sender.fixture.ts:13:2: [desktop-ipc-sender] `ipcMain.handle('bad-log-only')` lacks renderer sender validation",
		]);

		const winFixture = fs.readFileSync(path.join(fixturesDir, 'desktop_window_safety.ts.fixture'), 'utf8');
		const winProblems = lint('fluxer_desktop/src/main/desktop_window_safety.fixture.ts', winFixture, 'all');
		expect(winProblems).toEqual([
			'fluxer_desktop/src/main/desktop_window_safety.fixture.ts:7:2: [desktop-window-safety] post-await `webContents.send()` without `isDestroyed()` / `isAliveWindow()` guard',
			'fluxer_desktop/src/main/desktop_window_safety.fixture.ts:14:3: [desktop-window-safety] post-await `win.webContents.send()` without `isDestroyed()` / `isAliveWindow()` guard',
			'fluxer_desktop/src/main/desktop_window_safety.fixture.ts:22:2: [desktop-window-safety] post-await `win.webContents.send()` without `isDestroyed()` / `isAliveWindow()` guard',
			'fluxer_desktop/src/main/desktop_window_safety.fixture.ts:27:3: [desktop-window-safety] post-await `win.focus()` without `isDestroyed()` / `isAliveWindow()` guard',
		]);

		const raceFixture = fs.readFileSync(path.join(fixturesDir, 'promise_race_timeout.ts.fixture'), 'utf8');
		const raceProblems = lint('fluxer_api/src/api/promise_race_timeout.fixture.ts', raceFixture, 'all');
		expect(raceProblems).toEqual([
			'fluxer_api/src/api/promise_race_timeout.fixture.ts:11:9: [promise-race-timeout-leak] `Promise.race` with `setTimeout` without `clearTimeout` leaks a refed timer on early completion',
		]);
	});

	it('catches IPC bypass probes: post-effect guards, ignored booleans, single-branch guards, wrappers, external handlers, and try/catch ordering', () => {
		const problems = lint(
			'fluxer_desktop/src/main/ExampleIpcAdversarial.ts',
			[
				'import {externalHandler} from "./External";',
				'function withLogging<T extends (...args: Array<any>) => any>(fn: T): T { return fn; }',
				'export function reg() {',
				"\tipcMain.handle('after-effect', async (event) => { await desktopCapturer.getSources({types: ['screen']}); requirePrivilegedRendererDocumentSender(event, 'after'); });",
				"\tipcMain.handle('ignored-bool', async (event) => { isPrivilegedRendererDocumentSender(event); return shell.openExternal('https://x'); });",
				"\tipcMain.handle('single-branch', async (event, flag: boolean) => { if (flag) { if (!isPrivilegedRendererDocumentSender(event)) return false; } return shell.openExternal('https://x'); });",
				"\tipcMain.handle('non-local', externalHandler);",
				"\tipcMain.handle('wrapped-bad', withLogging(async (event) => shell.openExternal('https://x')));",
				"\tipcMain.handle('wrapped-good', withLogging(async (event) => { if (!isPrivilegedRendererDocumentSender(event)) return false; return shell.openExternal('https://x'); }));",
				"\tipcMain.handle('try-safe', async (event) => { try { requirePrivilegedRendererDocumentSender(event, 'x'); await op(); } catch {} });",
				"\tipcMain.handle('try-unsafe', async (event) => { try { await op(event); } catch {} });",
				'}',
			].join('\n'),
		);
		expect(problems).toEqual([
			"fluxer_desktop/src/main/ExampleIpcAdversarial.ts:4:2: [desktop-ipc-sender] `ipcMain.handle('after-effect')` lacks renderer sender validation",
			"fluxer_desktop/src/main/ExampleIpcAdversarial.ts:5:2: [desktop-ipc-sender] `ipcMain.handle('ignored-bool')` lacks renderer sender validation",
			"fluxer_desktop/src/main/ExampleIpcAdversarial.ts:6:2: [desktop-ipc-sender] `ipcMain.handle('single-branch')` lacks renderer sender validation",
			"fluxer_desktop/src/main/ExampleIpcAdversarial.ts:7:2: [desktop-ipc-sender] `ipcMain.handle('non-local')` uses a non-local handler whose sender validation cannot be verified in this file",
			"fluxer_desktop/src/main/ExampleIpcAdversarial.ts:8:2: [desktop-ipc-sender] `ipcMain.handle('wrapped-bad')` lacks renderer sender validation",
			"fluxer_desktop/src/main/ExampleIpcAdversarial.ts:11:2: [desktop-ipc-sender] `ipcMain.handle('try-unsafe')` lacks renderer sender validation",
		]);
	});

	it('catches Promise.race chained .then timeouts, clearTimeout-before-setTimeout, and CFG window-safety bypasses', () => {
		const raceProblems = lint(
			'fluxer_api/src/api/search/ExampleRaceEdge.ts',
			[
				'export async function chainedDeadline(work: Promise<void>) {',
				'\tconst deadline = new Promise<void>((_, rej) => setTimeout(() => rej(new Error("t")), 500));',
				'\treturn Promise.race([work, deadline.then(() => undefined)]);',
				'}',
				'export async function clearedBeforeSet(work: Promise<void>, timer: ReturnType<typeof setTimeout> | undefined) {',
				'\tclearTimeout(timer);',
				'\tconst deadline = new Promise<void>((_, rej) => { timer = setTimeout(() => rej(new Error("t")), 500); });',
				'\treturn Promise.race([work, deadline]);',
				'}',
			].join('\n'),
		);
		expect(raceProblems).toEqual([
			'fluxer_api/src/api/search/ExampleRaceEdge.ts:3:9: [promise-race-timeout-leak] `Promise.race` with `setTimeout` without `clearTimeout` leaks a refed timer on early completion',
			'fluxer_api/src/api/search/ExampleRaceEdge.ts:8:9: [promise-race-timeout-leak] `Promise.race` with `setTimeout` without `clearTimeout` leaks a refed timer on early completion',
		]);

		const winProblems = lint(
			'fluxer_desktop/src/main/ExampleWindowCfg.ts',
			[
				'export class Host {',
				'\tmainWindow: any;',
				'\tasync preAwaitSnapshot(win: any, otherWin: any, popup: any) {',
				'\t\tconst alive = !win.isDestroyed();',
				'\t\tawait doWork();',
				"\t\tif (alive) win.webContents.send('stale-snapshot');",
				"\t\tif (!otherWin.isDestroyed()) win.webContents.send('wrong-window');",
				'\t\tawait doWork();',
				'\t\tthis.mainWindow.webContents.send("field-send");',
				'\t\tpopup.focus();',
				'\t}',
				'\tasync tryReturnCatch(win: any) {',
				'\t\ttry {',
				'\t\t\tawait doWork();',
				'\t\t\treturn;',
				'\t\t} catch {',
				"\t\t\twin.webContents.send('catch-after-return');",
				'\t\t}',
				'\t}',
				'}',
			].join('\n'),
		);
		expect(winProblems).toEqual([
			'fluxer_desktop/src/main/ExampleWindowCfg.ts:6:14: [desktop-window-safety] post-await `win.webContents.send()` without `isDestroyed()` / `isAliveWindow()` guard',
			'fluxer_desktop/src/main/ExampleWindowCfg.ts:7:32: [desktop-window-safety] post-await `win.webContents.send()` without `isDestroyed()` / `isAliveWindow()` guard',
			'fluxer_desktop/src/main/ExampleWindowCfg.ts:9:3: [desktop-window-safety] post-await `this.mainWindow.webContents.send()` without `isDestroyed()` / `isAliveWindow()` guard',
			'fluxer_desktop/src/main/ExampleWindowCfg.ts:10:3: [desktop-window-safety] post-await `popup.focus()` without `isDestroyed()` / `isAliveWindow()` guard',
			'fluxer_desktop/src/main/ExampleWindowCfg.ts:17:4: [desktop-window-safety] post-await `win.webContents.send()` without `isDestroyed()` / `isAliveWindow()` guard',
		]);
	});

	it('catches Round 2 F-100/F-101/F-102/F-106 hardening: async IPC helpers, strict undefined, New/destructuring, Rust char literals, overwritten race timers, and window reassignment/loop/for-await', () => {
		// F-100: async IPC helper without await, strict === undefined on appWindowForIpcSender,
		// unguarded NewExpression / destructuring external write, multi-arg wrapper, local `contents`,
		// and valid multi-statement bool helper returning true on guarded segment.
		const ipcHardening = lint(
			'fluxer_desktop/src/main/ExampleIpcR2.ts',
			[
				'let leakedUrl = "";',
				'const extState: Record<string, unknown> = {};',
				'function wrapTwo(opts: unknown, fn: any) { return fn; }',
				'async function isAllowedAsync(event: Electron.IpcMainInvokeEvent) { return isPrivilegedRendererDocumentSender(event); }',
				'function multiStmtBoolHelper(event: Electron.IpcMainInvokeEvent) {',
				'\tif (!isPrivilegedRendererDocumentSender(event)) return false;',
				'\treturn true;',
				'}',
				'export function reg(mainWin: BrowserWindow) {',
				"\tipcMain.handle('unawaited-async', async (event) => { if (!isAllowedAsync(event)) return false; return shell.openExternal('https://x'); });",
				"\tipcMain.handle('awaited-async', async (event) => { if (!(await isAllowedAsync(event))) return false; return shell.openExternal('https://x'); });",
				"\tipcMain.handle('strict-undef', async (event) => { const win = appWindowForIpcSender(event); if (win === undefined) return; return shell.openExternal('https://x'); });",
				"\tipcMain.handle('strict-not-undef', async (event) => { const win = appWindowForIpcSender(event); if (win !== undefined) return shell.openExternal('https://x'); });",
				"\tipcMain.handle('null-check', async (event) => { const win = appWindowForIpcSender(event); if (win === null) return; return shell.openExternal('https://x'); });",
				"\tipcMain.handle('new-before-guard', (event) => { const p = new Promise((r) => r(shell.openExternal('https://x'))); requirePrivilegedRendererDocumentSender(event, 'new-before-guard'); return p; });",
				"\tipcMain.handle('import-before-guard', async (event) => { const mod = await import('./dyn'); requirePrivilegedRendererDocumentSender(event, 'import-before-guard'); return mod; });",
				"\tipcMain.handle('delete-before-guard', (event) => { delete extState.k; requirePrivilegedRendererDocumentSender(event, 'delete-before-guard'); });",
				"\tipcMain.handle('destr-write', (event, u: string) => { [leakedUrl] = [u]; requirePrivilegedRendererDocumentSender(event, 'destr-write'); });",
				"\tipcMain.handle('multi-arg-wrap', wrapTwo({}, (event: any) => { if (!isPrivilegedRendererDocumentSender(event)) return; }));",
				"\tipcMain.handle('local-contents', (event) => { const contents = event.sender; if (event.sender !== contents) return; return shell.openExternal('https://x'); });",
				"\tipcMain.handle('valid-multi-bool', (event) => { if (!multiStmtBoolHelper(event)) return; if (!isPrivilegedRendererDocumentSender(event)) throw new Error('denied'); return shell.openExternal('https://x'); });",
				"\tipcMain.handle('valid-custom-error-throw', (event) => { if (event.sender !== mainWin.webContents) throw new CustomSenderError('denied'); return shell.openExternal('https://x'); });",
				'}',
			].join('\n'),
		);
		expect(ipcHardening).toEqual([
			"fluxer_desktop/src/main/ExampleIpcR2.ts:10:2: [desktop-ipc-sender] `ipcMain.handle('unawaited-async')` lacks renderer sender validation",
			"fluxer_desktop/src/main/ExampleIpcR2.ts:12:2: [desktop-ipc-sender] `ipcMain.handle('strict-undef')` lacks renderer sender validation",
			"fluxer_desktop/src/main/ExampleIpcR2.ts:13:2: [desktop-ipc-sender] `ipcMain.handle('strict-not-undef')` lacks renderer sender validation",
			"fluxer_desktop/src/main/ExampleIpcR2.ts:15:2: [desktop-ipc-sender] `ipcMain.handle('new-before-guard')` lacks renderer sender validation",
			"fluxer_desktop/src/main/ExampleIpcR2.ts:16:2: [desktop-ipc-sender] `ipcMain.handle('import-before-guard')` lacks renderer sender validation",
			"fluxer_desktop/src/main/ExampleIpcR2.ts:17:2: [desktop-ipc-sender] `ipcMain.handle('delete-before-guard')` lacks renderer sender validation",
			"fluxer_desktop/src/main/ExampleIpcR2.ts:18:2: [desktop-ipc-sender] `ipcMain.handle('destr-write')` lacks renderer sender validation",
			"fluxer_desktop/src/main/ExampleIpcR2.ts:19:2: [desktop-ipc-sender] `ipcMain.handle('multi-arg-wrap')` uses a non-local handler whose sender validation cannot be verified in this file",
			"fluxer_desktop/src/main/ExampleIpcR2.ts:20:2: [desktop-ipc-sender] `ipcMain.handle('local-contents')` lacks renderer sender validation",
		]);

		// F-101: overwritten timer across two Promise.race calls, self-callback clearTimeout, and pre-set .finally.
		const raceHardening = lint(
			'fluxer_api/src/api/search/ExampleRaceR2.ts',
			[
				'export async function sequentialOverwritten(p1: Promise<void>, p2: Promise<void>) {',
				'\tlet timer: ReturnType<typeof setTimeout> | undefined;',
				'\tawait Promise.race([p1, new Promise((_, rej) => { timer = setTimeout(() => rej(new Error("t1")), 5000); })]);',
				'\ttry {',
				'\t\tawait Promise.race([p2, new Promise((_, rej) => { timer = setTimeout(() => rej(new Error("t2")), 5000); })]);',
				'\t} finally { clearTimeout(timer); }',
				'}',
				'export async function selfCleared(p: Promise<void>) {',
				'\tlet timer: ReturnType<typeof setTimeout> | undefined;',
				'\tawait Promise.race([p, new Promise((_, rej) => { timer = setTimeout(() => { clearTimeout(timer); rej(new Error("t")); }, 5000); })]);',
				'}',
				'export async function preSetFinally(p1: Promise<void>, p2: Promise<void>) {',
				'\tlet timer: ReturnType<typeof setTimeout> | undefined;',
				'\tawait Promise.race([p1]).finally(() => clearTimeout(timer));',
				'\tawait Promise.race([p2, new Promise((_, rej) => { timer = setTimeout(() => rej(new Error("t")), 5000); })]);',
				'}',
				'export async function chainedFinallySafe(p: Promise<void>) {',
				'\tlet timer: ReturnType<typeof setTimeout> | undefined;',
				'\tawait Promise.race([p, new Promise((_, rej) => { timer = setTimeout(() => rej(new Error("t")), 5000); })]).finally(() => clearTimeout(timer));',
				'}',
			].join('\n'),
		);
		expect(raceHardening).toEqual([
			'fluxer_api/src/api/search/ExampleRaceR2.ts:3:8: [promise-race-timeout-leak] `Promise.race` with `setTimeout` without `clearTimeout` leaks a refed timer on early completion',
			'fluxer_api/src/api/search/ExampleRaceR2.ts:10:8: [promise-race-timeout-leak] `Promise.race` with `setTimeout` without `clearTimeout` leaks a refed timer on early completion',
			'fluxer_api/src/api/search/ExampleRaceR2.ts:15:8: [promise-race-timeout-leak] `Promise.race` with `setTimeout` without `clearTimeout` leaks a refed timer on early completion',
		]);

		// F-102: isAliveWindow(callExpr()), window reassignment, break from while(win.isDestroyed()), and for-await.
		const winHardening = lint(
			'fluxer_desktop/src/main/ExampleWindowR2.ts',
			[
				'export async function checkEdges(primaryWin: BrowserWindow, secondaryWin: BrowserWindow, overlayWin: BrowserWindow, stream: AsyncIterable<void>) {',
				'\tawait doAsyncWork();',
				'\tif (!isAliveWindow(getMainWindow())) return;',
				"\toverlayWin.webContents.send('overlay');",
				'\tlet win = primaryWin;',
				'\tif (win.isDestroyed()) return;',
				'\twin = secondaryWin;',
				"\twin.webContents.send('reassigned');",
				'\twhile (win.isDestroyed()) { if (stop()) break; }',
				"\twin.webContents.send('after-break');",
				"\tfor await (const _ of stream) { win.webContents.send('in-for-await'); }",
				'}',
			].join('\n'),
		);
		expect(winHardening).toEqual([
			'fluxer_desktop/src/main/ExampleWindowR2.ts:4:2: [desktop-window-safety] post-await `overlayWin.webContents.send()` without `isDestroyed()` / `isAliveWindow()` guard',
			'fluxer_desktop/src/main/ExampleWindowR2.ts:8:2: [desktop-window-safety] post-await `win.webContents.send()` without `isDestroyed()` / `isAliveWindow()` guard',
			'fluxer_desktop/src/main/ExampleWindowR2.ts:10:2: [desktop-window-safety] post-await `win.webContents.send()` without `isDestroyed()` / `isAliveWindow()` guard',
			'fluxer_desktop/src/main/ExampleWindowR2.ts:11:34: [desktop-window-safety] post-await `win.webContents.send()` without `isDestroyed()` / `isAliveWindow()` guard',
		]);

		// F-106: Rust `'"'` char literal and raw string `r#"..."#` must not corrupt string/comment scanning.
		const rustCharProblems = lint(
			'fluxer_unfurl/src/example_youtube.rs',
			[
				'async fn parse(rest: &str, p: &str) -> Option<String> {',
				"\tlet end = rest.find('\"')?;",
				'\tlet _raw = r#"https://example.test/"quoted"//still-string"#;',
				'\t// safety-lint-ignore[rust-async-blocking-fs]: intentional after char literal',
				'\tlet _suppressed = std::fs::read_to_string(p);',
				'\tlet _real = std::fs::read(p);',
				'\tSome(rest[..end].to_string())',
				'}',
			].join('\n'),
		);
		expect(rustCharProblems).toEqual([
			'fluxer_unfurl/src/example_youtube.rs:6:14: [rust-async-blocking-fs] blocking `std::fs::read` inside `async fn parse` (use `tokio::fs` or `spawn_blocking`)',
		]);
	});

	it('catches Round 3 F-014/F-016/F-115/F-122/F-130 hardening: destructuring guard alias writes, try/finally timer overwrites, Rust item-scoped #[cfg(test)], and for-await iterable evaluation', () => {
		const windowDestrProblems = lint(
			'fluxer_desktop/src/main/ExampleWindowR3.ts',
			[
				'export async function destructureAndForAwait(win: BrowserWindow, otherWin: BrowserWindow, makeIter: (x: unknown) => AsyncIterable<void>) {',
				'\tawait doAsyncWork();',
				'\tlet alive = isAliveWindow(win);',
				'\t[alive] = [isAliveWindow(otherWin)];',
				'\tif (alive) win.focus();',
				'\tif (win.isDestroyed()) return;',
				'\tfor await (const _ of makeIter(win.focus())) {',
				'\t\twin.focus();',
				'\t}',
				'}',
			].join('\n'),
		);
		expect(windowDestrProblems).toEqual([
			'fluxer_desktop/src/main/ExampleWindowR3.ts:5:13: [desktop-window-safety] post-await `win.focus()` without `isDestroyed()` / `isAliveWindow()` guard',
			'fluxer_desktop/src/main/ExampleWindowR3.ts:8:3: [desktop-window-safety] post-await `win.focus()` without `isDestroyed()` / `isAliveWindow()` guard',
		]);

		const raceSameTryProblems = lint(
			'fluxer_api/src/api/search/ExampleRaceR3.ts',
			[
				'export async function sameTrySequentialOverwritten(p1: Promise<void>, p2: Promise<void>) {',
				'\tlet timer: ReturnType<typeof setTimeout> | undefined;',
				'\ttry {',
				'\t\tawait Promise.race([p1, new Promise((_, rej) => { timer = setTimeout(() => rej(new Error("t1")), 5000); })]);',
				'\t\tawait Promise.race([p2, new Promise((_, rej) => { timer = setTimeout(() => rej(new Error("t2")), 5000); })]);',
				'\t} finally { clearTimeout(timer); }',
				'}',
			].join('\n'),
		);
		expect(raceSameTryProblems).toEqual([
			'fluxer_api/src/api/search/ExampleRaceR3.ts:4:9: [promise-race-timeout-leak] `Promise.race` with `setTimeout` without `clearTimeout` leaks a refed timer on early completion',
		]);

		const rustCfgProblems = lint(
			'fluxer_messages/src/example_shard_impl.rs',
			[
				'// #[cfg(test)] inside comment does not truncate production code',
				'#[cfg(test)]',
				'type DeletedMessageKeys = Vec<(i64, i32)>;',
				'enum Storage {',
				'\tProd,',
				'\t#[cfg(test)]',
				'\tTest(DeletedMessageKeys),',
				'}',
				'#[cfg(test)]',
				'mod tests {',
				'\tasync fn test_helper(p: &str) { let _ = std::fs::read(p); }',
				'}',
				'async fn prod_after_test(p: &str) {',
				'\tlet _ = std::fs::read(p);',
				'}',
			].join('\n'),
		);
		expect(rustCfgProblems).toEqual([
			'fluxer_messages/src/example_shard_impl.rs:14:10: [rust-async-blocking-fs] blocking `std::fs::read` inside `async fn prod_after_test` (use `tokio::fs` or `spawn_blocking`)',
		]);
	});
});
