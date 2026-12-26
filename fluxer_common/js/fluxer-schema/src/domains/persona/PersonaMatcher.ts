import type {PersonaVisibility} from './PersonaApiSchemas';

export interface PersonaTagLike {
	prefix?: string | null;
	suffix?: string | null;
}

export interface PersonaLike {
	id: string;
	name: string;
	avatar_hash?: string | null;
	banner_hash?: string | null;
	persona_tags?: ReadonlyArray<PersonaTagLike> | null;
	pronouns?: string | null;
	color?: number | null;
	auto_tag_disabled?: boolean | null;
	bio?: string | null;
	visibility?: PersonaVisibility | null;
}

export interface MatchResult {
	matched: boolean;
	persona?: PersonaLike;
	strippedContent: string;
	wasEscaped?: boolean;
	clearedLatch?: boolean;
	isFromTag?: boolean;
}

/** The emoji that an app knows. The web app gives its own table (`PersonaTagEmoji.ts` there). */
export interface PersonaTagEmoji {
	/** The emoji with that name, without its colons: `dragon`, `thumbsup::skin-tone-3`. */
	named(name: string): string | null;
	/** The names of an emoji without variation selectors, or null for what is no emoji. The names have no colons. */
	namesOf(bareEmoji: string): ReadonlyArray<string> | null;
}

export interface MatchPersonaOptions {
	allowEmptyContent?: boolean;
	/** Without it 🐉 and `:dragon:` are two different things, and a tag matches only as it was saved. */
	emoji?: PersonaTagEmoji;
}

/** One character of a text. An emoji is one, however it is written. */
interface Character {
	written: string;
	/** What it is compared by: 🐉 for `:dragon:`, and itself for anything that is not an emoji. */
	plain: string;
}

const EMOJI_NAME_RE = /:([\p{L}\p{N}_+~.-]+)(::skin-tone-[1-5])?:/uy;
const ASCII_WITHOUT_NAMES_RE = /^[^:\u0080-\uffff]*$/;
/** What an emoji can go on with: a joiner, a variation selector, a keycap, a skin tone, half a flag, a flag's tag. */
const EMOJI_GOES_ON_RE = /^[\u200D\uFE0F\u20E3\u{1F3FB}-\u{1F3FF}\u{1F1E6}-\u{1F1FF}\u{E0020}-\u{E007F}]$/u;
/** In UTF-16 units, and more than any emoji has: 👩🏿‍❤️‍💋‍👨🏻 has 15. */
const LONGEST_EMOJI = 32;

/** An emoji without its variation selectors, which only ask for the coloured picture. */
function bareEmoji(emoji: string): string {
	return emoji.replaceAll('\uFE0F', '');
}

/** Where the longest emoji that stands at `start` ends, or `start` when none does. */
function endOfEmoji(text: string, start: number, emoji: PersonaTagEmoji): number {
	let end = start;
	let at = start;
	let bare = '';
	for (const sign of text.slice(start, start + LONGEST_EMOJI)) {
		const goesOn = bare === '' ? sign !== '\uFE0F' : bare.endsWith('\u200D') || EMOJI_GOES_ON_RE.test(sign);
		if (!goesOn) break;
		at += sign.length;
		if (sign !== '\uFE0F') bare += sign;
		if (emoji.namesOf(bare)) end = at;
	}
	return end;
}

/** The emoji whose name stands at `start`, or null. */
function namedEmojiAt(text: string, start: number, emoji: PersonaTagEmoji): Character | null {
	EMOJI_NAME_RE.lastIndex = start;
	const match = EMOJI_NAME_RE.exec(text);
	if (!match) return null;
	const [, name, tone = ''] = match;
	for (const named of [name + tone, name]) {
		const found = emoji.named(named);
		if (found) return {written: `:${named}:`, plain: bareEmoji(found)};
	}
	return null;
}

function characterAt(text: string, start: number, emoji: PersonaTagEmoji): Character {
	const named = text[start] === ':' ? namedEmojiAt(text, start, emoji) : null;
	if (named) return named;
	const end = endOfEmoji(text, start, emoji);
	if (end > start) return {written: text.slice(start, end), plain: bareEmoji(text.slice(start, end))};
	const sign = String.fromCodePoint(text.codePointAt(start)!);
	return {written: sign, plain: sign};
}

/**
 * A text as characters. The message boxes write emoji differently (the web's turns a typed `:dragon:` into 🐉,
 * the phone's picker writes `:dragon:`), so reading both as one character is what makes them agree.
 */
