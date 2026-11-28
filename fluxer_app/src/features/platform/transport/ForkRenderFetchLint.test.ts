// SPDX-License-Identifier: AGPL-3.0-or-later

// Fork: tests of scripts/fork-render-fetch-lint.mjs (tyne-chat/tyne#945).

import fs from 'node:fs';
import path from 'node:path';
import {describe, expect, it} from 'vitest';
import {lintRenderFetchSource} from '../../../../scripts/fork-render-fetch-lint.mjs';

const lint = (source: string, lines: 'all' | Set<number> = 'all'): Array<string> =>
	lintRenderFetchSource('src/Example.tsx', source, lines);

describe('fork-render-fetch-lint', () => {
	it('flags direct HTTP and store fetch calls in component render bodies and custom hooks', () => {
		const problems = lint(
			[
				'export const ExampleRow = observer(function ExampleRow({userId}: {userId: string}) {',
				"\tvoid http.get('/users/@me');",
				'\tvoid PersonaCommands.fetchPersonaProfile(userId, "p1");',
				'\treturn <div />;',
				'});',
				'export function useBadProfile(userId: string) {',
				'\tvoid fetchPersonas();',
				'}',
			].join('\n'),
		);
		expect(problems).toEqual([
			'src/Example.tsx:2:7: [render-fetch] network call `http.get()` inside React render/hook body (move into useEffect with deps or an event handler; tyne-chat/tyne#114)',
			'src/Example.tsx:3:7: [render-fetch] network call `PersonaCommands.fetchPersonaProfile()` inside React render/hook body (move into useEffect with deps or an event handler; tyne-chat/tyne#114)',
			'src/Example.tsx:7:7: [render-fetch] network call `fetchPersonas()` inside React render/hook body (move into useEffect with deps or an event handler; tyne-chat/tyne#114)',
		]);
	});

	it('flags network calls inside useEffect without a dependency array', () => {
		const problems = lint(
			[
				'export function ExampleModal({id}: {id: string}) {',
				'\tuseEffect(() => {',
				'\t\tvoid PersonaStore.fetchPersona("u1", id);',
				'\t});',
				'\treturn null;',
				'}',
			].join('\n'),
		);
		expect(problems).toEqual([
			'src/Example.tsx:3:8: [effect-no-deps-fetch] network call `PersonaStore.fetchPersona()` inside useEffect without a dependency array (runs after every render; tyne-chat/tyne#114)',
		]);
	});

	it('allows fetches inside useEffect with deps and inside event handlers', () => {
		expect(
			lint(
				[
					'export const GoodModal = observer(({id}: {id: string}) => {',
					'\tuseEffect(() => {',
					'\t\tvoid PersonaStore.fetchPersona("u1", id);',
					'\t}, [id]);',
					'\tconst onSave = async () => {',
					"\t\tawait http.post('/users/@me/personas', {});",
					'\t};',
					'\treturn <button type="button" onClick={onSave} />;',
					'});',
				].join('\n'),
			),
		).toEqual([]);
	});

	it('respects render-fetch-ignore with a non-empty reason, rejects unscoped/empty directives, and applies line filters', () => {
		expect(
			lint(
				[
					'export function A() {',
					'\t// render-fetch-ignore[render-fetch]: deduplicated external cache probe',
					"\tvoid http.get('/a');",
					'\t// render-fetch-ignore[render-fetch]:',
					"\tvoid http.get('/b');",
					'\t// render-fetch-ignore:',
					"\tvoid http.get('/c');",
					'\t// render-fetch-ignore[render-fetch]:',
					'\tconst clean = 1;',
					'\treturn clean;',
					'}',
				].join('\n'),
				new Set([3, 5, 7, 8]),
			),
		).toEqual([
			'src/Example.tsx:4:1: [invalid-ignore] `render-fetch-ignore` directive must include a non-empty reason after `:`',
			'src/Example.tsx:5:7: [render-fetch] network call `http.get()` inside React render/hook body (move into useEffect with deps or an event handler; tyne-chat/tyne#114)',
			'src/Example.tsx:6:1: [unscoped-ignore] `render-fetch-ignore` must specify a rule scope `[render-fetch]`',
			'src/Example.tsx:7:7: [render-fetch] network call `http.get()` inside React render/hook body (move into useEffect with deps or an event handler; tyne-chat/tyne#114)',
			'src/Example.tsx:8:1: [invalid-ignore] `render-fetch-ignore` directive must include a non-empty reason after `:`',
		]);
	});

	it('catches forEach callbacks inside dependency-free useEffect', () => {
		const problems = lint(
			[
				'export function BatchLoader({ids}: {ids: Array<string>}) {',
				'\tuseEffect(() => {',
				'\t\tids.forEach((id) => {',
				'\t\t\tvoid PersonaStore.fetchPersona("u1", id);',
				'\t\t});',
				'\t});',
				'\treturn null;',
				'}',
			].join('\n'),
		);
		expect(problems).toEqual([
			'src/Example.tsx:4:9: [effect-no-deps-fetch] network call `PersonaStore.fetchPersona()` inside useEffect without a dependency array (runs after every render; tyne-chat/tyne#114)',
		]);
	});

	it('catches ComposerMentionPill, .map callbacks, useMemo, and useState initializers in real-bug fixture while leaving useEffect clean', () => {
		const fixturePath = path.resolve(
			import.meta.dirname,
			'../../../../scripts/fork-lint/__fixtures__/tyne114_render_fetch_map.tsx.fixture',
		);
		const problems = lintRenderFetchSource(
			'src/tyne114_render_fetch_map.fixture.tsx',
			fs.readFileSync(fixturePath, 'utf8'),
		);
		expect(problems).toEqual([
			'src/tyne114_render_fetch_map.fixture.tsx:17:7: [render-fetch] network call `PersonaStore.fetchPersona()` inside React render/hook body (move into useEffect with deps or an event handler; tyne-chat/tyne#114)',
			'src/tyne114_render_fetch_map.fixture.tsx:18:33: [render-fetch] network call `http.get()` inside React render/hook body (move into useEffect with deps or an event handler; tyne-chat/tyne#114)',
			'src/tyne114_render_fetch_map.fixture.tsx:19:31: [render-fetch] network call `http.get()` inside React render/hook body (move into useEffect with deps or an event handler; tyne-chat/tyne#114)',
			'src/tyne114_render_fetch_map.fixture.tsx:20:32: [render-fetch] network call `http.get()` inside React render/hook body (move into useEffect with deps or an event handler; tyne-chat/tyne#114)',
		]);
	});
});
