// SPDX-License-Identifier: AGPL-3.0-or-later
// @vitest-environment happy-dom

import type {MentionSegment} from '@app/features/messaging/utils/TextareaSegmentManager';
import {act, useCallback, useRef, useState} from 'react';
import {createRoot, type Root} from 'react-dom/client';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

const draftsByKey = vi.hoisted(() => new Map<string, string>());
const createDraftMock = vi.hoisted(() =>
	vi.fn((owner: string, channelId: string, value: string) => {
		draftsByKey.set(`${owner}:${channelId}`, value);
	}),
);
const deleteDraftMock = vi.hoisted(() =>
	vi.fn((owner: string, channelId: string) => {
		draftsByKey.delete(`${owner}:${channelId}`);
	}),
);
const setComposerPersonaMock = vi.hoisted(() => vi.fn());
const handleComposerChangeMock = vi.hoisted(() => vi.fn());
const stopTypingMock = vi.hoisted(() => vi.fn());
const onBeforeAppStorageScopeChangeMock = vi.hoisted(() => vi.fn(() => () => {}));
/** The persona selected in the test's channel, as `PersonaStore.latchedPersonaFor` answers it. */
const channelSelection = vi.hoisted(() => ({personaId: 'persona-beta'}));

vi.mock('@app/features/messaging/commands/DraftCommands', () => ({
	ownsActiveDrafts: () => true,
	createDraft: createDraftMock,
	deleteDraft: deleteDraftMock,
}));
vi.mock('@app/features/platform/state/PersistentStorage', () => ({
	onBeforeAppStorageScopeChange: onBeforeAppStorageScopeChangeMock,
}));
vi.mock('@app/features/platform/utils/MobXPersistence', () => ({
	flushPendingPersistWrites: vi.fn(),
	makePersistent: vi.fn(),
}));
vi.mock('@app/features/typing/rolling/RollingTypingSender', () => ({
	default: {
		handleComposerChange: handleComposerChangeMock,
		stopTyping: stopTypingMock,
	},
}));
vi.mock('@app/features/signal_bar/state/SignalBarStore', () => ({
	default: {
		setComposerPersona: setComposerPersonaMock,
		clearComposerPersona: vi.fn(),
	},
}));
vi.mock('@app/features/persona/state/PersonaStore', () => {
	const alpha = {
		id: 'persona-alpha',
		name: 'Bob-Alpha',
		avatar_hash: null,
		banner_hash: null,
		pronouns: null,
		color: null,
		auto_tag_disabled: false,
		bio: null,
		persona_tags: [{prefix: 'a:', suffix: null}],
	};
	const beta = {
		id: 'persona-beta',
		name: 'Bob-Beta',
		avatar_hash: null,
		banner_hash: null,
		pronouns: null,
		color: null,
		auto_tag_disabled: false,
		bio: null,
		persona_tags: [{prefix: 'b:', suffix: null}],
	};
	return {
		normalizeSubprofile: (persona: {id: string; name: string}) => ({
			id: persona.id,
			name: persona.name,
			avatar: null,
		}),
		PersonaStore: {
			displayTagText: '',
			displayTagIcon: null,
			latchedPersonaFor: (_channelId: string | null) => (channelSelection.personaId === alpha.id ? alpha : beta),
			getEffectivePersonaForText: (_channelId: string | null, content: string) => {
				// Bob-Alpha's tag, also as a tag that starts with a custom emoji (tyne-chat/tyne#320).
				if (content.startsWith('a:') || content.startsWith('<:star:9>:')) {
					return {persona: alpha, isFromTag: true, isTagUnfinished: false};
				}
				return {
					persona: channelSelection.personaId === alpha.id ? alpha : beta,
					isFromTag: false,
					isTagUnfinished: content.trim() === 'a',
				};
			},
		},
	};
});

