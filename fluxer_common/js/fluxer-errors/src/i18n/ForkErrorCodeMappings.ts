// SPDX-License-Identifier: AGPL-3.0-or-later

import {APIErrorCodes} from '@fluxer/constants/src/ApiErrorCodes';

// Fork: the messages for the fork's API error codes. Upstream's ErrorCodeToI18nKey takes them in by
// one spread, first in its list.

export const ForkErrorCodeToI18nKey = {
	[APIErrorCodes.UNKNOWN_PERSONA]: 'unknown_entities.unknown_user',
	[APIErrorCodes.PRIVATE_PERSONA]: 'permissions.missing_access',
	[APIErrorCodes.PERSONA_LIMIT_REACHED]: 'connections.limit_reached',
	[APIErrorCodes.DUPLICATE_PERSONA_TAG]: 'usernames_and_tags.tag_already_taken',
	[APIErrorCodes.PERSONA_TAG_LIMIT_REACHED]: 'connections.limit_reached',
	[APIErrorCodes.DUPLICATE_SIGNATURE_EMOJI]: 'usernames_and_tags.tag_already_taken',
	[APIErrorCodes.SIGNATURE_EMOJI_LIMIT_REACHED]: 'connections.limit_reached',
	[APIErrorCodes.PERSONA_IMPORT_CONFLICT]: 'admin_and_system.invalid_form_body',
	[APIErrorCodes.UNKNOWN_GUILD_COMMAND]: 'http.not_found',
	[APIErrorCodes.GUILD_COMMAND_NAME_TAKEN]: 'usernames_and_tags.tag_already_taken',
	[APIErrorCodes.GUILD_COMMAND_LIMIT_REACHED]: 'connections.limit_reached',
	[APIErrorCodes.GUILD_COMMAND_TEMPLATE_INVALID]: 'admin_and_system.invalid_form_body',
	[APIErrorCodes.GUILD_COMMAND_INPUT_INVALID]: 'admin_and_system.invalid_form_body',
	[APIErrorCodes.UNKNOWN_PERSONA_GROUP]: 'http.not_found',
	[APIErrorCodes.PERSONA_GROUP_LIMIT_REACHED]: 'connections.limit_reached',
	// No upstream message says an animation is too long or too large to process.
	[APIErrorCodes.ANIMATION_TOO_LARGE_TO_CONVERT]: 'admin_and_system.invalid_form_body',
	[APIErrorCodes.CANNOT_BLOCK_OWN_PERSONA]: 'admin_and_system.invalid_form_body',
	[APIErrorCodes.PERSONA_BLOCK_LIMIT_REACHED]: 'connections.limit_reached',
	// Backup codes are shown once, when made; no upstream message says they cannot be shown again.
	[APIErrorCodes.BACKUP_CODES_NOT_VIEWABLE]: 'admin_and_system.invalid_form_body',
	[APIErrorCodes.BACKUP_CODES_EMAIL_CHALLENGE_REMOVED]: 'http.not_found',
	[APIErrorCodes.BACKUP_CODES_REQUIRE_TWO_FACTOR]: 'mfa_and_passkeys.two_factor_required',
	// The apps have texts of their own for these, with the name of the file.
	[APIErrorCodes.MEDIA_PROCESSING_BUSY]: 'http.service_unavailable',
	[APIErrorCodes.ATTACHMENT_CANNOT_BE_PROCESSED]: 'media_and_memes.media_metadata_error',
} as const;
