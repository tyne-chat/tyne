// SPDX-License-Identifier: AGPL-3.0-or-later

import {Platform} from '@app/features/platform/types/Platform';
import {makePersistent} from '@app/features/platform/utils/MobXPersistence';
import {initializeStore} from '@app/features/platform/utils/StoreInitialization';
import {makeAutoObservable} from 'mobx';

const shouldForceMobileLayout = (): boolean => Platform.isMobileDevice;

// Fork: the device alone decides the layout, never the window width (tyne-chat/tyne#1143). Phones and
// tablets (iPads included, which read as Macs) always use mobile layout; computers never do.
const isMobileLayoutDevice = (): boolean => Platform.isMobileDevice || Platform.isTabletDevice;

class MobileLayout {
	navExpanded = true;
	chatExpanded = false;
	enabled = isMobileLayoutDevice();

	constructor() {
		makeAutoObservable(this, {}, {autoBind: true});
		initializeStore(this, () => this.initPersistence());
		// Fork: CSS that fork-device-media moved under this class must apply from the first frame, so
		// the class is set here, before anything renders, not only by App's effect (tyne-chat/tyne#1143).
		if (typeof document !== 'undefined') {
			document.documentElement.classList.toggle('mobile-layout', this.enabled);
		}
	}

	private async initPersistence(): Promise<void> {
		await makePersistent(this, 'MobileLayout', ['navExpanded', 'chatExpanded']);
	}

	isEnabled() {
		return this.enabled;
	}

	updateState(data: {navExpanded?: boolean; chatExpanded?: boolean}): void {
		const hasChanges =
			(data.navExpanded !== undefined && data.navExpanded !== this.navExpanded) ||
			(data.chatExpanded !== undefined && data.chatExpanded !== this.chatExpanded);
		if (!hasChanges) {
			return;
		}
		if (data.navExpanded !== undefined) {
			this.navExpanded = data.navExpanded;
			if (data.navExpanded && this.enabled && this.chatExpanded) {
				this.chatExpanded = false;
			}
		}
		if (data.chatExpanded !== undefined) {
			this.chatExpanded = data.chatExpanded;
			if (data.chatExpanded && this.enabled && this.navExpanded) {
				this.navExpanded = false;
			}
		}
	}

	isMobileLayout(): boolean {
		return this.enabled;
	}

	get platformMobileDetected(): boolean {
		return shouldForceMobileLayout();
	}
}

export default new MobileLayout();