const {useTextareaDraftAndTyping} = await import('@app/features/messaging/hooks/useTextareaDraftAndTyping');
const {TextareaSegmentManager} = await import('@app/features/messaging/utils/TextareaSegmentManager');
const {flushPendingDrafts} = await import('@app/features/messaging/utils/ForkPendingDrafts');

const CHANNEL_ID = '1576401538388066310';
const OWNER = 'bob-account';

interface HarnessProps {
	draft: string | null;
	onSetValueSpy: (next: string) => void;
	onRegisterType: (fn: (next: string, segments?: Array<MentionSegment>) => void) => void;
}

function Harness({draft, onSetValueSpy, onRegisterType}: HarnessProps) {
	const [value, setValueState] = useState('');
	const previousValueRef = useRef('');
	const segmentManagerRef = useRef(new TextareaSegmentManager());

	onRegisterType((next: string, segments?: Array<MentionSegment>) => {
		if (segments) segmentManagerRef.current.setSegments(segments);
		previousValueRef.current = next;
		setValueState(next);
	});

	const setValue: React.Dispatch<React.SetStateAction<string>> = useCallback(
		(next) => {
			setValueState((prev) => {
				const resolved = typeof next === 'function' ? next(prev) : next;
				onSetValueSpy(resolved);
				return resolved;
			});
		},
		[onSetValueSpy],
	);

	useTextareaDraftAndTyping({
		draftOwner: OWNER,
		channelId: CHANNEL_ID,
		value,
		setValue,
		draft,
		draftSegments: null,
		previousValueRef,
		segmentManagerRef,
		enabled: true,
		typingEnabled: true,
		isEditingMessageInComposer: false,
	});

	return null;
}

let container: HTMLElement | null = null;
let root: Root | null = null;

beforeEach(() => {
	vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
	vi.useFakeTimers();
	channelSelection.personaId = 'persona-beta';
	draftsByKey.clear();
	createDraftMock.mockClear();
	deleteDraftMock.mockClear();
	setComposerPersonaMock.mockClear();
	handleComposerChangeMock.mockClear();
	stopTypingMock.mockClear();
	container = document.createElement('div');
	document.body.appendChild(container);
	root = createRoot(container);
});

afterEach(async () => {
	await act(async () => {
		root?.unmount();
	});
	container?.remove();
	container = null;
	root = null;
	vi.useRealTimers();
	vi.unstubAllGlobals();
});

