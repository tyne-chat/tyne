// SPDX-License-Identifier: AGPL-3.0-or-later

// Fork: a persona's avatar and banner, and the account's display tag icon, are stored under the
// account's own keys (`avatars/<user id>/<hash>`, `banners/<user id>/<hash>`), where the account's
// own avatar and banner are. Upstream's asset deletion queue checks only the account's row before
// it deletes one of these keys, so when the account's picture changed it deleted a picture a
// persona still showed: a main persona with the account's own picture lost it for good
// (tyne-chat/tyne#377). Its check (`ProcessAssetDeletionQueue.ts`) asks here as well.

import {createUserID} from '@app/api/BrandedTypes';
import {stripAnimationPrefix} from '@app/api/infrastructure/AssetEntitlementUtils';
import type {QueuedAssetReference} from '@app/api/infrastructure/IAssetDeletionQueue';
import {getPersonaRepository} from '@app/api/middleware/ForkServiceSingletons';
import type {IPersonaRepository} from '@app/api/persona/IPersonaRepository';

/**
 * Whether a persona of the account, or its display tag icon, still uses the picture `reference`
 * names. Deleted personas count, since they can be restored with their pictures. A failed read
 * throws, so the queue keeps the item and tries again rather than deleting a picture in use.
 */
export async function isPersonaImageStillCurrent(
	reference: QueuedAssetReference,
	personaRepository: IPersonaRepository = getPersonaRepository(),
): Promise<boolean> {
	if (reference.entityType !== 'user') return false;
	if (reference.assetType !== 'avatar' && reference.assetType !== 'banner') return false;
	if (!/^\d{1,19}$/.test(reference.entityId)) return false;
	const userId = createUserID(BigInt(reference.entityId));
	const hash = stripAnimationPrefix(reference.hash);
	const uses = (stored: string | null | undefined) => stored != null && stripAnimationPrefix(stored) === hash;

	const personas = await personaRepository.findByUserId(userId, {includeDeleted: true});
	const field = reference.assetType === 'avatar' ? 'avatarHash' : 'bannerHash';
	if (personas.some((persona) => uses(persona[field]))) return true;
	// The display tag icon is stored with the avatars.
	if (reference.assetType === 'avatar') {
		return uses((await personaRepository.findSettings(userId))?.display_tag_icon);
	}
	return false;
}
