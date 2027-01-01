// SPDX-License-Identifier: AGPL-3.0-or-later

import {APIErrorCodes} from '@fluxer/constants/src/ApiErrorCodes';
import {
	AttachmentCannotBeProcessedError,
	MediaProcessingBusyError,
} from '@fluxer/errors/src/domains/core/ForkMediaProcessingErrors';
import type {I18n} from '@lingui/core';
import {describe, expect, it, vi} from 'vitest';
import {forkFavoriteNotAddedText, forkFileNotSentText} from './ForkFileNotSentText';

vi.mock('@lingui/core/macro', () => ({msg: (descriptor: unknown) => descriptor}));

const i18n = {
	_: ({message}: {message: string}, values: Record<string, string>) =>
		message.replace(/\{(\w+)\}/g, (_, name) => values[name]),
} as unknown as I18n;

const answer = (error: {code: string; data?: unknown}) => ({body: {code: error.code, ...(error.data as object)}});

describe('what people read when a file stops a message', () => {
	it('names the file and says whether trying again helps', () => {
		const busy = new MediaProcessingBusyError({filename: 'cat.png', media_type: 'image'});
		expect(forkFileNotSentText(i18n, answer(busy))).toBe(
			"Tyne is busy and couldn't get cat.png ready. Try again in a moment.",
		);
		for (const [media_type, hint] of [
			['image', /PNG or JPEG\.$/],
			['video', /another format\.$/],
			['audio', /another format\.$/],
			[null, /PNG or JPEG\.$/],
		] as const) {
			const refused = new AttachmentCannotBeProcessedError({filename: 'cat.png', media_type});
			const text = forkFileNotSentText(i18n, answer(refused));
			expect(text).toMatch(/^cat\.png couldn't be sent\./);
			expect(text).toMatch(hint);
			const favorite = forkFavoriteNotAddedText(i18n, answer(refused));
			expect(favorite).toMatch(/^cat\.png can't be added to Favorites\./);
			expect(favorite).toMatch(hint);
		}
	});

	it('leaves every other error to the texts it already has', () => {
		for (const error of [
			null,
			'text',
			new Error('no body'),
			{body: 'text'},
			{body: {code: APIErrorCodes.MEDIA_PROCESSING_BUSY}},
			{body: {code: APIErrorCodes.GENERAL_ERROR, filename: 'cat.png'}},
		]) {
			expect(forkFileNotSentText(i18n, error)).toBeNull();
			expect(forkFavoriteNotAddedText(i18n, error)).toBeNull();
		}
	});
});
