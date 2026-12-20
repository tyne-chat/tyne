// SPDX-License-Identifier: AGPL-3.0-or-later

import {UserSettingsModal} from '@app/features/app/components/dialogs/LoadableSettingsModals';
import * as PrivateChannelCommands from '@app/features/channel/commands/PrivateChannelCommands';
import {OPEN_DM_DESCRIPTOR} from '@app/features/i18n/utils/CommonMessageDescriptors';
import {SafeMarkdown} from '@app/features/messaging/components/markdown';
import {MarkdownContext} from '@app/features/messaging/components/markdown/renderers/RendererTypes';
import * as PersonaCommands from '@app/features/persona/commands/PersonaCommands';
import {usePersonaDetailHeaderGeometry} from '@app/features/persona/components/gallery/PersonaDetailHeaderGeometry';
import {PersonaGalleryImage} from '@app/features/persona/components/gallery/PersonaGalleryImage';
import {galleryBannerUrl, galleryPersonaColor} from '@app/features/persona/components/gallery/PersonaGalleryImages';
import {PersonaAvatar} from '@app/features/persona/components/PersonaAvatar';
import {
	PersonaActionsSheet,
	PersonaMoreActionsButton,
	PersonaUnblockButton,
} from '@app/features/persona/components/PersonaBlockControls';
import mobileSheetStyles from '@app/features/persona/components/PersonaProfileMobileSheet.module.css';
import {PersonaTag} from '@app/features/persona/components/PersonaTag';
import {PersonaBlocks} from '@app/features/persona/state/PersonaBlocks';
import {PersonaStore} from '@app/features/persona/state/PersonaStore';
import {
	personaBlockTargetOf,
	showUnblockPersonaConfirmation,
	UNBLOCK_PERSONA_TITLE_DESCRIPTOR,
} from '@app/features/persona/utils/PersonaBlockActions';
import {
	type GalleryPersona,
	galleryItemsFromOwn,
	galleryItemsFromPublic,
} from '@app/features/persona/utils/PersonaGalleryItems';
import * as M from '@app/features/persona/utils/PersonaGalleryMessages';
import {openPersonaOwnerDm} from '@app/features/persona/utils/PersonaOwnerDm';
import {usePersonaImageMenus} from '@app/features/persona/utils/usePersonaImageMenus';
import Relationships from '@app/features/relationship/state/Relationships';
import {remFromPx} from '@app/features/theme/layout/RemFromPx';
import markupStyles from '@app/features/theme/styles/Markup.module.css';
import {Button} from '@app/features/ui/button/Button';
import * as ModalCommands from '@app/features/ui/commands/ModalCommands';
import {modal} from '@app/features/ui/commands/ModalCommands';
import {Spinner} from '@app/features/ui/components/Spinner';
import userProfileModalStyles from '@app/features/user/components/modals/UserProfileModal.module.css';
import profileSharedStyles from '@app/features/user/components/popouts/UserProfileShared.module.css';
import type {User} from '@app/features/user/models/User';
import {getFormattedShortDate} from '@app/features/user/utils/DateFormatting';
import {isImportedPlaceholder} from '@app/features/user/utils/ForkImportedUser';
import * as NicknameUtils from '@app/features/user/utils/NicknameUtils';
import {MORE_ACTIONS_DESCRIPTOR} from '@app/features/user/utils/UserMessageDescriptors';
import type {PublicPersonaResponse} from '@fluxer/schema/src/domains/persona/PersonaApiSchemas';
import {Trans, useLingui} from '@lingui/react/macro';
import {
	CaretLeftIcon,
	CaretRightIcon,
	ChatTeardropIcon,
	DotsThreeIcon,
	PencilIcon,
	ProhibitIcon,
} from '@phosphor-icons/react';
import {clsx} from 'clsx';
import {observer} from 'mobx-react-lite';
import type React from 'react';
import {useCallback, useEffect, useRef, useState} from 'react';
import styles from './PersonaGallery.module.css';

const SWIPE_MIN_PX = 60;

export interface PersonaGalleryDetailProps {
	user: User;
	personaId: string;
	/** The gallery's personas in its current order, for previous and next. */
	list: ReadonlyArray<GalleryPersona>;
	isOwn: boolean;
	displayTagText: string | null;
	displayTagIcon: string | null;
	isMobile: boolean;
	onBack: () => void;
	onNavigate: (personaId: string) => void;
	onClose?: () => void;
	/** The gallery's Expand or Restore button, last in the nav row as in the list's toolbar; unset on phones. */
	expandButton?: React.ReactNode;
}

