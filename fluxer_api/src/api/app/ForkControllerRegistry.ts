// SPDX-License-Identifier: AGPL-3.0-or-later

import {ForkDownloadController} from '@app/api/download/ForkDownloadController';
import {GuildCommandController} from '@app/api/guild_command/GuildCommandController';
import {PersonaController} from '@app/api/persona/PersonaController';
import {SignalBarController} from '@app/api/signal_bar/SignalBarController';
import type {HonoApp} from '@app/api/types/HonoEnv';

// Fork: the fork's controllers. ControllerRegistry.ts registers them with this one call, before
// upstream's, so a fork route answers before an upstream one with the same path
// (ForkDownloadController).
export function registerForkControllers(routes: HonoApp): void {
	PersonaController(routes);
	SignalBarController(routes);
	GuildCommandController(routes);
	ForkDownloadController(routes);
}