function readCharacters(text: string, emoji: PersonaTagEmoji | undefined): Array<Character> {
	if (!emoji || ASCII_WITHOUT_NAMES_RE.test(text)) return Array.from(text, (sign) => ({written: sign, plain: sign}));
	const characters: Array<Character> = [];
	for (let at = 0; at < text.length; at += characters.at(-1)!.written.length) {
		characters.push(characterAt(text, at, emoji));
	}
	return characters;
}

function trimCharacters(text: ReadonlyArray<Character>): ReadonlyArray<Character> {
	let start = 0;
	let end = text.length;
	while (start < end && text[start].written.trim() === '') start++;
	while (end > start && text[end - 1].written.trim() === '') end--;
	return text.slice(start, end);
}

function startsWith(text: ReadonlyArray<Character>, side: ReadonlyArray<Character>): boolean {
	return side.length <= text.length && side.every(({plain}, index) => plain === text[index].plain);
}

function endsWith(text: ReadonlyArray<Character>, side: ReadonlyArray<Character>): boolean {
	return side.length <= text.length && startsWith(text.slice(text.length - side.length), side);
}

interface CandidateMatch {
	persona: PersonaLike;
	prefixLen: number;
	suffixLen: number;
	/** The tag was saved with the name of an emoji in it, not the emoji itself. */
	named: boolean;
	innerContent: string;
}

/**
 * What a message without spaces around it says besides the tag, or null when the tag is not at its ends.
 * A tag with nothing else only counts if `bareOk`.
 */
function contentBesideTag(
	body: ReadonlyArray<Character>,
	bareOk: boolean,
	prefix: ReadonlyArray<Character>,
	suffix: ReadonlyArray<Character>,
): string | null {
	if (!startsWith(body, prefix) || !endsWith(body, suffix)) return null;
	// One `-` is not both halves of `-…-` (tyne-chat/tyne#1388).
	if (prefix.length + suffix.length > body.length) return null;
	const inner = trimCharacters(body.slice(prefix.length, body.length - suffix.length));
	return inner.length === 0 && !bareOk ? null : inner.map(({written}) => written).join('');
}

function tagCandidate(
	body: ReadonlyArray<Character>,
	bareOk: boolean,
	persona: PersonaLike,
	tag: PersonaTagLike,
	emoji: PersonaTagEmoji | undefined,
): CandidateMatch | null {
	// Spaces at a tag's ends do not count, as for the server's `normalizeTag` (tyne-chat/tyne#1387).
	const prefix = trimCharacters(readCharacters(tag.prefix ?? '', emoji));
	const suffix = trimCharacters(readCharacters(tag.suffix ?? '', emoji));
	if (prefix.length === 0 && suffix.length === 0) return null;
	const innerContent = contentBesideTag(body, bareOk, prefix, suffix);
	if (innerContent === null) return null;
	return {
		persona,
		prefixLen: prefix.length,
		suffixLen: suffix.length,
		named: [...prefix, ...suffix].some(({written}) => written.length > 1 && written.startsWith(':')),
		innerContent,
	};
}

/** Ids are numbers that grow with time, too big for `Number`: the shorter one is the older. */
function compareIds(a: string, b: string): number {
	if (a.length !== b.length) return a.length - b.length;
	if (a === b) return 0;
	return a < b ? -1 : 1;
}

/**
 * The better claim first: the longer tag, then the longer prefix, then a tag saved with the emoji itself rather
 * than its name, then the older persona. Nothing is left to the order of the list (tyne-chat/tyne#1386).
 */
function compareCandidates(a: CandidateMatch, b: CandidateMatch): number {
	return (
		b.prefixLen + b.suffixLen - (a.prefixLen + a.suffixLen) ||
		b.prefixLen - a.prefixLen ||
		Number(a.named) - Number(b.named) ||
		compareIds(a.persona.id, b.persona.id)
	);
}

/**
 * Who a message goes out as, and its text without the tag.
 *
 * `formal/PersonaMatcher/Model.lean` in this package is the same function in Lean, with proofs about it, and
 * writes the table of cases that the tests here and in tyne-mobile (`persona_matcher.dart`) must match.
 * Change the three together (`formal/README.md`).
 */
