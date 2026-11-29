// SPDX-License-Identifier: AGPL-3.0-or-later

// Fork: unit & fixture tests for tyne-chat/tyne#983 monorepo `web-safety` and `backend-desktop` roadmap rules.

import {execFileSync} from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {describe, expect, it} from 'vitest';
import {parseProtoMessages, readGitFilesAtRef, WorkspaceFacts} from '../../../../scripts/fork-lint/discovery.mjs';
import {lintFileWithPipeline} from '../../../../scripts/fork-lint/engine.mjs';

const TEST_STORES = new Set([
	'@app/features/persona/state/PersonaStore',
	'@app/features/accessibility/state/Accessibility',
]);

describe('fork-lint roadmap rules (tyne-chat/tyne#983)', () => {
	it('flags effect-async-stale-write and expanded effect-missing-cleanup while honoring per-setter/per-resource guards', () => {
		const fixturePath = path.resolve(
			__dirname,
			'../../../../scripts/fork-lint/__fixtures__/web_safety_roadmap.tsx.fixture',
		);
		const fixture = fs.readFileSync(fixturePath, 'utf8');
		const res = lintFileWithPipeline('src/features/channel/components/ComposerFixture.tsx', fixture, 'all', {
			linters: ['web-safety'],
			rules: new Set(['effect-async-stale-write', 'effect-missing-cleanup', 'web-persona-hygiene']),
			mobxStateModules: TEST_STORES,
		});
		expect(res.problems).toEqual([
			'src/features/channel/components/ComposerFixture.tsx:16:30: [effect-async-stale-write] `useEffect` calls state setter `setRatio()` after `.then()` without a dominating `AbortController` signal or cleanup cancellation guard, risking stale state writes on rapid prop changes or unmount (tyne-chat/tyne#938, #977)',
			'src/features/channel/components/ComposerFixture.tsx:17:15: [effect-missing-cleanup] `useEffect` registers `new ResizeObserver()` without releasing that resource in a returned cleanup function',
			'src/features/channel/components/ComposerFixture.tsx:19:3: [effect-missing-cleanup] `useEffect` assigns `leakedTimerRef.current = setTimeout(...)` without clearing `leakedTimerRef` in any `useEffect` cleanup (tyne-chat/tyne#861)',
			'src/features/channel/components/ComposerFixture.tsx:23:17: [web-persona-hygiene] `PersonaStore.activePersonaId` in channel/composer/signal module ignores per-channel persona scope (use `PersonaStore.latchedPersonaFor(channelId)`; `persona/AGENTS.md`)',
			'src/features/channel/components/ComposerFixture.tsx:24:18: [web-persona-hygiene] `PersonaStore.matchOutgoingMessage()` mutates selection and usage counts during render/memo (use `previewOutgoingContent` or `getEffectivePersonaForText`; `persona/AGENTS.md`)',
		]);

		// Verify per-operation cancellation & resource matching + direct setter, awaited args, loop back-edges,
		// unrelated cleanup, mixed resources, and expression-body non-cleanup calls (F-008..F-010, F-040..F-042).
		const regressionRes = lintFileWithPipeline(
			'src/features/persona/utils/AsyncRegression.tsx',
			[
				"import {useEffect, useRef, useState} from 'react';",
				'export function MixedCases({id, store, ready}: {id: string; store: any; ready: boolean}) {',
				'\tconst [data, setData] = useState<string>("");',
				'\tconst timerRef = useRef<number | null>(null);',
				'\t// F-008 / F-040: unrelated timerRef cleanup & unused AbortController do not shield fetch().',
				'\tuseEffect(() => {',
				'\t\tconst ctrl = new AbortController();',
				'\t\tvoid fetch("/other/" + id).then((r) => r.text()).then((t) => setData(t));',
				'\t\treturn () => { timerRef.current = null; ctrl.abort(); };',
				'\t}, [id]);',
				'\t// F-009: direct setter `.then(setData)` and awaited argument `setData(await load())`.',
				'\tuseEffect(() => {',
				'\t\tvoid (async () => {',
				'\t\t\tsetData(await Promise.resolve(id));',
				'\t\t})();',
				'\t\tvoid Promise.resolve(id).then(setData);',
				'\t}, [id]);',
				'\t// F-041: loop back-edge write before await.',
				'\tuseEffect(() => {',
				'\t\tvoid (async () => {',
				'\t\t\twhile (ready) { setData(id); await Promise.resolve(); }',
				'\t\t})();',
				'\t}, [id, ready]);',
				'\t// F-010 / F-042: mixed observer + subscribe where only unsub runs; expression-body non-cleanup.',
				'\tuseEffect(() => {',
				'\t\tconst obs = new ResizeObserver(() => {});',
				'\t\tvoid obs;',
				'\t\tconst unsub = store.subscribe(() => {});',
				'\t\treturn () => unsub();',
				'\t}, [store]);',
				'\tuseEffect(() => clearTimeout(timerRef.current ?? 0), []);',
				'\t// Safe guarded forms.',
				'\tuseEffect(() => {',
				'\t\tconst storeUnsubs = [store.subscribe(() => {})];',
				'\t\treturn () => { storeUnsubs.forEach((u) => u()); };',
				'\t}, [store]);',
				'\tuseEffect(() => {',
				'\t\tconst badUnsubs = [store.subscribe(() => {})];',
				'\t\treturn () => { badUnsubs.forEach((u) => console.log(u)); };',
				'\t}, [store]);',
				'\tuseEffect(() => {',
				'\t\tconst ctrl = new AbortController();',
				'\t\tlet isMounted = true;',
				'\t\tvoid fetch(id, {signal: ctrl.signal}).then((r) => r.text()).then((t) => setData(t));',
				'\t\tvoid (async () => {',
				'\t\t\tconst txt = await fetch(id).then((r) => r.text());',
				'\t\t\tif (isMounted) setData(txt);',
				'\t\t})();',
				'\t\treturn () => { isMounted = false; ctrl.abort(); };',
				'\t}, [id]);',
				'\treturn data;',
				'}',
			].join('\n'),
			'all',
			{
				linters: ['web-safety'],
				rules: new Set(['effect-async-stale-write', 'effect-missing-cleanup']),
			},
		);
		expect(regressionRes.problems).toEqual([
			'src/features/persona/utils/AsyncRegression.tsx:8:64: [effect-async-stale-write] `useEffect` calls state setter `setData()` after `.then()` without a dominating `AbortController` signal or cleanup cancellation guard, risking stale state writes on rapid prop changes or unmount (tyne-chat/tyne#938, #977)',
			'src/features/persona/utils/AsyncRegression.tsx:14:4: [effect-async-stale-write] `useEffect` calls state setter `setData()` after `await` without a dominating `AbortController` signal or cleanup cancellation guard, risking stale state writes on rapid prop changes or unmount (tyne-chat/tyne#938, #977)',
			'src/features/persona/utils/AsyncRegression.tsx:16:33: [effect-async-stale-write] `useEffect` calls state setter `setData()` after `.then()` without a dominating `AbortController` signal or cleanup cancellation guard, risking stale state writes on rapid prop changes or unmount (tyne-chat/tyne#938, #977)',
			'src/features/persona/utils/AsyncRegression.tsx:21:20: [effect-async-stale-write] `useEffect` calls state setter `setData()` after `await` without a dominating `AbortController` signal or cleanup cancellation guard, risking stale state writes on rapid prop changes or unmount (tyne-chat/tyne#938, #977)',
			'src/features/persona/utils/AsyncRegression.tsx:26:15: [effect-missing-cleanup] `useEffect` registers `new ResizeObserver()` without releasing that resource in a returned cleanup function',
			'src/features/persona/utils/AsyncRegression.tsx:38:22: [effect-missing-cleanup] `useEffect` registers `.subscribe()` without releasing that resource in a returned cleanup function',
		]);
	});

	it('enforces synced-field-proto-parity through imported codecs and revision-pinned proto baseline subtraction (F-003, F-015, F-035, F-056)', () => {
		const headProto = parseProtoMessages(
			['syntax = "proto3";', 'message KeyPrefs {', '  bool keep_field = 1;', '  bool extra_field = 2;', '}'].join('\n'),
			'packages/schema/proto/test.proto',
		);
		const baseProto = parseProtoMessages(
			['syntax = "proto3";', 'message KeyPrefs {', '  bool keep_field = 1;', '}'].join('\n'),
			'packages/schema/proto/test.proto',
		);
		const codecModule = [
			'export const encodeKeyPrefs = (s: {keepField: boolean}) => ({keepField: s.keepField});',
			'export const applyKeyPrefs = (s: {keepField: boolean; extraField: boolean}, m: {keepField: boolean; extraField: boolean}) => {',
			'\ts.keepField = m.keepField;',
			'\ts.extraField = m.extraField;',
			'};',
		].join('\n');
		const storeSrc = [
			"import {applyKeyPrefs, encodeKeyPrefs} from '@app/features/input/state/KeyPrefsCodec';",
			"import {makeSyncedField} from '@app/features/user/state/SyncedField';",
			'export function init(store: {keepField: boolean}) {',
			'\t// Unrelated edit.',
			'\tvoid makeSyncedField(store, {',
			"\t\tfield: 'keys',",
			'\t\tschema: KeyPrefsSchema,',
			"\t\tpersist: ['keepField'],",
			'\t\ttoMessage: (s) => encodeKeyPrefs(s),',
			'\t\tapplyMessage: (s, m) => applyKeyPrefs(s, m),',
			'\t});',
			'}',
		].join('\n');
		const baseStoreSrc = storeSrc.replace('\t// Unrelated edit.\n', '');
		const res = lintFileWithPipeline('src/features/input/state/InputKeybind.ts', storeSrc, new Set([4]), {
			linters: ['web-safety'],
			rules: new Set(['synced-field-proto-parity']),
			protoMessagesMap: headProto,
			baseProtoMessagesMap: baseProto,
			forkLines: new Set([4]),
			mergeBaseSource: baseStoreSrc,
			webModuleSources: {
				'fluxer_app/src/features/input/state/KeyPrefsCodec.ts': codecModule,
				'BASE:fluxer_app/src/features/input/state/KeyPrefsCodec.ts': codecModule,
			},
		});
		expect(res.problems).toEqual([
			'src/features/input/state/InputKeybind.ts:5:7: [synced-field-proto-parity] `makeSyncedField(KeyPrefsSchema)` omits protobuf field `KeyPrefs.extra_field` (`extraField`, tag 2) in `toMessage`, silently wiping it on web saves (`packages/schema/AGENTS.md`)',
		]);
	});

	it('enforces IME ordering, strict Lexical editor context, unbounded parallel I/O, and PersonaComposerPill scope (F-019, F-020, F-031, F-043..F-045, F-057)', () => {
		const lexRes = lintFileWithPipeline(
			'src/features/lexical/composer/BadTransformPill.tsx',
			[
				"import {$getRoot, type LexicalEditor} from 'lexical';",
				'export function registerBad(editor: LexicalEditor) {',
				'\teditor.registerUpdateListener(() => { $getRoot(); });',
				'\teditor.update(() => { requestAnimationFrame(() => { $getRoot(); }); });',
				'\treturn editor.registerNodeTransform(TextNode, (node) => {',
				'\t\tnode.markDirty();',
				'\t\tif (editor.isComposing()) return;',
				'\t});',
				'}',
				'export function registerGood(editor: LexicalEditor) {',
				'\teditor.update(() => { $getRoot(); });',
				'\treturn editor.registerNodeTransform(TextNode, (node) => {',
				'\t\tif (editor.isComposing()) return;',
				'\t\tnode.markDirty();',
				'\t});',
				'}',
				'export function BadMentionPill({id, subprofile}: {id: string; subprofile: {avatar_hash: string}}) {',
				"\tvoid fetch('/api/' + id);",
				'\tconst url = `https://cdn/avatars/$' + '{id}/$' + '{subprofile.avatar_hash}.png`;',
				'\treturn <img src={url} alt="" />;',
				'}',
			].join('\n'),
			'all',
			{
				linters: ['web-safety'],
				rules: new Set(['lexical-transform-ime-guard', 'lexical-dollar-and-pill-hygiene', 'web-persona-hygiene']),
			},
		);
		expect(lexRes.problems).toEqual([
			'src/features/lexical/composer/BadTransformPill.tsx:3:40: [lexical-dollar-and-pill-hygiene] Lexical helper `$getRoot()` called outside `editor.update` / `editor.read` / `editorState.read` / `$`-function (`lexical/AGENTS.md`, tyne-chat/tyne#121)',
			'src/features/lexical/composer/BadTransformPill.tsx:4:54: [lexical-dollar-and-pill-hygiene] Lexical helper `$getRoot()` called outside `editor.update` / `editor.read` / `editorState.read` / `$`-function (`lexical/AGENTS.md`, tyne-chat/tyne#121)',
			'src/features/lexical/composer/BadTransformPill.tsx:5:9: [lexical-transform-ime-guard] `registerNodeTransform(...)` callback mutates without a dominating `editor.isComposing()` guard, risking IME composition corruption (`lexical/AGENTS.md`)',
			'src/features/lexical/composer/BadTransformPill.tsx:18:7: [lexical-dollar-and-pill-hygiene] direct network call `fetch()` inside Lexical `decorate()` / pill render fires on every node re-render or hydrate (`lexical/AGENTS.md`)',
			'src/features/lexical/composer/BadTransformPill.tsx:19:14: [web-persona-hygiene] manual persona media URL template bypasses `PERSONA_ASSET_HASH` validation (use `personaAvatarUrls`, `personaTagIconUrls`, or `<PersonaAvatar>`; `persona/AGENTS.md`)',
		]);

		const ioRes = lintFileWithPipeline(
			'src/features/signal_bar/state/Burst.ts',
			[
				'const deleteSig = (id: string) => http.delete("/signals/" + id);',
				'export async function clearAll(ids: Array<string>, http: any) {',
				'\tconst reqs = ids.map(deleteSig);',
				'\tawait Promise.all(reqs);',
				'\tawait Promise.all(ids.slice(0, 100).map((id) => http.delete("/signals/" + id)));',
				'\tawait Promise.all(ids.slice(0, 5).map((id) => http.delete("/signals/" + id)));',
				'\tawait Promise.all(ids.map((id) => ({onClick: () => http.delete("/signals/" + id)})));',
				'}',
			].join('\n'),
			'all',
			{
				linters: ['web-safety'],
				rules: new Set(['web-unbounded-parallel-io']),
			},
		);
		expect(ioRes.problems).toEqual([
			'src/features/signal_bar/state/Burst.ts:4:8: [web-unbounded-parallel-io] unbounded `Promise.all(...map(...))` over `http.delete()` risks tripping the 50 req/s global rate limit (batch or bound concurrency; tyne-chat/tyne#886)',
			'src/features/signal_bar/state/Burst.ts:5:8: [web-unbounded-parallel-io] unbounded `Promise.all(...map(...))` over `http.delete()` risks tripping the 50 req/s global rate limit (batch or bound concurrency; tyne-chat/tyne#886)',
		]);

		const pillPersonaRes = lintFileWithPipeline(
			'src/features/persona/components/PersonaComposerPill.tsx',
			[
				"import {PersonaStore} from '@app/features/persona/state/PersonaStore';",
				'export const pill = () => PersonaStore.activePersona;',
			].join('\n'),
			'all',
			{
				linters: ['web-safety'],
				rules: new Set(['web-persona-hygiene']),
				mobxStateModules: TEST_STORES,
			},
		);
		expect(pillPersonaRes.problems).toHaveLength(1);
	});

	it('flags backend-desktop roadmap soundness regressions across TS, Protobuf, and Rust (F-002..F-049)', () => {
		const fixturePath = path.resolve(
			__dirname,
			'../../../../scripts/fork-lint/__fixtures__/backend_desktop_roadmap.ts.fixture',
		);
		const fixture = fs.readFileSync(fixturePath, 'utf8');
		const desktopRes = lintFileWithPipeline('fluxer_desktop/src/common/ExampleIdentity.ts', fixture, 'all', {
			linters: ['backend-desktop'],
			rules: new Set(['desktop-build-channel-override', 'unbounded-parallel-io']),
		});
		expect(desktopRes.problems).toEqual([
			'fluxer_desktop/src/common/ExampleIdentity.ts:4:7: [desktop-build-channel-override] `Record<BuildChannel, ...>` table `MISSING_OVERRIDE_APP_NAMES` has no active top-level `MISSING_OVERRIDE_APP_NAMES.stable = ...` fork identity override before module reads (`fluxer_desktop/AGENTS.md`)',
			'fluxer_desktop/src/common/ExampleIdentity.ts:23:9: [unbounded-parallel-io] unbounded `Promise.all(...map(...))` over `attachmentService.isExplicitStoredMedia()` fires unthrottled per-item I/O (use `mapWithConcurrency` or batch query; tyne-chat/tyne#886)',
		]);

		// F-025 & F-048: asset table ICON_DIR_NAMES ignored, uncalled helper override rejected.
		const trayRes = lintFileWithPipeline(
			'fluxer_desktop/src/main/DesktopTray.ts',
			[
				'const ICON_DIR_NAMES: Record<BuildChannel, string> = {stable: "icons-stable", canary: "icons-canary", development: "icons-dev"};',
				'const UNCALLED_OVERRIDE_GUID: Record<BuildChannel, string> = {stable: "11c70c9f-a35d-4328-9040-f722dc5fa0a0", canary: "b", development: "c"};',
				'function neverCalled() { UNCALLED_OVERRIDE_GUID.stable = "tyne-guid"; }',
				'export {ICON_DIR_NAMES, neverCalled};',
			].join('\n'),
			'all',
			{
				linters: ['backend-desktop'],
				rules: new Set(['desktop-build-channel-override']),
			},
		);
		expect(trayRes.problems).toEqual([
			'fluxer_desktop/src/main/DesktopTray.ts:2:7: [desktop-build-channel-override] `Record<BuildChannel, ...>` table `UNCALLED_OVERRIDE_GUID` has no active top-level `UNCALLED_OVERRIDE_GUID.stable = ...` fork identity override before module reads (`fluxer_desktop/AGENTS.md`)',
		]);

		// F-026: ShellUpdateSplash allowed when reachable only from Bootstrap.ts, flagged when imported from MainApp.
		const splashGraphs = {
			'fluxer_desktop/src/main/index.ts': "import '@electron/main/AppFeature';",
			'fluxer_desktop/src/main/AppFeature.ts': 'export const ok = true;',
			'fluxer_desktop/src/main/Bootstrap.ts': "import '@electron/main/ShellUpdateSplash';",
			'fluxer_desktop/src/main/ShellUpdateSplash.ts': "import {SplashWindow} from '@electron/main/SplashWindow';",
		};
		const okBootstrapSplash = lintFileWithPipeline(
			'fluxer_desktop/src/main/ShellUpdateSplash.ts',
			splashGraphs['fluxer_desktop/src/main/ShellUpdateSplash.ts'],
			'all',
			{
				linters: ['backend-desktop'],
				rules: new Set(['desktop-import-boundaries']),
				desktopModuleSources: splashGraphs,
			},
		);
		expect(okBootstrapSplash.problems).toEqual([]);

		const badMainSplash = lintFileWithPipeline(
			'fluxer_desktop/src/main/AppFeature.ts',
			"import {armBlockedShellUpdate} from '@electron/main/ShellUpdateSplash'; void armBlockedShellUpdate;",
			'all',
			{
				linters: ['backend-desktop'],
				rules: new Set(['desktop-import-boundaries']),
				desktopModuleSources: {
					...splashGraphs,
					'fluxer_desktop/src/main/AppFeature.ts':
						"import {armBlockedShellUpdate} from '@electron/main/ShellUpdateSplash';",
				},
			},
		);
		expect(badMainSplash.problems).toEqual([
			'fluxer_desktop/src/main/AppFeature.ts:1:1: [desktop-import-boundaries] `MainApp` module reaches `SplashWindow` via `@electron/main/ShellUpdateSplash`; fork desktop builds omit the splash/module system (`fluxer_desktop/AGENTS.md`)',
		]);

		// F-028 / F-049: GatedJsonValidator and extended OpenAPI metadata fields; F-007: ChannelPins ordering.
		const ctrlRes = lintFileWithPipeline(
			'fluxer_api/src/api/persona/BadController.ts',
			[
				"import {GoodSchema, OtherSchema as AliasedSchema} from '@fluxer/schema/src/domains/persona/PersonaApiSchemas';",
				"import {loadPersonaImageSources} from '@app/api/persona/PersonaImageSourceStore';",
				'const LocalBodySchema = z.object({});',
				'export function register(app: any, channelRepository: any) {',
				"\tapp.post('/a', Validator('json', z.object({})), OpenAPI({responseSchema: GoodSchema, requestSchema: z.object({})}));",
				"\tapp.post('/b', GatedJsonValidator(LocalBodySchema, GoodSchema), OpenAPI({responseSchema: AliasedSchema, acceptedResponseSchema: z.object({})}));",
				'\tgenerateSnowflake();',
				'\tvoid loadPersonaImageSources();',
				'\tvoid channelRepository.messages.upsertMessage(nextRow, prevRow);',
				"\tChannelPins.select({where: [ChannelPins.where.eq('channel_id'), ChannelPins.where.lt('pinned_timestamp', 'ts')], limit: 50});",
				'}',
			].join('\n'),
			'all',
			{
				linters: ['backend-desktop'],
				rules: new Set(['api-controller-hygiene', 'api-persona-and-message-hygiene']),
			},
		);
		expect(ctrlRes.problems).toEqual([
			'fluxer_api/src/api/persona/BadController.ts:2:9: [api-persona-and-message-hygiene] `loadPersonaImageSources` imported outside persona export / import-preview modules risks leaking external PluralKit links (`api/persona/AGENTS.md`)',
			'fluxer_api/src/api/persona/BadController.ts:5:35: [api-controller-hygiene] inline schema `z.object({})` in `Validator` fails `RouteExtractor` during `pnpm openapi:generate` (export a named schema from `@fluxer/schema` instead; `packages/schema/AGENTS.md`)',
			'fluxer_api/src/api/persona/BadController.ts:5:102: [api-controller-hygiene] inline schema `z.object({})` in `OpenAPI.requestSchema` fails `RouteExtractor` during `pnpm openapi:generate` (export a named schema from `@fluxer/schema` instead; `packages/schema/AGENTS.md`)',
			'fluxer_api/src/api/persona/BadController.ts:6:36: [api-controller-hygiene] controller-local schema `LocalBodySchema` in `GatedJsonValidator(control)` fails `pnpm openapi:generate` as "Unknown OpenAPI schema" (export from `packages/schema/src/domains/` instead)',
			'fluxer_api/src/api/persona/BadController.ts:6:91: [api-controller-hygiene] aliased schema import `OtherSchema as AliasedSchema` in `OpenAPI.responseSchema` fails `RouteExtractor` during `pnpm openapi:generate`',
			'fluxer_api/src/api/persona/BadController.ts:6:130: [api-controller-hygiene] inline schema `z.object({})` in `OpenAPI.acceptedResponseSchema` fails `RouteExtractor` during `pnpm openapi:generate` (export a named schema from `@fluxer/schema` instead; `packages/schema/AGENTS.md`)',
			'fluxer_api/src/api/persona/BadController.ts:7:2: [api-persona-and-message-hygiene] `generateSnowflake()` in `api/persona/` breaks ms-ordered PluralKit export IDs (use `PersonaIdGenerator`; `api/persona/AGENTS.md`)',
			'fluxer_api/src/api/persona/BadController.ts:8:7: [api-persona-and-message-hygiene] `loadPersonaImageSources()` called outside persona export / import-preview modules (`api/persona/AGENTS.md`)',
			'fluxer_api/src/api/persona/BadController.ts:9:7: [api-persona-and-message-hygiene] rewriting existing message via `messages.upsertMessage(row, oldRow)` outside `withFreshMessage(...)` (or in a helper/timer also reachable without the lock) risks lost concurrent updates (`api/channel/AGENTS.md`)',
			'fluxer_api/src/api/persona/BadController.ts:10:2: [api-persona-and-message-hygiene] `ChannelPins.select(...)` takes limited/cursored rows without `orderBy`, returning oldest rows first on Postgres (`api/channel/AGENTS.md`)',
		]);

		// F-002 / F-034: helper called BOTH inside withFreshMessage and unlocked + timer inside lock;
		// F-027: PersonaService.ts calling loadPersonaImageSources outside previewImport/applyImport.
		const lockAndImageRes = lintFileWithPipeline(
			'fluxer_api/src/api/persona/PersonaService.ts',
			[
				"import {loadPersonaImageSources} from '@app/api/persona/PersonaImageSourceStore';",
				'export class PersonaService {',
				'\tasync previewImport() { return loadPersonaImageSources("u1"); }',
				'\tasync getPublicProfile() { return loadPersonaImageSources("u1"); }',
				'\tasync saveShared(repo: any, row: any, oldRow: any) { await repo.messages.upsertMessage(row, oldRow); }',
				'\tasync editLocked(lock: any, repo: any, row: any, oldRow: any) {',
				'\t\tawait lock.withFreshMessage("c", "m", async () => {',
				'\t\t\tawait this.saveShared(repo, row, oldRow);',
				'\t\t\tsetTimeout(() => { void repo.messages.upsertMessage(row, oldRow); }, 10);',
				'\t\t});',
				'\t}',
				'\tasync retryUnlocked(repo: any, row: any, oldRow: any) {',
				'\t\tawait this.saveShared(repo, row, oldRow);',
				'\t}',
				'}',
			].join('\n'),
			'all',
			{
				linters: ['backend-desktop'],
				rules: new Set(['api-persona-and-message-hygiene']),
			},
		);
		expect(lockAndImageRes.problems).toEqual([
			'fluxer_api/src/api/persona/PersonaService.ts:4:36: [api-persona-and-message-hygiene] `loadPersonaImageSources()` called in `PersonaService.getPublicProfile` outside import preview/apply flows (`api/persona/AGENTS.md`)',
			'fluxer_api/src/api/persona/PersonaService.ts:5:61: [api-persona-and-message-hygiene] rewriting existing message via `messages.upsertMessage(row, oldRow)` outside `withFreshMessage(...)` (or in a helper/timer also reachable without the lock) risks lost concurrent updates (`api/channel/AGENTS.md`)',
			'fluxer_api/src/api/persona/PersonaService.ts:9:28: [api-persona-and-message-hygiene] rewriting existing message via `messages.upsertMessage(row, oldRow)` outside `withFreshMessage(...)` (or in a helper/timer also reachable without the lock) risks lost concurrent updates (`api/channel/AGENTS.md`)',
		]);

		// F-021, F-022, F-046: oneof arms, multiline fields, full reserved 100 to max intervals.
		const protoRes = lintFileWithPipeline(
			'packages/schema/proto/fluxer/user/preferences/v1/preferences.proto',
			[
				'syntax = "proto3";',
				'message SyncedPreferences {',
				'  reserved 100 to max;',
				'  oneof extra_choice {',
				'    bool oneof_retired = 120;',
				'  }',
				'  optional bool',
				'    multiline_reserved = 2200;',
				'  bool good_fork = 90;',
				'}',
			].join('\n'),
			'all',
			{
				linters: ['backend-desktop'],
				rules: new Set(['proto-retired-fields']),
			},
		);
		expect(protoRes.problems).toEqual([
			'packages/schema/proto/fluxer/user/preferences/v1/preferences.proto:5:10: [proto-retired-fields] field `SyncedPreferences.oneof_retired = 120` reuses retired fork tag 120 stripped by `RetiredSyncedPreferenceFields.ts` (tyne-chat/tyne#125, #127)',
			'packages/schema/proto/fluxer/user/preferences/v1/preferences.proto:8:5: [proto-retired-fields] field `SyncedPreferences.multiline_reserved = 2200` reuses `reserved` tag 2200',
		]);

		// F-004, F-023, F-033, F-047: MessageRequest enum, Option with deserialize_with,
		// serde(rename="default"), modified struct header, and char '{' literal before #[cfg(test)].
		const rustMsgRes = lintFileWithPipeline(
			'fluxer_messages/src/types.rs',
			[
				'#[derive(Debug, Clone, Deserialize)]',
				'pub struct Message {',
				'    pub id: String,',
				'    #[serde(rename = "default")]',
				'    pub renamed_req: bool,',
				'    #[serde(deserialize_with = "serde_id::opt_i64_from_string_or_number")]',
				'    pub persona_id: Option<i64>,',
				'}',
				'#[derive(Debug, Clone, Deserialize)]',
				'pub enum MessageRequest {',
				'    GetResponseById {',
				'        threads_mask: bool,',
				'    },',
				'}',
				"pub fn is_brace(c: char) -> bool { c == '{' }",
				'#[cfg(test)]',
				'mod tests {',
				'    #[test] fn ok() {}',
				'}',
				'pub fn trailing_item() {}',
			].join('\n'),
			'all',
			{
				linters: ['backend-desktop'],
				rules: new Set(['rust-fork-serde-default', 'rust-items-after-test-module']),
				forkLines: new Set([2, 4, 5, 6, 7, 12, 20]),
			},
		);
		expect(rustMsgRes.problems).toEqual([
			'fluxer_messages/src/types.rs:5:9: [rust-fork-serde-default] fork-added field `Message.renamed_req` on `Deserialize` type lacks `#[serde(default)]` (breaks rolling NATS/stored-row deserialization; `fluxer_messages/AGENTS.md`)',
			'fluxer_messages/src/types.rs:7:9: [rust-fork-serde-default] fork-added field `Message.persona_id` on `Deserialize` type `Option<T>` with custom `deserialize_with`/`with` still requires `#[serde(default)]` when field is absent (breaks rolling NATS/stored-row deserialization; `fluxer_messages/AGENTS.md`)',
			'fluxer_messages/src/types.rs:12:9: [rust-fork-serde-default] fork-added field `MessageRequest::GetResponseById.threads_mask` on `Deserialize` type lacks `#[serde(default)]` (breaks rolling NATS/stored-row deserialization; `fluxer_messages/AGENTS.md`)',
			'fluxer_messages/src/types.rs:20:1: [rust-items-after-test-module] item placed after inline `#[cfg(test)] mod tests { ... }` triggers Clippy `items_after_test_module` (place items before the test module)',
		]);

		// Shared closing brace `}` on fork-added ApiPersonaMention vs rewritten upstream struct in baseline (F-047).
		const rustBaselineRes = lintFileWithPipeline(
			'fluxer_messages/src/types.rs',
			[
				'#[derive(Debug, Clone, Deserialize)]',
				'pub struct ApiPersonaMention {',
				'    pub user_id: String,',
				'    pub persona_id: String,',
				'}',
				'#[derive(Debug, Clone, Deserialize)]',
				'pub struct ExistingUpstream {',
				'    pub added_req: bool,',
				'}',
			].join('\n'),
			'all',
			{
				linters: ['backend-desktop'],
				rules: new Set(['rust-fork-serde-default']),
				forkLines: new Set([1, 2, 3, 4, 6, 7, 8, 9]),
				mergeBaseSource: ['#[derive(Debug, Clone, Deserialize)]', 'pub struct ExistingUpstream {}'].join('\n'),
			},
		);
		expect(rustBaselineRes.problems).toEqual([
			'fluxer_messages/src/types.rs:8:9: [rust-fork-serde-default] fork-added field `ExistingUpstream.added_req` on `Deserialize` type lacks `#[serde(default)]` (breaks rolling NATS/stored-row deserialization; `fluxer_messages/AGENTS.md`)',
		]);

		// F-024: literal discriminants in binary.rs (including single-expr arms & if-let branches).
		const binRes = lintFileWithPipeline(
			'packages/markdown_parser/rust/src/binary.rs',
			[
				'const FORK_BAD_TAG: u8 = 14;',
				'fn write_node(out: &mut Vec<u8>, node: &Node) {',
				'    match node {',
				'        Node::Fork => { out.push(21); }',
				'        Node::SafeFork => { out.push(255); out.push(0); }',
				'    }',
				'}',
				'fn write_mention(out: &mut Vec<u8>, m: &Mention) {',
				'    match m {',
				'        Mention::New => out.push(7),',
				'        Mention::ForkBranch => { if true { out.push(8); } else { out.push(254); } }',
				'    }',
				'}',
			].join('\n'),
			'all',
			{
				linters: ['backend-desktop'],
				rules: new Set(['markdown-fork-binary-tag-range']),
				forkLines: new Set([1, 4, 5, 10, 11]),
			},
		);
		expect(binRes.problems).toEqual([
			'packages/markdown_parser/rust/src/binary.rs:1:1: [markdown-fork-binary-tag-range] fork markdown binary tag `FORK_BAD_TAG = 14` (14) must count down from `255` (`240..=255`), never taking upstream sequential values (tyne-chat/tyne#135)',
			'packages/markdown_parser/rust/src/binary.rs:4:34: [markdown-fork-binary-tag-range] fork markdown binary tag `write_node.push = 21` (21) must count down from `255` (`240..=255`), never taking upstream sequential values (tyne-chat/tyne#135)',
			'packages/markdown_parser/rust/src/binary.rs:10:34: [markdown-fork-binary-tag-range] fork markdown binary tag `write_mention.push = 7` (7) must count down from `255` (`240..=255`), never taking upstream sequential values (tyne-chat/tyne#135)',
			'packages/markdown_parser/rust/src/binary.rs:11:53: [markdown-fork-binary-tag-range] fork markdown binary tag `write_mention.push = 8` (8) must count down from `255` (`240..=255`), never taking upstream sequential values (tyne-chat/tyne#135)',
		]);
	});

	it('covers Round 2 flow, codec, Rust baseline, and desktop identity refinements', () => {
		// F-008, F-065, F-041, F-010/F-060: pre-await guard reset, returning async branch, for-await, returned unsub, listener match
		const effectR2Res = lintFileWithPipeline(
			'src/features/channel/components/EffectRound2.tsx',
			[
				"import {useEffect, useState} from 'react';",
				'export function EffectRound2({store, emitter, stream, old, cached}: any) {',
				'\tconst [data, setData] = useState<string>("");',
				'\tuseEffect(() => {',
				'\t\tlet cancelled = false;',
				'\t\tvoid (async () => {',
				'\t\t\tif (cancelled) return;',
				'\t\t\tconst v = await fetch("/a").then((r) => r.text());',
				'\t\t\tsetData(v);',
				'\t\t})();',
				'\t\treturn () => { cancelled = true; };',
				'\t}, []);',
				'\tuseEffect(() => {',
				'\t\tlet cancelled = false;',
				'\t\tvoid (async () => {',
				'\t\t\tif (old) { await fetch("/r"); return; }',
				'\t\t\tsetData(cached);',
				'\t\t})();',
				'\t\treturn () => { cancelled = true; };',
				'\t}, [old, cached]);',
				'\tuseEffect(() => {',
				'\t\tlet cancelled = false;',
				'\t\tvoid (async () => {',
				'\t\t\tfor await (const chunk of stream) { setData(chunk); }',
				'\t\t})();',
				'\t\treturn () => { cancelled = true; };',
				'\t}, [stream]);',
				'\tuseEffect(() => {',
				'\t\tconst unsubscribe = store.subscribe(() => {});',
				'\t\treturn unsubscribe;',
				'\t}, [store]);',
				'\tuseEffect(() => {',
				'\t\tconst unsubOne = store.subscribe(() => {});',
				'\t\tconst unsubTwo = store.subscribe(() => {});',
				'\t\treturn unsubOne;',
				'\t}, [store]);',
				'\tuseEffect(() => {',
				'\t\tconst onA = () => {}; const onB = () => {};',
				'\t\temitter.addListener("evtA", onA);',
				'\t\temitter.addListener("evtB", onB);',
				'\t\treturn () => { emitter.off("evtA", onA); };',
				'\t}, [emitter]);',
				'}',
			].join('\n'),
			'all',
			{
				linters: ['web-safety'],
				rules: new Set(['effect-async-stale-write', 'effect-missing-cleanup']),
			},
		);
		expect(effectR2Res.problems).toEqual([
			'src/features/channel/components/EffectRound2.tsx:9:4: [effect-async-stale-write] `useEffect` calls state setter `setData()` after `await` without a dominating `AbortController` signal or cleanup cancellation guard, risking stale state writes on rapid prop changes or unmount (tyne-chat/tyne#938, #977)',
			'src/features/channel/components/EffectRound2.tsx:24:40: [effect-async-stale-write] `useEffect` calls state setter `setData()` after `await` without a dominating `AbortController` signal or cleanup cancellation guard, risking stale state writes on rapid prop changes or unmount (tyne-chat/tyne#938, #977)',
			'src/features/channel/components/EffectRound2.tsx:34:20: [effect-missing-cleanup] `useEffect` registers `.subscribe()` without releasing that resource in a returned cleanup function',
			'src/features/channel/components/EffectRound2.tsx:40:3: [effect-missing-cleanup] `useEffect` registers `.addListener()` without releasing that resource in a returned cleanup function',
		]);

		// F-015 (write keys vs logging/void reads), F-019 (switch transform), F-020 (async editor.update), F-030/F-031/F-043
		const headProto2 = parseProtoMessages(
			['syntax = "proto3";', 'message WriteCheck {', '  bool extra_field = 1;', '}'].join('\n'),
			'packages/schema/proto/w.proto',
		);
		const syncCodec = [
			'export const enc = (s: any) => { console.log(s.extraField); return {}; };',
			'export const dec = (_s: any, m: any) => { void m.extraField; };',
		].join('\n');
		const syncR2 = lintFileWithPipeline(
			'src/features/sync/Store.ts',
			[
				"import {dec, enc} from '@app/features/sync/Codec';",
				"import {makeSyncedField} from '@app/features/user/state/SyncedField';",
				'export function init(s: any) {',
				'\tvoid makeSyncedField(s, {field: "w", schema: WriteCheckSchema, persist: [], toMessage: (x) => enc(x), applyMessage: (x, m) => dec(x, m)});',
				'}',
			].join('\n'),
			'all',
			{
				linters: ['web-safety'],
				rules: new Set(['synced-field-proto-parity']),
				protoMessagesMap: headProto2,
				webModuleSources: {'fluxer_app/src/features/sync/Codec.ts': syncCodec},
			},
		);
		expect(syncR2.problems).toEqual([
			'src/features/sync/Store.ts:4:7: [synced-field-proto-parity] `makeSyncedField(WriteCheckSchema)` omits protobuf field `WriteCheck.extra_field` (`extraField`, tag 1) in `toMessage/applyMessage`, silently wiping it on web saves (`packages/schema/AGENTS.md`)',
		]);

		const lexIoR2 = lintFileWithPipeline(
			'src/features/lexical/composer/Round2LexIo.tsx',
			[
				"import {$getRoot, type LexicalEditor} from 'lexical';",
				'export function setup(editor: LexicalEditor, tick: () => Promise<void>) {',
				'\teditor.update(async () => { await tick(); $getRoot(); });',
				'\teditor.update(async () => { const r = $getRoot(); await tick(); void r; });',
				'\treturn editor.registerNodeTransform(TextNode, (node) => {',
				'\t\tswitch (node.getType()) { case "x": node.remove(); if (editor.isComposing()) return; }',
				'\t});',
				'}',
				'export class Loader {',
				'\tasync load(id: string) { return fetch("/i/" + id); }',
				'\tasync run(ids: string[], http: any) {',
				'\t\tlet n = 5; n = 100;',
				'\t\tawait Promise.all(ids.slice(0, n).map((id) => http.get(id)));',
				'\t\tawait Promise.all(ids.map(this.load));',
				'\t\tawait Promise.all(ids.map((id) => () => fetch(id)));',
				'\t\tawait Promise.all(ids.map((id) => (async () => fetch(id))()));',
				'\t}',
				'}',
			].join('\n'),
			'all',
			{
				linters: ['web-safety'],
				rules: new Set(['lexical-dollar-and-pill-hygiene', 'lexical-transform-ime-guard', 'web-unbounded-parallel-io']),
			},
		);
		expect(lexIoR2.problems).toEqual([
			'src/features/lexical/composer/Round2LexIo.tsx:3:44: [lexical-dollar-and-pill-hygiene] Lexical helper `$getRoot()` called outside `editor.update` / `editor.read` / `editorState.read` / `$`-function (`lexical/AGENTS.md`, tyne-chat/tyne#121)',
			'src/features/lexical/composer/Round2LexIo.tsx:5:9: [lexical-transform-ime-guard] `registerNodeTransform(...)` callback mutates without a dominating `editor.isComposing()` guard, risking IME composition corruption (`lexical/AGENTS.md`)',
			'src/features/lexical/composer/Round2LexIo.tsx:13:9: [web-unbounded-parallel-io] unbounded `Promise.all(...map(...))` over `http.get()` risks tripping the 50 req/s global rate limit (batch or bound concurrency; tyne-chat/tyne#886)',
			'src/features/lexical/composer/Round2LexIo.tsx:14:9: [web-unbounded-parallel-io] unbounded `Promise.all(...map(...))` over `fetch()` risks tripping the 50 req/s global rate limit (batch or bound concurrency; tyne-chat/tyne#886)',
			'src/features/lexical/composer/Round2LexIo.tsx:16:9: [web-unbounded-parallel-io] unbounded `Promise.all(...map(...))` over `fetch()` risks tripping the 50 req/s global rate limit (batch or bound concurrency; tyne-chat/tyne#886)',
		]);

		// F-025 (process.platform conditional), F-048 (URL table non-identity), F-064 (gated-only inline ok), F-071 (acceptedResponseSchema null), F-027 (aliased loadSources), F-002/F-068/F-069
		const desktopR2 = lintFileWithPipeline(
			'fluxer_desktop/src/common/ConstantsR2.ts',
			[
				'type BuildChannel = "stable" | "canary" | "development";',
				'const DOC_HELP_LINKS: Record<BuildChannel, string> = {stable: "https://fluxer.app/docs", canary: "https://canary", development: "https://dev"};',
				'const CHANNEL_APP_GUIDS: Record<BuildChannel, string> = {stable: "old", canary: "b", development: "c"};',
				'if (process.platform === "darwin") { CHANNEL_APP_GUIDS.stable = "tyne-mac"; }',
				'export {DOC_HELP_LINKS, CHANNEL_APP_GUIDS};',
			].join('\n'),
			'all',
			{linters: ['backend-desktop'], rules: new Set(['desktop-build-channel-override'])},
		);
		expect(desktopR2.problems).toEqual([
			'fluxer_desktop/src/common/ConstantsR2.ts:3:7: [desktop-build-channel-override] `Record<BuildChannel, ...>` table `CHANNEL_APP_GUIDS` has no active top-level `CHANNEL_APP_GUIDS.stable = ...` fork identity override before module reads (`fluxer_desktop/AGENTS.md`)',
		]);

		const ctrlR2 = lintFileWithPipeline(
			'fluxer_api/src/api/persona/PersonaR2Controller.ts',
			[
				"import {ControlSchema, OkResSchema} from '@fluxer/schema';",
				'export const route1 = GatedJsonValidator(ControlSchema, z.object({x: z.string()}), {});',
				'export const meta1 = OpenAPI({responseSchema: OkResSchema, acceptedResponseSchema: null});',
			].join('\n'),
			'all',
			{linters: ['backend-desktop'], rules: new Set(['api-controller-hygiene'])},
		);
		expect(ctrlR2.problems).toEqual([
			'fluxer_api/src/api/persona/PersonaR2Controller.ts:3:84: [api-controller-hygiene] inline schema `null` in `OpenAPI.acceptedResponseSchema` fails `RouteExtractor` during `pnpm openapi:generate` (export a named schema from `@fluxer/schema` instead; `packages/schema/AGENTS.md`)',
		]);

		const personaServiceR2 = lintFileWithPipeline(
			'fluxer_api/src/api/persona/PersonaService.ts',
			[
				"import {loadPersonaImageSources as loadSources} from '@app/api/persona/PersonaImageSourceStore';",
				'export class PersonaService {',
				'\tasync listProfiles() { return loadSources("u1"); }',
				'\tasync editBudgetLocked(lock: any, deps: any, msgId: string) {',
				'\t\treturn lock.withFreshMessage("c", msgId, async (fresh: any) =>',
				'\t\t\tdeps.crosspostPropagation.withPublishedEditBudget({fresh, actor: "author"}, () =>',
				'\t\t\t\tdeps.persistenceService.updateMessage({id: fresh.id}),',
				'\t\t\t),',
				'\t\t);',
				'\t}',
				'}',
				'async function applyShared(repo: any, row: any, oldRow: any) { await repo.messages.upsertMessage(row, oldRow); }',
				'export async function run(lock: any, repo: any, row: any, oldRow: any) {',
				'\tawait lock.withFreshMessage("c", "m", applyShared);',
				'\tawait applyShared(repo, row, oldRow);',
				'}',
			].join('\n'),
			'all',
			{linters: ['backend-desktop'], rules: new Set(['api-persona-and-message-hygiene'])},
		);
		expect(personaServiceR2.problems).toEqual([
			'fluxer_api/src/api/persona/PersonaService.ts:3:32: [api-persona-and-message-hygiene] `loadPersonaImageSources()` called in `PersonaService.listProfiles` outside import preview/apply flows (`api/persona/AGENTS.md`)',
			'fluxer_api/src/api/persona/PersonaService.ts:12:70: [api-persona-and-message-hygiene] rewriting existing message via `messages.upsertMessage(row, oldRow)` outside `withFreshMessage(...)` (or in a helper/timer also reachable without the lock) risks lost concurrent updates (`api/channel/AGENTS.md`)',
		]);

		// F-023 (multiline serde attr) & F-062 (new enum variant vs existing variant)
		const rustR2 = lintFileWithPipeline(
			'fluxer_messages/src/types.rs',
			[
				'#[derive(Debug, Clone, Deserialize)]',
				'pub struct Message {',
				'    #[serde(',
				'        deserialize_with = "serde_id::opt_i64_from_string_or_number"',
				'    )]',
				'    pub persona_id: Option<i64>,',
				'}',
				'#[derive(Debug, Clone, Deserialize)]',
				'pub enum Req {',
				'    Old { a: u8 },',
				'    New { only_new: bool },',
				'}',
			].join('\n'),
			'all',
			{
				linters: ['backend-desktop'],
				rules: new Set(['rust-fork-serde-default']),
				forkLines: new Set([3, 4, 5, 6, 11]),
				mergeBaseSource: [
					'#[derive(Debug, Clone, Deserialize)]',
					'pub struct Message {}',
					'pub enum Req { Old { a: u8 } }',
				].join('\n'),
			},
		);
		expect(rustR2.problems).toEqual([
			'fluxer_messages/src/types.rs:6:9: [rust-fork-serde-default] fork-added field `Message.persona_id` on `Deserialize` type `Option<T>` with custom `deserialize_with`/`with` still requires `#[serde(default)]` when field is absent (breaks rolling NATS/stored-row deserialization; `fluxer_messages/AGENTS.md`)',
		]);

		// F-061 (dir import falls through to index.ts & git tree returns null) + F-067 (graph hit avoids reparse)
		const tmpRepo = fs.mkdtempSync(path.join(os.tmpdir(), 'fork-lint-r2-'));
		try {
			fs.mkdirSync(path.join(tmpRepo, 'fluxer_app/src/lib/react'), {recursive: true});
			fs.writeFileSync(
				path.join(tmpRepo, 'fluxer_app/src/lib/react/index.ts'),
				'export const encodeDir = (v: any) => ({okField: v.okField});\n',
			);
			execFileSync('git', ['init'], {cwd: tmpRepo, stdio: 'pipe'});
			execFileSync('git', ['config', 'user.email', 'test@example.com'], {cwd: tmpRepo, stdio: 'pipe'});
			execFileSync('git', ['config', 'user.name', 'Test'], {cwd: tmpRepo, stdio: 'pipe'});
			execFileSync('git', ['add', '.'], {cwd: tmpRepo, stdio: 'pipe'});
			execFileSync('git', ['commit', '-m', 'init'], {cwd: tmpRepo, stdio: 'pipe'});
			const facts = new WorkspaceFacts({repoRoot: tmpRepo});
			const keys = facts.getExportedWebCodecWriteKeys('src/features/sync/Store.ts', '@app/lib/react', 'encodeDir');
			expect(keys ? [...keys] : null).toEqual(['okField']);
			const blobs = readGitFilesAtRef(tmpRepo, 'HEAD', [
				'fluxer_app/src/lib/react',
				'fluxer_app/src/lib/react/index.ts',
			]);
			expect(blobs.get('fluxer_app/src/lib/react')).toBeNull();
			expect(typeof blobs.get('fluxer_app/src/lib/react/index.ts')).toBe('string');

			let readCount = 0;
			const desktopSrcMap = new Map([
				['fluxer_desktop/src/main/index.ts', "import '@electron/main/SafeDep';"],
				['fluxer_desktop/src/main/SafeDep.ts', "import '@electron/main/LeafDep';"],
				['fluxer_desktop/src/main/LeafDep.ts', 'export const x = 1;'],
			]);
			const origGet = desktopSrcMap.get.bind(desktopSrcMap);
			desktopSrcMap.get = (k) => {
				if (k === 'fluxer_desktop/src/main/LeafDep.ts') readCount++;
				return origGet(k);
			};
			const countedFacts = new WorkspaceFacts({
				repoRoot: tmpRepo,
				desktopModuleSources: desktopSrcMap,
			});
			expect(
				countedFacts.isDesktopSplashReachableImport('fluxer_desktop/src/main/index.ts', '@electron/main/SafeDep'),
			).toBe(false);
			expect(
				countedFacts.isDesktopSplashReachableImport('fluxer_desktop/src/main/SafeDep.ts', '@electron/main/LeafDep'),
			).toBe(false);
			expect(readCount).toBe(1);
		} finally {
			fs.rmSync(tmpRepo, {recursive: true, force: true});
		}
	});

	it('covers Round 3 soundness and desktop storage-dir refinements', () => {
		// F-073 / F-002: async forEach and discarded async helper rejected; sync forEach & awaited withPublishedEditBudget allowed
		const r3LockRes = lintFileWithPipeline(
			'fluxer_api/src/api/channel/services/EditR3Service.ts',
			[
				'export class EditR3Service {',
				'\tprivate async persistLater(fresh: any) { await this.repo.messages.upsertMessage({}, fresh.toRow()); }',
				'\tasync run(c: any, m: any, items: any[]) {',
				'\t\tawait this.lock.withFreshMessage(c, m, async (fresh: any) => {',
				'\t\t\titems.forEach(async (item: any) => { await this.prep(item); await this.repo.messages.upsertMessage({}, fresh.toRow()); });',
				'\t\t\titems.forEach((item: any) => { this.repo.messages.updateMessage(item); });',
				'\t\t\tvoid this.persistLater(fresh);',
				'\t\t\tawait this.crosspost.withPublishedEditBudget({fresh}, () => this.repo.messages.updateMessage({}));',
				'\t\t});',
				'\t}',
				'}',
			].join('\n'),
			'all',
			{linters: ['backend-desktop'], rules: new Set(['api-persona-and-message-hygiene'])},
		);
		expect(r3LockRes.problems).toHaveLength(2);
		expect(r3LockRes.problems[0]).toContain(':2:');
		expect(r3LockRes.problems[1]).toContain(':5:');

		// F-074 / F-025: camelCase channelStorageDirectoryMap detected; mixed platform && FLUXER_FORK_IDENTITY rejected; real guard allowed
		const r3UserDataBad = lintFileWithPipeline(
			'fluxer_desktop/src/common/UserDataPathBad.ts',
			[
				'type BuildChannel = "stable" | "canary";',
				'const channelStorageDirectoryMap: Record<BuildChannel, string> = {stable: "fluxer", canary: "fluxercanary"};',
				'if (process.env.FLUXER_FORK_IDENTITY === "1" && process.platform === "darwin") {',
				'\tchannelStorageDirectoryMap.stable = "tyne";',
				'}',
			].join('\n'),
			'all',
			{linters: ['backend-desktop'], rules: new Set(['desktop-build-channel-override'])},
		);
		expect(r3UserDataBad.problems).toHaveLength(1);
		const r3UserDataOk = lintFileWithPipeline(
			'fluxer_desktop/src/common/UserDataPathOk.ts',
			[
				'type BuildChannel = "stable" | "canary";',
				'const channelStorageDirectoryMap: Record<BuildChannel, string> = {stable: "fluxer", canary: "fluxercanary"};',
				'if (typeof process.env === "object" && process.env.FLUXER_FORK_IDENTITY === "1") {',
				'\tchannelStorageDirectoryMap.stable = "tyne";',
				'}',
			].join('\n'),
			'all',
			{linters: ['backend-desktop'], rules: new Set(['desktop-build-channel-override'])},
		);
		expect(r3UserDataOk.problems).toEqual([]);

		// F-075, F-076, F-065, F-008: switch without default, try-return-finally, loop-only-return, .then(_, setError)
		const r3EffectRes = lintFileWithPipeline(
			'src/features/channel/components/EffectR3.tsx',
			[
				"import {useEffect, useState} from 'react';",
				'export function EffectR3({old, cached, code}: any) {',
				'\tconst [data, setData] = useState<string>("");',
				'\tconst [err, setErr] = useState<string>("");',
				'\tuseEffect(() => {',
				'\t\tvoid (async () => {',
				'\t\t\tawait fetch("/a");',
				'\t\t\tswitch (code) { case 1: return; }',
				'\t\t\tsetData("after-switch");',
				'\t\t})();',
				'\t}, [code]);',
				'\tuseEffect(() => {',
				'\t\tvoid (async () => {',
				'\t\t\ttry { if (old) { await fetch("/r"); return; } } finally { setData("in-finally"); }',
				'\t\t})();',
				'\t}, [old]);',
				'\tuseEffect(() => {',
				'\t\tconst ctrl = new AbortController();',
				'\t\tfetch("/s", {signal: ctrl.signal}).then(setData, setErr);',
				'\t\treturn () => ctrl.abort();',
				'\t}, []);',
				'\tuseEffect(() => {',
				'\t\tvoid (async () => {',
				'\t\t\tfor (let i = 0; i < 1; i++) { await fetch("/l"); return; }',
				'\t\t\tsetData(cached);',
				'\t\t})();',
				'\t}, [cached]);',
				'}',
			].join('\n'),
			'all',
			{linters: ['web-safety'], rules: new Set(['effect-async-stale-write'])},
		);
		expect(r3EffectRes.problems).toHaveLength(3);
		expect(r3EffectRes.problems[0]).toContain(':9:');
		expect(r3EffectRes.problems[1]).toContain(':14:');
		expect(r3EffectRes.problems[2]).toContain(':19:');

		// F-078 / F-010: member-expression handlers on emitter & 2-arg ComponentBus subscribe/unsubscribe
		const r3CleanupRes = lintFileWithPipeline(
			'src/features/channel/components/CleanupR3.tsx',
			[
				"import {useEffect} from 'react';",
				'export function CleanupR3({emitter, bus, handlers, onA, onB}: any) {',
				'\tuseEffect(() => {',
				'\t\temitter.addListener("change", handlers.onChange);',
				'\t\treturn () => emitter.off("change", handlers.onOther);',
				'\t}, [emitter, handlers]);',
				'\tuseEffect(() => {',
				'\t\tbus.subscribe("EVT_A", onA);',
				'\t\tbus.subscribe("EVT_B", onB);',
				'\t\treturn () => { bus.unsubscribe("EVT_A", onA); };',
				'\t}, [bus, onA, onB]);',
				'}',
			].join('\n'),
			'all',
			{linters: ['web-safety'], rules: new Set(['effect-missing-cleanup'])},
		);
		expect(r3CleanupRes.problems).toHaveLength(2);
		expect(r3CleanupRes.problems[0]).toContain(':4:');
		expect(r3CleanupRes.problems[1]).toContain(':9:');

		// F-079 / F-024: block arms without commas + tag swap against baseline in binary.rs
		const binBaseline = [
			'fn write_node(out: &mut Vec<u8>, n: &Node) {',
			'    match n {',
			'        Node::A => { out.push(0); }',
			'        Node::B => { out.push(1); }',
			'    }',
			'}',
		].join('\n');
		const binSwapped = [
			'fn write_node(out: &mut Vec<u8>, n: &Node) {',
			'    match n {',
			'        Node::A => { out.push(1); }',
			'        Node::B => { out.push(7); }',
			'    }',
			'}',
		].join('\n');
		const r3BinRes = lintFileWithPipeline('packages/markdown_parser/rust/src/binary.rs', binSwapped, new Set([3, 4]), {
			linters: ['backend-desktop'],
			rules: new Set(['markdown-fork-binary-tag-range']),
			forkLines: new Set([3, 4]),
			mergeBaseSource: binBaseline,
		});
		expect(r3BinRes.problems).toHaveLength(2);

		// F-080 / F-023: baseline #[serde(rename)] enum variant + attribute-only Option edit
		const rustBase = [
			'#[derive(Deserialize)]',
			'pub enum Req {',
			'    #[serde(rename = "req")] Existing {',
			'        old: Option<u32>,',
			'    },',
			'}',
			'#[derive(Deserialize)]',
			'pub struct OptMsg {',
			'    opt: Option<i64>,',
			'}',
		].join('\n');
		const rustHead = [
			'#[derive(Deserialize)]',
			'pub enum Req {',
			'    #[serde(rename = "req")] Existing {',
			'        old: Option<u32>,',
			'        added_req: bool,',
			'    },',
			'}',
			'#[derive(Deserialize)]',
			'pub struct OptMsg {',
			'    #[serde(deserialize_with = "parse_opt")]',
			'    opt: Option<i64>,',
			'}',
		].join('\n');
		const r3SerdeRes = lintFileWithPipeline('fluxer_messages/src/types.rs', rustHead, new Set([2, 3, 4, 5, 6, 10]), {
			linters: ['backend-desktop'],
			rules: new Set(['rust-fork-serde-default']),
			forkLines: new Set([2, 3, 4, 5, 6, 10]),
			mergeBaseSource: rustBase,
		});
		expect(r3SerdeRes.problems).toHaveLength(2);
		expect(r3SerdeRes.problems[0]).toContain('Req::Existing.added_req');
		expect(r3SerdeRes.problems[1]).toContain('OptMsg.opt');

		// F-015 ObjectPattern, F-019 array-cb mutation, F-020 named async + async IIFE, F-028 computed key, F-030/F-043 this.load & Promise.resolve().then
		const r3WebMisc = lintFileWithPipeline(
			'src/features/lexical/LexR3.ts',
			[
				"import {$getRoot} from 'lexical';",
				'async function refresh(editor: any) { await Promise.resolve(); $getRoot(); }',
				'export function setupR3(editor: any, nodes: any[]) {',
				'\teditor.update(refresh);',
				'\teditor.update(() => { void (async () => { await Promise.resolve(); $getRoot(); })(); });',
				'\teditor.registerNodeTransform(Object, () => { nodes.forEach((n) => n.remove()); if (editor.isComposing()) return; });',
				'}',
			].join('\n'),
			'all',
			{linters: ['web-safety'], rules: new Set(['lexical-dollar-and-pill-hygiene', 'lexical-transform-ime-guard'])},
		);
		expect(r3WebMisc.problems).toHaveLength(3);

		const r3ApiCtrlAndIo = lintFileWithPipeline(
			'fluxer_api/src/api/r3/R3Controller.ts',
			[
				'export class R3Ctrl {',
				'\tasync load(id: string) { return this.httpClient.get("/x/" + id); }',
				'\tasync batch(ids: string[]) {',
				'\t\tawait Promise.all(ids.map((id) => this.load(id)));',
				'\t\tawait Promise.all(ids.map((id) => Promise.resolve(id).then((x) => fetch("/y/" + x))));',
				'\t}',
				'\t@OpenAPI({["responseSchema"]: z.object({})})',
				'\thandle() {}',
				'}',
			].join('\n'),
			'all',
			{linters: ['backend-desktop'], rules: new Set(['unbounded-parallel-io', 'api-controller-hygiene'])},
		);
		expect(r3ApiCtrlAndIo.problems).toHaveLength(3);

		const pProto = parseProtoMessages(
			['syntax = "proto3";', 'message Destr {', '  bool extra_field = 1;', '}'].join('\n'),
			'packages/schema/proto/p.proto',
		);
		const r3Destr = lintFileWithPipeline(
			'src/features/sync/DestrStore.ts',
			'export const S = makeSyncedField(k, {schema: DestrSchema, toMessage: ({extraField}: any) => ({}), applyMessage: (_s: any, m: any) => m.extraField});',
			'all',
			{
				linters: ['web-safety'],
				rules: new Set(['synced-field-proto-parity']),
				protoMessagesMap: pProto,
			},
		);
		expect(r3Destr.problems).toHaveLength(1);
		expect(r3Destr.problems[0]).toContain('`toMessage`');
	});

	it('covers Round 4 soundness refinements (lock wrappers, try/finally, loops, ref listeners, Rust)', () => {
		// F-089: Serde attr across intervening comment/blank line still applies to Option<T>
		const rustAttrHead = [
			'#[derive(Deserialize)]',
			'pub struct OptCommented {',
			'    #[serde(deserialize_with = "parse_opt")]',
			'    // keeps custom deserializer attached across comments and blanks',
			'',
			'    opt: Option<i64>,',
			'}',
		].join('\n');
		const rustAttrBase = ['#[derive(Deserialize)]', 'pub struct OptCommented {', '    opt: Option<i64>,', '}'].join(
			'\n',
		);
		const r4SerdeComment = lintFileWithPipeline('fluxer_messages/src/types.rs', rustAttrHead, new Set([3]), {
			linters: ['backend-desktop'],
			rules: new Set(['rust-fork-serde-default']),
			forkLines: new Set([3]),
			mergeBaseSource: rustAttrBase,
		});
		expect(r4SerdeComment.problems).toHaveLength(1);
		expect(r4SerdeComment.problems[0]).toContain('OptCommented.opt');

		// F-079: Swapping discriminant pushes between if-let / else branches in the same match arm is caught
		const binBranchBase = [
			'fn write_mention(kind: MentionKind, out: &mut Vec<u8>) {',
			'    match kind {',
			'        MentionKind::User { persona_id } => {',
			'            if let Some(pid) = persona_id {',
			'                out.push(0);',
			'            } else {',
			'                out.push(1);',
			'            }',
			'        }',
			'    }',
			'}',
		].join('\n');
		const binBranchSwapped = [
			'fn write_mention(kind: MentionKind, out: &mut Vec<u8>) {',
			'    match kind {',
			'        MentionKind::User { persona_id } => {',
			'            if let Some(pid) = persona_id {',
			'                out.push(1);',
			'            } else {',
			'                out.push(0);',
			'            }',
			'        }',
			'    }',
			'}',
		].join('\n');
		const r4BinBranch = lintFileWithPipeline(
			'packages/markdown_parser/rust/src/binary.rs',
			binBranchSwapped,
			new Set([5, 7]),
			{
				linters: ['backend-desktop'],
				rules: new Set(['markdown-fork-binary-tag-range']),
				forkLines: new Set([5, 7]),
				mergeBaseSource: binBranchBase,
			},
		);
		expect(r4BinBranch.problems).toHaveLength(2);

		// Splitting upstream unbranched `MentionKind::User` into fork `if let` (255) + `else` (0) passes,
		// while moving `0` into `if let` is caught.
		const binUnbranchedBase = [
			'fn write_mention(kind: MentionKind, out: &mut Vec<u8>) {',
			'    match kind {',
			'        MentionKind::User { id } => {',
			'            out.push(0);',
			'        }',
			'    }',
			'}',
		].join('\n');
		const binSplitOk = [
			'fn write_mention(kind: MentionKind, out: &mut Vec<u8>) {',
			'    match kind {',
			'        MentionKind::User { id, persona_id } => {',
			'            if let Some(_pid) = persona_id {',
			'                out.push(255);',
			'            } else {',
			'                out.push(0);',
			'            }',
			'        }',
			'    }',
			'}',
		].join('\n');
		const binSplitSwapped = [
			'fn write_mention(kind: MentionKind, out: &mut Vec<u8>) {',
			'    match kind {',
			'        MentionKind::User { id, persona_id } => {',
			'            if let Some(_pid) = persona_id {',
			'                out.push(0);',
			'            } else {',
			'                out.push(255);',
			'            }',
			'        }',
			'    }',
			'}',
		].join('\n');
		const r4BinSplitOk = lintFileWithPipeline(
			'packages/markdown_parser/rust/src/binary.rs',
			binSplitOk,
			new Set([5, 7]),
			{
				linters: ['backend-desktop'],
				rules: new Set(['markdown-fork-binary-tag-range']),
				forkLines: new Set([5, 7]),
				mergeBaseSource: binUnbranchedBase,
			},
		);
		expect(r4BinSplitOk.problems).toHaveLength(0);
		const r4BinSplitBad = lintFileWithPipeline(
			'packages/markdown_parser/rust/src/binary.rs',
			binSplitSwapped,
			new Set([5, 7]),
			{
				linters: ['backend-desktop'],
				rules: new Set(['markdown-fork-binary-tag-range']),
				forkLines: new Set([5, 7]),
				mergeBaseSource: binUnbranchedBase,
			},
		);
		expect(r4BinSplitBad.problems).toHaveLength(1);

		// F-085, F-086, F-073, F-092, F-002: message lock async join, return aggregate, async array returns, and with* wrappers
		const r4LockRes = lintFileWithPipeline(
			'fluxer_api/src/api/channel/services/message/MsgLockR4.ts',
			[
				'export class MsgLockR4 {',
				'\tconstructor(private lock: any, private repo: any, private crosspost: any) {}',
				'\tasync run(c: string, m: string, ids: string[]) {',
				'\t\tawait this.lock.withFreshMessage(c, m, async () => {',
				'\t\t\tawait Promise.all(ids.map(async () => { await this.repo.messages.upsertMessage({}, {}); }));', // F-085 BAD: Promise.all rejects fast
				'\t\t});',
				'\t\tawait this.lock.withFreshMessage(c, m, async () => {',
				'\t\t\treturn Promise.allSettled(ids.map(async () => { await this.repo.messages.upsertMessage({}, {}); }));', // F-086 OK: returned allSettled
				'\t\t});',
				'\t\tawait this.lock.withFreshMessage(c, m, async () =>',
				'\t\t\tPromise.allSettled(ids.map(async () => { await this.repo.messages.upsertMessage({}, {}); })),', // F-086 OK: concise allSettled
				'\t\t);',
				'\t\tawait this.lock.withFreshMessage(c, m, async () => {',
				'\t\t\treturn ids.map(async () => { await this.repo.messages.upsertMessage({}, {}); });', // F-073 / F-092 BAD: unjoined returned map
				'\t\t});',
				'\t\tawait this.lock.withFreshMessage(c, m, async () =>',
				'\t\t\tids.map(async () => { await this.repo.messages.upsertMessage({}, {}); }),', // F-092 BAD: concise map
				'\t\t);',
				'\t\tawait this.lock.withFreshMessage(c, m, async () => {',
				'\t\t\treturn this.crosspost.runLater(async () => { await this.repo.messages.upsertMessage({}, {}); });', // F-002 BAD: non-with*/Transaction wrapper
				'\t\t});',
				'\t\tawait this.lock.withFreshMessage(c, m, async () => {',
				'\t\t\treturn this.crosspost.withTransaction(async () => { await this.repo.messages.upsertMessage({}, {}); });', // F-002 OK: Transaction wrapper
				'\t\t});',
				'\t}',
				'}',
			].join('\n'),
			'all',
			{linters: ['backend-desktop'], rules: new Set(['api-persona-and-message-hygiene'])},
		);
		expect(r4LockRes.problems).toHaveLength(4);

		// F-076, F-065, F-087, F-088, F-078: try/finally exit preservation, loop continue, for await zero-iter, mutated ref listener
		const r4WebRes = lintFileWithPipeline(
			'src/features/r4/WebR4.tsx',
			[
				"import {useEffect, useRef, useState} from 'react';",
				'export function WebR4(bus: any, items: any[], stream: AsyncIterable<any>, old: boolean) {',
				'\tconst [data, setData] = useState<any>(null);',
				'\tconst handlers = useRef<any>(() => {});',
				'\tuseEffect(() => {',
				'\t\tasync function f1() {',
				'\t\t\ttry { if (old) { try { return; } finally { await Promise.resolve(); } } } finally { setData(1); }', // F-076 BAD
				'\t\t}',
				'\t\tasync function f2() {',
				'\t\t\ttry { if (old) { await Promise.resolve(); return; } } finally { log(); } setData(2);', // F-065 OK
				'\t\t}',
				'\t\tasync function f3() {',
				'\t\t\tfor (const item of items) { await Promise.resolve(item); continue; } setData(3);', // F-087 BAD
				'\t\t}',
				'\t\tasync function f4() {',
				'\t\t\tfor await (const _item of stream) { return; } setData(4);', // F-088 BAD
				'\t\t}',
				'\t\tvoid f1(); void f2(); void f3(); void f4();',
				'\t}, [old, items, stream]);',
				'\tuseEffect(() => {',
				"\t\tbus.addListener('ev', handlers.current);",
				'\t\thandlers.current = () => {};',
				"\t\treturn () => bus.removeListener('ev', handlers.current);", // F-078 BAD: handlers.current mutated before removeListener
				'\t}, [bus]);',
				'\tuseEffect(() => {',
				'\t\tconst h = handlers.current;',
				"\t\tbus.addListener('ev2', h);",
				'\t\thandlers.current = () => {};',
				"\t\treturn () => bus.removeListener('ev2', h);", // F-078 OK: immutable local captured handler
				'\t}, [bus]);',
				'\treturn data;',
				'}',
			].join('\n'),
			'all',
			{linters: ['web-safety'], rules: new Set(['effect-async-stale-write', 'effect-missing-cleanup'])},
		);
		expect(r4WebRes.problems).toHaveLength(4);
		expect(r4WebRes.problems.some((p) => p.includes(':7:') && p.includes('setData'))).toBe(true);
		expect(r4WebRes.problems.some((p) => p.includes(':13:') && p.includes('setData'))).toBe(true);
		expect(r4WebRes.problems.some((p) => p.includes(':16:') && p.includes('setData'))).toBe(true);
		expect(r4WebRes.problems.some((p) => p.includes(':21:') && p.includes('.addListener()'))).toBe(true);
	});

	it('covers Round 5 soundness & false-positive fixes (F-073, F-079, F-085, F-086, F-088, F-094, F-098, F-099, F-101)', () => {
		// F-099: Adding only a comment in/beside an existing #[serde(deserialize_with = ...)] does not flag untouched Option<T>
		const r5SerdeCommentBase = [
			'#[derive(Deserialize)]',
			'pub struct ExistingOpt {',
			'    #[serde(',
			'        deserialize_with = "parse_opt"',
			'    )]',
			'    opt: Option<i64>,',
			'}',
		].join('\n');
		const r5SerdeCommentHead = [
			'#[derive(Deserialize)]',
			'pub struct ExistingOpt {',
			'    #[serde(',
			'        // fork explanatory comment',
			'        deserialize_with = "parse_opt"',
			'    )]',
			'    opt: Option<i64>,',
			'}',
		].join('\n');
		const r5SerdeRes = lintFileWithPipeline('fluxer_messages/src/types.rs', r5SerdeCommentHead, new Set([4]), {
			linters: ['backend-desktop'],
			rules: new Set(['rust-fork-serde-default']),
			forkLines: new Set([4]),
			mergeBaseSource: r5SerdeCommentBase,
		});
		expect(r5SerdeRes.problems).toHaveLength(0);

		// F-098 + F-079: None-first plain branch inherits unbranched tag 0, while flipping is_some -> is_none to invert tags fails
		const binUnbranchedBase = [
			'fn write_mention(kind: MentionKind, out: &mut Vec<u8>) {',
			'    match kind {',
			'        MentionKind::User { id } => {',
			'            out.push(0);',
			'        }',
			'    }',
			'}',
		].join('\n');
		const binNoneFirstOk = [
			'fn write_mention(kind: MentionKind, out: &mut Vec<u8>) {',
			'    match kind {',
			'        MentionKind::User { id, persona_id } => {',
			'            if persona_id.is_none() {',
			'                out.push(0);',
			'            } else {',
			'                out.push(255);',
			'            }',
			'        }',
			'    }',
			'}',
		].join('\n');
		expect(
			lintFileWithPipeline('packages/markdown_parser/rust/src/binary.rs', binNoneFirstOk, new Set([4, 5, 7]), {
				linters: ['backend-desktop'],
				rules: new Set(['markdown-fork-binary-tag-range']),
				forkLines: new Set([4, 5, 7]),
				mergeBaseSource: binUnbranchedBase,
			}).problems,
		).toHaveLength(0);

		const binGuardSwapBase = [
			'fn write_mention(kind: MentionKind, out: &mut Vec<u8>) {',
			'    match kind {',
			'        MentionKind::User { id, persona_id } => {',
			'            if persona_id.is_some() {',
			'                out.push(255);',
			'            } else {',
			'                out.push(0);',
			'            }',
			'        }',
			'    }',
			'}',
		].join('\n');
		const binGuardSwapHead = [
			'fn write_mention(kind: MentionKind, out: &mut Vec<u8>) {',
			'    match kind {',
			'        MentionKind::User { id, persona_id } => {',
			'            if persona_id.is_none() {',
			'                out.push(255);',
			'            } else {',
			'                out.push(0);',
			'            }',
			'        }',
			'    }',
			'}',
		].join('\n');
		expect(
			lintFileWithPipeline('packages/markdown_parser/rust/src/binary.rs', binGuardSwapHead, new Set([4]), {
				linters: ['backend-desktop'],
				rules: new Set(['markdown-fork-binary-tag-range']),
				forkLines: new Set([4]),
				mergeBaseSource: binGuardSwapBase,
			}).problems,
		).toHaveLength(1);

		// F-085, F-086, F-094, F-073: promise-returning map in Promise.all, const joined = Promise.allSettled(...), verified wrappers vs withTimeout, return ids.map(id => this.persistLater(id))
		const r5LockRes = lintFileWithPipeline(
			'fluxer_api/src/api/channel/services/message/MsgLockR5.ts',
			[
				'export class MsgLockR5 {',
				'\tconstructor(private lock: any, private repo: any, private crosspost: any) {}',
				'\tprivate async persistLater(fresh: any) { await this.repo.messages.upsertMessage({}, fresh.toRow()); }',
				'\tasync run(c: string, m: string, ids: string[], withTimeout: any) {',
				'\t\tawait this.lock.withFreshMessage(c, m, async (fresh: any) => {',
				'\t\t\tawait Promise.all(ids.map((id) => this.repo.messages.upsertMessage({}, fresh.toRow())));', // F-085 BAD
				'\t\t\treturn withTimeout(async () => { await this.repo.messages.upsertMessage({}, fresh.toRow()); });', // F-094 BAD
				'\t\t});',
				'\t\tawait this.lock.withFreshMessage(c, m, async (fresh: any) => {',
				'\t\t\tconst joined = Promise.allSettled(ids.map(async () => { await this.repo.messages.upsertMessage({}, fresh.toRow()); }));',
				'\t\t\treturn joined;', // F-086 OK
				'\t\t});',
				'\t\tawait this.lock.withFreshMessage(c, m, async (fresh: any) => {',
				'\t\t\treturn ids.map((_id) => this.persistLater(fresh));', // F-073 BAD (also flags persistLater at line 3)
				'\t\t});',
				'\t}',
				'}',
			].join('\n'),
			'all',
			{linters: ['backend-desktop'], rules: new Set(['api-persona-and-message-hygiene'])},
		);
		expect(r5LockRes.problems).toHaveLength(3);

		// F-088 & F-101: for await with AbortSignal still flags 0-iter empty stream; mutually exclusive if (enabled) / else listener writes allowed
		const r5WebRes = lintFileWithPipeline(
			'src/features/r5/WebR5.tsx',
			[
				"import {useEffect, useRef, useState} from 'react';",
				'export function WebR5(bus: any, streamFn: any, enabled: boolean) {',
				'\tconst [data, setData] = useState<any>(null);',
				'\tconst handlers = useRef<any>(() => {});',
				'\tuseEffect(() => {',
				'\t\tconst ctrl = new AbortController();',
				'\t\tasync function run() {',
				'\t\t\tfor await (const _item of streamFn(ctrl.signal)) { return; }',
				'\t\t\tsetData("empty");', // F-088 BAD: normal 0-iter exhaustion does not abort
				'\t\t}',
				'\t\tvoid run();',
				'\t\treturn () => ctrl.abort();',
				'\t}, [streamFn]);',
				'\tuseEffect(() => {',
				'\t\tif (enabled) {',
				"\t\t\tbus.addListener('ev', handlers.current);",
				"\t\t\treturn () => bus.removeListener('ev', handlers.current);", // F-101 OK: else branch write unreachable
				'\t\t} else {',
				'\t\t\thandlers.current = () => {};',
				'\t\t}',
				'\t\treturn undefined;',
				'\t}, [bus, enabled]);',
				'\treturn data;',
				'}',
			].join('\n'),
			'all',
			{linters: ['web-safety'], rules: new Set(['effect-async-stale-write', 'effect-missing-cleanup'])},
		);
		expect(r5WebRes.problems).toHaveLength(1);
		expect(r5WebRes.problems[0]).toContain(':9:');
		expect(r5WebRes.problems[0]).toContain('setData');
	});
});
