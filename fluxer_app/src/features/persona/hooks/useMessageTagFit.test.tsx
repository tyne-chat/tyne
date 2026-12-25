// SPDX-License-Identifier: AGPL-3.0-or-later
// @vitest-environment happy-dom

import {useMessageTagFit} from '@app/features/persona/hooks/useMessageTagFit';
import messageStyles from '@app/features/theme/styles/Message.module.css';
import {act, useRef} from 'react';
import {createRoot, type Root} from 'react-dom/client';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

const resize = vi.hoisted(() => new Map<Element, () => void>());
vi.mock('@app/features/platform/utils/SharedResizeObserver', () => ({
	observeResize: (element: Element, callback: () => void) => {
		resize.set(element, callback);
		return () => resize.delete(element);
	},
}));

// Named as the build names them, with a dot: a selector has to escape it (tyne-chat/tyne#1367).
vi.mock('@app/features/theme/styles/Message.module.css', () => {
	const names = [
		'messageAuthorInfo',
		'messageAuthorRow',
		'messageAuthorPart',
		'messageAuthorName',
		'userTagOffset',
		'mobileLayout',
		'messagePreview',
	];
	return {default: Object.fromEntries(names.map((name) => [name, `Message.module__${name}___MFAxam`]))};
});

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

const widths = {header: 276, name: 46, tag: 90, text: 70, op: 30, timestamp: 100};

interface HeaderProps {
	name?: string;
	mobile?: boolean;
	hasIcon?: boolean;
	keepsOtherTags?: boolean;
}

/** The header as UserMessage draws it: the name, the account tag and the original poster's, then the time. */
function Header({name = 'Willow', mobile = true, hasIcon = true, keepsOtherTags = false}: HeaderProps) {
	const tagRef = useRef<HTMLSpanElement | null>(null);
	const textRef = useRef<HTMLSpanElement | null>(null);
	useMessageTagFit({tagRef, textRef, hasIcon, keepsOtherTags, name, tagText: 'The Constellation'});
	return (
		<div className={mobile ? messageStyles.mobileLayout : undefined} data-flx="persona.use-message-tag-fit.test.div">
			<h3
				className={messageStyles.messageAuthorInfo}
				data-width="header"
				data-flx="persona.use-message-tag-fit.test.h3"
			>
				<span className={messageStyles.messageAuthorRow} data-flx="persona.use-message-tag-fit.test.row">
					<span className={messageStyles.messageAuthorPart} data-flx="persona.use-message-tag-fit.test.part">
						<span className={messageStyles.messageAuthorName} data-flx="persona.use-message-tag-fit.test.name">
							<span data-width="name" data-flx="persona.use-message-tag-fit.test.name-text">
								{name}
							</span>
						</span>
						<span data-width="tag" data-flx="persona.use-message-tag-fit.test.tag">
							<span ref={tagRef} data-flx="persona.use-message-tag-fit.test.account">
								<span ref={textRef} data-width="text" data-flx="persona.use-message-tag-fit.test.tag-text">
									The Constellation
								</span>
							</span>
						</span>
						<span
							className={messageStyles.userTagOffset}
							data-width="op"
							data-flx="persona.use-message-tag-fit.test.op"
						/>
					</span>
					<time data-width="timestamp" data-flx="persona.use-message-tag-fit.test.time" />
				</span>
			</h3>
		</div>
	);
}

describe('useMessageTagFit', () => {
	let container: HTMLDivElement;
	let root: Root;
	const current = {...widths};

	const widthOf = (element: Element) => current[element.getAttribute('data-width') as keyof typeof widths] ?? 0;
	const element = (name: string) => container.querySelector(`[data-width="${name}"]`)!;
	const render = (props: HeaderProps = {}) =>
		act(async () => root.render(<Header {...props} data-flx="test.header" />));
	const fit = () => element('header').getAttribute('data-persona-tag-fit');
	const resized = (name: string) => resize.get(element(name))!();

	beforeEach(() => {
		Object.assign(current, widths);
		vi.stubGlobal('ResizeObserver', class {});
		vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
			return {width: widthOf(this)} as DOMRect;
		});
		for (const property of ['scrollWidth', 'clientWidth'] as const) {
			const owner = property in Element.prototype ? Element.prototype : HTMLElement.prototype;
			vi.spyOn(owner as HTMLElement, property, 'get').mockImplementation(function (this: Element) {
				return widthOf(this);
			});
		}
		container = document.createElement('div');
		document.body.appendChild(container);
		root = createRoot(container);
	});

	afterEach(() => {
		act(() => root.unmount());
		container.remove();
		resize.clear();
		vi.restoreAllMocks();
		vi.unstubAllGlobals();
	});

	it('shows less of the tag as the name gets longer, and never counts on cutting the name', async () => {
		await render();
		const seen: Array<[number, string | null]> = [];
		for (const name of [55, 56, 85, 86, 155, 156, 400]) {
			current.name = name;
			resized('header');
			seen.push([name, fit()]);
		}
		expect(seen).toEqual([
			[55, 'all'],
			[56, 'tag'],
			[85, 'tag'],
			[86, 'icon'],
			[155, 'icon'],
			[156, 'none'],
			[400, 'none'],
		]);
	});

	it('goes from the name to nothing for a tag without an icon', async () => {
		await render({hasIcon: false});
		current.name = 86;
		resized('header');
		expect(fit()).toBe('none');
	});

	it('shows the tag again when the phone is turned', async () => {
		current.name = 160;
		await render();
		resized('header');
		expect(fit()).toBe('none');
		current.header = 640;
		resized('header');
		expect(fit()).toBe('all');
	});

	it('counts a bot or crosspost tag as part of what stays', async () => {
		current.name = 56;
		await render({keepsOtherTags: true});
		resized('header');
		expect(fit()).toBe('icon');
		expect(element('header').hasAttribute('data-persona-tag-keeps')).toBe(true);
	});

	it('measures the tag again only when the timestamp has changed size', async () => {
		await render();
		resized('header');
		expect(fit()).toBe('all');
		Object.assign(current, {tag: 200, text: 180});
		resized('timestamp');
		expect(fit()).toBe('all');
		current.timestamp = 110;
		resized('timestamp');
		expect(fit()).toBe('icon');
	});

	it('leaves computers alone, and cleans up after itself', async () => {
		await render({mobile: false});
		expect(resize.size).toBe(0);
		await render({mobile: true, name: 'Another'});
		expect(resize.size).toBe(2);
		resized('header');
		expect(fit()).not.toBeNull();
		await render({mobile: false, name: 'Willow'});
		expect(resize.size).toBe(0);
		expect(fit()).toBeNull();
	});
});
