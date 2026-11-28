// SPDX-License-Identifier: AGPL-3.0-or-later

// Fork: tests of scripts/fork-web-safety-lint.mjs (tyne-chat/tyne#947).

import fs from 'node:fs';
import path from 'node:path';
import {describe, expect, it} from 'vitest';
import {ReviewedLintCatalog, ReviewedLintEntry} from '../../../../scripts/fork-lint-reviewed.mjs';
import {lintWebSafetySource} from '../../../../scripts/fork-web-safety-lint.mjs';

const TEST_STORES = new Set([
	'@app/features/persona/state/PersonaStore',
	'@app/features/user/state/Users',
	'@app/features/guild/state/GuildMembers',
	'@app/features/accessibility/state/Accessibility',
	'@app/features/app/state/RuntimeConfig',
	'@app/features/emoji/state/EmojiPicker',
]);

const lint = (
	source: string,
	file = 'src/Example.tsx',
	lines: 'all' | Set<number> = 'all',
	reviewed?: ReviewedLintCatalog,
): Array<string> => lintWebSafetySource(file, source, lines, {mobxStateModules: TEST_STORES, reviewed});

describe('fork-web-safety-lint', () => {
	it('flags missing-observer when a component reads a MobX store during render without observer()', () => {
		const problems = lint(
			[
				"import {PersonaStore} from '@app/features/persona/state/PersonaStore';",
				"import Users from '@app/features/user/state/Users';",
				"import RuntimeConfig from '@app/features/app/state/RuntimeConfig';",
				'export function BadPanel() {',
				'\tconst name = Users.currentUser?.username;',
				'\treturn <div>{name}{RuntimeConfig.productName}</div>;',
				'}',
				'export function GoodWrapped() {',
				'\treturn <div>{PersonaStore.personas.length}</div>;',
				'}',
				'export const Wrapped = observer(GoodWrapped);',
				'export const OkEventProp = ({children}: {children?: unknown}) => <button type="button" onClick={PersonaStore.reset}>{children}</button>;',
			].join('\n'),
		);
		expect(problems).toEqual([
			'src/Example.tsx:5:15: [missing-observer] component `BadPanel` reads `Users.currentUser` during render without `observer()` (never re-renders on store changes)',
		]);
	});

	it('flags mobx-stale-memo without reactive deps while allowing versioned deps and useCallback', () => {
		const problems = lint(
			[
				"import GuildMembers from '@app/features/guild/state/GuildMembers';",
				"import {observer} from 'mobx-react-lite';",
				"import {useCallback, useMemo} from 'react';",
				'export const MemberCard = observer(({guildId, userId}: {guildId: string; userId: string}) => {',
				'\tconst stale = useMemo(() => GuildMembers.getMember(guildId, userId), [guildId, userId]);',
				'\tconst versioned = useMemo(() => GuildMembers.getMember(guildId, userId), [guildId, userId, GuildMembers.membersVersion]);',
				'\tconst onPress = useCallback(() => GuildMembers.getMember(guildId, userId), [guildId, userId]);',
				'\treturn <button type="button" onClick={() => onPress()}>{stale?.nick ?? versioned?.nick}</button>;',
				'});',
			].join('\n'),
		);
		expect(problems).toEqual([
			'src/Example.tsx:5:30: [mobx-stale-memo] `useMemo` reads `GuildMembers.getMember` without `useMobxMemo` or a reactive property on `GuildMembers` in its dependency array (breaks MobX updates once memoized; tyne-chat/tyne#937)',
		]);
	});

	it('flags uncaptured timers that set React state or run intervals', () => {
		const problems = lint(
			[
				"import {useRef, useState} from 'react';",
				'export function FlashModal() {',
				'\tconst [flashing, setFlashing] = useState(false);',
				'\tconst ref = useRef<number | null>(null);',
				'\tconst bad = () => {',
				'\t\twindow.setTimeout(() => setFlashing(false), 300);',
				'\t\tsetInterval(() => {}, 1000);',
				'\t};',
				'\tconst good = () => {',
				'\t\tref.current = window.setTimeout(() => setFlashing(false), 300);',
				'\t};',
				'\treturn <button type="button" onClick={bad}>{String(flashing)}{String(good)}</button>;',
				'}',
			].join('\n'),
		);
		expect(problems).toEqual([
			'src/Example.tsx:6:3: [uncaptured-timer] uncaptured `setTimeout` calling React state setter cannot be cleared on unmount (store timer ID in a ref and clear in useEffect cleanup; tyne-chat/tyne#861)',
			'src/Example.tsx:7:3: [uncaptured-timer] uncaptured `setInterval` cannot be cleared on unmount (store timer ID in a ref and clear in useEffect cleanup; tyne-chat/tyne#861)',
		]);
	});

	it('flags effect-missing-cleanup for listeners, intervals, and MobX reactions without cleanup return', () => {
		const problems = lint(
			[
				"import {reaction} from 'mobx';",
				"import {useEffect} from 'react';",
				'export function BadEffects({onTick}: {onTick: () => void}) {',
				'\tuseEffect(() => {',
				"\t\twindow.addEventListener('resize', onTick);",
				'\t\tsetInterval(onTick, 500);',
				'\t\treaction(() => 1, onTick);',
				'\t}, [onTick]);',
				'\tuseEffect(() => {',
				"\t\twindow.addEventListener('resize', onTick, {once: true});",
				'\t\tconst stop = reaction(() => 1, onTick);',
				'\t\treturn () => stop();',
				'\t}, [onTick]);',
				'\tuseEffect(() => reaction(() => 1, onTick), [onTick]);',
				'\treturn null;',
				'}',
			].join('\n'),
		);
		expect(problems).toEqual([
			'src/Example.tsx:5:3: [effect-missing-cleanup] `useEffect` registers `addEventListener()` without returning a cleanup function',
			'src/Example.tsx:6:3: [effect-missing-cleanup] `useEffect` registers `setInterval()` without returning a cleanup function',
			'src/Example.tsx:7:3: [effect-missing-cleanup] `useEffect` registers `reaction()` without returning a cleanup function',
		]);
	});

	it('flags raw-web-storage outside platform/state', () => {
		expect(
			lint(
				[
					'export function readRaw() {',
					"\treturn window.localStorage.getItem('k') ?? sessionStorage.getItem('s');",
					'}',
				].join('\n'),
				'src/features/emoji/state/Foo.ts',
			),
		).toEqual([
			'src/features/emoji/state/Foo.ts:2:16: [raw-web-storage] direct `localStorage` usage fails in production builds where storage is stripped (use AppStorage / makePersistent; tyne-chat/tyne#140)',
			'src/features/emoji/state/Foo.ts:2:45: [raw-web-storage] direct `sessionStorage` usage fails in production builds where storage is stripped (use AppStorage / makePersistent; tyne-chat/tyne#140)',
		]);
		expect(
			lint(
				"export function ok() { return window.localStorage.getItem('k'); }",
				'src/features/platform/state/Preboot.ts',
			),
		).toEqual([]);
	});

	it('flags messages-untracked-read when observer reads Messages without Messages.version', () => {
		const problems = lint(
			[
				"import Messages from '@app/features/messaging/state/MessagingMessages';",
				"import {observer} from 'mobx-react-lite';",
				'export const BadChip = observer(({c, m}: {c: string; m: string}) => {',
				'\tconst msg = Messages.getMessage(c, m);',
				'\treturn <span>{msg?.content}</span>;',
				'});',
				'export const GoodChip = observer(({c, m}: {c: string; m: string}) => {',
				'\tvoid Messages.version;',
				'\tconst msg = Messages.getCachedMessages(c)?.get(m);',
				'\treturn <span>{msg?.content}</span>;',
				'});',
			].join('\n'),
		);
		expect(problems).toEqual([
			'src/Example.tsx:4:14: [messages-untracked-read] `BadChip` calls `Messages.getMessage()` during render without reading `Messages.version` (Messages is not deep-observable)',
		]);
	});

	it('flags zoom-blind-viewport in JS/TS and CSS and respects ignore comments', () => {
		expect(
			lint(
				[
					'export function checkWidth() {',
					"\tconst m = window.matchMedia('(max-width: 600px)');",
					'\t// web-safety-ignore[zoom-blind-viewport]: intentional mobile-only check',
					'\tconst small = window.innerWidth < 640;',
					'\treturn m.matches || small;',
					'}',
				].join('\n'),
				'src/Example.ts',
			),
		).toEqual([
			"src/Example.ts:2:12: [zoom-blind-viewport] `matchMedia('(max-width: 600px)')` without `getAppRemScale()` ignores desktop zoom (tyne-chat/tyne#639)",
		]);
		expect(
			lint(
				[
					'@media (max-width: 480px) { .a { color: red; } }',
					'/* px-ok: iOS zoom guard */',
					'@media (max-width: 480px) { .b { color: blue; } }',
				].join('\n'),
				'src/Example.module.css',
			),
		).toEqual([
			'src/Example.module.css:1:1: [zoom-blind-viewport] CSS @media pixel query `@media (max-width: 480px) { .a { color: red; } }` ignores desktop zoom (use @container in rem or mark with `/* px-ok: <reason> */`; tyne-chat/tyne#639)',
		]);
	});

	it('suppresses reviewed upstream exceptions across line shifts without suppressing unreviewed findings', () => {
		const catalog = ReviewedLintCatalog.fromEntries([
			new ReviewedLintEntry({
				linter: 'web-safety',
				rule: 'mobx-stale-memo',
				file: 'fluxer_app/src/Example.tsx',
				enclosing: 'useReviewedHook',
				symbol: 'PersonaStore.personas',
				target: 'useMemo',
				reason: 'reviewed hook invalidation',
			}),
		]);

		const source = [
			"import {useMemo} from 'react';",
			"import {PersonaStore} from '@app/features/persona/state/PersonaStore';",
			'export function useReviewedHook() {',
			'\tconst items = useMemo(() => PersonaStore.personas, []);',
			'\treturn items;',
			'}',
			'export function useUnreviewedHook() {',
			'\tconst items = useMemo(() => PersonaStore.personas, []);',
			'\treturn items;',
			'}',
		].join('\n');

		// Prepend blank lines to simulate upstream line shifts above both hooks.
		const problems = lint(`\n\n${source}`, 'src/Example.tsx', 'all', catalog);
		expect(problems).toEqual([
			'src/Example.tsx:10:30: [mobx-stale-memo] `useMemo` reads `PersonaStore.personas` without `useMobxMemo` or a reactive property on `PersonaStore` in its dependency array (breaks MobX updates once memoized; tyne-chat/tyne#937)',
		]);
		expect(catalog.unmatchedEntries('web-safety')).toEqual([]);

		// Removing the matched code makes the reviewed entry stale.
		const emptyCatalog = ReviewedLintCatalog.fromEntries(catalog.entries);
		expect(lint('export const x = 1;', 'src/Example.tsx', 'all', emptyCatalog)).toEqual([]);
		expect(emptyCatalog.unmatchedEntries('web-safety')).toHaveLength(1);
	});

	it('validates reviewed catalog schema constraints and parses scripts/fork-lint-reviewed.json', () => {
		expect(() =>
			ReviewedLintCatalog.fromJsonString(
				'{"version":1,"entries":[{"linter":"web-safety","rule":"mobx-stale-memo","file":"fluxer_app/src/A.tsx","enclosing":"Foo"}]}',
			),
		).toThrow();
		expect(() =>
			ReviewedLintCatalog.fromJsonString(
				'{"version":1,"entries":[{"linter":"web-safety","file":"fluxer_app/src/A.tsx","enclosing":"Foo","reason":"missing rule"}]}',
			),
		).toThrow();
		expect(() =>
			ReviewedLintCatalog.fromJsonString(
				'{"version":1,"entries":[{"linter":"web-safety","rule":"mobx-stale-memo","file":"/abs/A.tsx","enclosing":"Foo","reason":"leading slash"}]}',
			),
		).toThrow();
		expect(() =>
			ReviewedLintCatalog.fromJsonString(
				'{"version":1,"entries":[{"linter":"web-safety","rule":"mobx-stale-memo","file":"fluxer_app/src/A.tsx","reason":"missing narrowing selector"}]}',
			),
		).toThrow();

		const diskPath = path.resolve(import.meta.dirname, '../../../../scripts/fork-lint-reviewed.json');
		const loaded = ReviewedLintCatalog.fromJsonString(fs.readFileSync(diskPath, 'utf8'), diskPath);
		expect(loaded.entries.length).toBeGreaterThanOrEqual(1);
	});

	it('treats useMobxMemo as safe for mobx-stale-memo while still enforcing missing-observer', () => {
		expect(
			lint(
				[
					"import {observer} from 'mobx-react-lite';",
					"import {useMobxMemo} from '@app/features/platform/hooks/useMobxMemo';",
					"import GuildMembers from '@app/features/guild/state/GuildMembers';",
					'export const Good = observer(({ids}: {ids: string[]}) => {',
					'\tconst items = useMobxMemo(() => ids.map((id) => GuildMembers.getMembers(id)), [ids]);',
					'\treturn <div>{items.length}</div>;',
					'});',
				].join('\n'),
				'src/Example.tsx',
			),
		).toEqual([]);

		expect(
			lint(
				[
					"import {useMobxMemo} from '@app/features/platform/hooks/useMobxMemo';",
					"import GuildMembers from '@app/features/guild/state/GuildMembers';",
					'export function Unobserved({ids}: {ids: string[]}) {',
					'\tconst items = useMobxMemo(() => ids.map((id) => GuildMembers.getMembers(id)), [ids]);',
					'\treturn <div>{items.length}</div>;',
					'}',
				].join('\n'),
				'src/Example.tsx',
			),
		).toEqual([
			'src/Example.tsx:4:50: [missing-observer] component `Unobserved` reads `GuildMembers.getMembers` during render without `observer()` (never re-renders on store changes)',
		]);
	});

	it('ignores shadowed localStorage/sessionStorage variables while still flagging unshadowed globals and self-initializers', () => {
		const problems = lint(
			[
				'export function migrate(localStorage: Record<string, string>) {',
				'\tconst copy = {...localStorage};',
				'\tconst sessionStorage = getProtectedSessionStorage();',
				'\tif (copy.a) sessionStorage.getItem("k");',
				'\twindow.localStorage.getItem("stillGlobal");',
				'}',
				'export function selfInit() {',
				'\tconst localStorage = localStorage;',
				'\treturn localStorage;',
				'}',
				'export function unshadowed() {',
				'\treturn sessionStorage.getItem("raw");',
				'}',
			].join('\n'),
			'src/features/app/domain_migration/Example.ts',
		);
		expect(problems).toEqual([
			'src/features/app/domain_migration/Example.ts:5:9: [raw-web-storage] direct `localStorage` usage fails in production builds where storage is stripped (use AppStorage / makePersistent; tyne-chat/tyne#140)',
			'src/features/app/domain_migration/Example.ts:8:23: [raw-web-storage] direct `localStorage` usage fails in production builds where storage is stripped (use AppStorage / makePersistent; tyne-chat/tyne#140)',
			'src/features/app/domain_migration/Example.ts:12:9: [raw-web-storage] direct `sessionStorage` usage fails in production builds where storage is stripped (use AppStorage / makePersistent; tyne-chat/tyne#140)',
		]);
	});

	it('allows DOMRect viewport bounds and explicit Platform tablet/mobile guards while flagging negated or unguarded breakpoints', () => {
		const problems = lint(
			[
				'export function rectBounds(rect: DOMRect, el: HTMLElement) {',
				'\tconst measured = el.getBoundingClientRect();',
				'\treturn rect.top < window.innerHeight && rect.left < window.innerWidth && measured.top >= window.innerHeight;',
				'}',
				'export function mobileLayout() {',
				'\tif (Platform.isTabletDevice) {',
				'\t\treturn window.innerWidth < 768;',
				'\t}',
				'\tif (!Platform.isMobileDevice) {',
				'\t\treturn window.innerWidth < 768;',
				'\t}',
				'\treturn window.innerHeight < 600;',
				'}',
			].join('\n'),
			'src/features/boot_state/Example.ts',
		);
		expect(problems).toEqual([
			'src/features/boot_state/Example.ts:10:10: [zoom-blind-viewport] `window.innerWidth` comparison without `getAppRemScale()` ignores desktop zoom (tyne-chat/tyne#639)',
			'src/features/boot_state/Example.ts:12:9: [zoom-blind-viewport] `window.innerHeight` comparison without `getAppRemScale()` ignores desktop zoom (tyne-chat/tyne#639)',
		]);
	});

	it('tracks enclosing store snapshot bindings and explicit 3rd-arg EmojiPicker.getFrecentEmojis deps in useMemo', () => {
		const problems = lint(
			[
				"import {observer} from 'mobx-react-lite';",
				"import {useMemo} from 'react';",
				"import Users from '@app/features/user/state/Users';",
				"import EmojiPicker from '@app/features/emoji/state/EmojiPicker';",
				'export const List = observer(({ids, allEmojis, pinnedRanking}: {ids: string[]; allEmojis: any[]; pinnedRanking: any}) => {',
				'\tconst usersSnapshot = Users.usersList;',
				'\tconst resolved = useMemo(() => ids.map((id) => Users.getUser(id)), [ids, usersSnapshot]);',
				'\tconst missingSnapshotDep = useMemo(() => ids.map((id) => Users.getUser(id)), [ids]);',
				'\tconst frecentWithOverride = useMemo(() => EmojiPicker.getFrecentEmojis(allEmojis, 42, pinnedRanking), [allEmojis, pinnedRanking]);',
				'\tconst frecentTwoArgs = useMemo(() => EmojiPicker.getFrecentEmojis(allEmojis, 42), [allEmojis]);',
				'\treturn <div>{resolved.length}{missingSnapshotDep.length}{frecentWithOverride.length}{frecentTwoArgs.length}</div>;',
				'});',
			].join('\n'),
			'src/Example.tsx',
		);
		expect(problems).toEqual([
			'src/Example.tsx:8:59: [mobx-stale-memo] `useMemo` reads `Users.getUser` without `useMobxMemo` or a reactive property on `Users` in its dependency array (breaks MobX updates once memoized; tyne-chat/tyne#937)',
			'src/Example.tsx:10:39: [mobx-stale-memo] `useMemo` reads `EmojiPicker.getFrecentEmojis` without `useMobxMemo` or a reactive property on `EmojiPicker` in its dependency array (breaks MobX updates once memoized; tyne-chat/tyne#937)',
		]);
	});

	it('flags mobx-stale-memo for false reactive substrings and bare store deps, and allows useMobxMemo/member versions', () => {
		const problems = lint(
			[
				"import PersonaStore from '@app/features/persona/state/PersonaStore';",
				"import {observer} from 'mobx-react-lite';",
				"import {useMemo} from 'react';",
				'export const Panel = observer(({accountId, retryCount, id}: {accountId: string; retryCount: number; id: string}) => {',
				'\tconst storeAlias = PersonaStore;',
				'\tconst a = useMemo(() => PersonaStore.personas.filter((p) => p.id === accountId), [accountId]);',
				'\tconst b = useMemo(() => PersonaStore.personas.filter((p) => p.id === id), [retryCount, id]);',
				'\tconst c = useMemo(() => storeAlias.personas.filter((p) => p.id === id), [PersonaStore, id]);',
				'\tconst d = useMemo(() => PersonaStore.personas.filter((p) => p.id === id), [PersonaStore.version, id]);',
				'\treturn <div>{a.length + b.length + c.length + d.length}</div>;',
				'});',
			].join('\n'),
		);
		expect(problems).toEqual([
			'src/Example.tsx:6:26: [mobx-stale-memo] `useMemo` reads `PersonaStore.personas` without `useMobxMemo` or a reactive property on `PersonaStore` in its dependency array (breaks MobX updates once memoized; tyne-chat/tyne#937)',
			'src/Example.tsx:7:26: [mobx-stale-memo] `useMemo` reads `PersonaStore.personas` without `useMobxMemo` or a reactive property on `PersonaStore` in its dependency array (breaks MobX updates once memoized; tyne-chat/tyne#937)',
			'src/Example.tsx:8:26: [mobx-stale-memo] `useMemo` reads `PersonaStore.personas` without `useMobxMemo` or a reactive property on `PersonaStore` in its dependency array (breaks MobX updates once memoized; tyne-chat/tyne#937)',
		]);
	});

	it('rejects false reactive dep substrings like accountId/conversionId and passes real pre-fix regression fixtures', () => {
		const fixturesDir = path.resolve(import.meta.dirname, '../../../../scripts/fork-lint/__fixtures__');
		const staleMemoFixture = fs.readFileSync(path.join(fixturesDir, 'tyne937_mobx_stale_memo.tsx.fixture'), 'utf8');
		const memoProblems = lint(staleMemoFixture, 'src/tyne937_mobx_stale_memo.fixture.tsx');
		expect(memoProblems).toEqual([
			'src/tyne937_mobx_stale_memo.fixture.tsx:11:7: [mobx-stale-memo] `useMemo` reads `PersonaStore.personas` without `useMobxMemo` or a reactive property on `PersonaStore` in its dependency array (breaks MobX updates once memoized; tyne-chat/tyne#937)',
			'src/tyne937_mobx_stale_memo.fixture.tsx:17:37: [mobx-stale-memo] `useMemo` reads `PersonaStore.personas` without `useMobxMemo` or a reactive property on `PersonaStore` in its dependency array (breaks MobX updates once memoized; tyne-chat/tyne#937)',
		]);

		const crossStoreProblems = lint(
			[
				"import PersonaStore from '@app/features/persona/state/PersonaStore';",
				"import Users from '@app/features/user/state/Users';",
				"import {observer} from 'mobx-react-lite';",
				"import {useMemo} from 'react';",
				'export const Cross = observer(({uid}: {uid: string}) => {',
				'\tconst v = useMemo(() => [PersonaStore.personas.length, Users.getUser(uid)?.username], [PersonaStore.version, uid]);',
				'\treturn <span>{String(v[0])}{String(v[1])}</span>;',
				'});',
			].join('\n'),
		);
		expect(crossStoreProblems).toEqual([
			'src/Example.tsx:6:57: [mobx-stale-memo] `useMemo` reads `Users.getUser` without `useMobxMemo` or a reactive property on `Users` in its dependency array (breaks MobX updates once memoized; tyne-chat/tyne#937)',
		]);

		const timerFixture = fs.readFileSync(path.join(fixturesDir, 'tyne861_uncaptured_timer.tsx.fixture'), 'utf8');
		const timerProblems = lint(timerFixture, 'src/tyne861_uncaptured_timer.fixture.tsx');
		expect(timerProblems).toHaveLength(1);
		expect(timerProblems[0]).toContain('[uncaptured-timer]');
		expect(timerProblems[0]).toContain(':11:');
	});

	it('rejects stable store method references (F-011) and nested version properties on another store (F-131)', () => {
		const problems = lint(
			[
				"import PersonaStore from '@app/features/persona/state/PersonaStore';",
				"import Users from '@app/features/user/state/Users';",
				"import {observer} from 'mobx-react-lite';",
				"import {useMemo} from 'react';",
				'export const Panel = observer(() => {',
				'\tconst badToString = useMemo(() => PersonaStore.personas.length, [PersonaStore.toString]);',
				'\tconst badMethodRef = useMemo(() => PersonaStore.getPersonas(), [PersonaStore.getPersonas]);',
				'\tconst badOtherNested = useMemo(() => PersonaStore.personas.length, [Users.settings.version]);',
				'\tconst otherVersion = Users.settings.version;',
				'\tconst badOtherLocalRev = useMemo(() => PersonaStore.personas.length, [otherVersion]);',
				'\tconst goodOwnNested = useMemo(() => PersonaStore.personas.length, [PersonaStore.settings.version]);',
				'\tconst ownVersion = PersonaStore.settings.version;',
				'\tconst goodOwnLocalRev = useMemo(() => PersonaStore.personas.length, [ownVersion]);',
				'\tlet reusedVersion = PersonaStore.settings.version;',
				'\tconst goodReusedBeforeLaterAssign = useMemo(() => PersonaStore.personas.length, [reusedVersion]);',
				'\treusedVersion = Users.settings.version;',
				'\tlet branchVersion = PersonaStore.settings.version;',
				'\tif (Users.settings.version > 0) branchVersion = Users.settings.version;',
				'\tconst badPriorBranchAssign = useMemo(() => PersonaStore.personas.length, [branchVersion]);',
				'\tconst goodProp = useMemo(() => PersonaStore.personas.length, [PersonaStore.personas.length]);',
				'\treturn <div>{badToString + badMethodRef.length + badOtherNested + badOtherLocalRev + goodOwnNested + goodOwnLocalRev + goodReusedBeforeLaterAssign + badPriorBranchAssign + reusedVersion + goodProp}</div>;',
				'});',
			].join('\n'),
		);
		expect(problems).toEqual([
			'src/Example.tsx:6:36: [mobx-stale-memo] `useMemo` reads `PersonaStore.personas` without `useMobxMemo` or a reactive property on `PersonaStore` in its dependency array (breaks MobX updates once memoized; tyne-chat/tyne#937)',
			'src/Example.tsx:7:37: [mobx-stale-memo] `useMemo` reads `PersonaStore.getPersonas` without `useMobxMemo` or a reactive property on `PersonaStore` in its dependency array (breaks MobX updates once memoized; tyne-chat/tyne#937)',
			'src/Example.tsx:8:39: [mobx-stale-memo] `useMemo` reads `PersonaStore.personas` without `useMobxMemo` or a reactive property on `PersonaStore` in its dependency array (breaks MobX updates once memoized; tyne-chat/tyne#937)',
			'src/Example.tsx:10:41: [mobx-stale-memo] `useMemo` reads `PersonaStore.personas` without `useMobxMemo` or a reactive property on `PersonaStore` in its dependency array (breaks MobX updates once memoized; tyne-chat/tyne#937)',
			'src/Example.tsx:19:45: [mobx-stale-memo] `useMemo` reads `PersonaStore.personas` without `useMobxMemo` or a reactive property on `PersonaStore` in its dependency array (breaks MobX updates once memoized; tyne-chat/tyne#937)',
		]);
	});

	it('checks alias reachability (F-164) and non-local memo dependency writes across renders (F-175)', () => {
		const problems = lint(
			[
				"import PersonaStore from '@app/features/persona/state/PersonaStore';",
				"import Users from '@app/features/user/state/Users';",
				"import {observer} from 'mobx-react-lite';",
				"import {useMemo} from 'react';",
				'let moduleVersion = PersonaStore.settings.version;',
				'export const Panel = observer(() => {',
				'\tlet temp = PersonaStore.settings.version ?? 0;',
				'\tconst version = temp;',
				'\tconst okAlias = useMemo(() => PersonaStore.personas.length, [version]);',
				'\ttemp = Users.settings.version;',
				'\tconst badModule = useMemo(() => PersonaStore.personas.length, [moduleVersion]);',
				'\tmoduleVersion = Users.settings.version;',
				'\treturn <div>{okAlias + badModule + temp + moduleVersion}</div>;',
				'});',
			].join('\n'),
		);
		expect(problems).toEqual([
			'src/Example.tsx:11:34: [mobx-stale-memo] `useMemo` reads `PersonaStore.personas` without `useMobxMemo` or a reactive property on `PersonaStore` in its dependency array (breaks MobX updates once memoized; tyne-chat/tyne#937)',
		]);
	});

	it('flags foreign-store ternary tests (F-197) and ignores overwritten alias writes while preserving conditional ones (F-207)', () => {
		const problems = lint(
			[
				"import PersonaStore from '@app/features/persona/state/PersonaStore';",
				"import Users from '@app/features/user/state/Users';",
				"import {observer} from 'mobx-react-lite';",
				"import {useMemo} from 'react';",
				'export const Panel = observer(({flag}: {flag: boolean}) => {',
				'\tconst ternaryVersion = Users.settings.version ? 1 : 0;',
				'\tconst badTernary = useMemo(() => PersonaStore.personas.length, [ternaryVersion]);',
				'\tlet source = PersonaStore.settings.version ?? 0;',
				'\tsource = Users.settings.version ?? 0;',
				'\tsource = PersonaStore.settings.version ?? 0;',
				'\tconst versionOk = source;',
				'\tconst okOverwritten = useMemo(() => PersonaStore.personas.length, [versionOk]);',
				'\tlet branchSource = PersonaStore.settings.version ?? 0;',
				'\tif (flag) {',
				'\t\tbranchSource = Users.settings.version ?? 0;',
				'\t}',
				'\tconst versionBranch = branchSource;',
				'\tconst badBranch = useMemo(() => PersonaStore.personas.length, [versionBranch]);',
				'\tlet selfSource = PersonaStore.settings.version ?? 0;',
				'\tselfSource = Users.settings.version ?? 0;',
				'\tselfSource = flag ? selfSource : (PersonaStore.settings.version ?? 0);',
				'\tconst versionSelf = selfSource;',
				'\tconst badSelf = useMemo(() => PersonaStore.personas.length, [versionSelf]);',
				'\treturn <div>{badTernary + okOverwritten + badBranch + badSelf}</div>;',
				'});',
			].join('\n'),
		);
		expect(problems).toEqual([
			'src/Example.tsx:7:35: [mobx-stale-memo] `useMemo` reads `PersonaStore.personas` without `useMobxMemo` or a reactive property on `PersonaStore` in its dependency array (breaks MobX updates once memoized; tyne-chat/tyne#937)',
			'src/Example.tsx:18:34: [mobx-stale-memo] `useMemo` reads `PersonaStore.personas` without `useMobxMemo` or a reactive property on `PersonaStore` in its dependency array (breaks MobX updates once memoized; tyne-chat/tyne#937)',
			'src/Example.tsx:23:32: [mobx-stale-memo] `useMemo` reads `PersonaStore.personas` without `useMobxMemo` or a reactive property on `PersonaStore` in its dependency array (breaks MobX updates once memoized; tyne-chat/tyne#937)',
		]);
	});

	it('flags wrapped foreign-store dependencies (F-197), handles loop-carried overwrites (F-207), and stays linear on diamond aliases (F-217)', () => {
		const wrappedProblems = lint(
			[
				"import PersonaStore from '@app/features/persona/state/PersonaStore';",
				"import Users from '@app/features/user/state/Users';",
				"import {observer} from 'mobx-react-lite';",
				"import {useMemo} from 'react';",
				'export const Panel = observer(({flag, ok}: {flag: boolean; ok: boolean}) => {',
				'\tconst unaryTernaryVersion = !Users.settings.version ? 1 : 0;',
				'\tconst badUnaryTernary = useMemo(() => PersonaStore.personas.length, [unaryTernaryVersion]);',
				'\tconst templateVersion = `$' + '{Users.settings.version}`;',
				'\tconst badTemplate = useMemo(() => PersonaStore.personas.length, [templateVersion]);',
				'\tconst arrayVersion = [Users.settings.version];',
				'\tconst badArray = useMemo(() => PersonaStore.personas.length, [arrayVersion]);',
				'\tlet loopSource = PersonaStore.settings.version ?? 0;',
				'\tlet loopOkVersion = 0;',
				'\twhile (flag) {',
				'\t\tloopSource = PersonaStore.settings.version ?? 0;',
				'\t\tloopOkVersion = loopSource;',
				'\t\tloopSource = Users.settings.version ?? 0;',
				'\t}',
				'\tconst okLoopKilled = useMemo(() => PersonaStore.personas.length, [loopOkVersion]);',
				'\tlet condLoopSource = PersonaStore.settings.version ?? 0;',
				'\tlet loopBadVersion = 0;',
				'\twhile (flag) {',
				'\t\tif (ok) {',
				'\t\t\tcondLoopSource = PersonaStore.settings.version ?? 0;',
				'\t\t}',
				'\t\tloopBadVersion = condLoopSource;',
				'\t\tcondLoopSource = Users.settings.version ?? 0;',
				'\t}',
				'\tconst badLoopCond = useMemo(() => PersonaStore.personas.length, [loopBadVersion]);',
				'\treturn <div>{badUnaryTernary + badTemplate + badArray + okLoopKilled + badLoopCond + loopSource + condLoopSource}</div>;',
				'});',
			].join('\n'),
		);
		expect(wrappedProblems).toEqual([
			'src/Example.tsx:7:40: [mobx-stale-memo] `useMemo` reads `PersonaStore.personas` without `useMobxMemo` or a reactive property on `PersonaStore` in its dependency array (breaks MobX updates once memoized; tyne-chat/tyne#937)',
			'src/Example.tsx:9:36: [mobx-stale-memo] `useMemo` reads `PersonaStore.personas` without `useMobxMemo` or a reactive property on `PersonaStore` in its dependency array (breaks MobX updates once memoized; tyne-chat/tyne#937)',
			'src/Example.tsx:11:33: [mobx-stale-memo] `useMemo` reads `PersonaStore.personas` without `useMobxMemo` or a reactive property on `PersonaStore` in its dependency array (breaks MobX updates once memoized; tyne-chat/tyne#937)',
			'src/Example.tsx:29:36: [mobx-stale-memo] `useMemo` reads `PersonaStore.personas` without `useMobxMemo` or a reactive property on `PersonaStore` in its dependency array (breaks MobX updates once memoized; tyne-chat/tyne#937)',
		]);

		const chainLines = [
			"import PersonaStore from '@app/features/persona/state/PersonaStore';",
			"import {observer} from 'mobx-react-lite';",
			"import {useMemo} from 'react';",
			'export const Diamond = observer(({flag}: {flag: boolean}) => {',
			'\tconst a0 = PersonaStore.settings.version ?? 0;',
		];
		for (let i = 1; i <= 14; i++) {
			chainLines.push(`\tconst a${i} = a${i - 1} + a${i - 1};`);
		}
		chainLines.push('\tlet leaf = a14;');
		chainLines.push('\tleaf = PersonaStore.settings.version ?? 0;');
		chainLines.push('\tleaf = flag ? leaf : a14;');
		chainLines.push('\tconst depVersion = leaf;');
		chainLines.push('\tconst result = useMemo(() => PersonaStore.personas.length, [depVersion]);');
		chainLines.push('\treturn <div>{result}</div>;');
		chainLines.push('});');

		const startMs = performance.now();
		const diamondProblems = lint(chainLines.join('\n'));
		const elapsedMs = performance.now() - startMs;
		expect(diamondProblems).toEqual([]);
		expect(elapsedMs).toBeLessThan(2000);
	});

	it('tracks reassigned aliases across distinct reads (F-231/F-234/F-235/F-236/F-238), comma final values (F-232), and IIFE returns (F-197)', () => {
		const problems = lint(
			[
				"import PersonaStore from '@app/features/persona/state/PersonaStore';",
				"import Users from '@app/features/user/state/Users';",
				"import {observer} from 'mobx-react-lite';",
				"import {useMemo} from 'react';",
				'export const Panel = observer(({flag}: {flag: boolean}) => {',
				'\tlet shared = PersonaStore.settings.version ?? 0;',
				'\tconst first = shared;',
				'\tshared = Users.settings.version ?? 0;',
				'\tconst second = shared;',
				'\tconst branchDepVersion = flag ? first : second;',
				'\tconst badReassignedBranch = useMemo(() => PersonaStore.personas.length, [branchDepVersion]);',
				'\tlet x = PersonaStore.settings.version ?? 0;',
				'\tlet condDepVersion = x;',
				'\tx = Users.settings.version ?? 0;',
				'\tif (flag) {',
				'\t\tcondDepVersion = x;',
				'\t}',
				'\tconst badCondOverwrite = useMemo(() => PersonaStore.personas.length, [condDepVersion]);',
				'\tconst okSeqVersion = (Users.getCurrentUser(), PersonaStore.settings.version ?? 0);',
				'\tconst okSeq = useMemo(() => PersonaStore.personas.length, [okSeqVersion]);',
				'\tconst badSeqVersion = (PersonaStore.settings.version ?? 0, Users.settings.version ?? 0);',
				'\tconst badSeq = useMemo(() => PersonaStore.personas.length, [badSeqVersion]);',
				'\tconst iifeVersion = (() => Users.settings.version)() ? 1 : 0;',
				'\tconst badIife = useMemo(() => PersonaStore.personas.length, [iifeVersion]);',
				'\treturn <div>{badReassignedBranch + badCondOverwrite + okSeq + badSeq + badIife}</div>;',
				'});',
			].join('\n'),
		);
		expect(problems).toEqual([
			'src/Example.tsx:11:44: [mobx-stale-memo] `useMemo` reads `PersonaStore.personas` without `useMobxMemo` or a reactive property on `PersonaStore` in its dependency array (breaks MobX updates once memoized; tyne-chat/tyne#937)',
			'src/Example.tsx:18:41: [mobx-stale-memo] `useMemo` reads `PersonaStore.personas` without `useMobxMemo` or a reactive property on `PersonaStore` in its dependency array (breaks MobX updates once memoized; tyne-chat/tyne#937)',
			'src/Example.tsx:22:31: [mobx-stale-memo] `useMemo` reads `PersonaStore.personas` without `useMobxMemo` or a reactive property on `PersonaStore` in its dependency array (breaks MobX updates once memoized; tyne-chat/tyne#937)',
			'src/Example.tsx:24:32: [mobx-stale-memo] `useMemo` reads `PersonaStore.personas` without `useMobxMemo` or a reactive property on `PersonaStore` in its dependency array (breaks MobX updates once memoized; tyne-chat/tyne#937)',
		]);
	});

	it('handles sequential swap cycles (F-231), comma-operand kills/inline deps (F-232/F-248), IIFE control predicates (F-247/F-251), and stays linear on cyclic diamonds/loops (F-246/F-250)', () => {
		const problems = lint(
			[
				"import PersonaStore from '@app/features/persona/state/PersonaStore';",
				"import Users from '@app/features/user/state/Users';",
				"import {observer} from 'mobx-react-lite';",
				"import {useMemo} from 'react';",
				'export const Panel = observer(({flag, n}: {flag: boolean; n: number}) => {',
				'\tlet a = Users.settings.version ?? 0;',
				'\tconst b = a;',
				'\ta = PersonaStore.settings.version ?? 0;',
				'\ta = b;',
				'\tconst swapDepVersion = a;',
				'\tconst badSwap = useMemo(() => PersonaStore.personas.length, [swapDepVersion]);',
				'\tlet seqVar = Users.settings.version ?? 0;',
				'\tconst okSeqAssignVersion = (seqVar = PersonaStore.settings.version ?? 0, seqVar);',
				'\tconst okSeqAssign = useMemo(() => PersonaStore.personas.length, [okSeqAssignVersion]);',
				'\tconst badInlineSeq = useMemo(() => PersonaStore.personas.length, [(PersonaStore.settings.version, Users.settings.version)]);',
				'\tconst personaVersion = PersonaStore.settings.version ?? 0;',
				'\tconst usersVersion = Users.settings.version ?? 0;',
				'\tconst badInlineAliasSeq = useMemo(() => PersonaStore.personas.length, [(personaVersion, usersVersion)]);',
				'\tconst okInlineSeq = useMemo(() => PersonaStore.personas.length, [(Users.settings.version, PersonaStore.settings.version)]);',
				'\tconst blockIifeVersion = (() => {',
				'\t\tif (Users.settings.version) return 1;',
				'\t\treturn 0;',
				'\t})();',
				'\tconst badBlockIife = useMemo(() => PersonaStore.personas.length, [blockIifeVersion]);',
				'\tconst okBlockIifeVersion = (() => {',
				'\t\tUsers.getCurrentUser();',
				'\t\treturn PersonaStore.settings.version ?? 0;',
				'\t})();',
				'\tconst okBlockIife = useMemo(() => PersonaStore.personas.length, [okBlockIifeVersion]);',
				'\tlet acc = PersonaStore.settings.version ?? 0;',
				'\tlet next = Users.settings.version ?? 0;',
				'\tfor (let i = 0; i < n; i++) {',
				'\t\tconst prev = acc;',
				'\t\tacc = next;',
				'\t\tnext = flag ? prev : (Users.settings.version ?? 0);',
				'\t}',
				'\tconst loopDepVersion = acc;',
				'\tconst badLoopAlias = useMemo(() => PersonaStore.personas.length, [loopDepVersion]);',
				'\treturn <div>{badSwap + okSeqAssign + badInlineSeq + badInlineAliasSeq + okInlineSeq + badBlockIife + okBlockIife + badLoopAlias}</div>;',
				'});',
			].join('\n'),
		);
		expect(problems).toEqual([
			'src/Example.tsx:11:32: [mobx-stale-memo] `useMemo` reads `PersonaStore.personas` without `useMobxMemo` or a reactive property on `PersonaStore` in its dependency array (breaks MobX updates once memoized; tyne-chat/tyne#937)',
			'src/Example.tsx:15:37: [mobx-stale-memo] `useMemo` reads `PersonaStore.personas` without `useMobxMemo` or a reactive property on `PersonaStore` in its dependency array (breaks MobX updates once memoized; tyne-chat/tyne#937)',
			'src/Example.tsx:18:42: [mobx-stale-memo] `useMemo` reads `PersonaStore.personas` without `useMobxMemo` or a reactive property on `PersonaStore` in its dependency array (breaks MobX updates once memoized; tyne-chat/tyne#937)',
			'src/Example.tsx:24:37: [mobx-stale-memo] `useMemo` reads `PersonaStore.personas` without `useMobxMemo` or a reactive property on `PersonaStore` in its dependency array (breaks MobX updates once memoized; tyne-chat/tyne#937)',
			'src/Example.tsx:38:37: [mobx-stale-memo] `useMemo` reads `PersonaStore.personas` without `useMobxMemo` or a reactive property on `PersonaStore` in its dependency array (breaks MobX updates once memoized; tyne-chat/tyne#937)',
		]);

		const cyclicDiamond = [
			"import PersonaStore from '@app/features/persona/state/PersonaStore';",
			"import Users from '@app/features/user/state/Users';",
			"import {observer} from 'mobx-react-lite';",
			"import {useMemo} from 'react';",
			'export const CyclicDiamond = observer(({flag, ok}: {flag: boolean; ok: boolean}) => {',
			'\tlet seed = PersonaStore.settings.version ?? 0;',
			'\tif (flag) {',
			'\t\tseed = seed + (ok ? 1 : (Users.settings.version ?? 0));',
			'\t}',
			'\tlet d0 = seed;',
		];
		for (let i = 1; i <= 18; i++) {
			cyclicDiamond.push(`\tconst d${i} = d${i - 1} + d${i - 1};`);
		}
		cyclicDiamond.push('\tconst depVersion = d18;');
		cyclicDiamond.push('\tconst bad = useMemo(() => PersonaStore.personas.length, [depVersion]);');
		cyclicDiamond.push('\treturn <div>{bad}</div>;');
		cyclicDiamond.push('});');

		const startMs = performance.now();
		const cyclicProblems = lint(cyclicDiamond.join('\n'));
		const elapsedMs = performance.now() - startMs;
		expect(cyclicProblems).toEqual([
			'src/Example.tsx:30:28: [mobx-stale-memo] `useMemo` reads `PersonaStore.personas` without `useMobxMemo` or a reactive property on `PersonaStore` in its dependency array (breaks MobX updates once memoized; tyne-chat/tyne#937)',
		]);
		expect(elapsedMs).toBeLessThan(1000);
	});

	it('handles reverse swap kills (F-231), call-wrapped comma kills (F-232), conditional-write/logging IIFEs (F-247/F-258/F-267), and snapshot comma kills (F-248)', () => {
		const problems = lint(
			[
				"import PersonaStore from '@app/features/persona/state/PersonaStore';",
				"import Users from '@app/features/user/state/Users';",
				"import {observer} from 'mobx-react-lite';",
				"import {useMemo} from 'react';",
				'function log(..._args: unknown[]) {}',
				'export const Panel = observer(({id}: {id: string}) => {',
				'\tlet rev = PersonaStore.settings.version ?? 0;',
				'\tconst savedRev = rev;',
				'\trev = Users.settings.version ?? 0;',
				'\trev = savedRev;',
				'\tconst okRevPersonaVersion = rev;',
				'\tconst okRevPersona = useMemo(() => PersonaStore.personas.length, [okRevPersonaVersion]);',
				'\tconst badRevUsers = useMemo(() => Users.getUser(id), [okRevPersonaVersion]);',
				'\tlet callSeq = Users.settings.version ?? 0;',
				'\tconst callSeqVersion = (log((callSeq = PersonaStore.settings.version ?? 0)), callSeq);',
				'\tconst okCallSeq = useMemo(() => PersonaStore.personas.length, [callSeqVersion]);',
				'\tconst condWriteIifeVersion = (() => {',
				'\t\tlet val = 0;',
				'\t\tUsers.settings.version && (val = 1);',
				'\t\treturn val;',
				'\t})();',
				'\tconst badCondWriteIife = useMemo(() => PersonaStore.personas.length, [condWriteIifeVersion]);',
				'\tconst logGuardIifeVersion = (() => {',
				'\t\tif (Users.settings.version) log();',
				'\t\treturn PersonaStore.settings.version ?? 0;',
				'\t})();',
				'\tconst okLogGuardIife = useMemo(() => PersonaStore.personas.length, [logGuardIifeVersion]);',
				'\tconst snap = Users.usersList;',
				'\tconst badDiscardedSnap = useMemo(() => Users.getUser(id), [(snap, 0)]);',
				'\tconst okKeptSnap = useMemo(() => Users.getUser(id), [snap]);',
				'\treturn <div>{okRevPersona + badRevUsers + okCallSeq + badCondWriteIife + okLogGuardIife + badDiscardedSnap + okKeptSnap}</div>;',
				'});',
			].join('\n'),
		);
		expect(problems).toEqual([
			'src/Example.tsx:13:36: [mobx-stale-memo] `useMemo` reads `Users.getUser` without `useMobxMemo` or a reactive property on `Users` in its dependency array (breaks MobX updates once memoized; tyne-chat/tyne#937)',
			'src/Example.tsx:22:41: [mobx-stale-memo] `useMemo` reads `PersonaStore.personas` without `useMobxMemo` or a reactive property on `PersonaStore` in its dependency array (breaks MobX updates once memoized; tyne-chat/tyne#937)',
			'src/Example.tsx:29:41: [mobx-stale-memo] `useMemo` reads `Users.getUser` without `useMobxMemo` or a reactive property on `Users` in its dependency array (breaks MobX updates once memoized; tyne-chat/tyne#937)',
		]);
	});

	it('catches loop continue in IIFEs (F-247), ignores caught throws (F-258), handles nested assignment comma order (F-275/F-276), non-binding props.snap (F-273), and unused IIFE arguments (F-274)', () => {
		const problems = lint(
			[
				"import PersonaStore from '@app/features/persona/state/PersonaStore';",
				"import Users from '@app/features/user/state/Users';",
				"import {observer} from 'mobx-react-lite';",
				"import {useMemo} from 'react';",
				'export const Panel = observer(({id, props}: {id: string; props: {snap: unknown}}) => {',
				'\tconst continueIifeVersion = (() => {',
				'\t\tlet x = 0;',
				'\t\tfor (const item of [1]) {',
				'\t\t\tif (Users.settings.version) continue;',
				'\t\t\tx = item;',
				'\t\t}',
				'\t\treturn x;',
				'\t})();',
				'\tconst badContinueIife = useMemo(() => PersonaStore.personas.length, [continueIifeVersion]);',
				'\tconst innerLoopOkVersion = (() => {',
				'\t\tif (Users.settings.version) {',
				'\t\t\tfor (const item of [1]) {',
				'\t\t\t\tif (item > 0) break;',
				'\t\t\t}',
				'\t\t}',
				'\t\treturn PersonaStore.settings.version ?? 0;',
				'\t})();',
				'\tconst okInnerLoopBreak = useMemo(() => PersonaStore.personas.length, [innerLoopOkVersion]);',
				'\tconst caughtThrowOkVersion = (() => {',
				'\t\ttry {',
				'\t\t\tif (Users.settings.version) throw 1;',
				'\t\t} catch (e) {}',
				'\t\treturn PersonaStore.settings.version ?? 0;',
				'\t})();',
				'\tconst okCaughtThrow = useMemo(() => PersonaStore.personas.length, [caughtThrowOkVersion]);',
				'\tlet rev = 0;',
				'\tconst badNestedRevision = (rev = (rev = PersonaStore.settings.version ?? 0, Users.settings.version ?? 0), rev);',
				'\tconst badNestedMemo = useMemo(() => PersonaStore.personas.length, [badNestedRevision]);',
				'\tconst okNestedRevision = (rev = (rev = Users.settings.version ?? 0, PersonaStore.settings.version ?? 0), rev);',
				'\tconst okNestedMemo = useMemo(() => PersonaStore.personas.length, [okNestedRevision]);',
				'\tconst snap = Users.usersList;',
				'\tconst badPropsSnap = useMemo(() => Users.getUser(id), [(snap, props.snap)]);',
				'\tconst okLocalSnap = useMemo(() => Users.getUser(id), [snap]);',
				'\tconst badUnusedArg = useMemo(() => Users.getUser(id), [((x) => 0)(snap)]);',
				'\tconst okUsedArg = useMemo(() => Users.getUser(id), [((x) => x)(snap)]);',
				'\treturn <div>{badContinueIife + okInnerLoopBreak + okCaughtThrow + badNestedMemo + okNestedMemo + badPropsSnap + okLocalSnap + badUnusedArg + okUsedArg}</div>;',
				'});',
			].join('\n'),
		);
		expect(problems).toEqual([
			'src/Example.tsx:14:40: [mobx-stale-memo] `useMemo` reads `PersonaStore.personas` without `useMobxMemo` or a reactive property on `PersonaStore` in its dependency array (breaks MobX updates once memoized; tyne-chat/tyne#937)',
			'src/Example.tsx:33:38: [mobx-stale-memo] `useMemo` reads `PersonaStore.personas` without `useMobxMemo` or a reactive property on `PersonaStore` in its dependency array (breaks MobX updates once memoized; tyne-chat/tyne#937)',
			'src/Example.tsx:37:37: [mobx-stale-memo] `useMemo` reads `Users.getUser` without `useMobxMemo` or a reactive property on `Users` in its dependency array (breaks MobX updates once memoized; tyne-chat/tyne#937)',
			'src/Example.tsx:39:37: [mobx-stale-memo] `useMemo` reads `Users.getUser` without `useMobxMemo` or a reactive property on `Users` in its dependency array (breaks MobX updates once memoized; tyne-chat/tyne#937)',
		]);
	});

	it('handles switch logging cases (F-258), value-changing catch handlers (F-283/F-293), param overwrites/defaults/rest/provenance (F-274/F-285/F-287/F-288/F-290/F-294), write-only snapshots (F-286), destructuring sequence writes (F-289), and stays linear on deeply nested IIFEs (F-284/F-292)', () => {
		const problems = lint(
			[
				"import PersonaStore from '@app/features/persona/state/PersonaStore';",
				"import Users from '@app/features/user/state/Users';",
				"import {observer} from 'mobx-react-lite';",
				"import {useMemo} from 'react';",
				'export const Panel = observer(({id, flag}: {id: string; flag: number}) => {',
				'\tconst switchLogOkVersion = (() => {',
				'\t\tswitch (flag) {',
				'\t\t\tcase 0:',
				'\t\t\t\treturn PersonaStore.settings.version ?? 0;',
				'\t\t\tcase Users.settings.version:',
				'\t\t\t\tconsole.log(flag);',
				'\t\t\t\tbreak;',
				'\t\t\tdefault:',
				'\t\t\t\tbreak;',
				'\t\t}',
				'\t\treturn PersonaStore.settings.version ?? 0;',
				'\t})();',
				'\tconst okSwitchLog = useMemo(() => PersonaStore.personas.length, [switchLogOkVersion]);',
				'\tconst catchReturnVersion = (() => {',
				'\t\ttry {',
				'\t\t\tif (Users.settings.version) throw 1;',
				'\t\t} catch {',
				'\t\t\treturn 1;',
				'\t\t}',
				'\t\treturn 0;',
				'\t})();',
				'\tconst badCatchReturn = useMemo(() => PersonaStore.personas.length, [catchReturnVersion]);',
				'\tconst catchWriteVersion = (() => {',
				'\t\tlet out = PersonaStore.settings.version ?? 0;',
				'\t\ttry {',
				'\t\t\tif (Users.settings.version) throw 1;',
				'\t\t} catch {',
				'\t\t\tout = 1;',
				'\t\t}',
				'\t\treturn out;',
				'\t})();',
				'\tconst badCatchWrite = useMemo(() => PersonaStore.personas.length, [catchWriteVersion]);',
				'\tconst snap = Users.usersList;',
				'\tlet mutableSnap = Users.usersList;',
				'\tconst badWriteOnlySnap = useMemo(() => Users.getUser(id), [mutableSnap = 0]);',
				'\tconst badParamOverwrite = useMemo(() => Users.getUser(id), [((x) => { x = 0; return x; })(snap)]);',
				'\tconst badUnusedBeforeRest = useMemo(() => Users.getUser(id), [((unused, ...rest) => rest[0])(snap, 0)]);',
				'\tconst okUsedRest = useMemo(() => Users.getUser(id), [((unused, ...rest) => rest[0])(0, snap)]);',
				'\tconst okDefaultOmitted = useMemo(() => Users.getUser(id), [((x = snap) => x)()]);',
				'\tconst okDefaultUndefined = useMemo(() => Users.getUser(id), [((x = snap) => x)(undefined)]);',
				'\tconst badDefaultOverridden = useMemo(() => Users.getUser(id), [((x = snap) => x)(0)]);',
				'\tconst destructDefaultVersion = (({v = Users.settings.version} = {}) => v)();',
				'\tconst badDestructDefault = useMemo(() => PersonaStore.personas.length, [destructDefaultVersion]);',
				'\tconst badParamVersion = useMemo(() => PersonaStore.personas.length, [((userVersion) => userVersion ?? 0)(Users.settings.version)]);',
				'\tlet userVersionAlias = 0;',
				'\t((x) => { userVersionAlias = x; })(Users.settings.version);',
				'\tconst badParamAlias = useMemo(() => PersonaStore.personas.length, [userVersionAlias]);',
				'\tconst earlyReturnLocalVersion = ((x) => { let a = x; if (flag) return a; a = 0; return a; })(Users.settings.version ?? 0);',
				'\tconst badEarlyReturnLocal = useMemo(() => PersonaStore.personas.length, [earlyReturnLocalVersion]);',
				'\tconst keepFirstLocalVersion = ((x) => { let a = x; const first = a; a = 0; return first + a; })(PersonaStore.settings.version ?? 0);',
				'\tconst okKeepFirstLocal = useMemo(() => PersonaStore.personas.length, [keepFirstLocalVersion]);',
				'\tlet dRev = 0;',
				'\tconst badDestructRev = ([dRev] = [(dRev = PersonaStore.settings.version ?? 0, Users.settings.version ?? 0)], dRev);',
				'\tconst badDestructMemo = useMemo(() => PersonaStore.personas.length, [badDestructRev]);',
				'\treturn <div>{okSwitchLog + badCatchReturn + badCatchWrite + badWriteOnlySnap + badParamOverwrite + badUnusedBeforeRest + okUsedRest + okDefaultOmitted + okDefaultUndefined + badDefaultOverridden + badDestructDefault + badParamVersion + badParamAlias + badEarlyReturnLocal + okKeepFirstLocal + badDestructMemo}</div>;',
				'});',
			].join('\n'),
		);
		expect(problems).toEqual([
			'src/Example.tsx:27:39: [mobx-stale-memo] `useMemo` reads `PersonaStore.personas` without `useMobxMemo` or a reactive property on `PersonaStore` in its dependency array (breaks MobX updates once memoized; tyne-chat/tyne#937)',
			'src/Example.tsx:37:38: [mobx-stale-memo] `useMemo` reads `PersonaStore.personas` without `useMobxMemo` or a reactive property on `PersonaStore` in its dependency array (breaks MobX updates once memoized; tyne-chat/tyne#937)',
			'src/Example.tsx:40:41: [mobx-stale-memo] `useMemo` reads `Users.getUser` without `useMobxMemo` or a reactive property on `Users` in its dependency array (breaks MobX updates once memoized; tyne-chat/tyne#937)',
			'src/Example.tsx:41:42: [mobx-stale-memo] `useMemo` reads `Users.getUser` without `useMobxMemo` or a reactive property on `Users` in its dependency array (breaks MobX updates once memoized; tyne-chat/tyne#937)',
			'src/Example.tsx:42:44: [mobx-stale-memo] `useMemo` reads `Users.getUser` without `useMobxMemo` or a reactive property on `Users` in its dependency array (breaks MobX updates once memoized; tyne-chat/tyne#937)',
			'src/Example.tsx:46:45: [mobx-stale-memo] `useMemo` reads `Users.getUser` without `useMobxMemo` or a reactive property on `Users` in its dependency array (breaks MobX updates once memoized; tyne-chat/tyne#937)',
			'src/Example.tsx:48:43: [mobx-stale-memo] `useMemo` reads `PersonaStore.personas` without `useMobxMemo` or a reactive property on `PersonaStore` in its dependency array (breaks MobX updates once memoized; tyne-chat/tyne#937)',
			'src/Example.tsx:49:40: [mobx-stale-memo] `useMemo` reads `PersonaStore.personas` without `useMobxMemo` or a reactive property on `PersonaStore` in its dependency array (breaks MobX updates once memoized; tyne-chat/tyne#937)',
			'src/Example.tsx:52:38: [mobx-stale-memo] `useMemo` reads `PersonaStore.personas` without `useMobxMemo` or a reactive property on `PersonaStore` in its dependency array (breaks MobX updates once memoized; tyne-chat/tyne#937)',
			'src/Example.tsx:54:44: [mobx-stale-memo] `useMemo` reads `PersonaStore.personas` without `useMobxMemo` or a reactive property on `PersonaStore` in its dependency array (breaks MobX updates once memoized; tyne-chat/tyne#937)',
			'src/Example.tsx:59:40: [mobx-stale-memo] `useMemo` reads `PersonaStore.personas` without `useMobxMemo` or a reactive property on `PersonaStore` in its dependency array (breaks MobX updates once memoized; tyne-chat/tyne#937)',
		]);

		// Deeply nested 1-arg direct IIFEs stay O(N) (F-284/F-292).
		let nestedExpr = '0';
		for (let i = 0; i < 22; i++) {
			nestedExpr = `((v${i}) => ((() => v${i})()))(${nestedExpr})`;
		}
		const nestedStart = performance.now();
		const nestedProblems = lint(
			[
				"import PersonaStore from '@app/features/persona/state/PersonaStore';",
				"import {observer} from 'mobx-react-lite';",
				"import {useMemo} from 'react';",
				'export const DeepPanel = observer(() => {',
				`\tconst deep = useMemo(() => PersonaStore.personas.length, [${nestedExpr}]);`,
				'\treturn <div>{deep}</div>;',
				'});',
			].join('\n'),
		);
		const nestedElapsedMs = performance.now() - nestedStart;
		expect(nestedProblems).toEqual([
			'src/Example.tsx:5:29: [mobx-stale-memo] `useMemo` reads `PersonaStore.personas` without `useMobxMemo` or a reactive property on `PersonaStore` in its dependency array (breaks MobX updates once memoized; tyne-chat/tyne#937)',
		]);
		expect(nestedElapsedMs).toBeLessThan(1000);
	});

	it('tracks nested try rethrows (F-283/F-293), breaking and post-default switch cases (F-301/F-312), destructuring overrides (F-302/F-313), spreads/rest indices (F-274/F-303), member LHS assignments (F-304), and binding/static-key exclusions (F-305)', () => {
		const problems = lint(
			[
				"import PersonaStore from '@app/features/persona/state/PersonaStore';",
				"import Users from '@app/features/user/state/Users';",
				"import {observer} from 'mobx-react-lite';",
				"import {useMemo} from 'react';",
				'export const R14Panel = observer(({flag, items, cache, unknownArr}: {flag: number; items: Array<number>; cache: Array<number>; unknownArr: Array<unknown>}) => {',
				'\tconst snap = Users.usersList;',
				'\tconst nestedRethrowVersion = (() => {',
				'\t\tlet out = PersonaStore.settings.version ?? 0;',
				'\t\ttry {',
				'\t\t\ttry {',
				'\t\t\t\tif (Users.settings.version) throw 1;',
				'\t\t\t} catch {',
				'\t\t\t\tthrow 2;',
				'\t\t\t}',
				'\t\t} catch {',
				'\t\t\tout = 1;',
				'\t\t}',
				'\t\treturn out;',
				'\t})();',
				'\tconst badNestedRethrow = useMemo(() => PersonaStore.personas.length, [nestedRethrowVersion]);',
				'\tconst switchBreakBeforeReturnVersion = (() => {',
				'\t\tswitch (0) {',
				'\t\t\tcase Users.settings.version:',
				'\t\t\t\tbreak;',
				'\t\t\tcase 0:',
				'\t\t\t\treturn 1;',
				'\t\t}',
				'\t\treturn PersonaStore.settings.version ?? 0;',
				'\t})();',
				'\tconst badSwitchBreakBeforeReturn = useMemo(() => PersonaStore.personas.length, [switchBreakBeforeReturnVersion]);',
				'\tconst okSwitchBreakBeforeReturnVersion = (() => {',
				'\t\tswitch (flag) {',
				'\t\t\tcase 0:',
				'\t\t\t\treturn (PersonaStore.settings.version ?? 0) + 1;',
				'\t\t}',
				'\t\treturn PersonaStore.settings.version ?? 0;',
				'\t})();',
				'\tconst okSwitchBreakBeforeReturn = useMemo(() => PersonaStore.personas.length, [okSwitchBreakBeforeReturnVersion]);',
				'\tconst switchCaseAfterDefaultVersion = (() => {',
				'\t\tswitch (flag) {',
				'\t\t\tdefault:',
				'\t\t\t\treturn 1;',
				'\t\t\tcase Users.settings.version:',
				'\t\t\t\tbreak;',
				'\t\t}',
				'\t\treturn PersonaStore.settings.version ?? 0;',
				'\t})();',
				'\tconst badSwitchCaseAfterDefault = useMemo(() => PersonaStore.personas.length, [switchCaseAfterDefaultVersion]);',
				'\tconst okSwitchCaseAfterDefaultVersion = (() => {',
				'\t\tswitch (flag) {',
				'\t\t\tcase 0: break;',
				'\t\t\tdefault:',
				'\t\t\t\treturn (PersonaStore.settings.version ?? 0) + 1;',
				'\t\t}',
				'\t\treturn PersonaStore.settings.version ?? 0;',
				'\t})();',
				'\tconst okSwitchCaseAfterDefault = useMemo(() => PersonaStore.personas.length, [okSwitchCaseAfterDefaultVersion]);',
				'\tconst badDestructObjOverride = useMemo(() => Users.getUser("1"), [(({v = snap}) => v)({v: 0})]);',
				'\tconst okDestructObjOmitted = useMemo(() => Users.getUser("1"), [(({v = snap}) => v)({})]);',
				'\tconst badDestructArrOverride = useMemo(() => Users.getUser("1"), [(([v = snap]) => v)([0])]);',
				'\tconst okDestructArrOmitted = useMemo(() => Users.getUser("1"), [(([v = snap]) => v)([])]);',
				'\tconst badRestIndex = useMemo(() => Users.getUser("1"), [((...rest) => rest[1])(snap, 0)]);',
				'\tconst okRestIndex = useMemo(() => Users.getUser("1"), [((...rest) => rest[1])(0, snap)]);',
				'\tconst okEmptySpreadBeforeSnap = useMemo(() => Users.getUser("1"), [((x) => x)(...[], snap)]);',
				'\tconst okUnknownSpreadBeforeSnap = useMemo(() => Users.getUser("1"), [((x) => x)(...unknownArr, snap)]);',
				'\tconst badMemberLhsAssign = useMemo(() => Users.getUser("1"), [cache[snap.length] = 0]);',
				'\tconst badCallbackParamVersion = useMemo(() => PersonaStore.personas.length, [items.map((version, idx) => idx)]);',
				'\tconst badStaticObjKeyVersion = useMemo(() => PersonaStore.personas.length, [JSON.stringify({version: 1, flag})]);',
				'\treturn <div>{badNestedRethrow + badSwitchBreakBeforeReturn + okSwitchBreakBeforeReturn + badSwitchCaseAfterDefault + okSwitchCaseAfterDefault + badDestructObjOverride + okDestructObjOmitted + badDestructArrOverride + okDestructArrOmitted + badRestIndex + okRestIndex + okEmptySpreadBeforeSnap + okUnknownSpreadBeforeSnap + badMemberLhsAssign + badCallbackParamVersion + badStaticObjKeyVersion}</div>;',
				'});',
			].join('\n'),
		);
		expect(problems).toEqual([
			'src/Example.tsx:20:41: [mobx-stale-memo] `useMemo` reads `PersonaStore.personas` without `useMobxMemo` or a reactive property on `PersonaStore` in its dependency array (breaks MobX updates once memoized; tyne-chat/tyne#937)',
			'src/Example.tsx:30:51: [mobx-stale-memo] `useMemo` reads `PersonaStore.personas` without `useMobxMemo` or a reactive property on `PersonaStore` in its dependency array (breaks MobX updates once memoized; tyne-chat/tyne#937)',
			'src/Example.tsx:48:50: [mobx-stale-memo] `useMemo` reads `PersonaStore.personas` without `useMobxMemo` or a reactive property on `PersonaStore` in its dependency array (breaks MobX updates once memoized; tyne-chat/tyne#937)',
			'src/Example.tsx:58:47: [mobx-stale-memo] `useMemo` reads `Users.getUser` without `useMobxMemo` or a reactive property on `Users` in its dependency array (breaks MobX updates once memoized; tyne-chat/tyne#937)',
			'src/Example.tsx:60:47: [mobx-stale-memo] `useMemo` reads `Users.getUser` without `useMobxMemo` or a reactive property on `Users` in its dependency array (breaks MobX updates once memoized; tyne-chat/tyne#937)',
			'src/Example.tsx:62:37: [mobx-stale-memo] `useMemo` reads `Users.getUser` without `useMobxMemo` or a reactive property on `Users` in its dependency array (breaks MobX updates once memoized; tyne-chat/tyne#937)',
			'src/Example.tsx:66:43: [mobx-stale-memo] `useMemo` reads `Users.getUser` without `useMobxMemo` or a reactive property on `Users` in its dependency array (breaks MobX updates once memoized; tyne-chat/tyne#937)',
			'src/Example.tsx:67:48: [mobx-stale-memo] `useMemo` reads `PersonaStore.personas` without `useMobxMemo` or a reactive property on `PersonaStore` in its dependency array (breaks MobX updates once memoized; tyne-chat/tyne#937)',
			'src/Example.tsx:68:47: [mobx-stale-memo] `useMemo` reads `PersonaStore.personas` without `useMobxMemo` or a reactive property on `PersonaStore` in its dependency array (breaks MobX updates once memoized; tyne-chat/tyne#937)',
		]);
	});

	it('tracks try do-break before throw (F-283), default fallthrough switch predicates (F-301), void 0 outer defaults (F-302/F-313), empty string spreads (F-303), nested unknown spreads (F-321), and unreachable trailing args (F-320/F-324)', () => {
		const problems = lint(
			[
				"import PersonaStore from '@app/features/persona/state/PersonaStore';",
				"import Users from '@app/features/user/state/Users';",
				"import {observer} from 'mobx-react-lite';",
				"import {useMemo} from 'react';",
				'export const R15Panel = observer(({flag, unknownArr}: {flag: number; unknownArr: Array<unknown>}) => {',
				'\tconst snap = Users.usersList;',
				'\tconst doBreakThrowVersion = (() => {',
				'\t\tlet out = PersonaStore.settings.version ?? 0;',
				'\t\ttry {',
				'\t\t\ttry {',
				'\t\t\t\tdo {',
				'\t\t\t\t\tif (Users.settings.version) break;',
				'\t\t\t\t\tthrow 1;',
				'\t\t\t\t} while (false);',
				'\t\t\t} catch {',
				'\t\t\t\tthrow 2;',
				'\t\t\t}',
				'\t\t} catch {',
				'\t\t\tout = 1;',
				'\t\t}',
				'\t\treturn out;',
				'\t})();',
				'\tconst badDoBreakThrow = useMemo(() => PersonaStore.personas.length, [doBreakThrowVersion]);',
				'\tconst okDoBreakThrowVersion = (() => {',
				'\t\tlet out = PersonaStore.settings.version ?? 0;',
				'\t\ttry {',
				'\t\t\ttry {',
				'\t\t\t\tdo {',
				'\t\t\t\t\tthrow 1;',
				'\t\t\t\t} while (false);',
				'\t\t\t} catch {',
				'\t\t\t\tthrow 2;',
				'\t\t\t}',
				'\t\t} catch {',
				'\t\t\tout = 1;',
				'\t\t}',
				'\t\treturn out;',
				'\t})();',
				'\tconst okDoBreakThrow = useMemo(() => PersonaStore.personas.length, [okDoBreakThrowVersion]);',
				'\tconst defaultFallthroughVersion = (() => {',
				'\t\tlet out = PersonaStore.settings.version ?? 0;',
				'\t\tswitch (flag) {',
				'\t\t\tdefault:',
				'\t\t\tcase 0:',
				'\t\t\t\tout = 1;',
				'\t\t\t\tbreak;',
				'\t\t\tcase Users.settings.version:',
				'\t\t\t\tbreak;',
				'\t\t}',
				'\t\treturn out;',
				'\t})();',
				'\tconst badDefaultFallthrough = useMemo(() => PersonaStore.personas.length, [defaultFallthroughVersion]);',
				'\tconst okDefaultFallthroughVersion = (() => {',
				'\t\tlet out = PersonaStore.settings.version ?? 0;',
				'\t\tswitch (flag) {',
				'\t\t\tdefault:',
				'\t\t\tcase 0:',
				'\t\t\t\tout = 1;',
				'\t\t\t\tbreak;',
				'\t\t}',
				'\t\treturn out;',
				'\t})();',
				'\tconst okDefaultFallthrough = useMemo(() => PersonaStore.personas.length, [okDefaultFallthroughVersion]);',
				'\tconst badVoidOuterDefault = useMemo(() => Users.getUser("1"), [(({v = snap} = {v: 0}) => v)(void 0)]);',
				'\tconst okVoidOuterEmptyDefault = useMemo(() => Users.getUser("1"), [(({v = snap} = {}) => v)(void 0)]);',
				'\tconst okEmptyStringSpread = useMemo(() => Users.getUser("1"), [((...xs) => xs[0])(...\'\', snap)]);',
				'\tconst okNestedUnknownSpread = useMemo(() => Users.getUser("1"), [((a, b) => b)(0, ...[...unknownArr], snap)]);',
				'\tconst okNestedSpreadUsers = useMemo(() => Users.getUser("1"), [((a, version = PersonaStore.settings.version) => version)(0, ...[...unknownArr], Users.settings.version)]);',
				'\tconst nestedSpreadMixedVersion = ((a, version = PersonaStore.settings.version) => version)(0, ...[...unknownArr], Users.settings.version);',
				'\tconst badNestedSpreadMixedVersion = useMemo(() => PersonaStore.personas.length, [nestedSpreadMixedVersion]);',
				'\tconst badNestedSpreadForeignOverride = useMemo(() => PersonaStore.personas.length, [((a, b = 0) => b)(0, ...[...unknownArr], Users.settings.version)]);',
				'\tconst okNestedSpreadOwnDefault = useMemo(() => PersonaStore.personas.length, [((a, version = PersonaStore.settings.version) => version)(0, ...[...unknownArr], 0)]);',
				'\tconst badUnreachableAfterUnknownSpread = useMemo(() => Users.getUser("1"), [((x) => x)(...unknownArr, 0, snap)]);',
				'\tconst okReachableAfterUnknownSpread = useMemo(() => Users.getUser("1"), [((x) => x)(...unknownArr, snap)]);',
				'\treturn <div>{badDoBreakThrow + okDoBreakThrow + badDefaultFallthrough + okDefaultFallthrough + badVoidOuterDefault + okVoidOuterEmptyDefault + okEmptyStringSpread + okNestedUnknownSpread + okNestedSpreadUsers + badNestedSpreadMixedVersion + badNestedSpreadForeignOverride + okNestedSpreadOwnDefault + badUnreachableAfterUnknownSpread + okReachableAfterUnknownSpread}</div>;',
				'});',
			].join('\n'),
		);
		expect(problems).toEqual([
			'src/Example.tsx:23:40: [mobx-stale-memo] `useMemo` reads `PersonaStore.personas` without `useMobxMemo` or a reactive property on `PersonaStore` in its dependency array (breaks MobX updates once memoized; tyne-chat/tyne#937)',
			'src/Example.tsx:52:46: [mobx-stale-memo] `useMemo` reads `PersonaStore.personas` without `useMobxMemo` or a reactive property on `PersonaStore` in its dependency array (breaks MobX updates once memoized; tyne-chat/tyne#937)',
			'src/Example.tsx:64:44: [mobx-stale-memo] `useMemo` reads `Users.getUser` without `useMobxMemo` or a reactive property on `Users` in its dependency array (breaks MobX updates once memoized; tyne-chat/tyne#937)',
			'src/Example.tsx:70:52: [mobx-stale-memo] `useMemo` reads `PersonaStore.personas` without `useMobxMemo` or a reactive property on `PersonaStore` in its dependency array (breaks MobX updates once memoized; tyne-chat/tyne#937)',
			'src/Example.tsx:71:55: [mobx-stale-memo] `useMemo` reads `PersonaStore.personas` without `useMobxMemo` or a reactive property on `PersonaStore` in its dependency array (breaks MobX updates once memoized; tyne-chat/tyne#937)',
			'src/Example.tsx:73:57: [mobx-stale-memo] `useMemo` reads `Users.getUser` without `useMobxMemo` or a reactive property on `Users` in its dependency array (breaks MobX updates once memoized; tyne-chat/tyne#937)',
		]);
	});
});
