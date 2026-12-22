// SPDX-License-Identifier: AGPL-3.0-or-later

import {makePersistent} from '@app/features/platform/utils/MobXPersistence';
import {initializeStore} from '@app/features/platform/utils/StoreInitialization';
import {makeAutoObservable} from 'mobx';

// Fork imports.

import {isForkExtraAppWindow} from '@app/features/platform/utils/ForkExtraAppWindow';

class Location {
	lastLocation: string | null = null;
	isHydrated = false;

	constructor() {
		makeAutoObservable(this, {}, {autoBind: true});
		initializeStore(this, () => this.initPersistence());
	}

	private async initPersistence(): Promise<void> {
		// Fork: the stored place is the main window's. An extra window opens on a place of its own, so it
		// neither goes to the stored one nor writes over it.
		if (isForkExtraAppWindow()) {
			this.isHydrated = true;
			return;
		}
		await makePersistent(this, 'Location', ['lastLocation']);
		this.isHydrated = true;
	}

	getLastLocation(): string | null {
		return this.lastLocation;
	}

	saveLocation(location: string): void {
		if (location && location !== this.lastLocation) {
			this.lastLocation = location;
		}
	}

	clearLastLocation(): void {
		this.lastLocation = null;
	}
}

export default new Location();
