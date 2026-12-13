// SPDX-License-Identifier: AGPL-3.0-or-later

import {UserSettingsModal} from '@app/features/app/components/dialogs/LoadableSettingsModals';
import skeletonStyles from '@app/features/app/components/skeleton/Skeleton.module.css';
import {useHover} from '@app/features/app/hooks/useHover';
import Authentication from '@app/features/auth/state/Authentication';
import * as PrivateChannelCommands from '@app/features/channel/commands/PrivateChannelCommands';
import {OPEN_DM_DESCRIPTOR} from '@app/features/i18n/utils/CommonMessageDescriptors';
import type {GuildMember} from '@app/features/member/models/GuildMember';
import GuildMembers from '@app/features/member/state/GuildMembers';
import {SafeMarkdown} from '@app/features/messaging/components/markdown';
import {MarkdownContext} from '@app/features/messaging/components/markdown/renderers/RendererTypes';
import {PersonaBlockButton} from '@app/features/persona/components/PersonaBlockButton';
import {PersonaNameExtras, PersonasPill} from '@app/features/persona/components/PersonasPill';
import pillStyles from '@app/features/persona/components/PersonasPill.module.css';
import {PersonaTag} from '@app/features/persona/components/PersonaTag';
import {PersonaStore} from '@app/features/persona/state/PersonaStore';
import {personaColor} from '@app/features/persona/utils/PersonaColor';
import {openPersonaGallery} from '@app/features/persona/utils/PersonaGalleryOpen';
import {openPersonaOwnerDm} from '@app/features/persona/utils/PersonaOwnerDm';
import {usePersonaImageMenus} from '@app/features/persona/utils/usePersonaImageMenus';
import {usePersonaProfile} from '@app/features/persona/utils/usePersonaProfile';
import Relationships from '@app/features/relationship/state/Relationships';
import {remFromPx} from '@app/features/theme/layout/RemFromPx';
import markupStyles from '@app/features/theme/styles/Markup.module.css';
import {getUserAccentColor} from '@app/features/theme/utils/AccentColorUtils';
import * as ColorUtils from '@app/features/theme/utils/ColorUtils';
import {Button} from '@app/features/ui/button/Button';
import * as ModalCommands from '@app/features/ui/commands/ModalCommands';
import {modal} from '@app/features/ui/commands/ModalCommands';
import {Avatar} from '@app/features/ui/components/Avatar';
import FocusRing from '@app/features/ui/focus_ring/FocusRing';
import FocusRingScope from '@app/features/ui/focus_ring/FocusRingScope';
import * as UserProfileCommands from '@app/features/user/commands/UserProfileCommands';
import {ImportedConversationFooter} from '@app/features/user/components/ForkImportedConversationButton';
import {ImportedTag} from '@app/features/user/components/ForkImportedTag';
import popoutStyles from '@app/features/user/components/popouts/UserProfilePopout.module.css';
import sharedStyles from '@app/features/user/components/popouts/UserProfileShared.module.css';
import {ProfileCardBanner} from '@app/features/user/components/profile/profile_card/ProfileCardBanner';
import {ProfileCardContent} from '@app/features/user/components/profile/profile_card/ProfileCardContent';
import {ProfileCardFooter} from '@app/features/user/components/profile/profile_card/ProfileCardFooter';
import {ProfileCardLayout} from '@app/features/user/components/profile/profile_card/ProfileCardLayout';
import {ProfileCardUserInfo} from '@app/features/user/components/profile/profile_card/ProfileCardUserInfo';
import {PROFILE_POPOUT_GEOMETRY_STYLE} from '@app/features/user/constants/UserProfileSurfaceGeometry';
import type {User} from '@app/features/user/models/User';
import Users from '@app/features/user/state/Users';
import * as AvatarUtils from '@app/features/user/utils/AvatarUtils';
import {isImportedPlaceholder} from '@app/features/user/utils/ForkImportedUser';
import * as NicknameUtils from '@app/features/user/utils/NicknameUtils';
import {DEFAULT_ACCENT_COLOR} from '@fluxer/constants/src/AppConstants';
import type {MessageSubprofileResponse} from '@fluxer/schema/src/domains/persona/PersonaSchemas';
import {Trans, useLingui} from '@lingui/react/macro';
import {CaretRightIcon, ChatTeardropIcon, PencilIcon} from '@phosphor-icons/react';
import {clsx} from 'clsx';
import {observer} from 'mobx-react-lite';
import type React from 'react';
import {useCallback, useMemo, useRef} from 'react';
import styles from './PersonaProfilePopout.module.css';

