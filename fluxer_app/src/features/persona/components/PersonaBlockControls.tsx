// SPDX-License-Identifier: AGPL-3.0-or-later

import Authentication from '@app/features/auth/state/Authentication';
import {PersonaBlocks} from '@app/features/persona/state/PersonaBlocks';
import {
	BLOCK_PERSONA_ACTION_DESCRIPTOR,
	BLOCK_PERSONA_TITLE_DESCRIPTOR,
	type PersonaBlockTarget,
	personaBlockTargetOf,
	showUnblockPersonaConfirmation,
	togglePersonaBlock,
	UNBLOCK_PERSONA_ACTION_DESCRIPTOR,
	UNBLOCK_PERSONA_TITLE_DESCRIPTOR,
} from '@app/features/persona/utils/PersonaBlockActions';
import {shouldBypassRelationshipConfirmation} from '@app/features/relationship/utils/RelationshipActionUtils';
import {BlockUserIcon} from '@app/features/ui/action_menu/ContextMenuIcons';
import {MenuGroup} from '@app/features/ui/action_menu/MenuGroup';
import {MenuItem} from '@app/features/ui/action_menu/MenuItem';
import {Button} from '@app/features/ui/button/Button';
import * as ContextMenuCommands from '@app/features/ui/commands/ContextMenuCommands';
import * as ModalCommands from '@app/features/ui/commands/ModalCommands';
import {MenuBottomSheet} from '@app/features/ui/menu_bottom_sheet/MenuBottomSheet';
import ContextMenu from '@app/features/ui/state/ContextMenu';
import {Tooltip} from '@app/features/ui/tooltip/Tooltip';
import actionsSheetStyles from '@app/features/user/components/modals/UserProfileActionsSheet.module.css';
import type {User} from '@app/features/user/models/User';
import {isImportedPlaceholder} from '@app/features/user/utils/ForkImportedUser';
import {MORE_ACTIONS_DESCRIPTOR} from '@app/features/user/utils/UserMessageDescriptors';
import type {I18n} from '@lingui/core';
import {useLingui} from '@lingui/react/macro';
import {DotsThreeIcon, ProhibitIcon} from '@phosphor-icons/react';
import {observer} from 'mobx-react-lite';
import type React from 'react';
import {useRef} from 'react';

// Where Block persona sits, as Block does for an account (tyne-chat/tyne#1234): in the profile's
// "…" (UserProfileModal's more-options menu, UserProfileMobileSheet's actions sheet), with a square
// Unblock beside Message while blocked, and beside the account's Block in the right-click menus.
// The confirmations are PersonaBlockActions'.

interface PersonaBlockMenuItemProps {
	target: PersonaBlockTarget;
	onClose: () => void;
	/** In the account's own menu, where a bare "Block" would read as blocking the account. */
	inAccountMenu?: boolean;
}

/** Block or Unblock persona, as renderBlockMenuItem and BlockUserMenuItem are for an account. */
export const PersonaBlockMenuItem: React.FC<PersonaBlockMenuItemProps> = observer(
	({target, onClose, inAccountMenu = false}) => {
		const {i18n} = useLingui();
		const isBlocked = PersonaBlocks.isBlocked(target.userId, target.personaId);
		const blockLabel = inAccountMenu ? BLOCK_PERSONA_TITLE_DESCRIPTOR : BLOCK_PERSONA_ACTION_DESCRIPTOR;
		const unblockLabel = inAccountMenu ? UNBLOCK_PERSONA_TITLE_DESCRIPTOR : UNBLOCK_PERSONA_ACTION_DESCRIPTOR;
		const label = isBlocked ? unblockLabel : blockLabel;
		return (
			<MenuItem
				icon={
					inAccountMenu ? (
						<BlockUserIcon data-flx="persona.persona-block-menu-item.block-user-icon" />
					) : (
						<ProhibitIcon data-flx="persona.persona-block-menu-item.prohibit-icon" />
					)
				}
				onClick={(event?: {shiftKey?: boolean}) => {
					const bypassConfirm = shouldBypassRelationshipConfirmation(event);
					ModalCommands.runAfterBottomSheetClose(onClose, () =>
						togglePersonaBlock(i18n, target, isBlocked, {bypassConfirm}),
					);
				}}
				danger={!isBlocked}
				data-flx={isBlocked ? 'persona.persona-block-menu-item.unblock' : 'persona.persona-block-menu-item.block'}
			>
				{i18n._(label)}
			</MenuItem>
		);
	},
);

interface PersonaMoreActionsButtonProps {
	target: PersonaBlockTarget;
	iconClassName?: string;
	'data-flx'?: string;
}

/** The persona's "…", where the account's profile window has its own (renderActionButtons). */
export const PersonaMoreActionsButton: React.FC<PersonaMoreActionsButtonProps> = observer(
	({target, iconClassName, ...rest}) => {
		const {i18n} = useLingui();
		const buttonRef = useRef<HTMLButtonElement>(null);
		const handlePointerDown = (event: React.PointerEvent) => {
			const contextMenu = ContextMenu.contextMenu;
			if (contextMenu && contextMenu.target.target === buttonRef.current) {
				event.stopPropagation();
				event.preventDefault();
				ContextMenuCommands.close();
			}
		};
		const handleClick = (event: React.MouseEvent<HTMLButtonElement>) => {
			const contextMenu = ContextMenu.contextMenu;
			if (contextMenu && contextMenu.target.target === event.currentTarget) return;
			ContextMenuCommands.openFromElementBottomRight(event, ({onClose}) => (
				<MenuGroup data-flx="persona.persona-more-actions.menu-group">
					<PersonaBlockMenuItem
						target={target}
						onClose={onClose}
						data-flx="persona.persona-block-controls.handle-click.persona-block-menu-item"
					/>
				</MenuGroup>
			));
		};
		return (
			<Button
				ref={buttonRef}
				small={true}
				square={true}
				variant="secondary"
				icon={<DotsThreeIcon className={iconClassName} weight="bold" data-flx="persona.persona-more-actions.icon" />}
				aria-label={i18n._(MORE_ACTIONS_DESCRIPTOR)}
				onPointerDownCapture={handlePointerDown}
				onClick={handleClick}
				data-flx={rest['data-flx'] ?? 'persona.persona-more-actions.button'}
			/>
		);
	},
);

