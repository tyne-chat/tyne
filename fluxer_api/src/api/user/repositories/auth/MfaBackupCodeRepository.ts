// SPDX-License-Identifier: AGPL-3.0-or-later

import type {UserID} from '@app/api/BrandedTypes';
import {deleteOneOrMany, fetchMany} from '@app/api/database/CassandraQueryExecution';
import type {MfaBackupCodeRow} from '@app/api/database/types/AuthTypes';
import {MfaBackupCode} from '@app/api/models/MfaBackupCode';
import {MfaBackupCodes} from '@app/api/Tables';

// Fork imports.

import {consumeStoredBackupCode, replaceMfaBackupCodes} from '@app/api/auth/ForkBackupCodeStore';

const FETCH_MFA_BACKUP_CODES_CQL = MfaBackupCodes.selectCql({
	where: MfaBackupCodes.where.eq('user_id'),
});

export class MfaBackupCodeRepository {
	async listMfaBackupCodes(userId: UserID): Promise<Array<MfaBackupCode>> {
		const codes = await fetchMany<MfaBackupCodeRow>(FETCH_MFA_BACKUP_CODES_CQL, {user_id: userId});
		return codes.map((code) => new MfaBackupCode(code));
	}

	async createMfaBackupCodes(userId: UserID, codes: Array<string>): Promise<Array<MfaBackupCode>> {
		// Fork: codes are stored as hashes and every issuance replaces the user's set; the plain codes come back
		// once, for the response (ForkBackupCodeStore.ts).
		return replaceMfaBackupCodes(this, userId, codes);
	}

	async clearMfaBackupCodes(userId: UserID): Promise<void> {
		// Fork: one delete by user, so no code written between a list and its deletes survives a clear.
		await this.deleteAllMfaBackupCodes(userId);
	}

	async consumeMfaBackupCode(userId: UserID, code: string): Promise<boolean> {
		// Fork: a conditional write, so only one of two concurrent uses of a code succeeds.
		return consumeStoredBackupCode(userId, code);
	}

	async deleteAllMfaBackupCodes(userId: UserID): Promise<void> {
		await deleteOneOrMany(MfaBackupCodes.deleteCql({where: MfaBackupCodes.where.eq('user_id')}), {user_id: userId});
	}
}
