// SPDX-License-Identifier: AGPL-3.0-or-later

import styles from '@app/features/lexical/composer/nodes/ComposerScreenReaderText.module.css';
import type {JSX} from 'react';

interface ComposerScreenReaderTextProps {
	text: string;
	'data-flx'?: string;
}

/**
 * Fork (tyne-chat/tyne#1058): text for screen readers inside a pill in the composer, drawn as CSS
 * generated content rather than held in a text node.
 *
 * Lexical measures an inline decorator by the range over its contents when that range is taller than
 * the decorator's element, and takes a mouse press past the middle of it, on its line, for a press
 * beyond it (`$moveMouseDragFocus` in lexical's `LexicalEvents.ts`, 0.53 and 0.54). A range's rects
 * ignore `clip` and `overflow`, so a visually hidden text node inside a mention made it measure as
 * wide as that text, and a click in the empty space right of the line put the caret just after the
 * mention. Generated content has no node in the range; browsers still give it to screen readers.
 */
export function ComposerScreenReaderText({text, 'data-flx': dataFlx}: ComposerScreenReaderTextProps): JSX.Element {
	return <span className={styles.text} data-sr-text={text} data-flx={dataFlx} />;
}
