// SPDX-License-Identifier: AGPL-3.0-or-later
// @vitest-environment happy-dom

import type {User} from '@app/features/user/models/User';
import {Permissions} from '@fluxer/constants/src/ChannelConstants';
import {runInAction} from 'mobx';
import {observer} from 'mobx-react-lite';
import {act} from 'react';
import {createRoot, type Root} from 'react-dom/client';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

(globalThis as {IS_REACT_ACT_ENVIRONMENT?: boolean}).IS_REACT_ACT_ENVIRONMENT = true;

await vi.hoisted(async () => {
	const {installVoiceMenuTestBootstrap} = await import(
		'@app/features/ui/action_menu/items/__fixtures__/VoiceMenuTestBootstrap'
	);
	installVoiceMenuTestBootstrap();
});

const stores = await vi.hoisted(async () => {
	const {observable} = await import('mobx');
	return {
		permissions: observable({
			manageNicknames: false,
			changeNickname: false,
		}),
		currentUser: observable.box<{accountTier: number; verificationNeed: null; email: string | null} | null>(null),
		member: {
			mute: false,
			deaf: false,
			isTimedOut: () => false,
		},
	};
});

vi.mock('@lingui/core/macro', () => {
	const descriptor = (value: unknown): unknown => (typeof value === 'string' ? {message: value} : value);
	return {msg: descriptor, t: descriptor, plural: () => '', select: () => '', selectOrdinal: () => ''};
});

vi.mock('@lingui/react/macro', () => ({
	Trans: ({children}: {children?: unknown}) => children ?? null,
	useLingui: () => ({
		i18n: {
			_: (descriptor: {message?: string}) => descriptor.message ?? '',
			locale: 'en',
		},
	}),
}));

vi.mock('@app/features/app/state/GeoIP', () => ({default: {latitude: null, longitude: null}}));

vi.mock('@app/features/gateway/transport/GatewayConnection', () => ({
	default: {isReady: false, isConnected: false, connectionEpoch: 1},
}));

vi.mock('@app/features/permissions/state/Permission', () => ({
	default: {
		can: (perm: bigint) => {
			if (perm === Permissions.MANAGE_NICKNAMES) return stores.permissions.manageNicknames;
			if (perm === Permissions.CHANGE_NICKNAME) return stores.permissions.changeNickname;
			return false;
		},
	},
}));

const stableEmptyVoiceStates = {};
const stableCanManageTarget = () => false;

vi.mock('@app/features/guild/utils/GuildModerationCapabilityUtils', () => ({
	useGuildMemberModerationCapabilities: () => ({
		canKick: false,
		canBan: false,
		canTimeout: false,
		canManageNicknames: false,
		canManageTarget: stableCanManageTarget,
		guild: null,
	}),
}));

vi.mock('@app/features/member/state/GuildMembers', () => ({
	default: {getMember: () => stores.member},
}));

vi.mock('@app/features/auth/state/Authentication', () => ({
	default: {currentUserId: 'self-1'},
}));

vi.mock('@app/features/user/state/UserSettings', () => ({
	default: {developerMode: false},
}));

vi.mock('@app/features/user/state/Users', () => ({
	default: {
		get currentUser() {
			return stores.currentUser.get();
		},
	},
}));

vi.mock('@app/features/relationship/state/Relationships', () => ({
	default: {getRelationship: () => null},
}));

vi.mock('@app/features/navigation/state/SelectedChannel', () => ({
	default: {currentChannelId: null},
}));

vi.mock('@app/features/channel/state/Channels', () => ({
	default: {getChannel: () => null, getGuildChannels: () => []},
}));

vi.mock('@app/features/voice/engine/VoiceRuntime', () => ({
	default: {
		connected: false,
		connectionId: null,
		channelId: null,
		getCurrentUserVoiceState: () => null,
		getVoiceStateByConnectionId: () => null,
		getAllVoiceStates: () => stableEmptyVoiceStates,
		getVoiceState: () => null,
		getParticipantByUserIdAndConnectionId: () => null,
	},
}));

vi.mock('@app/features/voice/state/VoiceSettings', () => ({
	default: {
		showMyOwnScreenShare: false,
		showNonVideoParticipants: true,
		pauseOwnScreenSharePreviewOnUnfocus: false,
		showConnectionVolumeControls: false,
	},
}));

vi.mock('@app/features/voice/state/ParticipantVolume', () => ({
	default: {
		getVolume: () => 100,
		getPan: () => 0,
		isLocalMuted: () => false,
		getConnectionVolume: () => 100,
	},
}));

vi.mock('@app/features/voice/state/EntranceSoundListenerPrefs', () => ({
	default: {isMuted: () => false, getVolume: () => 100},
}));

vi.mock('@app/features/voice/state/StreamAudioPrefs', () => ({
	default: {getVolume: () => 100, isMuted: () => false},
}));

vi.mock('@app/features/voice/state/CallMediaPrefs', () => ({
	default: {isVideoDisabled: () => false},
}));

vi.mock('@app/features/voice/state/VoiceCallLayout', () => ({
	default: {pinnedParticipantIdentity: null, pinnedParticipantSource: null},
}));

vi.mock('@app/features/voice/utils/PrivateCallMenuUtils', () => ({
	hasActiveDirectCallWithUser: () => false,
}));

vi.mock('@app/features/user/utils/NicknameUtils', () => ({
	getNickname: (user: {username?: string}) => user.username ?? 'Target',
}));

const {useVoiceParticipantMenuData} = await import('@app/features/ui/action_menu/items/VoiceParticipantMenuData');

describe('useVoiceParticipantMenuData MobX memo reactivity', () => {
	let container: HTMLDivElement;
	let root: Root;

	beforeEach(() => {
		runInAction(() => {
			stores.permissions.manageNicknames = false;
			stores.permissions.changeNickname = false;
			stores.currentUser.set(null);
		});
		container = document.createElement('div');
		document.body.appendChild(container);
		root = createRoot(container);
	});

	afterEach(() => {
		act(() => root.unmount());
		container.remove();
	});

	it('updates menuAssembly when MANAGE_NICKNAMES permission becomes granted in MobX state', () => {
		const targetUser = {
			id: 'target-1',
			username: 'Alice',
			bot: false,
			system: false,
		} as unknown as User;
		const source = {kind: 'participant'} as const;
		const onClose = () => {};
		const labelsSnapshot: {labels: Array<string>} = {labels: []};

		const Probe = observer(({renderTick}: {renderTick: number}) => {
			void renderTick;
			const data = useVoiceParticipantMenuData({
				user: targetUser,
				guildId: 'g-1',
				surface: 'participant-list',
				source,
				onClose,
			});
			labelsSnapshot.labels = data.groups.flatMap((g) => g.items.map((item) => item.label));
			return null;
		});

		act(() => {
			root.render(<Probe renderTick={1} data-flx="ui.action-menu.items.voice-participant-menu-data-fork-test.probe" />);
		});
		expect(labelsSnapshot.labels).not.toContain('Change nickname');

		// An unrelated parent re-render must not drop MobX tracking for reads inside menuAssembly.
		act(() => {
			root.render(<Probe renderTick={2} data-flx="ui.action-menu.items.voice-participant-menu-data-fork-test.probe" />);
		});

		act(() => {
			runInAction(() => {
				stores.permissions.manageNicknames = true;
			});
		});
		expect(labelsSnapshot.labels).toContain('Change nickname');
	});
});
