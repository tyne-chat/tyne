// SPDX-License-Identifier: AGPL-3.0-or-later
// @vitest-environment happy-dom

// Fork: the server stores the retired Fluxer HQ nagbar as dismissed in every account's synced
// preferences (upstream's withRetiredNagbarsDismissed, fluxerapp/fluxer#4658). A client that leaves
// it out never matches what the server sends back, and pushed its nagbar dismissals again on every
// echo: dozens of settings writes after each load, without end with two windows open
// (tyne-chat/tyne#1251).

import Nagbar from '@app/features/ui/state/Nagbar';
import {setSyncedFieldUserSettings} from '@app/features/user/state/SyncedField';
import {create} from '@bufbuild/protobuf';
import {
	type NagbarDismissals,
	NagbarDismissalsSchema,
} from '@fluxer/schema/src/gen/fluxer/user/preferences/v1/preferences_pb';
import {observable, runInAction} from 'mobx';
import {describe, expect, it, vi} from 'vitest';

// Enough to tell one write from a loop, and to end the loop if it happens.
const MAX_SERVER_WRITES = 20;

const remoteSnapshot = observable.box<NagbarDismissals | undefined>(undefined, {deep: false});
const pushes: Array<NagbarDismissals> = [];
let echoes = 0;

// The server: it stores what it is sent with the retired nagbar dismissed, as the API does, and sends
// the stored value back to every session.
setSyncedFieldUserSettings({
	isHydrated: () => true,
	getAccountEpoch: () => 1,
	getSubPreference: (field) => (field === 'nagbars' ? remoteSnapshot.get() : undefined) as never,
	setSubPreferenceMergers: () => {},
	setSubPreference: async (field, value) => {
		if (field !== 'nagbars') return;
		pushes.push(value as NagbarDismissals);
		if (pushes.length > MAX_SERVER_WRITES) return;
		const stored = create(NagbarDismissalsSchema, {...(value as NagbarDismissals), guildMembershipCta: true});
		runInAction(() => remoteSnapshot.set(stored));
		echoes++;
	},
});

describe('nagbar dismissals with the retired nagbar the server adds', () => {
	it('takes the stored dismissals without sending anything back', async () => {
		runInAction(() =>
			remoteSnapshot.set(create(NagbarDismissalsSchema, {guildMembershipCta: true, desktopDownload: true})),
		);
		await vi.waitFor(() => expect(Nagbar.desktopDownloadDismissed).toBe(true));
		expect(pushes).toEqual([]);
	});

	it('saves a dismissal with one write, and the echo sends nothing more', async () => {
		Nagbar.dismiss('mobileAppDismissed');
		await vi.waitFor(() => expect(echoes).toBe(1));
		// The echo is applied synchronously by the reaction on the snapshot; anything it pushes again is
		// recorded before the next microtask turn completes.
		await Promise.resolve();
		expect(pushes).toHaveLength(1);
		expect(pushes[0].mobileApp).toBe(true);
		expect(pushes[0].guildMembershipCta).toBe(true);
	});
});
