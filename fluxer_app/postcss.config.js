// SPDX-License-Identifier: AGPL-3.0-or-later

import autoprefixer from 'autoprefixer';
import postcssDiscardComments from 'postcss-discard-comments';
import postcssPresetEnv from 'postcss-preset-env';

// Fork imports.
import forkDeviceMedia from './scripts/build/postcss/fork-device-media.mjs';

export default {
	plugins: [
		// Fork: phone or desktop design follows the device, not the window width (tyne-chat/tyne#1143).
		forkDeviceMedia(),
		postcssDiscardComments({
			removeAll: true,
		}),
		postcssPresetEnv({
			stage: 3,
			features: {
				'nesting-rules': true,
				'custom-properties': true,
				'custom-media-queries': true,
			},
		}),
		autoprefixer({
			flexbox: 'no-2009',
			grid: 'no-autoplace',
		}),
	],
};