export function matchPersona(
	text: string,
	personas: ReadonlyArray<PersonaLike>,
	activeLatchedPersonaId?: string | null,
	hasAttachments?: boolean,
	options?: MatchPersonaOptions,
): MatchResult {
	// The apps send a message without the spaces around it, but show who it goes out as while it is typed: here
	// the spaces do not count, so both get one answer (tyne-chat/tyne#1395). Text without a tag is given back as it came.
	const body = text.trim();
	const latchedPersona = activeLatchedPersonaId ? personas.find((p) => p.id === activeLatchedPersonaId) : undefined;

	// Only process escape slashes and unlatch commands if a persona is currently latched
	if (latchedPersona) {
		// Check double backslash: "\\ [message]" sends as root account and CLEARS latch, "\\" alone only clears it
		if (body.startsWith('\\\\')) {
			const rawRest = body.slice(2);
			const strippedContent = rawRest.startsWith(' ') ? rawRest.slice(1) : rawRest;
			return {
				matched: false,
				strippedContent,
				clearedLatch: true,
				wasEscaped: true,
			};
		}

		// Check single backslash: "\ [message]" sends as root account and PRESERVES latch
		if (body.startsWith('\\')) {
			const rawRest = body.slice(1);
			const strippedContent = rawRest.startsWith(' ') ? rawRest.slice(1) : rawRest;
			return {
				matched: false,
				strippedContent,
				wasEscaped: true,
			};
		}
	}

	const bareOk = Boolean(hasAttachments || options?.allowEmptyContent);
	const characters = readCharacters(body, options?.emoji);
	const candidates: Array<CandidateMatch> = [];
	for (const persona of personas) {
		if (persona.auto_tag_disabled) continue;
		for (const tag of persona.persona_tags ?? []) {
			const candidate = tagCandidate(characters, bareOk, persona, tag, options?.emoji);
			if (candidate) candidates.push(candidate);
		}
	}

	if (candidates.length > 0) {
		candidates.sort(compareCandidates);
		const best = candidates[0];
		return {
			matched: true,
			persona: best.persona,
			strippedContent: best.innerContent,
			isFromTag: true,
		};
	}

	// Fallback to active latched persona if one is set
	if (latchedPersona) {
		return {
			matched: true,
			persona: latchedPersona,
			strippedContent: text,
			isFromTag: false,
		};
	}

	return {
		matched: false,
		strippedContent: text,
		isFromTag: false,
	};
}

export function previewPersona(
	text: string,
	personas: ReadonlyArray<PersonaLike>,
	activeLatchedPersonaId?: string | null,
	hasAttachments?: boolean,
	options?: Pick<MatchPersonaOptions, 'emoji'>,
): {persona: PersonaLike | null; isFromTag: boolean} {
	const result = matchPersona(text, personas, activeLatchedPersonaId, hasAttachments, {
		...options,
		allowEmptyContent: true,
	});

	if (result.wasEscaped || result.clearedLatch) {
		return {persona: null, isFromTag: false};
	}

	if (result.matched && result.persona) {
		return {persona: result.persona, isFromTag: Boolean(result.isFromTag)};
	}

	return {persona: null, isFromTag: false};
}

/** Whether `typed` can be finished to the whole of a tag, whose emoji may be typed as any of their names. */
function canBecomeTag(typed: string, tag: ReadonlyArray<Character>, emoji: PersonaTagEmoji | undefined): boolean {
	if (typed === '') return tag.length > 0;
	if (tag.length === 0) return false;
	const [{written, plain}, ...rest] = tag;
	const names = emoji?.namesOf(plain) ?? [];
	return [written, ...(plain === written ? [] : [plain]), ...names.map((name) => `:${name}:`)].some((form) =>
		typed.startsWith(form) ? canBecomeTag(typed.slice(form.length), rest, emoji) : form.startsWith(typed),
	);
}

/**
 * Whether what has been typed so far could still become another persona's tag: it is the start
 * of a tag that goes in front of a message, and not yet the whole of it.
 *
 * Until that is settled, nobody else should be told who is typing. The text resolves to
 * `currentPersonaId` for now (the latched persona, or nobody), and naming that persona would
 * show them for a keystroke or two in front of a message that turns out to be someone else's.
 *
 * Only a tag that is a prefix alone can be seen coming. A tag with a suffix is not known until
 * its last character is typed, so those are not held back.
 *
 * tyne-mobile has the same function (`persona_matcher.dart`), and neither is in the Lean model: change the two
 * together. Their tests have the same table of cases, each its own copy.
 */
export function isUnfinishedPersonaTag(
	text: string,
	personas: ReadonlyArray<PersonaLike>,
	currentPersonaId?: string | null,
	options?: Pick<MatchPersonaOptions, 'emoji'>,
): boolean {
	const typed = text.trim();
	if (typed === '') return false;
	for (const persona of personas) {
		if (persona.auto_tag_disabled || persona.id === currentPersonaId) continue;
		for (const tag of persona.persona_tags ?? []) {
			if (tag.suffix?.trim()) continue;
			const prefix = trimCharacters(readCharacters(tag.prefix ?? '', options?.emoji));
			if (canBecomeTag(typed, prefix, options?.emoji)) return true;
		}
	}
	return false;
}
