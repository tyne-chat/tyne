// SPDX-License-Identifier: AGPL-3.0-or-later

// Fork imports.

import {forkGenerateCssTypes} from './ForkGenerateCssTypes';

const watch = process.argv.includes('--watch');

forkGenerateCssTypes('src', {pattern: '**/*.module.css', watch}).catch((error: unknown) => {
	console.error(error);
	process.exit(1);
});