describe('useTextareaDraftAndTyping draft-flush vs typing race (tyne-chat/tyne#977)', () => {
	it('keeps forwarding typing and signal persona when a 400ms draft flush lands mid-typing', async () => {
		const setValueSpy = vi.fn();
		let typeValue: (next: string) => void = () => {};
		const renderDraft = async (draft: string | null) => {
			await act(async () => {
				root?.render(
					<Harness
						draft={draft}
						onSetValueSpy={setValueSpy}
						onRegisterType={(fn) => {
							typeValue = fn;
						}}
						data-flx="messaging.use-textarea-draft-and-typing-fork-test.harness"
					/>,
				);
			});
		};

		// Mount empty, then type unfinished prefix "a" of Bob-Alpha's tag ("a:").
		await renderDraft(null);
		await act(async () => {
			typeValue('a');
		});
		expect(setComposerPersonaMock).toHaveBeenLastCalledWith(
			CHANNEL_ID,
			expect.objectContaining({id: 'persona-beta'}),
			expect.objectContaining({value: 'a', typingEnabled: false}),
		);

		// 400ms debounce flushes draft = "a" into Drafts store; store propagates draft = "a"
		// before setTimeout(..., 0) would have fired.
		await act(async () => {
			vi.advanceTimersByTime(400);
		});
		expect(createDraftMock).toHaveBeenCalledWith(OWNER, CHANNEL_ID, 'a', []);
		setComposerPersonaMock.mockClear();
		handleComposerChangeMock.mockClear();

		await renderDraft('a');

		// Immediately in the same tick (before any 0ms macrotask), user finishes typing "ah well".
		await act(async () => {
			typeValue('ah well');
		});

		expect(setComposerPersonaMock).toHaveBeenCalledWith(
			CHANNEL_ID,
			expect.objectContaining({id: 'persona-beta', name: 'Bob-Beta'}),
			expect.objectContaining({value: 'ah well', previousValue: 'a', typingEnabled: true}),
		);
		expect(handleComposerChangeMock).toHaveBeenCalledWith(
			expect.objectContaining({
				channelId: CHANNEL_ID,
				value: 'ah well',
				previousValue: 'a',
				subprofile: expect.objectContaining({id: 'persona-beta'}),
			}),
		);
		expect(setValueSpy).not.toHaveBeenCalled();
	});

	it('does not overwrite newer typed text when own 400ms flush echoes back after a concurrent keystroke', async () => {
		const setValueSpy = vi.fn();
		let typeValue: (next: string) => void = () => {};
		const renderDraft = async (draft: string | null) => {
			await act(async () => {
				root?.render(
					<Harness
						draft={draft}
						onSetValueSpy={setValueSpy}
						onRegisterType={(fn) => {
							typeValue = fn;
						}}
						data-flx="messaging.use-textarea-draft-and-typing-fork-test.harness"
					/>,
				);
			});
		};

		await renderDraft(null);
		await act(async () => {
			typeValue('a');
		});
		await act(async () => {
			vi.advanceTimersByTime(400);
		});
		expect(createDraftMock).toHaveBeenCalledWith(OWNER, CHANNEL_ID, 'a', []);
		setComposerPersonaMock.mockClear();
		handleComposerChangeMock.mockClear();

		// Value advances to "ah" concurrently with the render delivering flushed draft = "a".
		await act(async () => {
			typeValue('ah');
			root?.render(
				<Harness
					draft="a"
					onSetValueSpy={setValueSpy}
					onRegisterType={(fn) => {
						typeValue = fn;
					}}
					data-flx="messaging.use-textarea-draft-and-typing-fork-test.harness"
				/>,
			);
		});

		expect(setValueSpy).not.toHaveBeenCalled();
		expect(setComposerPersonaMock).toHaveBeenCalledWith(
			CHANNEL_ID,
			expect.objectContaining({id: 'persona-beta'}),
			expect.objectContaining({value: 'ah', typingEnabled: true}),
		);
		expect(handleComposerChangeMock).toHaveBeenCalledWith(
			expect.objectContaining({channelId: CHANNEL_ID, value: 'ah'}),
		);
	});

	it('writes what was typed just now to the draft when asked, for as long as it is there', async () => {
		let typeValue: (next: string) => void = () => {};
		await act(async () => {
			root?.render(
				<Harness
					draft={null}
					onSetValueSpy={vi.fn()}
					onRegisterType={(fn) => {
						typeValue = fn;
					}}
					data-flx="messaging.use-textarea-draft-and-typing-fork-test.harness"
				/>,
			);
		});
		await act(async () => {
			typeValue('just now');
		});
		expect(createDraftMock).not.toHaveBeenCalled();
		flushPendingDrafts();
		expect(createDraftMock).toHaveBeenCalledWith(OWNER, CHANNEL_ID, 'just now', []);

		await act(async () => {
			typeValue('just now, and more');
		});
		await act(async () => root?.render(null));
		createDraftMock.mockClear();
		flushPendingDrafts();
		expect(createDraftMock).not.toHaveBeenCalled();
	});

	it('still suppresses typing during genuine async draft rehydration from storage', async () => {
		const setValueSpy = vi.fn();
		let typeValue: (next: string) => void = () => {};
		const renderDraft = async (draft: string | null) => {
			await act(async () => {
				root?.render(
					<Harness
						draft={draft}
						onSetValueSpy={setValueSpy}
						onRegisterType={(fn) => {
							typeValue = fn;
						}}
						data-flx="messaging.use-textarea-draft-and-typing-fork-test.harness"
					/>,
				);
			});
		};

		await renderDraft(null);
		void typeValue;
		setComposerPersonaMock.mockClear();
		handleComposerChangeMock.mockClear();

		// Draft arrives later from persistent storage while composer is empty.
		await renderDraft('saved from disk');

		expect(setValueSpy).toHaveBeenCalledWith('saved from disk');
		// Wait out any 0ms timer, verifying neither typing nor signal persona affirms during restore.
		await act(async () => {
			vi.advanceTimersByTime(1);
		});
		expect(setComposerPersonaMock).not.toHaveBeenCalled();
		expect(handleComposerChangeMock).not.toHaveBeenCalled();
	});
});

