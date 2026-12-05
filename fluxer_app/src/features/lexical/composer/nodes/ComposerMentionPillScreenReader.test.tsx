// SPDX-License-Identifier: AGPL-3.0-or-later
// @vitest-environment happy-dom

import {act} from 'react';
import {createRoot, type Root} from 'react-dom/client';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

// The pill's full-tag hint for screen readers is generated content, never a text node
// (ComposerScreenReaderText.tsx, tyne-chat/tyne#1058): Lexical measures a pill by the range over its
// contents, which counts every text node in it however it is hidden. Happy-dom has no layout, so this
// checks that shape; e2e/web/desktop/composer-mention-click-caret.spec.ts checks the clicks.

(globalThis as {IS_REACT_ACT_ENVIRONMENT?: boolean}).IS_REACT_ACT_ENVIRONMENT = true;

const USER = {id: '111', username: 'alice'};

vi.mock('@app/features/user/state/Users', () => ({
	default: {getUser: (id: string) => (id === USER.id ? USER : undefined)},
}));
vi.mock('@app/features/user/utils/NicknameUtils', () => ({
	getNickname: () => 'Alice Nick',
	formatUserTagForStreamerMode: () => 'alice#0042',
}));
vi.mock('@app/features/lexical/composer/nodes/MentionTooltipContent', () => ({
	MentionWithTooltip: ({children}: {children: React.ReactNode}) => children,
}));
vi.mock('@app/features/channel/components/ChannelIcon', () => ({ChannelIcon: () => null}));
vi.mock('@app/features/channel/state/Channels', () => ({default: {getChannel: () => undefined}}));
vi.mock('@app/features/guild/state/Guilds', () => ({default: {getGuildRole: () => undefined}}));
vi.mock('@app/features/persona/hooks/useMentionedPersona', () => ({
	useMentionedPersona: (personaId: string | null) => (personaId ? {id: personaId, name: 'Persona Name'} : null),
}));
vi.mock('@app/features/persona/state/PersonaStore', () => ({PersonaStore: {getKnownPersona: () => undefined}}));
vi.mock('@app/features/persona/utils/PersonaMentionStyle', () => ({personaMentionStyle: () => undefined}));
vi.mock('@lingui/core/macro', () => {
	const descriptor = (value: unknown): unknown => (typeof value === 'string' ? {message: value} : value);
	return {msg: descriptor, t: descriptor, plural: () => '', select: () => '', selectOrdinal: () => ''};
});
const lingui = vi.hoisted(() => ({
	i18n: {
		_: (descriptor: {message?: string}, values?: Record<string, string>) =>
			(descriptor?.message ?? '').replace(/\{(\w+)\}/g, (_, key: string) => values?.[key] ?? ''),
		locale: 'en-US',
	},
}));
vi.mock('@lingui/react/macro', () => ({useLingui: () => lingui}));

const {ComposerMentionPill} = await import('@app/features/lexical/composer/nodes/ComposerMentionPill');

function textNodes(root: Node): Array<Text> {
	const walker = root.ownerDocument!.createTreeWalker(root, NodeFilter.SHOW_TEXT);
	const nodes: Array<Text> = [];
	while (walker.nextNode()) {
		nodes.push(walker.currentNode as Text);
	}
	return nodes;
}

describe('ComposerMentionPill screen-reader text (tyne-chat/tyne#1058)', () => {
	let container: HTMLDivElement;
	let root: Root;

	beforeEach(() => {
		container = document.createElement('div');
		document.body.appendChild(container);
		root = createRoot(container);
	});

	afterEach(() => {
		act(() => root.unmount());
		container.remove();
	});

	it.each([
		{name: 'a user mention', wire: `<@${USER.id}>`, personaId: undefined, label: '@Alice Nick'},
		{name: 'a persona mention', wire: `<@${USER.id}:p1>`, personaId: 'p1', label: '@Persona Name'},
	])('$name holds no text node but its label, and the full tag as generated content', ({wire, personaId, label}) => {
		act(() => {
			root.render(
				<ComposerMentionPill
					mentionType="user"
					mentionId={USER.id}
					display={label}
					wire={wire}
					personaId={personaId}
					data-flx="lexical.composer.nodes.composer-mention-pill-screen-reader-test.composer-mention-pill"
				/>,
			);
		});

		expect(textNodes(container).map((node) => node.data)).toEqual([label]);
		const hint = container.querySelector('[data-sr-text]');
		expect(hint?.getAttribute('data-sr-text')).toBe('Full user tag: @alice#0042');
		expect(hint?.childNodes.length).toBe(0);
	});
});
