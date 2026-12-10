// SPDX-License-Identifier: AGPL-3.0-or-later

import {analyzeComposerMarkdown} from '@app/features/lexical/composer/markdownSpans';
import {formatTimestamp} from '@app/features/messaging/utils/markdown/DateFormatter';
import {TimestampStyle} from '@app/features/messaging/utils/markdown/parser/Enums';
import type {I18n} from '@lingui/core';

export type ComposerTimestampFormat =
	| 'combo'
	| 'shortTime'
	| 'longTime'
	| 'shortDate'
	| 'longDate'
	| 'shortDateTime'
	| 'longDateTime'
	| 'shortDateShortTime'
	| 'shortDateMediumTime'
	| 'relative'
	// A bare `<t:N>`, kept as written; the parser shows it as `f` (tyne-chat/tyne#386).
	| 'unstyled';

const STYLE_TO_FORMAT: Record<string, ComposerTimestampFormat> = {
	t: 'shortTime',
	T: 'longTime',
	d: 'shortDate',
	D: 'longDate',
	f: 'shortDateTime',
	F: 'longDateTime',
	s: 'shortDateShortTime',
	S: 'shortDateMediumTime',
	R: 'relative',
	combo: 'combo',
	default: 'shortDateTime',
	shortTime: 'shortTime',
	longTime: 'longTime',
	shortDate: 'shortDate',
	longDate: 'longDate',
	shortDateTime: 'shortDateTime',
	longDateTime: 'longDateTime',
	shortDateShortTime: 'shortDateShortTime',
	shortDateMediumTime: 'shortDateMediumTime',
	relative: 'relative',
	unstyled: 'unstyled',
};

const FORMAT_TO_STYLE: Record<ComposerTimestampFormat, TimestampStyle> = {
	combo: TimestampStyle.ShortDateTime,
	shortTime: TimestampStyle.ShortTime,
	longTime: TimestampStyle.LongTime,
	shortDate: TimestampStyle.ShortDate,
	longDate: TimestampStyle.LongDate,
	shortDateTime: TimestampStyle.ShortDateTime,
	longDateTime: TimestampStyle.LongDateTime,
	shortDateShortTime: TimestampStyle.ShortDateShortTime,
	shortDateMediumTime: TimestampStyle.ShortDateMediumTime,
	relative: TimestampStyle.RelativeTime,
	unstyled: TimestampStyle.ShortDateTime,
};

export function normalizeTimestampFormat(formatOrStyle?: string | null): ComposerTimestampFormat {
	if (!formatOrStyle) {
		return 'shortDateTime';
	}
	return STYLE_TO_FORMAT[formatOrStyle] ?? 'shortDateTime';
}

/** The format of a typed `<t:N:x>`, or of a bare `<t:N>` (no style letter). */
export function timestampFormatFromWireStyle(style: string | undefined): ComposerTimestampFormat {
	return style == null ? 'unstyled' : normalizeTimestampFormat(style);
}

export function getTimestampWire(epoch: number, format: ComposerTimestampFormat): string {
	switch (format) {
		case 'combo':
			return `<t:${epoch}:f> (<t:${epoch}:R>)`;
		case 'shortTime':
			return `<t:${epoch}:t>`;
		case 'longTime':
			return `<t:${epoch}:T>`;
		case 'shortDate':
			return `<t:${epoch}:d>`;
		case 'longDate':
			return `<t:${epoch}:D>`;
		case 'shortDateTime':
			return `<t:${epoch}:f>`;
		case 'longDateTime':
			return `<t:${epoch}:F>`;
		case 'shortDateShortTime':
			return `<t:${epoch}:s>`;
		case 'shortDateMediumTime':
			return `<t:${epoch}:S>`;
		case 'relative':
			return `<t:${epoch}:R>`;
		case 'unstyled':
			return `<t:${epoch}>`;
	}
}

export function getTimestampDisplay(epoch: number, format: ComposerTimestampFormat, i18n?: I18n): string {
	const dummyI18n = i18n ?? ({locale: 'en-US'} as I18n);
	if (format === 'combo') {
		const shortDateTime = formatTimestamp(epoch, TimestampStyle.ShortDateTime, dummyI18n);
		const relative = formatTimestamp(epoch, TimestampStyle.RelativeTime, dummyI18n);
		return `${shortDateTime} (${relative})`;
	}
	const style = FORMAT_TO_STYLE[format] ?? TimestampStyle.ShortDateTime;
	return formatTimestamp(epoch, style, dummyI18n);
}

export interface TimestampWireToken {
	start: number;
	end: number;
	epoch: number;
	format: ComposerTimestampFormat;
}

/** The style letter written after a timestamp's epoch (`f` in `<t:N:f>`), or undefined for `<t:N>`. */
function writtenStyle(source: string): string | undefined {
	const colon = source.indexOf(':', 3);
	return colon === -1 ? undefined : source.charAt(colon + 1);
}

/** Whether `second` closes the combo `first` opens: `<t:N:f> (<t:N:R>)`, one epoch, as `getTimestampWire` writes it. */
function closesCombo(text: string, first: TimestampWireToken, second: TimestampWireToken): boolean {
	return (
		first.format === 'shortDateTime' &&
		second.format === 'relative' &&
		second.epoch === first.epoch &&
		text.slice(first.end, second.start).trimStart() === '(' &&
		text.charAt(second.end) === ')'
	);
}

/**
 * The timestamps in `text` where a message shows one (read by the markdown parser, so none in code or
 * escaped), in order; a combo is one token.
 */
export function readTimestampTokens(text: string, parserFlags?: number): Array<TimestampWireToken> {
	const singles = analyzeComposerMarkdown(text, parserFlags)
		.tokens.flatMap(({start, end, node}) =>
			node.type === 'Timestamp'
				? [
						{
							start,
							end,
							epoch: node.timestamp,
							format: timestampFormatFromWireStyle(writtenStyle(text.slice(start, end))),
						},
					]
				: [],
		)
		.sort((a, b) => a.start - b.start);
	const tokens: Array<TimestampWireToken> = [];
	for (let index = 0; index < singles.length; index += 1) {
		const first = singles[index]!;
		const second = singles[index + 1];
		if (second && closesCombo(text, first, second)) {
			tokens.push({start: first.start, end: second.end + 1, epoch: first.epoch, format: 'combo'});
			index += 1;
		} else {
			tokens.push(first);
		}
	}
	return tokens;
}

/** A timestamp segment's wire: exactly one timestamp or combo, as the parser reads it. */
export function parseTimestampWire(wire: string): {epoch: number; format: ComposerTimestampFormat} | null {
	const text = wire.trim();
	const tokens = readTimestampTokens(text);
	const token = tokens[0];
	return tokens.length === 1 && token && token.start === 0 && token.end === text.length
		? {epoch: token.epoch, format: token.format}
		: null;
}
