// SPDX-License-Identifier: AGPL-3.0-or-later
// @vitest-environment happy-dom

// Fork: backup codes are shown once, when made, so the settings row opens the regenerate confirmation
// directly, with no backup codes modal underneath. The new codes must still be shown.

import type React from 'react';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

const fakeModals = vi.hoisted(() => {
	const keyed = new Map<string, () => unknown>();
	const stack: Array<() => unknown> = [];
	return {
		keyed,
		stack,
		reset() {
			keyed.clear();
			stack.length = 0;
		},
	};
});

vi.mock('@lingui/core/macro', () => {
	const descriptor = (value: unknown): unknown => (typeof value === 'string' ? {message: value} : value);
	return {msg: descriptor, t: descriptor, plural: () => '', select: () => '', selectOrdinal: () => ''};
});
vi.mock('@lingui/react/macro', () => ({
	Trans: ({children}: {children?: unknown}) => children ?? null,
	useLingui: () => ({i18n: {_: (descriptor: {message?: string}) => descriptor.message ?? '', locale: 'en'}}),
}));
// The same rules as the real commands: `update` changes only a modal that is open, `pushWithKey` opens it
// when it is not.
vi.mock('@app/features/ui/commands/ModalCommands', () => ({
	modal: (render: () => unknown) => render,
	push: (render: () => unknown) => fakeModals.stack.push(render),
	pop: () => fakeModals.stack.pop(),
	update: (key: string, updater: (current: () => unknown) => () => unknown) => {
		const current = fakeModals.keyed.get(key);
		if (current) fakeModals.keyed.set(key, updater(current));
	},
	pushWithKey: (render: () => unknown, key: string) => fakeModals.keyed.set(key, render),
}));
vi.mock('@app/features/auth/commands/MfaCommands', () => ({
	getBackupCodes: vi.fn(),
	regenerateBackupCodesWithChallenge: vi.fn(),
	isExpiredBackupCodesChallengeError: () => false,
}));
vi.mock('@app/features/auth/components/modals/BackupCodesModal', () => ({
	BackupCodesModal: (props: {backupCodes: ReadonlyArray<{code: string}>}) => props,
}));
vi.mock('@app/features/ui/commands/ToastCommands', () => ({createToast: vi.fn()}));
vi.mock('@app/lib/forms', () => ({pushApiErrorModal: vi.fn()}));
vi.mock('@app/features/ui/button/Button', () => ({
	Button: ({children, onClick, ...rest}: {children?: React.ReactNode; onClick?: () => void}) => (
		<button type="button" onClick={onClick} data-flx={(rest as {'data-flx'?: string})['data-flx']}>
			{children}
		</button>
	),
}));
vi.mock('@app/features/app/components/dialogs/Modal', () => {
	const Pass = ({children}: {children?: React.ReactNode}) => (
		<div data-flx="auth.backup-codes-regenerate-modal-fork-test.pass.div">{children}</div>
	);
	return {
		Root: Pass,
		Header: () => null,
		Content: Pass,
		ContentLayout: Pass,
		Description: Pass,
		Footer: Pass,
	};
});

import * as MfaCommands from '@app/features/auth/commands/MfaCommands';
import {BackupCodesRegenerateModal} from '@app/features/auth/components/modals/BackupCodesRegenerateModal';
import type {User} from '@app/features/user/models/User';
import {act} from 'react';
import {createRoot, type Root} from 'react-dom/client';

(globalThis as {IS_REACT_ACT_ENVIRONMENT?: boolean}).IS_REACT_ACT_ENVIRONMENT = true;

const NEW_CODES = Array.from({length: 10}, (_, index) => ({code: `newcode${index}`, consumed: false}));

describe('BackupCodesRegenerateModal opened from the settings row', () => {
	let container: HTMLDivElement;
	let root: Root;

	beforeEach(() => {
		fakeModals.reset();
		vi.mocked(MfaCommands.getBackupCodes).mockResolvedValue(NEW_CODES);
		container = document.createElement('div');
		document.body.appendChild(container);
		root = createRoot(container);
	});

	afterEach(() => {
		act(() => root.unmount());
		container.remove();
		vi.clearAllMocks();
	});

	it('shows the new codes although no backup codes modal was open', async () => {
		act(() => {
			root.render(
				<BackupCodesRegenerateModal
					user={{id: '1'} as User}
					data-flx="auth.backup-codes-regenerate-modal-fork-test.backup-codes-regenerate-modal"
				/>,
			);
		});
		const confirm = container.querySelector<HTMLButtonElement>(
			'[data-flx="auth.backup-codes-regenerate-modal.button.confirm"]',
		)!;
		await act(async () => {
			confirm.click();
			await vi.waitFor(() => expect(fakeModals.keyed.has('backup-codes')).toBe(true));
		});

		expect(MfaCommands.getBackupCodes).toHaveBeenCalledTimes(1);
		expect(MfaCommands.getBackupCodes).toHaveBeenCalledWith(true);
		const shown = fakeModals.keyed.get('backup-codes')!() as React.ReactElement<{
			backupCodes: ReadonlyArray<{code: string}>;
		}>;
		expect(shown.props.backupCodes).toEqual(NEW_CODES);
	});
});
