// SPDX-License-Identifier: AGPL-3.0-or-later

import {buildAPIConfigFromMaster} from '@app/api/Config';
import type {APIConfig} from '@app/api/config/APIConfig';
import {loadConfig} from '@fluxer/config/src/ConfigLoader';

// Fork imports.

import {forkRequireSelfHostedMode} from '@app/api/config/ForkSelfHostedMode';

const master = await loadConfig();
// Fork: Tyne's servers run only in self-hosted mode (tyne-chat/tyne#1186).
forkRequireSelfHostedMode(master);
const apiConfig = buildAPIConfigFromMaster(master);

interface ExtendedAPIConfig extends APIConfig {
	env: string;
}

export const Config: ExtendedAPIConfig = {
	env: master.env,
	...apiConfig,
};

export type Config = typeof Config;
