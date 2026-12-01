// SPDX-License-Identifier: AGPL-3.0-or-later

import {Logger} from '@app/features/platform/utils/AppLogger';
import * as UserProfileCommands from '@app/features/user/commands/UserProfileCommands';
import type {Profile} from '@app/features/user/models/Profile';
import {useEffect} from 'react';

const logger = new Logger('MyProfileTab');

/**
 * MyProfileTab's fetch of the profile for the community picked in its selector, moved here from its
 * effect (tyne-chat/tyne#990). Picking another community while one is loading supersedes that fetch:
 * its answer, and the end of its spinner, are dropped, so a slow earlier answer can neither replace
 * the newer community's profile nor stop the newer one's spinner.
 */
export function useForkSelectedGuildProfileFetch(
	userId: string | undefined,
	selectedGuildId: string | null,
	setProfileData: (profile: Profile | null) => void,
	setIsLoadingProfile: (loading: boolean) => void,
): void {
	useEffect(() => {
		if (!userId) return;
		if (!selectedGuildId) {
			setProfileData(null);
			setIsLoadingProfile(false);
			return;
		}
		let superseded = false;
		const fetchProfile = async () => {
			setIsLoadingProfile(true);
			try {
				const profile = await UserProfileCommands.fetch(userId, selectedGuildId);
				if (!superseded) setProfileData(profile);
			} catch (error) {
				logger.error('Failed to fetch profile', error);
			} finally {
				if (!superseded) setIsLoadingProfile(false);
			}
		};
		fetchProfile();
		return () => {
			superseded = true;
		};
	}, [selectedGuildId, userId, setProfileData, setIsLoadingProfile]);
}
