// SPDX-License-Identifier: AGPL-3.0-or-later
// @vitest-environment happy-dom

// Fork: an image picked for a webhook shows in its avatar straight away, before Save changes
// (tyne-chat/tyne#1012).

import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

vi.mock('@lingui/core/macro', () => {
	const descriptor = (value: unknown): unknown => (typeof value === 'string' ? {message: value} : value);
	return {msg: descriptor, t: descriptor, plural: () => '', select: () => '', selectOrdinal: () => ''};
});
vi.mock('@lingui/react/macro', () => ({
	Trans: ({children}: {children?: unknown}) => children ?? null,
	useLingui: () => ({i18n: {_: (descriptor: {message?: string}) => descriptor.message ?? '', locale: 'en'}}),
}));
vi.mock('@app/features/messaging/utils/FilePickerUtils', () => ({openFilePicker: vi.fn()}));
// What the test does not exercise, which would load the app's stores.
vi.mock('@app/features/app/components/alerts/GenericErrorModalCommands', () => ({showGenericErrorModal: vi.fn()}));
vi.mock('@app/features/app/utils/GlobalLimits', () => ({GlobalLimits: {getAvatarMaxSize: () => 10 * 1024 * 1024}}));
vi.mock('@app/features/channel/components/ChannelOptionLabel', () => ({renderChannelOption: () => null}));
vi.mock('@app/features/ui/commands/TextCopyCommands', () => ({copy: vi.fn()}));
vi.mock('@app/features/user/utils/AvatarUtils', () => ({
	getWebhookAvatarURL: ({id, avatar}: {id: string; avatar: string | null}) =>
		avatar ? `https://media.test/avatars/${id}/${avatar}.webp` : 'https://media.test/default-avatar.png',
}));

import {openFilePicker} from '@app/features/messaging/utils/FilePickerUtils';
import {WebhookListItem} from '@app/features/webhook/components/WebhookListItem';
import type {Webhook} from '@app/features/webhook/models/Webhook';
import {act} from 'react';
import {createRoot, type Root} from 'react-dom/client';

(globalThis as {IS_REACT_ACT_ENVIRONMENT?: boolean}).IS_REACT_ACT_ENVIRONMENT = true;

const WEBHOOK_ID = '1500000000000000001';
const PNG_BYTES = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const PNG_DATA_URL = 'data:image/png;base64,iVBORw0KGgo=';

/** A background image as the browser reads it back from the style (happy-dom quotes the address). */
const cssUrl = (address: string) => `url("${address}")`;
const storedAvatar = (hash: string) => cssUrl(`https://media.test/avatars/${WEBHOOK_ID}/${hash}.webp`);

function webhook(avatar: string | null): Webhook {
	return {
		id: WEBHOOK_ID,
		channelId: '1500000000000000002',
		name: 'Antigravity',
		avatar,
		creator: null,
		createdAt: new Date('2026-12-01T00:00:00Z'),
		webhookUrl: `https://chat.test/api/webhooks/${WEBHOOK_ID}/token`,
	} as unknown as Webhook;
}

describe('WebhookListItem avatar before saving (tyne-chat/tyne#1012)', () => {
	let container: HTMLDivElement;
	let root: Root;
	const onUpdate = vi.fn();

	const backgroundOf = (part: 'avatar-large' | 'avatar-preview') =>
		container.querySelector<HTMLElement>(`[data-flx="webhook.webhook-list-item.${part}"]`)!.style.backgroundImage;
	const uploadButton = () =>
		container.querySelector<HTMLButtonElement>('[data-flx="webhook.webhook-list-item.button.avatar-upload"]')!;

	/** Picks the image with the upload button and waits until the component has read it. */
	async function pickImage(): Promise<void> {
		await act(async () => {
			uploadButton().click();
			await vi.waitFor(() => expect(onUpdate).toHaveBeenCalledWith(WEBHOOK_ID, {avatar: PNG_DATA_URL}));
		});
	}

	function render(item: Webhook): void {
		act(() => {
			root.render(
				<WebhookListItem
					webhook={item}
					onDelete={async () => {}}
					onUpdate={onUpdate}
					defaultExpanded={true}
					data-flx="webhook.webhook-list-item-fork-test.webhook-list-item"
				/>,
			);
		});
	}

	beforeEach(() => {
		container = document.createElement('div');
		document.body.appendChild(container);
		root = createRoot(container);
		vi.mocked(openFilePicker).mockResolvedValue([new File([PNG_BYTES], 'avatar.png', {type: 'image/png'})]);
	});

	afterEach(() => {
		act(() => root.unmount());
		container.remove();
		vi.clearAllMocks();
	});

	it('shows a picked image in the header and the preview before it is saved', async () => {
		render(webhook(null));
		expect(backgroundOf('avatar-preview')).toBe(cssUrl('https://media.test/default-avatar.png'));

		await pickImage();

		expect(backgroundOf('avatar-large')).toBe(cssUrl(PNG_DATA_URL));
		expect(backgroundOf('avatar-preview')).toBe(cssUrl(PNG_DATA_URL));
	});

	it('shows a picked image in place of a stored avatar', async () => {
		render(webhook('1a2b3c4d'));
		expect(backgroundOf('avatar-preview')).toBe(storedAvatar('1a2b3c4d'));

		await pickImage();

		expect(backgroundOf('avatar-large')).toBe(cssUrl(PNG_DATA_URL));
		expect(backgroundOf('avatar-preview')).toBe(cssUrl(PNG_DATA_URL));
	});

	it('still builds the media address for a stored avatar hash', () => {
		render(webhook('a_1a2b3c4d'));
		expect(backgroundOf('avatar-large')).toBe(storedAvatar('a_1a2b3c4d'));
		expect(backgroundOf('avatar-preview')).toBe(storedAvatar('a_1a2b3c4d'));
	});
});
