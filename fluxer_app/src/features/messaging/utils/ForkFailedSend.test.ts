// SPDX-License-Identifier: AGPL-3.0-or-later
// @vitest-environment happy-dom

// A message with files that fails goes back into the message box. It has to come back as it was typed, or sending it
// again sends another message (tyne-chat/tyne#322), and it must not take the place of what was typed meanwhile.

import type {Channel} from '@app/features/channel/models/Channel';
import type {CloudAttachment} from '@app/features/messaging/upload/CloudUpload';
import {installVoiceMenuTestBootstrap} from '@app/features/ui/action_menu/items/__fixtures__/VoiceMenuTestBootstrap';
import {beforeEach, describe, expect, it, vi} from 'vitest';

vi.mock('react', async (importOriginal) => ({
	...(await importOriginal<typeof import('react')>()),
	useCallback: (callback: unknown) => callback,
}));
vi.mock('@lingui/core/macro', () => {
	const descriptor = (value: unknown): unknown => (typeof value === 'string' ? {message: value} : value);
	return {msg: descriptor, t: descriptor, plural: () => '', select: () => '', selectOrdinal: () => ''};
});
vi.mock('@lingui/react/macro', () => ({
	Trans: () => null,
	useLingui: () => ({i18n: {_: (descriptor: {message?: string}) => descriptor?.message ?? '', locale: 'en'}}),
}));
vi.mock('@app/features/user/state/UserSettings', () => ({
	default: {
		getSubPreference: () => undefined,
		setSubPreference: () => Promise.resolve(),
		isHydrated: true,
		getSanitizeUrls: () => false,
	},
}));
vi.mock('@app/features/platform/transport/RestTransport', () => ({
	http: {get: vi.fn(), post: vi.fn(), patch: vi.fn(), put: vi.fn(), delete: vi.fn(), configure: vi.fn()},
}));
vi.mock('@app/features/auth/state/AccountViewOwnership', () => ({accountOwnsActiveView: () => true}));
vi.mock('@app/features/messaging/commands/DraftCommands', async (importOriginal) => {
	const {default: drafts} = await import('@app/features/messaging/state/MessagingDrafts');
	return {
		...(await importOriginal<object>()),
		createDraft: (_owner: unknown, ...draft: Parameters<typeof drafts.createDraft>) => drafts.createDraft(...draft),
		deleteDraft: (_owner: unknown, channelId: string) => drafts.deleteDraft(channelId),
	};
});
vi.mock('@app/features/messaging/commands/MessageCommands', async (importOriginal) => ({
	...(await importOriginal<object>()),
	reserveSend: vi.fn(() => true),
	send: vi.fn(() => Promise.resolve(null)),
	createOptimistic: vi.fn(),
	stopReply: vi.fn(),
	startReply: vi.fn(),
	sendError: vi.fn(),
	deleteOptimistic: vi.fn(),
}));
vi.mock('@app/features/messaging/utils/MessageSubmitUtils', async (importOriginal) => ({
	...(await importOriginal<object>()),
	createOptimisticMessage: vi.fn((data: {content: string}) => ({content: data.content, flags: 0, toJSON: () => ({})})),
	prepareMessageReference: vi.fn(() => undefined),
}));
vi.mock('@app/features/emoji/utils/SentExpressionUsage', () => ({recordExpressionUsageWhenSent: vi.fn()}));
vi.mock('@app/features/slowmode/commands/SlowmodeCommands', () => ({
	prepareMessageSend: vi.fn(),
	recordPendingMessageSend: vi.fn(() => ({})),
	confirmMessageSend: vi.fn(),
	discardPendingMessageSend: vi.fn(),
}));
vi.mock('@app/features/typing/rolling/RollingTypingSender', () => ({
	default: {stopTyping: vi.fn(), handleOwnMessageSent: vi.fn()},
}));
vi.mock('@app/features/user/state/Users', async (importOriginal) => {
	const actual = await importOriginal<{default: object}>();
	const users = Object.create(actual.default);
	Object.defineProperty(users, 'getCurrentUser', {value: () => ({id: '1550000000000000099'})});
	return {...actual, default: users};
});

installVoiceMenuTestBootstrap();
await import('@app/features/messaging/models/MessagingMessage');
const {PersonaStore} = await import('@app/features/persona/state/PersonaStore');
const {http} = await import('@app/features/platform/transport/RestTransport');
const {addTestPersona} = await import('@app/features/persona/state/__fixtures__/PersonaTestFixtures');
const {CloudUpload} = await import('@app/features/messaging/upload/CloudUpload');
const {default: Drafts} = await import('@app/features/messaging/state/MessagingDrafts');
const MessageCommands = await import('@app/features/messaging/commands/MessageCommands');
const {default: MessageQueue} = await import('@app/features/messaging/state/MessageQueue');
const {default: Emoji} = await import('@app/features/emoji/state/Emoji');
const {useMessageSubmission} = await import('@app/features/messaging/hooks/useMessageSubmission');
const {forkKeepTypedText, forkRestoreFailedSend} = await import('@app/features/messaging/utils/ForkFailedSend');
const {keepDraftFlush} = await import('@app/features/messaging/utils/ForkPendingDrafts');

const CHANNEL_ID = '1550000000000000001';
const channel = {id: CHANNEL_ID, guildId: null, rateLimitPerUser: 0} as unknown as Channel;

function file(id: number, channelId = CHANNEL_ID): CloudAttachment {
	const name = `file-${id}.png`;
	return {
		id,
		channelId,
		filename: name,
		file: new File(['png'], name, {type: 'image/png'}),
		flags: 0,
		previewURL: null,
		thumbnailURL: null,
		width: 1,
		height: 1,
		status: 'pending',
	};
}