/**
 * One persona's full profile, opened from the Personas list (tyne-chat/tyne#189, and the full
 * profile of tyne-chat/tyne#108): banner, avatar, name, display tag, pronouns, the whole bio and
 * the date it was made, with Back and previous/next (buttons, the arrow keys). A persona not in the
 * list, such as an unlisted one opened from its popout, is fetched on its own, and a private one
 * says so.
 */
export const PersonaGalleryDetail = observer(
	({
		user,
		personaId,
		list,
		isOwn,
		displayTagText,
		displayTagIcon,
		isMobile,
		onBack,
		onNavigate,
		onClose,
		expandButton,
	}: PersonaGalleryDetailProps) => {
		const {i18n} = useLingui();
		const rootRef = useRef<HTMLDivElement>(null);
		const index = list.findIndex((p) => p.id === personaId);
		const listed = index >= 0 ? list[index]! : null;
		const ownPersona = isOwn ? (PersonaStore.personas.find((p) => p.id === personaId) ?? null) : null;
		const fetched = useUnlistedPersona(user.id, personaId, Boolean(listed || ownPersona));
		let persona: GalleryPersona | null = listed;
		if (!persona && ownPersona) persona = galleryItemsFromOwn([ownPersona])[0] ?? null;
		if (!persona && fetched.profile) persona = galleryItemsFromPublic([fetched.profile])[0] ?? null;
		const canStep = index >= 0 && list.length > 1;
		const {onAvatarContextMenu, onBannerContextMenu} = usePersonaImageMenus({
			user,
			avatarHash: persona?.avatar ?? null,
			bannerHash: persona?.banner ?? null,
		});

		const step = useCallback(
			(delta: number) => {
				if (!canStep) return;
				const next = list[(index + delta + list.length) % list.length];
				if (next) onNavigate(next.id);
			},
			[canStep, index, list, onNavigate],
		);

		useEffect(() => {
			rootRef.current?.focus({preventScroll: true});
		}, []);

		const handleKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
			const target = event.target as HTMLElement;
			if (target.closest('input, textarea, [contenteditable="true"]')) return;
			if (event.key === 'ArrowLeft') {
				event.preventDefault();
				step(-1);
			} else if (event.key === 'ArrowRight') {
				event.preventDefault();
				step(1);
			}
		};

		// On phones a sideways swipe steps too: mostly horizontal, and longer than a tap's wobble.
		const touchStart = useRef<{x: number; y: number} | null>(null);
		const handleTouchStart = (event: React.TouchEvent<HTMLDivElement>) => {
			const touch = event.touches[0];
			touchStart.current =
				isMobile && touch && event.touches.length === 1 ? {x: touch.clientX, y: touch.clientY} : null;
		};
		const handleTouchEnd = (event: React.TouchEvent<HTMLDivElement>) => {
			const start = touchStart.current;
			const touch = event.changedTouches[0];
			touchStart.current = null;
			if (!start || !touch) return;
			const dx = touch.clientX - start.x;
			const dy = touch.clientY - start.y;
			if (Math.abs(dx) > SWIPE_MIN_PX && Math.abs(dx) > 2 * Math.abs(dy)) step(dx < 0 ? 1 : -1);
		};

		const handleMessage = async () => {
			onClose?.();
			try {
				await PrivateChannelCommands.openDMChannel(user.id);
			} catch {
				// Handled in platform transport
			}
		};
		// A blocked account's persona says Open DM and asks first (tyne-chat/tyne#1233).
		const isOwnerBlocked = Relationships.isBlocked(user.id);
		const handleMessageClick = () =>
			openPersonaOwnerDm(
				i18n,
				user.id,
				NicknameUtils.getNickname(user, null),
				handleMessage,
				'persona.gallery.detail.open-blocked-dm.confirm-modal',
			);
		const handleEdit = () => {
			onClose?.();
			ModalCommands.push(
				modal(() => (
					<UserSettingsModal
						initialTab="personas"
						initialSubtab={personaId}
						data-flx="persona.gallery.detail.edit.user-settings-modal"
					/>
				)),
			);
		};

		const color = persona ? galleryPersonaColor(persona) : undefined;
		const bannerUrl = persona ? galleryBannerUrl(user, persona, 1024) : '';
		// The avatar, its border and the buttons beside it as on the account's full profile (tyne-chat/tyne#1234).
		const [bannerRef, header] = usePersonaDetailHeaderGeometry(isMobile);
		// Persona since, set as the account's Member since (UserProfileMembershipInfo).
		const since = persona && Number.isFinite(persona.createdAt) && (
			<div
				className={clsx(profileSharedStyles.membershipContainer, !isMobile && styles.detailFact)}
				data-flx="persona.gallery.detail.since"
			>
				<span className={profileSharedStyles.membershipTitle} data-flx="persona.gallery.detail.since-label">
					{i18n._(M.PERSONA_SINCE_DESCRIPTOR)}
				</span>
				<span className={profileSharedStyles.membershipDateText} data-flx="persona.gallery.detail.since-value">
					{getFormattedShortDate(persona.createdAt)}
				</span>
			</div>
		);

		return (
			// biome-ignore lint/a11y/noStaticElementInteractions: the arrow keys and swipes step between personas wherever focus is in the profile.
			<div
				ref={rootRef}
				tabIndex={-1}
				className={clsx(styles.detail, isMobile && styles.detailMobile)}
				onKeyDown={handleKeyDown}
				onTouchStart={handleTouchStart}
				onTouchEnd={handleTouchEnd}
				data-flx="persona.gallery.detail.root"
			>
				<div className={styles.detailNav} data-flx="persona.gallery.detail.nav">
					<button type="button" className={styles.detailBack} onClick={onBack} data-flx="persona.gallery.detail.back">
						<CaretLeftIcon size={remFromPx(16)} weight="bold" data-flx="persona.gallery.detail.back-icon" />
						{i18n._(M.ALL_PERSONAS_DESCRIPTOR)}
					</button>
					{canStep && (
						<>
							<span className={styles.detailPosition} data-flx="persona.gallery.detail.position">
								{i18n._(M.PERSONA_POSITION_DESCRIPTOR, {position: index + 1, total: list.length})}
							</span>
							<button
								type="button"
								className={styles.detailStep}
								onClick={() => step(-1)}
								aria-label={i18n._(M.PREVIOUS_PERSONA_DESCRIPTOR)}
								data-flx="persona.gallery.detail.previous"
							>
								<CaretLeftIcon size={remFromPx(16)} weight="bold" data-flx="persona.gallery.detail.previous-icon" />
							</button>
							<button
								type="button"
								className={styles.detailStep}
								onClick={() => step(1)}
								aria-label={i18n._(M.NEXT_PERSONA_DESCRIPTOR)}
								data-flx="persona.gallery.detail.next"
							>
								<CaretRightIcon size={remFromPx(16)} weight="bold" data-flx="persona.gallery.detail.next-icon" />
							</button>
						</>
					)}
					{expandButton && (
						<span
							className={clsx(styles.detailNavExpand, !canStep && styles.detailNavEnd)}
							data-flx="persona.gallery.detail.expand"
						>
							{expandButton}
						</span>
					)}
				</div>
				{!persona && fetched.isLoading && (
					<div className={styles.state} data-flx="persona.gallery.detail.loading">
						<Spinner data-flx="persona.gallery.detail.loading.spinner" />
					</div>
				)}
				{!persona && !fetched.isLoading && (
					<div className={styles.state} data-flx="persona.gallery.detail.unavailable">
						{fetched.isPrivate ? (
							<Trans>This persona’s profile is private.</Trans>
						) : (
							i18n._(M.PERSONAS_LOAD_FAILED_DESCRIPTOR)
						)}
					</div>
				)}
				{persona && (
					<div className={styles.detailBody} style={header.style} data-flx="persona.gallery.detail.body">
						<div className={styles.detailBannerWrap} data-flx="persona.gallery.detail.banner-wrap">
							<div
								ref={bannerRef}
								role="group"
								className={styles.detailBanner}
								style={{backgroundColor: color ?? undefined}}
								onContextMenu={onBannerContextMenu}
								data-flx="persona.gallery.detail.banner"
							>
								{bannerUrl && (
									<PersonaGalleryImage
										staticUrl={bannerUrl}
										animatedUrl={persona ? galleryBannerUrl(user, persona, 1024, true) : null}
										kind="gif"
										className={styles.bannerImage}
										data-flx="persona.gallery.detail.banner-image"
									/>
								)}
							</div>
							<span
								role="group"
								className={styles.detailAvatar}
								onContextMenu={onAvatarContextMenu}
								data-flx="persona.gallery.detail.avatar"
							>
								<PersonaAvatar
									user={user}
									persona={{avatar: persona.avatar}}
									size={header.avatarSize}
									forceAnimate
									forceAnimateIgnoringSettings
									disableStatusTooltip
									data-flx="persona.gallery.detail.persona-avatar"
								/>
							</span>
						</div>
						{/* Under the banner on the right, beside the avatar, as on the account's own profile (tyne-chat/tyne#1234). */}
						<div className={styles.detailActions} data-flx="persona.gallery.detail.actions">
							{isMobile && !isOwn && !isImportedPlaceholder(user) && (
								<PersonaDetailPhoneButtons
									user={user}
									persona={persona}
									data-flx="persona.gallery.detail.persona-detail-phone-buttons"
								/>
							)}
							{!isMobile && isOwn && (
								<Button
									small
									fitContent
									leftIcon={<PencilIcon size={remFromPx(16)} data-flx="persona.gallery.detail.edit-icon" />}
									onClick={handleEdit}
									data-flx="persona.gallery.detail.edit"
								>
									<Trans>Edit persona</Trans>
								</Button>
							)}
							{!isMobile && !isOwn && !isImportedPlaceholder(user) && (
								<>
									<Button
										small
										fitContent
										leftIcon={<ChatTeardropIcon size={remFromPx(16)} data-flx="persona.gallery.detail.message-icon" />}
										onClick={handleMessageClick}
										data-flx="persona.gallery.detail.message"
									>
										{isOwnerBlocked ? i18n._(OPEN_DM_DESCRIPTOR) : <Trans>Message</Trans>}
									</Button>
									{/* Unblock and "…" with Block, as the account's own profile has them (tyne-chat/tyne#1234). */}
									<PersonaUnblockButton
										target={personaBlockTargetOf(user, persona)}
										iconClassName={userProfileModalStyles.buttonIcon}
										data-flx="persona.gallery.detail.unblock"
									/>
									<PersonaMoreActionsButton
										target={personaBlockTargetOf(user, persona)}
										iconClassName={userProfileModalStyles.buttonIcon}
										data-flx="persona.gallery.detail.more-actions"
									/>
								</>
							)}
						</div>
						<div className={styles.detailInfo} data-flx="persona.gallery.detail.info">
							{/* Name and pronouns as the account's name block (UserProfileModalUserInfo). */}
							<div className={styles.detailHeading} data-flx="persona.gallery.detail.heading">
								<div className={styles.detailNameRow} data-flx="persona.gallery.detail.name-row">
									<h3 className={styles.detailName} style={{color}} data-flx="persona.gallery.detail.name">
										{persona.name}
									</h3>
									{(displayTagText || displayTagIcon) && (
										<PersonaTag
											subprofile={{
												id: persona.id,
												name: persona.name,
												avatar: persona.avatar,
												display_tag_text: displayTagText,
												display_tag_icon: displayTagIcon,
											}}
											rootUser={user}
											inProfile={!isMobile}
											data-flx="persona.gallery.detail.persona-tag"
										/>
									)}
								</div>
								{persona.pronouns && (
									<div className={styles.detailPronouns} data-flx="persona.gallery.detail.pronouns">
										{persona.pronouns}
									</div>
								)}
							</div>
							{isMobile && (isOwn || !isImportedPlaceholder(user)) && (
								// The phone sheet's wide Edit button, or its Message card, under the name (UserProfileMobileSheet).
								<div
									className={mobileSheetStyles.actionButtonsContainer}
									data-flx="persona.gallery.detail.phone-buttons"
								>
									{isOwn ? (
										<button
											type="button"
											onClick={handleEdit}
											className={mobileSheetStyles.editProfileButton}
											data-flx="persona.gallery.detail.phone-edit"
										>
											<PencilIcon
												className={mobileSheetStyles.editProfileIcon}
												data-flx="persona.gallery.detail.phone-edit-icon"
											/>
											<span
												className={mobileSheetStyles.editProfileText}
												data-flx="persona.gallery.detail.phone-edit-text"
											>
												<Trans>Edit persona</Trans>
											</span>
										</button>
									) : (
										<button
											type="button"
											onClick={handleMessageClick}
											className={mobileSheetStyles.actionCard}
											data-flx="persona.gallery.detail.phone-message"
										>
											<div
												className={mobileSheetStyles.actionIconContainer}
												data-flx="persona.gallery.detail.phone-message-icon-container"
											>
												<ChatTeardropIcon
													className={mobileSheetStyles.actionIcon}
													data-flx="persona.gallery.detail.phone-message-icon"
												/>
											</div>
											<span
												className={mobileSheetStyles.actionLabel}
												data-flx="persona.gallery.detail.phone-message-label"
											>
												{isOwnerBlocked ? i18n._(OPEN_DM_DESCRIPTOR) : <Trans>Message</Trans>}
											</span>
										</button>
									)}
								</div>
							)}
							{isMobile ? (
								// The bio under About me, and the date, in a card as the phone sheet has them.
								<div className={mobileSheetStyles.infoCard} data-flx="persona.gallery.detail.info-card">
									{persona.bio && (
										<div className={mobileSheetStyles.bioSection} data-flx="persona.gallery.detail.bio-section">
											<h3 className={mobileSheetStyles.bioHeader} data-flx="persona.gallery.detail.bio-header">
												<Trans>About me</Trans>
											</h3>
											<div
												className={clsx(markupStyles.markup, markupStyles.bio, markupStyles.mutedSpoilerContext)}
												data-flx="persona.gallery.detail.bio"
											>
												<SafeMarkdown
													content={persona.bio}
													options={{context: MarkdownContext.RESTRICTED_USER_BIO}}
													data-flx="persona.gallery.detail.phone-bio-markdown"
												/>
											</div>
										</div>
									)}
									{since}
								</div>
							) : (
								<>
									<div className={styles.detailSeparator} data-flx="persona.gallery.detail.separator" />
									{persona.bio ? (
										<div
											className={clsx(markupStyles.markup, markupStyles.bio, styles.detailBio)}
											data-flx="persona.gallery.detail.bio"
										>
											<SafeMarkdown
												content={persona.bio}
												options={{context: MarkdownContext.RESTRICTED_USER_BIO}}
												data-flx="persona.gallery.detail.bio-markdown"
											/>
										</div>
									) : (
										<p className={clsx(styles.detailBio, styles.muted)} data-flx="persona.gallery.detail.no-bio">
											{i18n._(M.PERSONA_NO_BIO_DESCRIPTOR)}
										</p>
									)}
									{since}
								</>
							)}
						</div>
					</div>
				)}
			</div>
		);
	},
);

