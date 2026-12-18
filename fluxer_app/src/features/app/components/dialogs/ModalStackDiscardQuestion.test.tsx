// SPDX-License-Identifier: AGPL-3.0-or-later
// @vitest-environment happy-dom

// Fork: the modal stack keeps the dialog under "Discard unsaved changes?" in view, not clickable
// (tyne-chat/tyne#1258). Upstream's stack hides every dialog under the top one but the settings.

import {ModalStack} from '@app/features/app/components/dialogs/ModalStack';
import Modal from '@app/features/ui/state/Modal';
import type {ModalRender} from '@app/features/ui/state/ModalRender';
import {forkQuestionAboutModalBelowKey} from '@app/features/ui/unsaved_changes/ForkModalStackVisibility';
import {ModalStackContext} from '@app/features/ui/utils/ModalStackContext';
import {act, useContext} from 'react';
import {createRoot, type Root} from 'react-dom/client';
import {afterEach, beforeEach, describe, expect, it} from 'vitest';

(globalThis as {IS_REACT_ACT_ENVIRONMENT?: boolean}).IS_REACT_ACT_ENVIRONMENT = true;

function Probe({name}: {name: string}) {
	const {isVisible, needsBackdrop, isTopmost} = useContext(ModalStackContext);
	return (
		<div
			data-probe={name}
			data-visible={String(isVisible)}
			data-backdrop={String(needsBackdrop)}
			data-topmost={String(isTopmost)}
			data-flx="app.modal-stack-discard-question-test.probe.div"
		/>
	);
}

function probe(name: string): ModalRender {
	return () => <Probe name={name} data-flx="app.modal-stack-discard-question-test.probe.probe" />;
}

function placement(name: string): {visible: string; backdrop: string; topmost: string} {
	const element = document.querySelector<HTMLElement>(`[data-probe="${name}"]`);
	if (!element) throw new Error(`no dialog "${name}"`);
	return {
		visible: element.dataset.visible ?? '',
		backdrop: element.dataset.backdrop ?? '',
		topmost: element.dataset.topmost ?? '',
	};
}

describe('ModalStack under the discard question', () => {
	let container: HTMLDivElement;
	let root: Root;

	beforeEach(() => {
		container = document.createElement('div');
		document.body.appendChild(container);
		root = createRoot(container);
	});

	afterEach(() => {
		act(() => {
			Modal.popAll();
			root.unmount();
		});
		container.remove();
	});

	it('keeps the editor in view under the question, with only the question on top', () => {
		act(() => {
			Modal.push(probe('editor'), 'editor');
			Modal.push(probe('question'), forkQuestionAboutModalBelowKey());
			root.render(<ModalStack data-flx="app.modal-stack-discard-question-test.modal-stack" />);
		});
		expect(placement('editor')).toEqual({visible: 'true', backdrop: 'true', topmost: 'false'});
		expect(placement('question')).toEqual({visible: 'true', backdrop: 'true', topmost: 'true'});
	});

	it("hides the dialog under any other dialog, as upstream's stack does", () => {
		act(() => {
			Modal.push(probe('editor'), 'editor');
			Modal.push(probe('confirm'), 'confirm');
			root.render(<ModalStack data-flx="app.modal-stack-discard-question-test.modal-stack" />);
		});
		expect(placement('editor')).toEqual({visible: 'false', backdrop: 'false', topmost: 'false'});
		expect(placement('confirm').visible).toBe('true');
	});
});