export interface PersonaProfilePopoutProps {
	popoutKey?: string | number;
	subprofile: MessageSubprofileResponse;
	user: User;
	guildId?: string;
	guildMember?: GuildMember | null;
	onClose?: () => void;
}

export const PersonaProfilePopout: React.FC<PersonaProfilePopoutProps> = observer(
	({subprofile, user, guildId, guildMember, onClose}) => {
		const {i18n} = useLingui();
		const popoutContainerRef = useRef<HTMLDivElement | null>(null);
		const currentUserId = Authentication.currentUserId ?? Users.currentUser?.id;
		const isCurrentUser = Boolean(currentUserId && user?.id && user.id === currentUserId);
		const localPersona = isCurrentUser ? (PersonaStore.personas.find((p) => p.id === subprofile.id) ?? null) : null;

		const {profile, isLoading, isPrivate} = usePersonaProfile(user.id, subprofile.id, localPersona);

		// Pronouns are part of the profile, not of the persona beside a message.
		const effectivePronouns = profile?.pronouns ?? null;
		const effectiveDisplayTagText = isCurrentUser ? PersonaStore.displayTagText : (subprofile.display_tag_text ?? null);
		const effectiveDisplayTagIcon = isCurrentUser ? PersonaStore.displayTagIcon : (subprofile.display_tag_icon ?? null);
		// The bio and banner are the profile's, and the profile comes from the server for this viewer.
		const effectiveBio = profile?.bio ?? null;
		const rawBanner = profile?.banner_hash ?? null;
		const effectiveBannerUrl = useMemo(() => {
			return AvatarUtils.getPersonaBannerURL({userId: user.id, banner: rawBanner});
		}, [user.id, rawBanner]);

		const resolvedGuildMember = guildMember ?? (guildId ? GuildMembers.getMember(guildId, user.id) : null);

		const hasCustomPersonaAvatar = Boolean(subprofile.avatar || profile?.avatar_hash);

		const ownColor = personaColor({
			color: subprofile.color ?? profile?.color,
			avatar_color: subprofile.avatar_color ?? profile?.avatar_color,
			avatar: subprofile.avatar || profile?.avatar_hash,
		});

		const accentColor = useMemo(() => {
			if (ownColor != null) {
				return ColorUtils.int2hex(ownColor);
			}
			if (hasCustomPersonaAvatar) {
				if (subprofile.id && /^\d+$/.test(subprofile.id)) {
					try {
						return ColorUtils.int2hex(AvatarUtils.getDefaultAvatarPrimaryColor(subprofile.id));
					} catch {
						// Fall through to DEFAULT_ACCENT_COLOR
					}
				}
				return DEFAULT_ACCENT_COLOR;
			}
			// Persona has no avatar of its own; inherits root account's avatar and color
			return getUserAccentColor(user);
		}, [ownColor, hasCustomPersonaAvatar, subprofile.id, user]);

		const rootDisplayName = useMemo(() => {
			if (resolvedGuildMember?.nick) {
				return NicknameUtils.formatNicknameForStreamerMode(resolvedGuildMember.nick);
			}
			return NicknameUtils.getNickname(user, guildId);
		}, [resolvedGuildMember, user, guildId]);

		const handleOpenRootProfile = useCallback(() => {
			onClose?.();
			UserProfileCommands.openUserProfile(user.id, guildId);
		}, [user.id, guildId, onClose]);

		// The persona's full profile is its page in the account's Personas tab (tyne-chat/tyne#108, #189),
		// expanded over the account's header so it is not squeezed under it (tyne-chat/tyne#702).
		const handleOpenFullProfile = useCallback(() => {
			onClose?.();
			openPersonaGallery(user, {guildId, personaId: subprofile.id, expanded: true});
		}, [user, guildId, subprofile.id, onClose]);

		const handleEditPersona = useCallback(() => {
			onClose?.();
			ModalCommands.push(
				modal(() => (
					<UserSettingsModal
						initialTab="personas"
						initialSubtab={subprofile.id}
						data-flx="persona.persona-profile-popout.user-settings-modal"
					/>
				)),
			);
		}, [subprofile.id, onClose]);

		const handleMessage = useCallback(async () => {
			try {
				onClose?.();
				await PrivateChannelCommands.openDMChannel(user.id);
			} catch {
				// Handled in platform transport
			}
		}, [user.id, onClose]);

		// A blocked account's persona says Open DM and asks first (tyne-chat/tyne#1233).
		const isOwnerBlocked = Relationships.isBlocked(user.id);
		const handleMessageClick = () =>
			openPersonaOwnerDm(
				i18n,
				user.id,
				rootDisplayName,
				handleMessage,
				'persona.persona-profile-popout.open-blocked-dm.confirm-modal',
			);

		const [cardHoverRef, isCardHovering] = useHover();

		const personaAvatarUrl = useMemo(() => {
			return subprofile.avatar
				? AvatarUtils.getPersonaAvatarURL({userId: user.id, avatar: subprofile.avatar}, false)
				: AvatarUtils.getUserAvatarURL(user, false);
		}, [subprofile.avatar, user]);

		const hoverPersonaAvatarUrl = useMemo(() => {
			return subprofile.avatar
				? AvatarUtils.getPersonaAvatarURL({userId: user.id, avatar: subprofile.avatar}, true)
				: AvatarUtils.getUserAvatarURL(user, true);
		}, [subprofile.avatar, user]);

		const personaBannerUrl = effectiveBannerUrl;
		const {onAvatarContextMenu, onBannerContextMenu} = usePersonaImageMenus({
			user,
			avatarHash: subprofile.avatar,
			bannerHash: rawBanner,
		});
		const hoverPersonaBannerUrl = useMemo(() => {
			return AvatarUtils.getPersonaBannerURL({userId: user.id, banner: rawBanner}, true);
		}, [user.id, rawBanner]);

		return (
			<FocusRingScope containerRef={popoutContainerRef} data-flx="persona.persona-profile-popout.focus-ring-scope">
				<div ref={popoutContainerRef} data-flx="persona.persona-profile-popout.container">
					<ProfileCardLayout
						borderColor={accentColor}
						hoverRef={cardHoverRef}
						className={popoutStyles.profilePopoutCard}
						style={PROFILE_POPOUT_GEOMETRY_STYLE}
						data-flx="persona.persona-profile-popout.profile-card-layout"
					>
						<ProfileCardBanner
							bannerUrl={personaBannerUrl}
							hoverBannerUrl={hoverPersonaBannerUrl}
							bannerColor={accentColor}
							user={user}
							avatarUrl={personaAvatarUrl}
							hoverAvatarUrl={hoverPersonaAvatarUrl}
							disablePresence={true}
							isClickable={false}
							onAvatarContextMenu={onAvatarContextMenu}
							onBannerContextMenu={onBannerContextMenu}
							data-flx="persona.persona-profile-popout.profile-card-banner"
						/>
						<ProfileCardContent data-flx="persona.persona-profile-popout.profile-card-content">
							<ProfileCardUserInfo
								displayName={subprofile.name}
								displayNameClassName={popoutStyles.profileDisplayName}
								user={user}
								pronouns={effectivePronouns}
								showUsername={false}
								isClickable={true}
								onDisplayNameClick={handleOpenFullProfile}
								personaNameExtras={
									<PersonaNameExtras data-flx="persona.persona-profile-popout.name-extras">
										{isImportedPlaceholder(user) && (
											<ImportedTag data-flx="persona.persona-profile-popout.imported-tag" />
										)}
										{effectiveDisplayTagText || effectiveDisplayTagIcon ? (
											<PersonaTag
												subprofile={{
													...subprofile,
													display_tag_text: effectiveDisplayTagText,
													display_tag_icon: effectiveDisplayTagIcon,
												}}
												rootUser={user}
												isHovering={isCardHovering}
												guildId={guildId}
												onBeforeOpenProfile={onClose}
												className={pillStyles.tag}
												data-flx="persona.persona-profile-popout.persona-tag"
											/>
										) : null}
										<PersonasPill
											user={user}
											guildId={guildId}
											onBeforeOpen={onClose}
											data-flx="persona.persona-profile-popout.personas-pill"
										/>
									</PersonaNameExtras>
								}
								data-flx="persona.persona-profile-popout.profile-card-user-info"
							/>
							{isLoading ? (
								<section
									className={sharedStyles.bioContainer}
									data-flx="persona.persona-profile-popout.bio-container-loading"
								>
									<div
										style={{display: 'flex', flexDirection: 'column', gap: remFromPx(6), padding: '0.25rem 0'}}
										data-flx="persona.persona-profile-popout.div"
									>
										<div
											className={skeletonStyles.skeleton}
											style={{width: '75%', height: remFromPx(12), borderRadius: remFromPx(4)}}
											data-flx="persona.persona-profile-popout.div--2"
										/>
										<div
											className={skeletonStyles.skeleton}
											style={{width: '90%', height: remFromPx(12), borderRadius: remFromPx(4)}}
											data-flx="persona.persona-profile-popout.div--3"
										/>
										<div
											className={skeletonStyles.skeleton}
											style={{width: '50%', height: remFromPx(12), borderRadius: remFromPx(4)}}
											data-flx="persona.persona-profile-popout.div--4"
										/>
									</div>
								</section>
							) : null}
							{!isLoading && isPrivate ? (
								<section
									className={sharedStyles.bioContainer}
									data-flx="persona.persona-profile-popout.bio-container-private"
								>
									<div className={styles.privateNotice} data-flx="persona.persona-profile-popout.private-notice">
										<Trans>This persona’s profile is private.</Trans>
									</div>
								</section>
							) : null}
							{!isLoading && !isPrivate && effectiveBio ? (
								<section className={sharedStyles.bioContainer} data-flx="persona.persona-profile-popout.bio-container">
									<div
										className={clsx(
											markupStyles.markup,
											markupStyles.bio,
											markupStyles.mutedSpoilerContext,
											styles.bioContent,
										)}
										data-flx="persona.persona-profile-popout.bio-content"
									>
										<SafeMarkdown
											content={effectiveBio}
											options={{context: MarkdownContext.RESTRICTED_USER_BIO, guildId}}
											data-flx="persona.persona-profile-popout.safe-markdown"
										/>
									</div>
								</section>
							) : null}
							<div
								className={sharedStyles.connectionsCompactSeparator}
								data-flx="persona.persona-profile-popout.separator"
							/>
							<div
								className={sharedStyles.connectionsContainer}
								data-flx="persona.persona-profile-popout.root-account-section"
							>
								<div
									className={sharedStyles.connectionsTitle}
									data-flx="persona.persona-profile-popout.root-account-title"
								>
									<Trans>Main account</Trans>
								</div>
								<FocusRing offset={-2} data-flx="persona.persona-profile-popout.root-account-focus-ring">
									<button
										type="button"
										className={clsx(sharedStyles.connectionCard, styles.rootAccountButton)}
										onClick={handleOpenRootProfile}
										data-flx="persona.persona-profile-popout.root-account-button"
									>
										<Avatar
											user={user}
											size={32}
											className={styles.rootAccountAvatar}
											data-flx="persona.persona-profile-popout.root-account-avatar"
										/>
										<div className={styles.rootAccountInfo} data-flx="persona.persona-profile-popout.root-account-info">
											<span className={sharedStyles.connectionCardName} data-flx="persona.persona-profile-popout.span">
												{rootDisplayName}
											</span>
											<span
												className={styles.rootAccountUsername}
												data-flx="persona.persona-profile-popout.root-account-username"
											>
												@{user.username}
											</span>
										</div>
										<CaretRightIcon
											size={16}
											className={styles.rootAccountChevron}
											data-flx="persona.persona-profile-popout.root-account-chevron"
										/>
									</button>
								</FocusRing>
							</div>
						</ProfileCardContent>
						{/* A placeholder's persona: Open DM for its imported conversation, or no footer (tyne-chat/tyne#696). */}
						{!isCurrentUser && isImportedPlaceholder(user) ? (
							<ImportedConversationFooter
								user={user}
								onOpen={() => void handleMessage()}
								data-flx="persona.persona-profile-popout.imported-conversation-footer"
							/>
						) : (
							<ProfileCardFooter data-flx="persona.persona-profile-popout.profile-card-footer">
								{isCurrentUser ? (
									<Button
										small={true}
										fitContainer={true}
										leftIcon={
											<PencilIcon
												className={popoutStyles.iconSmall}
												data-flx="persona.persona-profile-popout.pencil-icon"
											/>
										}
										onClick={handleEditPersona}
										data-flx="persona.persona-profile-popout.button.edit-persona"
									>
										<Trans>Edit persona</Trans>
									</Button>
								) : (
									!isImportedPlaceholder(user) && (
										<div className={styles.footerActions} data-flx="persona.persona-profile-popout.footer-actions">
											<Button
												small={true}
												fitContainer={true}
												leftIcon={
													<ChatTeardropIcon
														className={popoutStyles.iconSmall}
														data-flx="persona.persona-profile-popout.chat-teardrop-icon"
													/>
												}
												onClick={handleMessageClick}
												data-flx="persona.persona-profile-popout.button.message"
											>
												{isOwnerBlocked ? i18n._(OPEN_DM_DESCRIPTOR) : <Trans>Message</Trans>}
											</Button>
											{/* Block this persona alone, beside Message (tyne-chat/tyne#921). */}
											<PersonaBlockButton
												userId={user.id}
												personaId={subprofile.id}
												personaName={subprofile.name}
												ownerName={NicknameUtils.getNickname(user, guildId ?? null)}
												onBeforeConfirm={onClose}
												fitContainer={true}
												iconClassName={popoutStyles.iconSmall}
												data-flx="persona.persona-profile-popout.button.block"
											/>
										</div>
									)
								)}
							</ProfileCardFooter>
						)}
					</ProfileCardLayout>
				</div>
			</FocusRingScope>
		);
	},
);