function send(content: string) {
	const {sendMessage} = useMessageSubmission({
		accountKey: 'account',
		channel,
		referencedMessage: null,
		replyingMessage: null,
	});
	expect(sendMessage(content, true)).toBe(true);
	const params = vi.mocked(MessageCommands.send).mock.calls.at(-1)?.[1];
	if (!params) throw new Error('nothing was sent');
	return params;
}

const filesIn = (channelId: string) => CloudUpload.getTextareaAttachments(channelId).map(({id}) => id);

describe('a failed message with files', () => {
	beforeEach(() => {
		PersonaStore.reset();
		CloudUpload.clearAll();
		Drafts.deleteDraft(CHANNEL_ID);
		vi.clearAllMocks();
		vi.mocked(http.patch).mockResolvedValue({ok: true, status: 200, body: {}} as never);
	});

	it('comes back with its persona tag, and goes out as the same message the next time', () => {
		const alice = addTestPersona(PersonaStore, {name: 'Alice', persona_tags: [{prefix: 'a:'}]});
		PersonaStore.updateSettings({active_persona_mode: 'manual'});
		CloudUpload.reorderAttachments(CHANNEL_ID, [file(1)]);

		const first = send('a: look at this');
		expect(first).toMatchObject({content: 'look at this', subprofile: {id: alice.id}});
		expect(filesIn(CHANNEL_ID)).toEqual([]);

		MessageQueue.rejectLocalRateLimitedSend(CHANNEL_ID, first.nonce, true);
		expect(Drafts.getDraft(CHANNEL_ID)).toBe('a: look at this');
		expect(filesIn(CHANNEL_ID)).toEqual([1]);

		const second = send(Drafts.getDraft(CHANNEL_ID));
		expect(second).toMatchObject({content: 'look at this', subprofile: {id: alice.id}});
	});

	it('comes back before what was typed and added since, with the mentions in that', () => {
		CloudUpload.reorderAttachments(CHANNEL_ID, [file(1)]);
		const {nonce} = send('look at this');
		const mention = {type: 'user', id: '7', displayText: '@bao', actualText: '<@7>', start: 3, end: 7} as const;
		Drafts.createDraft(CHANNEL_ID, 'hi @bao', [mention]);
		CloudUpload.reorderAttachments(CHANNEL_ID, [file(2)]);

		MessageQueue.rejectLocalRateLimitedSend(CHANNEL_ID, nonce, true);
		expect(Drafts.getDraft(CHANNEL_ID)).toBe('look at this\nhi @bao');
		expect(Drafts.getDraftSegments(CHANNEL_ID)).toEqual([{...mention, start: 16, end: 20}]);
		expect(filesIn(CHANNEL_ID)).toEqual([1, 2]);
	});

	it('shows an emoji or a mention by name, and sends it as it was', () => {
		const id = '1550000000000000007';
		Emoji.hydrateFromSnapshot([{guildId: CHANNEL_ID, emojis: [{id, name: 'blob', animated: false}] as never}]);
		CloudUpload.reorderAttachments(CHANNEL_ID, [file(1)]);
		const {nonce} = send(`a <:blob:${id}> for you`);

		MessageQueue.rejectLocalRateLimitedSend(CHANNEL_ID, nonce, true);
		expect(Drafts.getDraft(CHANNEL_ID)).toBe('a :blob: for you');
		expect(Drafts.getDraftSegments(CHANNEL_ID)).toEqual([
			{type: 'emoji', id, displayText: ':blob:', actualText: `<:blob:${id}>`, start: 2, end: 8},
		]);
	});

	it('comes back before what was typed just now, which is in no draft yet', () => {
		CloudUpload.reorderAttachments(CHANNEL_ID, [file(1)]);
		const {nonce} = send('look at this');
		const gone = keepDraftFlush(() => Drafts.createDraft(CHANNEL_ID, 'just now'));

		MessageQueue.rejectLocalRateLimitedSend(CHANNEL_ID, nonce, true);
		gone();
		expect(Drafts.getDraft(CHANNEL_ID)).toBe('look at this\njust now');
	});

	it('leaves the text alone when it had none itself', () => {
		CloudUpload.reorderAttachments(CHANNEL_ID, [file(1)]);
		const {nonce} = send('');
		Drafts.createDraft(CHANNEL_ID, 'typed meanwhile');

		MessageQueue.rejectLocalRateLimitedSend(CHANNEL_ID, nonce, true);
		expect(Drafts.getDraft(CHANNEL_ID)).toBe('typed meanwhile');
		expect(filesIn(CHANNEL_ID)).toEqual([1]);
	});

	it('comes back in the thread it was to start, not in the box that starts threads', () => {
		const starter = 'thread-create:1';
		CloudUpload.reorderAttachments(starter, [file(1, starter)]);
		CloudUpload.claimAttachmentsForMessage(starter, 'nonce', undefined, {content: 'first'});
		forkKeepTypedText('nonce', 'a: first');
		CloudUpload.reorderAttachments(starter, [file(2, starter)]);
		const upload = CloudUpload.getMessageUpload('nonce');
		if (!upload) throw new Error('the files were not claimed');

		forkRestoreFailedSend(CHANNEL_ID, upload);
		expect(Drafts.getDraft(CHANNEL_ID)).toBe('a: first');
		expect(CloudUpload.getTextareaAttachments(CHANNEL_ID)).toMatchObject([{id: 1, channelId: CHANNEL_ID}]);
		expect(filesIn(starter)).toEqual([2]);
		expect(CloudUpload.getMessageUpload('nonce')).toBeNull();
	});
});
