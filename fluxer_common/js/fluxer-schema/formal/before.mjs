// SPDX-License-Identifier: AGPL-3.0-or-later

// The persona matcher as it is now against an older version of itself, on every small message (README.md,
// "Comparing without the model"). Each difference should be one that the change was meant to make.
//
//   node formal/before.mjs <git revision>          for example origin/tyne, or the commit that is deployed
//   node formal/before.mjs <git revision>:<path>   when the matcher had another path then
//
// Takes two or three minutes. Ends with 0 when the two agree everywhere, 1 when they do not, and 3 when it
// could not compare.

import {execFileSync} from 'node:child_process';
import {mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {pathToFileURL} from 'node:url';

const MATCHER = 'fluxer_common/js/fluxer-schema/src/domains/persona/PersonaMatcher.ts';
const EXAMPLES = 8;

const revision = process.argv[2];
if (!revision || process.argv.length > 3) {
	console.error('node formal/before.mjs <git revision>[:<path>]');
	process.exit(3);
}

async function matcherOf(source) {
	const folder = mkdtempSync(path.join(tmpdir(), 'persona-matcher-'));
	try {
		const file = path.join(folder, 'PersonaMatcher.mts');
		writeFileSync(file, source);
		return (await import(pathToFileURL(file).href)).matchPersona;
	} finally {
		rmSync(folder, {recursive: true});
	}
}

let before;
let now;
try {
	const object = revision.includes(':') ? revision : `${revision}:${MATCHER}`;
	before = await matcherOf(execFileSync('git', ['show', object], {cwd: import.meta.dirname, encoding: 'utf8'}));
	({matchPersona: now} = await import('../src/domains/persona/PersonaMatcher.ts'));
	if (!before || !now) throw new Error('There is no matchPersona in it.');
} catch (error) {
	console.error(`Cannot compare with ${revision}: ${error.message}`);
	process.exit(3);
}

/** Every text of at most `length` of these pieces. */
function textsOf(pieces, length) {
	const all = [''];
	let longest = [''];
	for (let n = 0; n < length; n++) {
		longest = longest.flatMap((text) => pieces.map((piece) => text + piece));
		all.push(...longest);
	}
	return [...new Set(all)];
}

/** Every tag with at most two of these pieces on each side. The server stores tags without spaces around them. */
function tagsOf(pieces) {
	const sides = textsOf(pieces, 2).filter((side) => side === side.trim());
	return sides.flatMap((prefix) => sides.map((suffix) => ({prefix, suffix}))).filter((t) => t.prefix || t.suffix);
}

const table = {fox: '🦊', heart: '❤️'};
const emoji = {
	named: (name) => table[name] ?? null,
	namesOf(bareEmoji) {
		const names = Object.keys(table).filter((name) => table[name].replaceAll('\uFE0F', '') === bareEmoji);
		return names.length > 0 ? names : null;
	},
};

const SITUATIONS = [
	{selected: null, attachment: false},
	{selected: null, attachment: true},
	{selected: '1', attachment: false},
];

const speaker = (answer) => (answer.matched ? answer.persona.id : 'account');
const said = (answer) =>
	JSON.stringify([
		answer.strippedContent.trim(),
		Boolean(answer.isFromTag),
		Boolean(answer.wasEscaped),
		Boolean(answer.clearedLatch),
	]);

const ELSE_SENT = 'goes out as somebody else';
const OTHER_WORDS = 'goes out with other words';
const ELSE_SHOWN = 'shows somebody else while it is typed, with spaces around it';

let compared = 0;
let differences = {};

function compare(personas, texts) {
	for (const {selected, attachment} of SITUATIONS) {
		for (const {text, sent} of texts) {
			compared++;
			const old = before(text, personas, selected, attachment, {emoji});
			const its = now(text, personas, selected, attachment, {emoji});
			let kind;
			if (speaker(old) !== speaker(its)) {
				kind = sent ? ELSE_SENT : ELSE_SHOWN;
			} else if (sent && said(old) !== said(its)) {
				kind = OTHER_WORDS;
			}
			if (!kind) continue;
			const found = differences[kind];
			// Only the first few are printed, so only those keep what they were about.
			found.push(found.length < EXAMPLES ? {text, personas, selected, attachment, old, its} : null);
		}
	}
}

// The apps send a message without the spaces around it, so a text with them is only ever a message being typed.
const asked = (texts) => texts.map((text) => ({text, sent: text === text.trim()}));
const persona = (id, tag) => ({id, name: id, persona_tags: [tag]});

/** Runs one part, prints what it found and returns how many differences there were. */
function part(title, run) {
	compared = 0;
	differences = {[ELSE_SENT]: [], [OTHER_WORDS]: [], [ELSE_SHOWN]: []};
	run();
	console.log(`${title}: ${compared.toLocaleString('en')} cases compared with ${revision}`);
	for (const [kind, found] of Object.entries(differences)) {
		console.log(`  ${found.length.toLocaleString('en')} where a message ${kind}`);
		for (const {text, personas, selected, attachment, old, its} of found.slice(0, EXAMPLES)) {
			const tags = personas.map((p) => `${p.id}: ${JSON.stringify(Object.values(p.persona_tags[0]))}`).join(', ');
			const situation = `${selected ? `, ${selected} selected` : ''}${attachment ? ', with an attachment' : ''}`;
			const answers = [old, its].map((answer) => `${speaker(answer)} ${JSON.stringify(answer.strippedContent)}`);
			console.log(`    ${JSON.stringify(text)}, tags ${tags}${situation}: was ${answers[0]}, is ${answers[1]}`);
		}
	}
	return Object.values(differences).reduce((sum, found) => sum + found.length, 0);
}

// Who of two speaks.
const inPlainText = part('Two personas with a tag each, plain text', () => {
	const pieces = ['a', 'b', ' ', '\\'];
	const texts = asked(textsOf(pieces, 5));
	const tags = tagsOf(pieces);
	for (const [index, first] of tags.entries()) {
		for (const second of tags.slice(index)) compare([persona('1', first), persona('2', second)], texts);
	}
});

// What a character is.
const withEmoji = part('One persona, emoji written in every way', () => {
	const pieces = ['a', ' ', '\\', ':', '🦊', ':fox:', '❤', '\uFE0F', ':heart:'];
	const texts = asked(textsOf(pieces, 3));
	for (const tag of tagsOf(pieces)) compare([persona('1', tag)], texts);
});

process.exit(inPlainText + withEmoji > 0 ? 1 : 0);
