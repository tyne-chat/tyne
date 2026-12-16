// SPDX-License-Identifier: AGPL-3.0-or-later

import {APIErrorCodes} from '@fluxer/constants/src/ApiErrorCodes';
import {BadRequestError} from '@fluxer/errors/src/domains/core/BadRequestError';
import {ForbiddenError} from '@fluxer/errors/src/domains/core/ForbiddenError';
import {NotFoundError} from '@fluxer/errors/src/domains/core/NotFoundError';

/** Backup codes are stored as hashes and shown only once, when they are made. */
export class BackupCodesNotViewableError extends BadRequestError {
	constructor() {
		super({
			code: APIErrorCodes.BACKUP_CODES_NOT_VIEWABLE,
			message: 'Backup codes can no longer be shown again; generate new ones instead',
		});
	}
}

/** The email-code route to view or regenerate backup codes is removed. */
export class BackupCodesEmailChallengeRemovedError extends NotFoundError {
	constructor() {
		super({
			code: APIErrorCodes.BACKUP_CODES_EMAIL_CHALLENGE_REMOVED,
			message: 'Backup codes are no longer available by email code',
		});
	}
}

/** An account that can only prove itself by email code cannot make backup codes. */
export class BackupCodesRequireTwoFactorError extends ForbiddenError {
	constructor() {
		super({
			code: APIErrorCodes.BACKUP_CODES_REQUIRE_TWO_FACTOR,
			message: 'Turn on two-factor authentication to make backup codes',
		});
	}
}