describe("useTextareaDraftAndTyping and the channel's own persona (tyne-chat/tyne#990)", () => {
	it('passes a persona picked in this channel on at once, without waiting for a keystroke', async () => {
		let typeValue: (next: string) => void = () => {};
		const render = async () => {
			await act(async () => {
				root?.render(
					<Harness
						draft={null}
						onSetValueSpy={vi.fn()}
						onRegisterType={(fn) => {
							typeValue = fn;
						}}
						data-flx="messaging.use-textarea-draft-and-typing-fork-test.harness"
					/>,
				);
			});
		};

		await render();
		await act(async () => {
			typeValue('hello');
		});
		expect(setComposerPersonaMock).toHaveBeenLastCalledWith(
			CHANNEL_ID,
			expect.objectContaining({id: 'persona-beta'}),
			expect.objectContaining({value: 'hello'}),
		);
		setComposerPersonaMock.mockClear();
		handleComposerChangeMock.mockClear();

		// With personas kept per channel, picking one changes this channel's selection only; the
		// selection for every channel stays as it was. The composer re-renders as an observer would.
		channelSelection.personaId = 'persona-alpha';
		await render();

		expect(setComposerPersonaMock).toHaveBeenLastCalledWith(
			CHANNEL_ID,
			expect.objectContaining({id: 'persona-alpha'}),
			expect.objectContaining({value: 'hello'}),
		);
		expect(handleComposerChangeMock).toHaveBeenLastCalledWith(
			expect.objectContaining({channelId: CHANNEL_ID, subprofile: expect.objectContaining({id: 'persona-alpha'})}),
		);
	});
});

describe('useTextareaDraftAndTyping and persona tags in wire text (tyne-chat/tyne#320)', () => {
	it('names the persona whose tag starts with a custom emoji, shown as :star: in the composer', async () => {
		let typeValue: (next: string, segments?: Array<MentionSegment>) => void = () => {};
		await act(async () => {
			root?.render(
				<Harness
					draft={null}
					onSetValueSpy={vi.fn()}
					onRegisterType={(fn) => {
						typeValue = fn;
					}}
					data-flx="messaging.use-textarea-draft-and-typing-fork-test.harness"
				/>,
			);
		});

		// The composer shows ':star:: hi'; the message goes out as '<:star:9>: hi', Bob-Alpha's tag.
		const emoji: MentionSegment = {
			type: 'emoji',
			id: '9',
			displayText: ':star:',
			actualText: '<:star:9>',
			start: 0,
			end: 6,
		};
		await act(async () => {
			typeValue(':star:: hi', [emoji]);
		});

		expect(setComposerPersonaMock).toHaveBeenLastCalledWith(
			CHANNEL_ID,
			expect.objectContaining({id: 'persona-alpha'}),
			expect.objectContaining({value: ':star:: hi'}),
		);
		expect(handleComposerChangeMock).toHaveBeenLastCalledWith(
			expect.objectContaining({value: ':star:: hi', subprofile: expect.objectContaining({id: 'persona-alpha'})}),
		);
	});
});
