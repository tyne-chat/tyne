// SPDX-License-Identifier: AGPL-3.0-or-later

import {$paragraphSourcePosition} from '@app/features/lexical/composer/ComposerMarkdownHighlight';
import {
	$captureSelectionOffsets,
	$getComposerNodeDisplayStart,
	$selectComposerRange,
} from '@app/features/lexical/composer/composerOffsets';
import {isInsideMarkdownCode} from '@app/features/lexical/composer/markdownSpans';
import {$isComposerCaretAnchorNode} from '@app/features/lexical/composer/nodes/ComposerCaretAnchorNode';
import {$createComposerTimestampNode} from '@app/features/lexical/composer/nodes/ComposerTimestampNode';
import {
	type ComposerTimestampFormat,
	TIMESTAMP_COMBO_REGEX,
	TIMESTAMP_SINGLE_REGEX,
	timestampFormatFromWireStyle,
} from '@app/features/lexical/composer/nodes/ComposerTimestampUtils';
import {$isSyntaxMarkerNode} from '@app/features/lexical/composer/nodes/SyntaxMarkerNode';
import {type LexicalEditor, TextNode} from 'lexical';

export function registerComposerTimestampTransform(editor: LexicalEditor, parserFlags?: number): () => void {
	return editor.registerNodeTransform(TextNode, (node) => {
		if (!editor.isComposing()) {
			$convertTimestampTokens(node, parserFlags);
		}
	});
}

interface TimestampTokenMatch {
	start: number;
	end: number;
	epoch: number;
	format: ComposerTimestampFormat;
}

function findNextTimestampToken(text: string, startIndex: number): TimestampTokenMatch | null {
	for (let i = startIndex; i < text.length; i++) {
		if (text[i] !== '<' || text[i + 1] !== 't' || text[i + 2] !== ':') {
			continue;
		}
		// Skip escaped sequences like \<t:...>
		if (i > 0 && text[i - 1] === '\\') {
			continue;
		}
		const sub = text.slice(i);
		// Check combo first
		const comboMatch = TIMESTAMP_COMBO_REGEX.exec(sub);
		if (comboMatch != null && comboMatch[1] != null) {
			const epoch = Number.parseInt(comboMatch[1], 10);
			if (Number.isFinite(epoch)) {
				return {
					start: i,
					end: i + comboMatch[0].length,
					epoch,
					format: 'combo',
				};
			}
		}
		// Check single tag
		const singleMatch = TIMESTAMP_SINGLE_REGEX.exec(sub);
		if (singleMatch != null && singleMatch[1] != null) {
			const epoch = Number.parseInt(singleMatch[1], 10);
			if (Number.isFinite(epoch)) {
				return {
					start: i,
					end: i + singleMatch[0].length,
					epoch,
					format: timestampFormatFromWireStyle(singleMatch[2]),
				};
			}
		}
	}
	return null;
}

// The first token outside code. As for emoji shortcodes (ComposerEmojiShortcode.ts), text after an
// unclosed backtick counts as code, and the code format is not applied yet while one is typed
// (tyne-chat/tyne#388).
function $findTimestampTokenOutsideCode(
	node: TextNode,
	text: string,
	parserFlags?: number,
): TimestampTokenMatch | null {
	let searchFrom = 0;
	let backticks = 0;
	while (true) {
		const match = findNextTimestampToken(text, searchFrom);
		if (match == null) {
			return null;
		}
		for (let index = searchFrom; index < match.start; index++) {
			if (text[index] === '`') {
				backticks += 1;
			}
		}
		searchFrom = match.end;
		if (backticks % 2 === 0 && !$isInsideMarkdownCode(node, match.start, match.end, parserFlags)) {
			return match;
		}
	}
}

function $isInsideMarkdownCode(node: TextNode, start: number, end: number, parserFlags?: number): boolean {
	const position = $paragraphSourcePosition(node);
	return (
		position != null &&
		isInsideMarkdownCode(position.source, position.offset + start, position.offset + end, parserFlags)
	);
}

function $convertTimestampTokens(node: TextNode, parserFlags?: number): void {
	if (!node.isAttached() || $isComposerCaretAnchorNode(node) || $isSyntaxMarkerNode(node) || node.hasFormat('code')) {
		return;
	}
	const text = node.getTextContent();
	const match = $findTimestampTokenOutsideCode(node, text, parserFlags);
	if (match == null) {
		return;
	}

	const selection = $captureSelectionOffsets();
	const nodeDisplayStart = $getComposerNodeDisplayStart(node);
	const timestampNode = $createComposerTimestampNode(match.epoch, match.format);

	const segments = node.splitText(match.start, match.end);
	const target = segments[match.start > 0 ? 1 : 0];
	if (target == null) {
		return;
	}
	target.replace(timestampNode);

	if (selection != null) {
		const newLen = timestampNode.getTextContent().length;
		const adjusted = $adjustEmbedCaret(selection, nodeDisplayStart, match.start, match.end, newLen);
		$selectComposerRange(adjusted.anchor, adjusted.focus);
	}
}

function $adjustEmbedCaret(
	selection: {anchor: number; focus: number},
	nodeDisplayStart: number | null,
	tokenStart: number,
	tokenEnd: number,
	newLen: number,
): {anchor: number; focus: number} {
	if (nodeDisplayStart == null) {
		return selection;
	}
	const start = nodeDisplayStart + tokenStart;
	const end = nodeDisplayStart + tokenEnd;
	const delta = newLen - (tokenEnd - tokenStart);
	const adjust = (offset: number): number => {
		if (offset <= start) {
			return offset;
		}
		if (offset >= end) {
			return offset + delta;
		}
		return start + newLen;
	};
	return {anchor: adjust(selection.anchor), focus: adjust(selection.focus)};
}
