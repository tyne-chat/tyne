// SPDX-License-Identifier: AGPL-3.0-or-later

import RuntimeConfig from '@app/features/app/state/RuntimeConfig';
import {observer} from 'mobx-react-lite';
import type React from 'react';

// Fork: upstream elements that only make sense on Fluxer's own instance, such as its API docs on
// fluxer.dev (tyne-chat/tyne#1030) and the notice pointing at its Weblate and help centre
// (tyne-chat/tyne#1033). They render nothing on a self-hosted instance such as Tyne's. Each takes
// the place of the element's own tag, so the upstream lines inside it stay as they are.

export const OfficialInstanceOnlyLink = observer(function OfficialInstanceOnlyLink(props: React.ComponentProps<'a'>) {
	return RuntimeConfig.isSelfHosted() ? null : (
		<a data-flx="app.fork-official-instance-only.official-instance-only-link.a" {...props} />
	);
});

export const OfficialInstanceOnlyDiv = observer(function OfficialInstanceOnlyDiv(props: React.ComponentProps<'div'>) {
	return RuntimeConfig.isSelfHosted() ? null : (
		<div data-flx="app.fork-official-instance-only.official-instance-only-div.div" {...props} />
	);
});