interface PersonaDetailPhoneButtonsProps {
	user: User;
	persona: GalleryPersona;
	'data-flx'?: string;
}

/**
 * The phone layout's round buttons at the top right, as UserProfileMobileSheet has them for an
 * account and PersonaProfileMobileSheet for a persona (tyne-chat/tyne#1234): Unblock while the
 * persona is blocked, and "…", whose sheet has Block or Unblock.
 */
const PersonaDetailPhoneButtons = observer(({user, persona}: PersonaDetailPhoneButtonsProps) => {
	const {i18n} = useLingui();
	const [isSheetOpen, setSheetOpen] = useState(false);
	const target = personaBlockTargetOf(user, persona);
	return (
		<>
			{PersonaBlocks.isBlocked(user.id, persona.id) && (
				<button
					type="button"
					onClick={() => showUnblockPersonaConfirmation(i18n, target)}
					className={mobileSheetStyles.actionButton}
					aria-label={i18n._(UNBLOCK_PERSONA_TITLE_DESCRIPTOR)}
					data-flx="persona.gallery.detail.phone-unblock"
				>
					<ProhibitIcon className={mobileSheetStyles.icon} data-flx="persona.gallery.detail.phone-unblock-icon" />
				</button>
			)}
			<button
				type="button"
				onClick={() => setSheetOpen(true)}
				className={mobileSheetStyles.actionButton}
				aria-label={i18n._(MORE_ACTIONS_DESCRIPTOR)}
				data-flx="persona.gallery.detail.phone-more-actions"
			>
				<DotsThreeIcon
					className={mobileSheetStyles.icon}
					weight="bold"
					data-flx="persona.gallery.detail.phone-more-actions-icon"
				/>
			</button>
			<PersonaActionsSheet
				isOpen={isSheetOpen}
				onClose={() => setSheetOpen(false)}
				target={target}
				data-flx="persona.gallery.detail.phone-actions-sheet"
			/>
		</>
	);
});

interface UnlistedPersonaView {
	profile: PublicPersonaResponse | null;
	isLoading: boolean;
	isPrivate: boolean;
}

/**
 * A persona the gallery does not list (someone else's unlisted or private persona, opened from its
 * popout), fetched once through `fetchPersonaProfile`, which caches answers for a minute. Nothing is
 * asked when `skip` is set.
 */
function useUnlistedPersona(userId: string, personaId: string, skip: boolean): UnlistedPersonaView {
	const [result, setResult] = useState<PersonaCommands.PersonaProfileResult | null>(null);
	useEffect(() => {
		if (skip) return;
		let isMounted = true;
		setResult(null);
		void PersonaCommands.fetchPersonaProfile(userId, personaId).then((answer) => {
			if (isMounted) setResult(answer);
		});
		return () => {
			isMounted = false;
		};
	}, [userId, personaId, skip]);
	return {
		profile: result?.status === 'ready' ? result.profile : null,
		isLoading: !skip && result === null,
		isPrivate: result?.status === 'private',
	};
}
