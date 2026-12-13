// SPDX-License-Identifier: AGPL-3.0-or-later

// Fork: issue shorthands. The parser makes `tyne/101` a link to the issue in the trees the apps show
// and in the links its analysis reports (fluxer_common/js/fluxer-markdown-parser/rust/src/fork_issue_links.rs), so
// it unfurls like a pasted link. `tyne-tools/N` does not: its issues are private, so there is
// nothing to unfurl.

import type {LinkRef} from '@fluxer/markdown_parser/ts/ContentRefs';

const PRIVATE_SHORTHAND_PREFIX = 'tyne-tools/';

/** Whether `content` may hold a `tyne/N` shorthand, for upstream's quick check before the parse. */
export function hasForkIssueShorthand(content: string): boolean {
	return content.includes('tyne/');
}

/** The links worth unfurling: all but the shorthands of tyne-tools issues. */
export function forkUnfurlableLinks<Link extends Pick<LinkRef, 'source'>>(links: ReadonlyArray<Link>): Array<Link> {
	return links.filter((link) => !link.source.startsWith(PRIVATE_SHORTHAND_PREFIX));
}
