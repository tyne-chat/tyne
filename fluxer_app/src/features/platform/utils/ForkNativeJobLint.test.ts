// SPDX-License-Identifier: AGPL-3.0-or-later

// Fork: tests of `native-decoder-limit` and `native-work-outside-job`
// (scripts/fork-lint/passes/native-job-memory.mjs, tyne-chat/tyne#885).

import fs from 'node:fs';
import path from 'node:path';
import {describe, expect, it} from 'vitest';
import {lintFileWithPipeline} from '../../../../scripts/fork-lint/engine.mjs';

const repository = path.resolve(__dirname, '../../../../..');
const read = (file: string) => fs.readFileSync(path.join(repository, file), 'utf8');
const fixture = (name: string) => read(`fluxer_app/scripts/fork-lint/__fixtures__/${name}.fixture`);
const marked = (source: string) =>
	source.split('\n').flatMap((line, index) => (line.includes('// reported') ? [index + 1] : []));

const lint = (rule: string, file: string, source: string) =>
	lintFileWithPipeline(file, source, 'all', {
		linters: ['backend-desktop'],
		rules: new Set([rule]),
		forkLines: 'all',
	}).problems as Array<string>;
const lines = (problems: Array<string>) => problems.map((problem) => Number(problem.split(':')[1]));

describe('native-decoder-limit', () => {
	const SHIM = 'fluxer_media_proxy/src/native_shim/example.c';
	const decoders = fixture('tyne885_unlimited_decoder.c');
	const check = (source: string, file = SHIM) => lint('native-decoder-limit', file, source);

	it('tyne885_unlimited_decoder.c.fixture: reports each decoder without its limit', () => {
		const problems = check(decoders);
		expect(marked(decoders)).toHaveLength(10);
		expect(lines(problems)).toEqual(marked(decoders));
		expect(problems[0]).toContain('`avcodec_open2` without `fluxer_fork_job_memory_decoder` before it');
		expect(problems[6]).toContain('`WebPAnimDecoderNew` begins to decode a file');
	});

	it('reports a file of the shim when its guard is taken out', () => {
		for (const [name, guard, count] of [
			['video_frame', /fluxer_fork_job_memory_decoder\([^;]*;/g, 1],
			['nsfw_frame', /fluxer_fork_job_memory_decoder\([^;]*;/g, 1],
			['animation_decode', /fluxer_fork_job_memory_decoder\([^;]*;/g, 1],
			['av_input', /fluxer_fork_job_memory_probe\([^;]*;/g, 1],
			['heif_decode', /fluxer_set_heif_security_limits\((?!struct)[^;]*;/g, 2],
		] as const) {
			const file = `fluxer_media_proxy/src/native_shim/${name}.c`;
			const source = read(file);
			expect(check(source, file), name).toEqual([]);
			expect(check(source.replace(guard, 'guard_is_gone();'), file), name).toHaveLength(count);
		}
	});

	it('takes a reason on the line above', () => {
		const open = (reason: string) => `int f(void) {\n${reason}    return avcodec_open2(a, b, NULL);\n}\n`;
		expect(check(open(''))).toHaveLength(1);
		expect(check(open('    // safety-lint-ignore[native-decoder-limit]: an encoder.\n'))).toEqual([]);
		expect(check(open('    // avcodec_open2 is fine here.\n'))).toHaveLength(1);
	});

	it('looks at the C code of the media proxy alone', () => {
		expect(check(decoders, 'fluxer_media_proxy/src/example.c')).toHaveLength(10);
		expect(check(decoders, 'fluxer_desktop/native/example.c')).toEqual([]);
	});
});

describe('native-work-outside-job', () => {
	const ROUTE = 'fluxer_media_proxy/src/server/routes/example.rs';
	const work = fixture('tyne885_native_work.rs');
	const check = (source: string, file = ROUTE) => lint('native-work-outside-job', file, source);

	it('tyne885_native_work.rs.fixture: reports native work that no memory is reserved for', () => {
		const problems = check(work);
		expect(marked(work)).toHaveLength(5);
		expect(lines(problems)).toEqual(marked(work));
		expect(problems[0]).toContain('`media_process::audio_extras` is called outside `run_native(..)`');
	});

	it('reports the routes of the proxy when they run their work elsewhere', () => {
		for (const name of ['routes/fork_audio_extras', 'routes/fork_animated_avif', 'transform/execution']) {
			const file = `fluxer_media_proxy/src/server/${name}.rs`;
			const source = read(file);
			expect(check(source, file), name).toEqual([]);
			expect(check(source.replaceAll('.run_native(', '.run('), file), name).not.toEqual([]);
		}
	});

	it('leaves the native work itself, its executor and tests alone', () => {
		for (const file of [
			'fluxer_media_proxy/src/media_process/example.rs',
			'fluxer_media_proxy/src/server/native_task_executor.rs',
			'fluxer_media_proxy/src/server/example_tests.rs',
			'fluxer_media_proxy/examples/example.rs',
			'fluxer_messages/src/example.rs',
		]) {
			expect(check(work, file), file).toEqual([]);
		}
	});
});