interface PersonaUnblockButtonProps {
	target: PersonaBlockTarget;
	iconClassName?: string;
	'data-flx'?: string;
}

/** Square Unblock beside Message while the persona is blocked, as for a blocked account. */
export const PersonaUnblockButton: React.FC<PersonaUnblockButtonProps> = observer(
	({target, iconClassName, ...rest}) => {
		const {i18n} = useLingui();
		if (!PersonaBlocks.isBlocked(target.userId, target.personaId)) return null;
		const label = i18n._(UNBLOCK_PERSONA_TITLE_DESCRIPTOR);
		return (
			<Tooltip text={label} maxWidth="xl" data-flx="persona.persona-unblock-button.tooltip">
				<div data-flx="persona.persona-unblock-button.div">
					<Button
						variant="secondary"
						small={true}
						square={true}
						icon={<ProhibitIcon className={iconClassName} data-flx="persona.persona-unblock-button.icon" />}
						aria-label={label}
						onClick={(event: React.MouseEvent<HTMLButtonElement>) =>
							showUnblockPersonaConfirmation(i18n, target, {
								bypassConfirm: shouldBypassRelationshipConfirmation(event),
							})
						}
						data-flx={rest['data-flx'] ?? 'persona.persona-unblock-button.button'}
					/>
				</div>
			</Tooltip>
		);
	},
);

interface PersonaActionsSheetProps {
	isOpen: boolean;
	onClose: () => void;
	target: PersonaBlockTarget;
}

/** The phone layout's "…" sheet, as UserProfileActionsSheet is for an account. */
export const PersonaActionsSheet: React.FC<PersonaActionsSheetProps> = observer(({isOpen, onClose, target}) => {
	const {i18n} = useLingui();
	const isBlocked = PersonaBlocks.isBlocked(target.userId, target.personaId);
	return (
		<MenuBottomSheet
			isOpen={isOpen}
			onClose={onClose}
			groups={[
				{
					items: [
						{
							icon: <ProhibitIcon className={actionsSheetStyles.icon} data-flx="persona.persona-actions-sheet.icon" />,
							label: i18n._(isBlocked ? UNBLOCK_PERSONA_ACTION_DESCRIPTOR : BLOCK_PERSONA_ACTION_DESCRIPTOR),
							onClick: () =>
								ModalCommands.runAfterBottomSheetClose(onClose, () => togglePersonaBlock(i18n, target, isBlocked)),
							danger: !isBlocked,
						},
					],
				},
			]}
			data-flx="persona.persona-actions-sheet.menu-bottom-sheet"
		/>
	);
});

function canBlockPersonaOf(user: User, persona: {id: string; name: string} | null | undefined): boolean {
	if (!persona || user.system || isImportedPlaceholder(user)) return false;
	return user.id !== Authentication.currentUserId;
}

interface PersonaBlockAccountMenuItemProps {
	user: User;
	persona: {id: string; name: string} | null | undefined;
	onClose: () => void;
}

/** Block persona just before the account's Block in its right-click menus, when opened on a persona's name. */
export const PersonaBlockAccountMenuItem: React.FC<PersonaBlockAccountMenuItemProps> = observer(
	({user, persona, onClose}) => {
		if (!persona || !canBlockPersonaOf(user, persona)) return null;
		return (
			<PersonaBlockMenuItem
				target={personaBlockTargetOf(user, persona)}
				onClose={onClose}
				inAccountMenu={true}
				data-flx="persona.persona-block-controls.persona-block-account-menu-item.persona-block-menu-item"
			/>
		);
	},
);

/**
 * The same for the phone layout's long-press sheets (UserProfileActionsSheet, GuildMemberActionsSheet), as items to
 * push before the account's Block. Read during the sheet's observer render, so it follows the block list.
 */
export function personaBlockSheetItems(
	i18n: I18n,
	user: User,
	persona: {id: string; name: string} | null | undefined,
	onClose: () => void,
	iconClassName: string,
): Array<{icon: React.JSX.Element; label: string; onClick: () => void; danger: boolean}> {
	if (!persona || !canBlockPersonaOf(user, persona)) return [];
	const target = personaBlockTargetOf(user, persona);
	const isBlocked = PersonaBlocks.isBlocked(target.userId, target.personaId);
	return [
		{
			icon: <ProhibitIcon className={iconClassName} data-flx="persona.persona-block-sheet-item.icon" />,
			label: i18n._(isBlocked ? UNBLOCK_PERSONA_TITLE_DESCRIPTOR : BLOCK_PERSONA_TITLE_DESCRIPTOR),
			onClick: () => ModalCommands.runAfterBottomSheetClose(onClose, () => togglePersonaBlock(i18n, target, isBlocked)),
			danger: !isBlocked,
		},
	];
}
