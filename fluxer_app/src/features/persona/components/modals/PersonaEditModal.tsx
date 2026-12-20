// SPDX-License-Identifier: AGPL-3.0-or-later

import Accessibility from '@app/features/accessibility/state/Accessibility';
import {ConfirmModal} from '@app/features/app/components/dialogs/ConfirmModal';
import * as Modal from '@app/features/app/components/dialogs/Modal';
import {EmojiPickerPopout} from '@app/features/emoji/components/popouts/EmojiPickerPopout';
import type {FlatEmoji} from '@app/features/emoji/types/EmojiTypes';
import {
	CANCEL_DESCRIPTOR,
	CLOSE_DESCRIPTOR,
	CREATE_DESCRIPTOR,
} from '@app/features/i18n/utils/CommonMessageDescriptors';
import {SafeMarkdown} from '@app/features/messaging/components/markdown';
import {MarkdownContext} from '@app/features/messaging/components/markdown/renderers/RendererTypes';
import {toReactionEmoji, useEmojiURL} from '@app/features/messaging/utils/ReactionUtils';
import {PERSONA_EDIT_DRAFTS_STORAGE_KEY} from '@app/features/platform/state/ForkPersistentStorageKeys';
import {onBeforeAppStorageScopeChange} from '@app/features/platform/state/PersistentStorage';
import {ComponentBus} from '@app/features/platform/utils/ComponentBus';
import {awaitHydration, flushPendingPersistWrites} from '@app/features/platform/utils/MobXPersistence';
import {remFromPx} from '@app/features/theme/layout/RemFromPx';
import markupStyles from '@app/features/theme/styles/Markup.module.css';
import * as ColorUtils from '@app/features/theme/utils/ColorUtils';
import {CopyIcon} from '@app/features/ui/action_menu/ContextMenuIcons';
import {Button} from '@app/features/ui/button/Button';
import * as ModalCommands from '@app/features/ui/commands/ModalCommands';
import {modal} from '@app/features/ui/commands/ModalCommands';
import * as ToastCommands from '@app/features/ui/commands/ToastCommands';
import {Avatar} from '@app/features/ui/components/Avatar';
import {Input, Textarea} from '@app/features/ui/components/form/FormInput';
import {Switch} from '@app/features/ui/components/form/FormSwitch';
import {useTextOverflow} from '@app/features/ui/hooks/useTextOverflow';
import {Popout} from '@app/features/ui/popover/PopoverPopout';
import {type SegmentedTab, SegmentedTabs} from '@app/features/ui/segmented_tabs/SegmentedTabs';
import {Tooltip} from '@app/features/ui/tooltip/Tooltip';
import {confirmDiscardChanges} from '@app/features/ui/unsaved_changes/ForkDiscardChangesModal';
import {useModalCloseGuard} from '@app/features/ui/unsaved_changes/useModalCloseGuard';
import {AccentColorPicker} from '@app/features/user/components/modals/tabs/my_profile_tab/AccentColorPicker';
import {AvatarUploader} from '@app/features/user/components/modals/tabs/my_profile_tab/AvatarUploader';
import {BannerUploader} from '@app/features/user/components/modals/tabs/my_profile_tab/BannerUploader';
import popoutStyles from '@app/features/user/components/popouts/UserProfilePopout.module.css';
import sharedStyles from '@app/features/user/components/popouts/UserProfileShared.module.css';
import {ProfileCardBanner} from '@app/features/user/components/profile/profile_card/ProfileCardBanner';
import {ProfileCardContent} from '@app/features/user/components/profile/profile_card/ProfileCardContent';
import {ProfileCardLayout} from '@app/features/user/components/profile/profile_card/ProfileCardLayout';
import {ProfileCardUserInfo} from '@app/features/user/components/profile/profile_card/ProfileCardUserInfo';
import {PROFILE_POPOUT_GEOMETRY_STYLE} from '@app/features/user/constants/UserProfileSurfaceGeometry';
import Users from '@app/features/user/state/Users';
import * as AvatarUtils from '@app/features/user/utils/AvatarUtils';
import {getRelativeDateString} from '@app/features/user/utils/DateFormatting';
import {
	MAX_SIGNATURE_EMOJIS_PER_PERSONA,
	type PersonaUpdateRequest,
	type PersonaVisibility,
	type SignatureEmoji,
} from '@fluxer/schema/src/domains/persona/PersonaApiSchemas';
import {
	effectiveMentionableBy,
	type PersonaMentionableBy,
} from '@fluxer/schema/src/domains/persona/PersonaMentionableBy';
import {
	normalizePersonaAliases,
	PERSONA_ALIAS_MAX_LENGTH,
	PERSONA_ALIASES_MAX,
} from '@fluxer/schema/src/domains/persona/PersonaNameSearch';
import type {I18n} from '@lingui/core';
import {msg} from '@lingui/core/macro';
import {Trans, useLingui} from '@lingui/react/macro';
import {Info, Plus, Trash, X} from '@phosphor-icons/react';
import {clsx} from 'clsx';
import {AnimatePresence, motion} from 'framer-motion';
import {observer} from 'mobx-react-lite';
import type React from 'react';
import {useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState} from 'react';
import * as PersonaCommands from '../../commands/PersonaCommands';
import * as PersonaGroupCommands from '../../commands/PersonaGroupCommands';
import {PersonaEditDrafts} from '../../state/PersonaEditDrafts';
import {PersonaGroups} from '../../state/PersonaGroups';
import {type Persona, PersonaStore} from '../../state/PersonaStore';
import {pasteLinkOverSelection} from '../../utils/PersonaBioLinkPaste';
import {duplicatePersonaName} from '../../utils/PersonaDuplicate';
import {mergeEditDraft, sameValue} from '../../utils/PersonaEditDraftMerge';
import {groupEditChanges, hasGroupEdits, type PersonaGroupEdits, shownGroupIds} from '../../utils/PersonaGroupEdits';
import {GROUPS_CHANGE_FAILED_DESCRIPTOR} from '../../utils/PersonaGroupMessages';
import {PersonaTag} from '../PersonaTag';
import styles from './PersonaEditModal.module.css';
import {PersonaGroupsField} from './PersonaGroupsField';

const NEW_PERSONA_DESCRIPTOR = msg({
	message: 'New Persona',
	comment: 'Title for new persona modal',
});
const COPY_OF_PERSONA_DESCRIPTOR = msg({
	message: 'Copy of {name}',
	comment:
		'Shown at the top of the editor for a new persona that starts as a copy of another; name is the persona it was copied from. Nothing is created until the person presses Create.',
});
const EDIT_PERSONA_DESCRIPTOR = msg({
	message: 'Edit Persona',
	comment: 'Title for edit persona modal',
});
const PERSONA_UPDATED_DESCRIPTOR = msg({
	message: 'Persona updated',
	comment: 'Toast when persona is updated',
});
const PERSONA_CREATED_DESCRIPTOR = msg({
	message: 'Persona created',
	comment: 'Toast when persona is created',
});
const FAILED_TO_SAVE_PERSONA_DESCRIPTOR = msg({
	message: 'Failed to save persona',
	comment: 'Toast when persona save fails',
});
const PERSONA_DELETED_DESCRIPTOR = msg({
	message: 'Persona deleted',
	comment: 'Toast when persona is deleted',
});
const FAILED_TO_DELETE_PERSONA_DESCRIPTOR = msg({
	message: 'Failed to delete persona',
	comment: 'Toast when persona deletion fails',
});
const VISIBILITY_UNLISTED_DESCRIPTOR = msg({
	message: 'Unlisted',
	comment: 'Persona visibility unlisted',
});
const VISIBILITY_PUBLIC_DESCRIPTOR = msg({
	message: 'Public',
	// A persona's, in the persona's grammatical gender; upstream's 'Public' is a poll's (tyne-chat/tyne#1238).
	context: 'persona-visibility',
	comment: 'Persona visibility public',
});
const VISIBILITY_PRIVATE_DESCRIPTOR = msg({
	message: 'Private',
	comment: 'Persona visibility private',
});
const VISIBILITY_UNLISTED_DESC = msg({
	message:
		'Profile cards are accessible only when clicking on messages sent by this persona. Not listed in your public persona list.',
	comment: 'Helper description for unlisted persona visibility',
});
const VISIBILITY_PUBLIC_DESC = msg({
	message:
		'Profile cards are accessible when clicking on messages and visible in your public personas list to friends and mutual servers.',
	comment: 'Helper description for public persona visibility',
});
const VISIBILITY_PRIVATE_DESC = msg({
	message: 'Only visible to you. Others cannot view this persona’s full bio or profile details.',
	comment: 'Helper description for private persona visibility',
});
const NAME_PLACEHOLDER_DESCRIPTOR = msg({
	message: 'e.g. Alice',
	comment: 'Placeholder for persona name',
});
const ALIAS_ARIA_DESCRIPTOR = msg({
	message: 'Alias',
	comment:
		'Accessible name of one alias field in the persona editor: another name, never shown, that finds the persona when searching or mentioning it.',
});
const REMOVE_ALIAS_ARIA_DESCRIPTOR = msg({
	message: 'Remove alias',
	comment: 'Accessible name of the button that removes one alias of a persona in the persona editor.',
});
const PRONOUNS_PLACEHOLDER_DESCRIPTOR = msg({
	message: 'e.g. she/her',
	comment: 'Placeholder for persona pronouns',
});
const AUTO_TAG_DISABLED_LABEL_DESCRIPTOR = msg({
	message: "Don't match this persona's tags",
	comment: 'Switch in the persona editor. When on, typing one of the persona tags does not switch to this persona.',
});
const AUTO_TAG_DISABLED_DESCRIPTION_DESCRIPTOR = msg({
	message: "Typing one of these tags won't switch to this persona. The tag is sent as written.",
	comment: "Explanation under the persona editor's switch for not matching a persona's tags.",
});
const BIO_PLACEHOLDER_DESCRIPTOR = msg({
	message: 'Tell us about this persona...',
	comment: 'Placeholder for persona bio',
});
const PREFIX_PLACEHOLDER_DESCRIPTOR = msg({
	message: 'Prefix (e.g. [)',
	comment: 'Placeholder for persona tag prefix',
});
const SUFFIX_PLACEHOLDER_DESCRIPTOR = msg({
	message: 'Suffix (e.g. ])',
	comment: 'Placeholder for persona tag suffix',
});
const REMOVE_TAG_PAIR_ARIA_DESCRIPTOR = msg({
	message: 'Remove tag pair',
	comment: 'Aria label for removing a tag pair',
});
const DELETE_PERSONA_ARIA_DESCRIPTOR = msg({
	message: 'Delete persona',
	comment: 'Aria label for deleting persona',
});
const MENTIONABLE_BY_EVERYONE_DESCRIPTOR = msg({
	message: 'Everyone',
	comment: 'Persona setting "Allow mentions by": everyone gets this persona in mention and search suggestions',
});
const MENTIONABLE_BY_SELF_DESCRIPTOR = msg({
	message: 'Only you',
	comment:
		'Persona setting "Allow mentions by": only the persona owner\'s account gets it in mention and search suggestions',
});
const MENTIONABLE_BY_NOBODY_DESCRIPTOR = msg({
	message: 'Nobody',
	comment:
		'Persona setting "Allow mentions by": nobody gets this persona in mention and search suggestions, not even its owner',
});
const MENTIONABLE_BY_EVERYONE_DESC = msg({
	message: 'Anyone can find this persona when typing @ or searching.',
	comment: 'Helper text under "Allow mentions by" when Everyone is chosen',
});
const MENTIONABLE_BY_SELF_DESC = msg({
	message: 'Only your account finds it when typing @ or searching.',
	comment: 'Helper text under "Allow mentions by" when Only you is chosen',
});
const MENTIONABLE_BY_NOBODY_DESC = msg({
	message:
		'Left out of @ suggestions and search filters, yours too. It can still speak, and its profile follows Visibility.',
	comment:
		'Helper text under "Allow mentions by" when Nobody is chosen; for copies of other people\'s personas. Visibility is the setting above it',
});
const MENTIONABLE_BY_FOLLOWS_DESC = msg({
	message: 'Follows Visibility until you choose.',
	comment:
		'Added to the helper text under "Allow mentions by" while the persona has no choice of its own: a private persona is then only for you, any other for everyone',
});
const MENTIONABLE_BY_FOLLOW_VISIBILITY_DESCRIPTOR = msg({
	message: 'Follow Visibility',
	comment: 'Small button under "Allow mentions by" that drops the choice, so the setting follows Visibility again',
});
const MENTIONABLE_BY_ARIA_DESCRIPTOR = msg({
	message: 'Who gets this persona in mention suggestions',
	comment: 'Aria label for the persona "Allow mentions by" tabs',
});
const PERSONA_VISIBILITY_ARIA_DESCRIPTOR = msg({
	message: 'Persona visibility',
	comment: 'Aria label for persona visibility tabs',
});
const DUPLICATE_TAG_PAIR_DESCRIPTOR = msg({
	message: 'Duplicate tag pair on this persona',
	comment: 'Validation error when tag pair is duplicated within the same persona',
});
const TAG_PAIR_IN_USE_DESCRIPTOR = msg({
	message: 'Tag pair already in use by persona "{name}"',
	comment: 'Validation error when tag pair is already used by another persona',
});
const DUPLICATE_TAG_PAIR_TOAST_DESCRIPTOR = msg({
	message: 'Duplicate tag pair "{tag}" cannot be listed more than once on the same persona',
	comment: 'Toast when saving a persona whose tag pair {tag} (such as "a:text") is listed twice',
});
const TAG_PAIR_IN_USE_TOAST_DESCRIPTOR = msg({
	message: 'Tag pair "{tag}" is already in use by persona "{name}"',
	comment: 'Toast when saving a persona whose tag pair {tag} (such as "a:text") another persona {name} already uses',
});
const AVATAR_UPLOAD_FAILED_DESCRIPTOR = msg({
	message: 'Failed to upload avatar image to server',
	comment: 'Toast when uploading a persona avatar fails',
});
const BANNER_UPLOAD_FAILED_DESCRIPTOR = msg({
	message: 'Failed to upload banner image to server',
	comment: 'Toast when uploading a persona banner fails',
});
const PERSONA_NAME_EMPTY_DESCRIPTOR = msg({
	message: 'Persona name cannot be empty',
	comment: 'Toast when saving a persona without a name',
});
const FIX_TAG_ERRORS_DESCRIPTOR = msg({
	message: 'Please fix tag errors before saving',
	comment: 'Toast when saving a persona whose tag pairs have errors',
});
const TOO_MANY_TAGS_DESCRIPTOR = msg({
	message: 'A persona can have at most 5 tags',
	comment: 'Toast when saving a persona with more than five tag pairs',
});
const TAG_EXAMPLE_TEXT_DESCRIPTOR = msg({
	message: 'text',
	comment: 'Stands for the message text between a tag pair\'s prefix and suffix inputs, as in "a:text"',
});
const PERSONA_NAME_FALLBACK_DESCRIPTOR = msg({
	message: 'Persona',
	comment: 'Name shown in the persona preview card before a name is entered',
});
const SIGNATURE_EMOJI_IN_USE_DESCRIPTOR = msg({
	message: 'Signature emoji already in use by persona "{name}"',
	comment: 'Validation error when signature emoji is already used by another persona',
});
const DUPLICATE_SIGNATURE_EMOJI_DESCRIPTOR = msg({
	message: 'This emoji is already added as a signature emoji',
	comment: 'Validation error when signature emoji is duplicated within the same persona',
});
/** Unsaved edits are written to this device's storage this long after the last change. */
const PERSONA_DRAFT_SAVE_DELAY_MS = 400;

const RESTORED_DRAFT_DESCRIPTOR = msg({
	message: 'Restored unsaved changes ({time}).',
	comment:
		"Persona editor's bar after it brought back edits that were not saved before the editor closed. {time} says when they were last edited, such as 'Today at 3:12 PM'.",
});
const RESTORED_DRAFT_WITHOUT_PICTURES_DESCRIPTOR = msg({
	message: 'Restored unsaved changes ({time}), without the new pictures.',
	comment:
		"Persona editor's bar after it brought back edits that were not saved, except newly picked avatar or banner pictures, which are not kept. {time} says when they were last edited, such as 'Today at 3:12 PM'.",
});
const SIGNATURE_EMOJIS_LIMIT_DESCRIPTOR = msg({
	message: 'Maximum {max} signature emojis allowed per persona',
	comment: 'Validation error when signature emoji limit is reached',
});
const REMOVE_SIGNATURE_EMOJI_ARIA = msg({
	message: 'Remove signature emoji',
	comment: 'Aria label for removing signature emoji',
});

const getVisibilityTabs = (i18n: I18n): Array<SegmentedTab<PersonaVisibility>> => [
	{id: 'unlisted', label: i18n._(VISIBILITY_UNLISTED_DESCRIPTOR)},
	{id: 'public', label: i18n._(VISIBILITY_PUBLIC_DESCRIPTOR)},
	{id: 'private', label: i18n._(VISIBILITY_PRIVATE_DESCRIPTOR)},
];

const getMentionableByTabs = (i18n: I18n): Array<SegmentedTab<PersonaMentionableBy>> => [
	{id: 'everyone', label: i18n._(MENTIONABLE_BY_EVERYONE_DESCRIPTOR)},
	{id: 'self', label: i18n._(MENTIONABLE_BY_SELF_DESCRIPTOR)},
	{id: 'nobody', label: i18n._(MENTIONABLE_BY_NOBODY_DESCRIPTOR)},
];

const getMentionableByDescriptions = (i18n: I18n): Record<PersonaMentionableBy, string> => ({
	everyone: i18n._(MENTIONABLE_BY_EVERYONE_DESC),
	self: i18n._(MENTIONABLE_BY_SELF_DESC),
	nobody: i18n._(MENTIONABLE_BY_NOBODY_DESC),
});

const getVisibilityDescriptions = (i18n: I18n): Record<PersonaVisibility, string> => ({
	unlisted: i18n._(VISIBILITY_UNLISTED_DESC),
	public: i18n._(VISIBILITY_PUBLIC_DESC),
	private: i18n._(VISIBILITY_PRIVATE_DESC),
});

const SignatureEmojiChip: React.FC<{
	emoji: SignatureEmoji;
	onRemove: () => void;
}> = ({emoji, onRemove}) => {
	const {i18n} = useLingui();
	const emojiUrl = useEmojiURL({
		emoji: {
			id: emoji.id ?? null,
			name: emoji.name,
			animated: Boolean(emoji.animated),
		},
	});

	return (
		<div
			className={styles.signatureEmojiChip}
			data-flx="persona.persona-edit-modal.signature-emoji-chip.signature-emoji-chip"
		>
			{emojiUrl ? (
				<img
					src={emojiUrl}
					alt={emoji.name}
					className={styles.signatureEmojiImg}
					data-flx="persona.persona-edit-modal.signature-emoji-chip.signature-emoji-img"
				/>
			) : (
				<span data-flx="persona.persona-edit-modal.signature-emoji-chip.span">{emoji.name}</span>
			)}
			<span data-flx="persona.persona-edit-modal.signature-emoji-chip.span--2">{emoji.name}</span>
			<button
				type="button"
				className={styles.signatureEmojiRemove}
				onClick={onRemove}
				aria-label={i18n._(REMOVE_SIGNATURE_EMOJI_ARIA)}
				data-flx="persona.persona-edit-modal.signature-emoji-chip.signature-emoji-remove.button"
			>
				<X size={remFromPx(12)} weight="bold" data-flx="persona.persona-edit-modal.signature-emoji-chip.x" />
			</button>
		</div>
	);
};

function signatureEmojisEqual(a: ReadonlyArray<SignatureEmoji>, b: ReadonlyArray<SignatureEmoji>): boolean {
	if (a.length !== b.length) return false;
	for (let i = 0; i < a.length; i++) {
		const left = a[i];
		const right = b[i];
		if (left.id !== right.id || left.name !== right.name) return false;
	}
	return true;
}

interface PersonaFormState {
	id?: string;
	name: string;
	/** Other names to find the persona by, one per row (tyne-chat/tyne#707). */
	aliases: Array<string>;
	pronouns: string;
	avatarHash: string;
	avatarColor?: number | null;
	bannerHash: string;
	accentColor: number | null;
	bio: string;
	visibility: PersonaVisibility;
	/** Who gets it in mention suggestions (tyne-chat/tyne#652); null follows visibility until chosen. */
	mentionableBy: PersonaMentionableBy | null;
	tags: Array<{prefix: string; suffix: string}>;
	autoTagDisabled: boolean;
	signatureEmojis: Array<SignatureEmoji>;
	/** A picked image, as a data URL, not stored yet: Save uploads it first, Reset drops it. */
	pendingAvatar: string | null;
	pendingBanner: string | null;
	/** The groups ticked or unticked here (tyne-chat/tyne#829), sent with Save in a request of their own. */
	groupEdits: PersonaGroupEdits;
}

// The field grows with its text up to here, and can be dragged to any height up to here.
const BIO_MAX_ROWS = 30;

/** A persona's aliases as editor rows: one empty row when it has none. */
const aliasRows = (aliases: ReadonlyArray<string> | undefined): Array<string> =>
	aliases && aliases.length > 0 ? [...aliases] : [''];

const sameAliases = (a: ReadonlyArray<string>, b: ReadonlyArray<string>): boolean => {
	const left = normalizePersonaAliases(a);
	const right = normalizePersonaAliases(b);
	return left.length === right.length && left.every((alias, i) => alias === right[i]);
};

const emptyFormState = (): PersonaFormState => ({
	name: '',
	aliases: [''],
	pronouns: '',
	avatarHash: '',
	avatarColor: null,
	bannerHash: '',
	accentColor: null,
	bio: '',
	visibility: 'unlisted',
	mentionableBy: null,
	tags: [{prefix: '', suffix: ''}],
	autoTagDisabled: false,
	signatureEmojis: [],
	pendingAvatar: null,
	pendingBanner: null,
	groupEdits: {},
});

/**
 * A new persona that starts as a copy of `source` (tyne-chat/tyne#599): its pictures (the same stored
 * files), colours, pronouns, bio, visibility, mention setting, groups and tag matching, under a
 * numbered name. Tags and signature emojis start empty, since each belongs to one persona.
 */
const copyFormState = (source: Persona, personas: ReadonlyArray<Persona>): PersonaFormState => ({
	...emptyFormState(),
	name: duplicatePersonaName(
		source.name,
		personas.map((p) => p.name),
	),
	aliases: aliasRows(source.aliases),
	pronouns: source.pronouns ?? '',
	avatarHash: source.avatar_hash ?? '',
	avatarColor: source.avatar_color ?? null,
	bannerHash: source.banner_hash ?? '',
	accentColor: source.color ?? null,
	bio: source.bio ?? '',
	visibility: source.visibility ?? 'unlisted',
	mentionableBy: source.mentionable_by ?? null,
	autoTagDisabled: source.auto_tag_disabled ?? false,
	groupEdits: Object.fromEntries(PersonaGroups.groupIdsOf(source.id).map((groupId) => [groupId, true])),
});

function normalizeTag(tag: {prefix?: string | null; suffix?: string | null}) {
	return {
		prefix: (tag.prefix ?? '').trim(),
		suffix: (tag.suffix ?? '').trim(),
	};
}

// A JSON pair, so no prefix or suffix can be read as part of the other.
function getTagKey(tag: {prefix: string; suffix: string}) {
	return JSON.stringify([tag.prefix, tag.suffix]);
}

function formatTagDisplay(tag: {prefix: string; suffix: string}, text: string): string {
	if (tag.prefix && tag.suffix) return `${tag.prefix}${text}${tag.suffix}`;
	if (tag.prefix) return `${tag.prefix}${text}`;
	if (tag.suffix) return `${text}${tag.suffix}`;
	return '';
}

/** Whether the persona's own fields differ from where the editor started: the saved persona, or a copy as it opened. */
/** A persona field as the editor saves it: the avatar goes with its colour, the tags as one list. */
type PersonaFormField =
	| 'name'
	| 'aliases'
	| 'pronouns'
	| 'avatar'
	| 'banner'
	| 'accentColor'
	| 'bio'
	| 'visibility'
	| 'mentionableBy'
	| 'autoTagDisabled'
	| 'signatureEmojis'
	| 'tags';

/**
 * The persona's fields this editor changed against the form it opened with. Save sends only these:
 * the others may have been changed in another window or on another device since, and sending them
 * as they were would put those changes back (tyne-chat/tyne#1268).
 */
function changedPersonaFields(formData: PersonaFormState, initial: PersonaFormState): Set<PersonaFormField> {
	const changed = new Set<PersonaFormField>();
	if (formData.name.trim() !== initial.name.trim()) changed.add('name');
	if (!sameAliases(formData.aliases, initial.aliases)) changed.add('aliases');
	if (formData.pronouns.trim() !== initial.pronouns.trim()) changed.add('pronouns');
	if (formData.avatarHash !== initial.avatarHash || formData.pendingAvatar !== null) changed.add('avatar');
	if (formData.bannerHash !== initial.bannerHash || formData.pendingBanner !== null) changed.add('banner');
	if (formData.accentColor !== initial.accentColor) changed.add('accentColor');
	if (formData.bio.trim() !== initial.bio.trim()) changed.add('bio');
	if (formData.visibility !== initial.visibility) changed.add('visibility');
	if (formData.mentionableBy !== initial.mentionableBy) changed.add('mentionableBy');
	if (formData.autoTagDisabled !== initial.autoTagDisabled) changed.add('autoTagDisabled');
	if (!signatureEmojisEqual(formData.signatureEmojis, initial.signatureEmojis)) changed.add('signatureEmojis');

	const formTags = formData.tags.map(normalizeTag).filter((t) => t.prefix || t.suffix);
	const initTags = initial.tags.map(normalizeTag).filter((t) => t.prefix || t.suffix);
	if (
		formTags.length !== initTags.length ||
		formTags.some((tag, i) => tag.prefix !== initTags[i].prefix || tag.suffix !== initTags[i].suffix)
	) {
		changed.add('tags');
	}
	return changed;
}

function fieldsDifferFrom(formData: PersonaFormState, initial: PersonaFormState): boolean {
	return changedPersonaFields(formData, initial).size > 0;
}

/** Which draft an editor keeps (tyne-chat/tyne#1267): a persona's, a copy of a persona's, or a new persona's. */
function personaDraftKey(persona: Persona | null | undefined, copyOf: Persona | null | undefined): string {
	if (copyOf) return `copy:${copyOf.id}`;
	if (persona) return `persona:${persona.id}`;
	return 'new';
}

export interface PersonaEditModalProps {
	persona?: Persona | null;
	/** Start a new persona as a copy of this one (`openPersonaDuplicateModal`). */
	copyOf?: Persona | null;
	onClose: () => void;
}

export const PersonaEditModal: React.FC<PersonaEditModalProps> = observer(({persona, copyOf, onClose}) => {
	const {i18n} = useLingui();
	const currentUser = Users.currentUser;
	const prefersReducedMotion = Accessibility.useReducedMotion;
	const personas = PersonaStore.personas;

	const tagText = PersonaStore.displayTagText;
	const tagIcon = PersonaStore.displayTagIcon;

	const initialFormState = useMemo<PersonaFormState>(() => {
		// web-safety-ignore[mobx-stale-memo]: initial form copy snapshot is intentionally computed once per copyOf target.
		if (copyOf) return copyFormState(copyOf, PersonaStore.personas);
		if (!persona) return emptyFormState();
		return {
			id: persona.id,
			name: persona.name,
			aliases: aliasRows(persona.aliases),
			pronouns: persona.pronouns ?? '',
			avatarHash: persona.avatar_hash ?? '',
			avatarColor: persona.avatar_color ?? null,
			bannerHash: persona.banner_hash ?? '',
			accentColor: persona.color ?? null,
			bio: persona.bio ?? '',
			visibility: persona.visibility ?? 'unlisted',
			mentionableBy: persona.mentionable_by ?? null,
			tags:
				(persona.persona_tags ?? []).length > 0
					? (persona.persona_tags ?? []).map((t) => ({
							prefix: t.prefix ?? '',
							suffix: t.suffix ?? '',
						}))
					: [{prefix: '', suffix: ''}],
			autoTagDisabled: persona.auto_tag_disabled ?? false,
			signatureEmojis: (persona.signature_emojis ?? []).map((e) => ({
				id: e.id ?? null,
				name: e.name,
				animated: e.animated ?? null,
			})),
			pendingAvatar: null,
			pendingBanner: null,
			groupEdits: {},
		};
	}, [persona, copyOf]);

	const [formData, setFormData] = useState<PersonaFormState>(initialFormState);
	const initialFormStateRef = useRef<PersonaFormState>(initialFormState);
	const [isSubmitting, setIsSubmitting] = useState(false);
	const [flashBanner, setFlashBanner] = useState(false);
	const isCopy = copyOf != null;
	// A copy opens on its name (the modal's initial focus), selected once, so typing replaces "Lyra (2)".
	const nameInputRef = useRef<HTMLInputElement>(null);
	const copyBannerTextRef = useRef<HTMLDivElement>(null);
	const nameSelectedRef = useRef(false);
	const handleNameFocus = useCallback(
		(event: React.FocusEvent<HTMLInputElement>) => {
			if (!isCopy || nameSelectedRef.current) return;
			nameSelectedRef.current = true;
			event.currentTarget.select();
		},
		[isCopy],
	);

	// The flash ends after 300 ms; a timer still pending when the editor closes is cleared, so it
	// never updates a closed editor (tyne-chat/tyne#861).
	const flashTimerRef = useRef<number | null>(null);
	const clearFlashTimer = useCallback(() => {
		if (flashTimerRef.current === null) return;
		window.clearTimeout(flashTimerRef.current);
		flashTimerRef.current = null;
	}, []);
	useEffect(() => clearFlashTimer, [clearFlashTimer]);

	const triggerFlash = useCallback(() => {
		setFlashBanner(true);
		clearFlashTimer();
		flashTimerRef.current = window.setTimeout(() => {
			flashTimerRef.current = null;
			setFlashBanner(false);
		}, 300);
	}, [clearFlashTimer]);

	const effectiveDefaultColor = useMemo<number | null>(() => {
		if (formData.avatarHash.trim()) {
			return formData.avatarColor ?? null;
		}
		// Persona has no avatar, inherits root user's avatar and avatar color
		if (currentUser && typeof currentUser.avatarColor === 'number') {
			return currentUser.avatarColor;
		}
		if (currentUser && !currentUser.avatar) {
			return AvatarUtils.getDefaultAvatarPrimaryColor(currentUser.id);
		}
		return null;
	}, [formData.avatarHash, formData.avatarColor, currentUser]);

	const previewColor = formData.accentColor ?? effectiveDefaultColor;

	// The persona's own fields; its groups are compared with the list as it is now, below.
	const personaFieldsChanged = useMemo(() => {
		const initial = initialFormStateRef.current;
		if (!formData.id) {
			const hasNonEmptyTag = formData.tags.some((t) => t.prefix.trim() !== '' || t.suffix.trim() !== '');
			return (
				formData.name.trim() !== '' ||
				normalizePersonaAliases(formData.aliases).length > 0 ||
				formData.pronouns.trim() !== '' ||
				formData.avatarHash !== '' ||
				formData.bannerHash !== '' ||
				formData.pendingAvatar !== null ||
				formData.pendingBanner !== null ||
				formData.accentColor !== null ||
				formData.bio.trim() !== '' ||
				formData.visibility !== 'unlisted' ||
				formData.mentionableBy !== null ||
				hasNonEmptyTag ||
				formData.autoTagDisabled ||
				formData.signatureEmojis.length > 0
			);
		}
		return fieldsDifferFrom(formData, initial);
	}, [formData]);
	const groupsChanged = hasGroupEdits(PersonaGroups.groups, formData.id, formData.groupEdits);
	const hasUnsavedChanges = personaFieldsChanged || groupsChanged;

	// The groups come after READY; an editor opened before they did asks for them once.
	useEffect(() => {
		if (!PersonaGroups.loaded) void PersonaGroupCommands.fetchPersonaGroups();
	}, []);

	// A copy closes only through Cancel or Create, even with its fields emptied.
	const handleAttemptClose = useCallback(() => {
		if (isCopy || hasUnsavedChanges) {
			triggerFlash();
			return;
		}
		onClose();
	}, [isCopy, hasUnsavedChanges, triggerFlash, onClose]);

	// Anything closing "the dialog on top" asks first: the settings window's own close used to pop this
	// editor, edits and all, when Escape reached it (tyne-chat/tyne#1259).
	useModalCloseGuard(() => {
		if (!isCopy && !hasUnsavedChanges) return false;
		triggerFlash();
		return true;
	});

	// Reset, and Cancel on a copy someone has changed, ask first (tyne-chat/tyne#1258).
	const handleResetForm = useCallback(() => {
		confirmDiscardChanges(() => {
			setFormData(initialFormStateRef.current);
			PersonaEditDrafts.remove(Users.currentUser?.id, personaDraftKey(persona, copyOf));
		});
	}, [persona, copyOf]);
	const copyChanged = useMemo(() => {
		if (!isCopy) return false;
		const initial = initialFormStateRef.current;
		const groupsShown = (edits: PersonaGroupEdits) => shownGroupIds(PersonaGroups.groups, undefined, edits).join();
		return fieldsDifferFrom(formData, initial) || groupsShown(formData.groupEdits) !== groupsShown(initial.groupEdits);
	}, [isCopy, formData]);

	// Unsaved edits are kept on this device until saved, discarded or deleted, and brought back when
	// the same editor opens again (tyne-chat/tyne#1267): the backstop for closes nobody chose (the
	// window closing, the session ending).
	const accountId = currentUser?.id ?? null;
	const draftKey = personaDraftKey(persona, copyOf);
	const changedSinceOpened = isCopy ? copyChanged : hasUnsavedChanges;
	const latestFormRef = useRef({formData, changedSinceOpened});
	useLayoutEffect(() => {
		latestFormRef.current = {formData, changedSinceOpened};
	});
	const draftDoneRef = useRef(false);
	const writeDraft = useCallback(() => {
		if (draftDoneRef.current || !PersonaEditDrafts.hydrated) return;
		const {formData: form, changedSinceOpened: changed} = latestFormRef.current;
		const kept = {...form, pendingAvatar: null, pendingBanner: null};
		const base = {...initialFormStateRef.current, pendingAvatar: null, pendingBanner: null};
		if (!changed || sameValue(kept, base)) {
			PersonaEditDrafts.remove(accountId, draftKey);
			return;
		}
		PersonaEditDrafts.save(accountId, draftKey, {
			form: kept,
			base,
			droppedPictures: form.pendingAvatar != null || form.pendingBanner != null,
		});
	}, [accountId, draftKey]);
	/** Saved, deleted or discarded on purpose: the draft goes, and nothing writes it again. */
	const finishDraft = useCallback(() => {
		draftDoneRef.current = true;
		PersonaEditDrafts.remove(accountId, draftKey);
	}, [accountId, draftKey]);
	useEffect(() => {
		const timer = window.setTimeout(writeDraft, PERSONA_DRAFT_SAVE_DELAY_MS);
		return () => window.clearTimeout(timer);
	}, [formData, writeDraft]);
	// As composer drafts do: write it now, and the store's own writes too, before the page goes, the
	// account switches or the editor closes.
	useEffect(() => {
		const writeDraftNow = () => {
			writeDraft();
			flushPendingPersistWrites();
		};
		const stopScopeChange = onBeforeAppStorageScopeChange(writeDraftNow);
		window.addEventListener('pagehide', writeDraftNow);
		window.addEventListener('beforeunload', writeDraftNow);
		return () => {
			stopScopeChange();
			window.removeEventListener('pagehide', writeDraftNow);
			window.removeEventListener('beforeunload', writeDraftNow);
			writeDraftNow();
		};
	}, [writeDraft]);

	const [restoredDraft, setRestoredDraft] = useState<{savedAt: number; droppedPictures: boolean} | null>(null);
	const restoredFormRef = useRef<PersonaFormState | null>(null);
	useLayoutEffect(() => {
		let cancelled = false;
		const restore = () => {
			// Only into the form as it opened: never over something typed meanwhile.
			if (cancelled || latestFormRef.current.formData !== initialFormStateRef.current) return;
			const draft = PersonaEditDrafts.get(accountId, draftKey);
			if (draft == null) return;
			const merged = mergeEditDraft(draft.form, draft.base, initialFormStateRef.current);
			if (sameValue(merged, initialFormStateRef.current)) {
				PersonaEditDrafts.remove(accountId, draftKey);
				return;
			}
			restoredFormRef.current = merged;
			setFormData(merged);
			setRestoredDraft({savedAt: draft.savedAt, droppedPictures: draft.droppedPictures});
		};
		if (PersonaEditDrafts.hydrated) restore();
		else void awaitHydration(PERSONA_EDIT_DRAFTS_STORAGE_KEY).then(restore);
		return () => {
			cancelled = true;
		};
	}, [accountId, draftKey]);
	// The notice stays until the next edit.
	useEffect(() => {
		if (restoredDraft != null && formData !== restoredFormRef.current) setRestoredDraft(null);
	}, [formData, restoredDraft]);
	const restoredNotice =
		restoredDraft == null
			? null
			: i18n._(restoredDraft.droppedPictures ? RESTORED_DRAFT_WITHOUT_PICTURES_DESCRIPTOR : RESTORED_DRAFT_DESCRIPTOR, {
					time: getRelativeDateString(restoredDraft.savedAt, i18n),
				});

	const handleCancelCopy = useCallback(() => {
		if (copyChanged) {
			confirmDiscardChanges(() => {
				finishDraft();
				onClose();
			});
			return;
		}
		onClose();
	}, [copyChanged, finishDraft, onClose]);

	// Duplicate starts from the persona as saved: with edits pending, the bar flashes, as closing does.
	const handleDuplicate = useCallback(() => {
		if (!formData.id) return;
		if (hasUnsavedChanges) {
			triggerFlash();
			return;
		}
		const saved = PersonaStore.personas.find((p) => p.id === formData.id) ?? persona;
		if (saved) openPersonaDuplicateModal(saved);
	}, [formData.id, hasUnsavedChanges, triggerFlash, persona]);

	const getTagRowError = useCallback(
		(idx: number): string | null => {
			const currentTag = normalizeTag(formData.tags[idx]);
			if (!currentTag.prefix && !currentTag.suffix) {
				return null;
			}
			const currentKey = getTagKey(currentTag);

			// 1. Check duplicates within current form tags
			for (let i = 0; i < formData.tags.length; i++) {
				if (i === idx) continue;
				const other = normalizeTag(formData.tags[i]);
				if ((other.prefix || other.suffix) && getTagKey(other) === currentKey) {
					return i18n._(DUPLICATE_TAG_PAIR_DESCRIPTOR);
				}
			}

			// 2. Check collisions across other personas
			for (const p of personas) {
				if (formData.id && p.id === formData.id) continue;
				const otherTags = p.persona_tags ?? [];
				for (const ot of otherTags) {
					const normOther = normalizeTag(ot);
					if ((normOther.prefix || normOther.suffix) && getTagKey(normOther) === currentKey) {
						return i18n._(TAG_PAIR_IN_USE_DESCRIPTOR, {name: p.name});
					}
				}
			}

			return null;
		},
		[formData.tags, formData.id, personas, i18n],
	);

	const hasTagErrors = formData.tags.some((_, idx) => Boolean(getTagRowError(idx)));

	const signatureEmojisRef = useRef(formData.signatureEmojis);
	signatureEmojisRef.current = formData.signatureEmojis;

	const handleAddSignatureEmoji = useCallback(
		(selectedEmoji: FlatEmoji) => {
			const reactionEmoji = toReactionEmoji(selectedEmoji as any);
			const newSig: SignatureEmoji = {
				id: reactionEmoji.id ?? null,
				name: reactionEmoji.name,
				animated: reactionEmoji.animated ?? null,
			};

			const currentSigs = signatureEmojisRef.current;

			const isDuplicate = currentSigs.some(
				(s) => (s.id && s.id === newSig.id) || (!s.id && !newSig.id && s.name === newSig.name),
			);
			if (isDuplicate) {
				ToastCommands.createToast({
					type: 'info',
					children: i18n._(DUPLICATE_SIGNATURE_EMOJI_DESCRIPTOR),
				});
				return;
			}

			for (const p of personas) {
				if (formData.id && p.id === formData.id) continue;
				const otherSigs = p.signature_emojis ?? [];
				const collision = otherSigs.some(
					(s) => (s.id && s.id === newSig.id) || (!s.id && !newSig.id && s.name === newSig.name),
				);
				if (collision) {
					ToastCommands.createToast({
						type: 'error',
						children: i18n._(SIGNATURE_EMOJI_IN_USE_DESCRIPTOR, {name: p.name}),
					});
					return;
				}
			}

			if (currentSigs.length >= MAX_SIGNATURE_EMOJIS_PER_PERSONA) {
				ToastCommands.createToast({
					type: 'error',
					children: i18n._(SIGNATURE_EMOJIS_LIMIT_DESCRIPTOR, {max: MAX_SIGNATURE_EMOJIS_PER_PERSONA}),
				});
				return;
			}

			const nextSigs = [...currentSigs, newSig];
			signatureEmojisRef.current = nextSigs;
			setFormData((prev) => ({
				...prev,
				signatureEmojis: nextSigs,
			}));
			ComponentBus.dispatch('EMOJI_PICKER_RERENDER');
		},
		[formData.id, personas, i18n],
	);

	const filterEmoji = useCallback((emoji: FlatEmoji) => {
		const reaction = toReactionEmoji(emoji as any);
		return !signatureEmojisRef.current.some((sig) =>
			sig.id ? sig.id === reaction.id : !reaction.id && sig.name === reaction.name,
		);
	}, []);

	const handleRemoveSignatureEmoji = useCallback((idx: number) => {
		setFormData((prev) => {
			const nextSigs = prev.signatureEmojis.filter((_, i) => i !== idx);
			signatureEmojisRef.current = nextSigs;
			return {
				...prev,
				signatureEmojis: nextSigs,
			};
		});
		ComponentBus.dispatch('EMOJI_PICKER_RERENDER');
	}, []);

	// Like upstream's profile editor, a picked image stays in the form until Save.
	const handleAvatarChange = (base64: string) => {
		setFormData((prev) => ({...prev, pendingAvatar: base64}));
	};

	const handleAvatarClear = () => {
		setFormData((prev) => ({...prev, avatarHash: '', avatarColor: null, pendingAvatar: null}));
	};

	const handleBannerChange = (base64: string) => {
		setFormData((prev) => ({...prev, pendingBanner: base64}));
	};

	const handleBannerClear = () => {
		setFormData((prev) => ({...prev, bannerHash: '', pendingBanner: null}));
	};

	/**
	 * Stores the pending images and returns the form with their hashes. Each stored image is kept in
	 * the form at once, so a later failure does not upload it again on the next Save. Returns null,
	 * after telling the user, when an upload fails; nothing is saved then.
	 */
	const storePendingImages = async (form: PersonaFormState): Promise<PersonaFormState | null> => {
		let next = form;
		if (next.pendingAvatar) {
			try {
				const {hash, avatarColor} = await PersonaCommands.uploadPersonaImage('avatar', next.pendingAvatar);
				next = {...next, avatarHash: hash, avatarColor, pendingAvatar: null};
				setFormData((prev) => ({...prev, avatarHash: hash, avatarColor, pendingAvatar: null}));
			} catch (err: unknown) {
				const message = PersonaCommands.personaErrorMessage(err, i18n._(AVATAR_UPLOAD_FAILED_DESCRIPTOR));
				if (message) ToastCommands.createToast({type: 'error', children: message});
				return null;
			}
		}
		if (next.pendingBanner) {
			try {
				const {hash} = await PersonaCommands.uploadPersonaImage('banner', next.pendingBanner);
				next = {...next, bannerHash: hash, pendingBanner: null};
				setFormData((prev) => ({...prev, bannerHash: hash, pendingBanner: null}));
			} catch (err: unknown) {
				const message = PersonaCommands.personaErrorMessage(err, i18n._(BANNER_UPLOAD_FAILED_DESCRIPTOR));
				if (message) ToastCommands.createToast({type: 'error', children: message});
				return null;
			}
		}
		return next;
	};

	const handleAddAliasRow = () => {
		setFormData((prev) =>
			prev.aliases.length >= PERSONA_ALIASES_MAX ? prev : {...prev, aliases: [...prev.aliases, '']},
		);
	};

	const handleRemoveAliasRow = (index: number) => {
		setFormData((prev) => ({...prev, aliases: prev.aliases.filter((_, i) => i !== index)}));
	};

	const handleAliasChange = (index: number, value: string) => {
		setFormData((prev) => ({...prev, aliases: prev.aliases.map((alias, i) => (i === index ? value : alias))}));
	};

	const handleAddTagRow = () => {
		if (formData.tags.length >= 5) return;
		setFormData((prev) => ({
			...prev,
			tags: [...prev.tags, {prefix: '', suffix: ''}],
		}));
	};

	const handleRemoveTagRow = (index: number) => {
		setFormData((prev) => ({
			...prev,
			tags: prev.tags.filter((_, i) => i !== index),
		}));
	};

	const handleTagChange = (index: number, field: 'prefix' | 'suffix', value: string) => {
		setFormData((prev) => {
			const updated = [...prev.tags];
			updated[index] = {...updated[index], [field]: value};
			return {...prev, tags: updated};
		});
	};

	/** The groups' request, after the persona's own: on a failure it says so about the groups and returns false. */
	const saveGroups = async (changes: ReadonlyArray<PersonaGroupCommands.PersonaGroupMemberChange>) => {
		if (changes.length === 0) return true;
		try {
			await PersonaGroupCommands.changePersonaGroupMembers(changes);
			return true;
		} catch (err) {
			const message = PersonaCommands.personaErrorMessage(err, i18n._(GROUPS_CHANGE_FAILED_DESCRIPTOR));
			if (message) ToastCommands.createToast({type: 'error', children: message});
			return false;
		}
	};

	const handleSaveForm = async () => {
		const trimmedName = formData.name.trim();
		if (!trimmedName) {
			ToastCommands.createToast({
				type: 'error',
				children: i18n._(PERSONA_NAME_EMPTY_DESCRIPTOR),
			});
			return;
		}

		if (hasTagErrors) {
			ToastCommands.createToast({
				type: 'error',
				children: i18n._(FIX_TAG_ERRORS_DESCRIPTOR),
			});
			return;
		}

		const parsedColor = formData.accentColor;

		const validTags = formData.tags
			.map((t) => ({prefix: t.prefix.trim() || undefined, suffix: t.suffix.trim() || undefined}))
			.filter((t) => t.prefix || t.suffix);

		if (validTags.length > 5) {
			ToastCommands.createToast({
				type: 'error',
				children: i18n._(TOO_MANY_TAGS_DESCRIPTOR),
			});
			return;
		}

		// Check duplicates within this persona
		const seenTags = new Set<string>();
		for (const tag of validTags) {
			const norm = {prefix: tag.prefix ?? '', suffix: tag.suffix ?? ''};
			const key = getTagKey(norm);
			if (seenTags.has(key)) {
				ToastCommands.createToast({
					type: 'error',
					children: i18n._(DUPLICATE_TAG_PAIR_TOAST_DESCRIPTOR, {
						tag: formatTagDisplay(norm, i18n._(TAG_EXAMPLE_TEXT_DESCRIPTOR)),
					}),
				});
				return;
			}
			seenTags.add(key);
		}

		// Check collisions across other personas
		for (const tag of validTags) {
			const norm = {prefix: tag.prefix ?? '', suffix: tag.suffix ?? ''};
			const key = getTagKey(norm);
			for (const p of personas) {
				if (formData.id && p.id === formData.id) continue;
				const otherTags = p.persona_tags ?? [];
				for (const ot of otherTags) {
					const otherNorm = normalizeTag(ot);
					if ((otherNorm.prefix || otherNorm.suffix) && getTagKey(otherNorm) === key) {
						ToastCommands.createToast({
							type: 'error',
							children: i18n._(TAG_PAIR_IN_USE_TOAST_DESCRIPTOR, {
								tag: formatTagDisplay(otherNorm, i18n._(TAG_EXAMPLE_TEXT_DESCRIPTOR)),
								name: p.name,
							}),
						});
						return;
					}
				}
			}
		}

		setIsSubmitting(true);
		try {
			// Read before the images are stored: a picked image is a change until then.
			const changed = changedPersonaFields(formData, initialFormStateRef.current);
			const stored = await storePendingImages(formData);
			if (!stored) return;
			if (formData.id) {
				const groupChanges = groupEditChanges(PersonaGroups.groups, formData.id, formData.groupEdits);
				// Only the fields changed here are sent (tyne-chat/tyne#1268). With only the groups changed,
				// the persona is not sent, so nobody is told it changed.
				if (personaFieldsChanged) {
					const update: PersonaUpdateRequest = {};
					if (changed.has('name')) update.name = trimmedName;
					if (changed.has('aliases')) update.aliases = normalizePersonaAliases(formData.aliases);
					if (changed.has('pronouns')) update.pronouns = formData.pronouns.trim() || null;
					if (changed.has('avatar')) {
						update.avatar_hash = stored.avatarHash.trim() || null;
						update.avatar_color = stored.avatarColor ?? null;
					}
					if (changed.has('banner')) update.banner_hash = stored.bannerHash.trim() || null;
					if (changed.has('accentColor')) update.color = parsedColor;
					if (changed.has('bio')) update.bio = formData.bio.trim() || null;
					if (changed.has('visibility')) update.visibility = formData.visibility;
					if (changed.has('mentionableBy')) update.mentionable_by = formData.mentionableBy;
					if (changed.has('tags')) update.persona_tags = validTags;
					if (changed.has('autoTagDisabled')) update.auto_tag_disabled = formData.autoTagDisabled;
					if (changed.has('signatureEmojis')) update.signature_emojis = formData.signatureEmojis;
					await PersonaCommands.updatePersona(formData.id, update);
				}
				if (!(await saveGroups(groupChanges))) {
					// The persona's own fields are saved and the editor closes; with only the groups
					// changed it stays open, so Save can try again.
					if (personaFieldsChanged) {
						finishDraft();
						onClose();
					}
					return;
				}
				ToastCommands.createToast({
					type: 'success',
					children: i18n._(PERSONA_UPDATED_DESCRIPTOR),
				});
			} else {
				const created = await PersonaCommands.createPersona({
					name: trimmedName,
					aliases: normalizePersonaAliases(formData.aliases),
					pronouns: formData.pronouns.trim() || null,
					avatar_hash: stored.avatarHash.trim() || null,
					avatar_color: stored.avatarColor ?? null,
					banner_hash: stored.bannerHash.trim() || null,
					color: parsedColor,
					bio: formData.bio.trim() || null,
					visibility: formData.visibility,
					mentionable_by: formData.mentionableBy,
					persona_tags: validTags,
					auto_tag_disabled: formData.autoTagDisabled,
					signature_emojis: formData.signatureEmojis,
				});
				// The persona exists now, so the editor closes either way: Save again would make another.
				if (!(await saveGroups(groupEditChanges(PersonaGroups.groups, created.id, formData.groupEdits)))) {
					finishDraft();
					onClose();
					return;
				}
				ToastCommands.createToast({
					type: 'success',
					children: i18n._(PERSONA_CREATED_DESCRIPTOR),
				});
			}

			finishDraft();
			onClose();
		} catch (err: unknown) {
			const message = PersonaCommands.personaErrorMessage(err, i18n._(FAILED_TO_SAVE_PERSONA_DESCRIPTOR));
			if (message) {
				ToastCommands.createToast({
					type: 'error',
					children: message,
				});
			}
		} finally {
			setIsSubmitting(false);
		}
	};

	const handleDeletePersona = () => {
		if (!formData.id) return;
		const personaId = formData.id;

		ModalCommands.push(
			modal(() => (
				<ConfirmModal
					title={<Trans>Delete Persona</Trans>}
					description={
						<Trans comment="Confirmation before deleting a persona; {0} is its name. Deleted personas are listed under Deleted personas, the last section of Settings › Personas, with a Restore button">
							Are you sure you want to delete{' '}
							<strong data-flx="persona.persona-edit-modal.handle-delete-persona.strong">{formData.name}</strong>? You
							can restore deleted personas later in Settings › Personas, under Deleted personas.
						</Trans>
					}
					primaryText={<Trans>Delete</Trans>}
					primaryVariant="danger"
					onPrimary={async () => {
						try {
							await PersonaCommands.deletePersona(personaId);
							ToastCommands.createToast({
								type: 'success',
								children: i18n._(PERSONA_DELETED_DESCRIPTOR),
							});
							finishDraft();
							ModalCommands.popWithKey(PERSONA_EDIT_MODAL_KEY);
						} catch (err: unknown) {
							ToastCommands.createToast({
								type: 'error',
								children:
									PersonaCommands.personaErrorMessage(err, i18n._(FAILED_TO_DELETE_PERSONA_DESCRIPTOR)) ??
									i18n._(FAILED_TO_DELETE_PERSONA_DESCRIPTOR),
							});
						}
					}}
					data-flx="persona.persona-edit-modal.handle-delete-persona.confirm-modal"
				/>
			)),
		);
	};

	const editTitle = formData.id ? formData.name || i18n._(EDIT_PERSONA_DESCRIPTOR) : i18n._(NEW_PERSONA_DESCRIPTOR);
	const modalTitle = copyOf ? i18n._(COPY_OF_PERSONA_DESCRIPTOR, {name: copyOf.name}) : editTitle;
	// A copy keeps its bar up until Create or Cancel: it is unsaved from the start.
	const showBanner = isCopy || hasUnsavedChanges;
	const copyBannerText = restoredNotice ?? modalTitle;
	const isCopyBannerTextOverflowing = useTextOverflow(copyBannerTextRef, {content: isCopy ? copyBannerText : null});

	const visibilityTabs = useMemo(() => getVisibilityTabs(i18n), [i18n]);
	const visibilityDescriptions = useMemo(() => getVisibilityDescriptions(i18n), [i18n]);
	const mentionableByTabs = useMemo(() => getMentionableByTabs(i18n), [i18n]);
	const mentionableByDescriptions = useMemo(() => getMentionableByDescriptions(i18n), [i18n]);
	const effectiveMentionable = effectiveMentionableBy(formData.mentionableBy, formData.visibility);

	return (
		<Modal.Root
			size="large"
			onClose={handleAttemptClose}
			initialFocusRef={isCopy ? nameInputRef : undefined}
			className={styles.modalRoot}
			data-flx="persona.persona-edit-modal.modal-root"
		>
			<Modal.ScreenReaderLabel text={modalTitle} data-flx="persona.persona-edit-modal.modal-screen-reader-label" />

			{/* Top Header / Unsaved Changes Banner */}
			<div
				className={clsx(
					styles.header,
					showBanner && styles.headerBannerActive,
					showBanner && flashBanner && styles.headerBannerFlash,
				)}
				data-flx="persona.persona-edit-modal.header"
			>
				<AnimatePresence mode="wait" data-flx="persona.persona-edit-modal.animate-presence">
					{isCopy && (
						<motion.div
							key="copy-banner"
							initial={{opacity: 1}}
							animate={{opacity: 1}}
							exit={prefersReducedMotion ? {opacity: 1} : {opacity: 0}}
							transition={prefersReducedMotion ? {duration: 0} : {duration: 0.2, ease: 'easeOut'}}
							className={styles.bannerContent}
							data-flx="persona.persona-edit-modal.copy-banner-content"
						>
							<div
								className={clsx(styles.bannerTextContainer, styles.copyBannerTextContainer)}
								data-flx="persona.persona-edit-modal.copy-banner-text-container"
							>
								<Tooltip
									text={isCopyBannerTextOverflowing ? copyBannerText : ''}
									data-flx="persona.persona-edit-modal.copy-banner-text-tooltip"
								>
									<div
										ref={copyBannerTextRef}
										className={clsx(styles.bannerText, styles.copyBannerText, flashBanner && styles.bannerTextFlash)}
										data-flx="persona.persona-edit-modal.copy-banner-text"
									>
										{copyBannerText}
									</div>
								</Tooltip>
							</div>
							<div className={styles.bannerActions} data-flx="persona.persona-edit-modal.copy-banner-actions">
								<Button
									variant="secondary"
									small
									onClick={handleCancelCopy}
									disabled={isSubmitting}
									data-flx="persona.persona-edit-modal.button.cancel-copy"
								>
									{i18n._(CANCEL_DESCRIPTOR)}
								</Button>
								<Button
									variant="primary"
									small
									onClick={handleSaveForm}
									submitting={isSubmitting}
									data-flx="persona.persona-edit-modal.button.create-copy"
								>
									{i18n._(CREATE_DESCRIPTOR)}
								</Button>
							</div>
						</motion.div>
					)}
					{!isCopy &&
						(hasUnsavedChanges ? (
							<motion.div
								key="unsaved-banner"
								initial={prefersReducedMotion ? {opacity: 1} : {opacity: 0}}
								animate={{opacity: 1}}
								exit={prefersReducedMotion ? {opacity: 1} : {opacity: 0}}
								transition={prefersReducedMotion ? {duration: 0} : {duration: 0.2, ease: 'easeOut'}}
								className={styles.bannerContent}
								data-flx="persona.persona-edit-modal.banner-content"
							>
								<div className={styles.bannerTextContainer} data-flx="persona.persona-edit-modal.banner-text-container">
									<div
										className={clsx(styles.bannerText, flashBanner && styles.bannerTextFlash)}
										data-flx="persona.persona-edit-modal.banner-text"
									>
										{restoredNotice ?? <Trans>You have unsaved changes.</Trans>}
									</div>
								</div>
								<div className={styles.bannerActions} data-flx="persona.persona-edit-modal.banner-actions">
									<Button
										variant="secondary"
										small
										onClick={handleResetForm}
										disabled={isSubmitting}
										data-flx="persona.persona-edit-modal.button.reset"
									>
										<Trans>Reset</Trans>
									</Button>
									<Button
										variant="primary"
										small
										onClick={handleSaveForm}
										submitting={isSubmitting}
										data-flx="persona.persona-edit-modal.button.save"
									>
										<Trans>Save changes</Trans>
									</Button>
								</div>
							</motion.div>
						) : (
							<motion.div
								key="normal-header"
								initial={prefersReducedMotion ? {opacity: 1} : {opacity: 0}}
								animate={{opacity: 1}}
								exit={prefersReducedMotion ? {opacity: 1} : {opacity: 0}}
								transition={prefersReducedMotion ? {duration: 0} : {duration: 0.2, ease: 'easeOut'}}
								className={styles.titleContent}
								data-flx="persona.persona-edit-modal.title-content"
							>
								<div className={styles.titleWrapper} data-flx="persona.persona-edit-modal.title-wrapper">
									<h3 className={styles.title} data-flx="persona.persona-edit-modal.title">
										{modalTitle}
									</h3>
								</div>
								<button
									type="button"
									aria-label={i18n._(CLOSE_DESCRIPTOR)}
									onClick={handleAttemptClose}
									className={styles.closeButton}
									data-flx="persona.persona-edit-modal.button.close"
								>
									<X
										weight="bold"
										width={remFromPx(20)}
										height={remFromPx(20)}
										data-flx="persona.persona-edit-modal.x"
									/>
								</button>
							</motion.div>
						))}
				</AnimatePresence>
			</div>

			{/* Modal Body */}
			<Modal.Content padding="none" data-flx="persona.persona-edit-modal.modal-content">
				<div className={styles.contentContainer} data-flx="persona.persona-edit-modal.content-container">
					<div className={styles.layout} data-flx="persona.persona-edit-modal.layout">
						{/* Left column: Form */}
						<div className={styles.formColumn} data-flx="persona.persona-edit-modal.form-column">
							{/* 1. Display name */}
							<Input
								ref={nameInputRef}
								onFocus={handleNameFocus}
								label={<Trans>Display name</Trans>}
								placeholder={i18n._(NAME_PLACEHOLDER_DESCRIPTOR)}
								maxLength={100}
								value={formData.name}
								onChange={(e) => setFormData((prev) => ({...prev, name: e.target.value}))}
								data-flx="persona.persona-edit-modal.input.name"
							/>

							{/* Aliases: only for finding the persona, never shown (tyne-chat/tyne#707). */}
							<div className={styles.sectionBlock} data-flx="persona.persona-edit-modal.aliases">
								<div className={styles.tagsHeader} data-flx="persona.persona-edit-modal.aliases-header">
									<span className={styles.fieldLabel} data-flx="persona.persona-edit-modal.aliases-label">
										<Trans>Aliases</Trans>
									</span>
									<Button
										variant="secondary"
										small
										leftIcon={<Plus size={remFromPx(14)} data-flx="persona.persona-edit-modal.aliases-plus" />}
										onClick={handleAddAliasRow}
										disabled={formData.aliases.length >= PERSONA_ALIASES_MAX}
										data-flx="persona.persona-edit-modal.button.add-alias"
									>
										<Trans>
											Add alias ({formData.aliases.length}/{PERSONA_ALIASES_MAX})
										</Trans>
									</Button>
								</div>
								<div className={styles.fieldHelperText} data-flx="persona.persona-edit-modal.aliases-help">
									<Trans>Other names for finding this persona</Trans>
								</div>
								{formData.aliases.map((alias, idx) => (
									<div key={idx} className={styles.tagRow} data-flx="persona.persona-edit-modal.alias-row">
										<input
											type="text"
											className={styles.aliasInput}
											aria-label={i18n._(ALIAS_ARIA_DESCRIPTOR)}
											maxLength={PERSONA_ALIAS_MAX_LENGTH}
											value={alias}
											onChange={(e) => handleAliasChange(idx, e.target.value)}
											data-flx="persona.persona-edit-modal.input.alias"
										/>
										{formData.aliases.length > 1 && (
											<Button
												variant="danger"
												small
												square
												icon={<Trash size={remFromPx(14)} data-flx="persona.persona-edit-modal.alias-trash" />}
												onClick={() => handleRemoveAliasRow(idx)}
												aria-label={i18n._(REMOVE_ALIAS_ARIA_DESCRIPTOR)}
												data-flx="persona.persona-edit-modal.button.remove-alias"
											/>
										)}
									</div>
								))}
							</div>

							{/* 2. Pronouns */}
							<Input
								label={<Trans>Pronouns</Trans>}
								placeholder={i18n._(PRONOUNS_PLACEHOLDER_DESCRIPTOR)}
								maxLength={100}
								value={formData.pronouns}
								onChange={(e) => setFormData((prev) => ({...prev, pronouns: e.target.value}))}
								data-flx="persona.persona-edit-modal.input.pronouns"
							/>

							{/* 3. Avatar */}
							<AvatarUploader
								hasAvatar={Boolean(formData.avatarHash || formData.pendingAvatar)}
								onAvatarChange={handleAvatarChange}
								onAvatarClear={handleAvatarClear}
								isPerGuildProfile={false}
								disabled={isSubmitting}
								data-flx="persona.persona-edit-modal.avatar-uploader"
							/>

							{/* 4. Banner */}
							<BannerUploader
								hasBanner={Boolean(formData.bannerHash || formData.pendingBanner)}
								onBannerChange={handleBannerChange}
								onBannerClear={handleBannerClear}
								disabled={isSubmitting}
								disableModeSelection={true}
								requireBannerEntitlement={false}
								isPerGuildProfile={false}
								data-flx="persona.persona-edit-modal.banner-uploader"
							/>

							{/* 5. Accent color */}
							<AccentColorPicker
								value={formData.accentColor}
								defaultColor={effectiveDefaultColor}
								onChange={(accentColor) => setFormData((prev) => ({...prev, accentColor}))}
								disabled={isSubmitting}
								data-flx="persona.persona-edit-modal.accent-color-picker"
							/>

							{/* 6. About me */}
							<div className={styles.bioField} data-flx="persona.persona-edit-modal.bio-field">
								<Textarea
									label={<Trans>About me</Trans>}
									placeholder={i18n._(BIO_PLACEHOLDER_DESCRIPTOR)}
									maxLength={4096}
									minRows={3}
									maxRows={BIO_MAX_ROWS}
									showCharacterCount={true}
									footer={
										<div className={styles.inputFooter} data-flx="persona.persona-edit-modal.input-footer">
											<Trans>You can use links, emoji, and Markdown.</Trans>
										</div>
									}
									value={formData.bio}
									onChange={(e) => setFormData((prev) => ({...prev, bio: e.target.value}))}
									onPaste={pasteLinkOverSelection}
									data-flx="persona.persona-edit-modal.textarea.bio"
								/>
							</div>

							{/* 7. Persona Tags (Prefix & Suffix) */}
							<div className={styles.sectionBlock} data-flx="persona.persona-edit-modal.section-block">
								<div className={styles.tagsHeader} data-flx="persona.persona-edit-modal.tags-header">
									<span className={styles.fieldLabel} data-flx="persona.persona-edit-modal.field-label">
										<Trans>Persona Tags (Prefix & Suffix)</Trans>
									</span>
									<Button
										variant="secondary"
										small
										leftIcon={<Plus size={remFromPx(14)} data-flx="persona.persona-edit-modal.plus" />}
										onClick={handleAddTagRow}
										disabled={formData.tags.length >= 5}
										data-flx="persona.persona-edit-modal.button.add-tag-row"
									>
										<Trans>Add Tag Pair ({formData.tags.length}/5)</Trans>
									</Button>
								</div>
								{formData.tags.map((tag, idx) => {
									const tagError = getTagRowError(idx);
									return (
										<div key={idx} style={{marginBottom: remFromPx(6)}} data-flx="persona.persona-edit-modal.div">
											<div
												className={styles.tagRow}
												style={{marginBottom: tagError ? remFromPx(2) : 0}}
												data-flx="persona.persona-edit-modal.tag-row"
											>
												<input
													type="text"
													className={`${styles.tagInput} ${tagError ? styles.tagInputError : ''}`}
													placeholder={i18n._(PREFIX_PLACEHOLDER_DESCRIPTOR)}
													maxLength={32}
													value={tag.prefix}
													onChange={(e) => handleTagChange(idx, 'prefix', e.target.value)}
													data-flx="persona.persona-edit-modal.tag-input.tag-change.text"
												/>
												<span style={{color: 'var(--text-primary-muted)'}} data-flx="persona.persona-edit-modal.span">
													{i18n._(TAG_EXAMPLE_TEXT_DESCRIPTOR)}
												</span>
												<input
													type="text"
													className={`${styles.tagInput} ${tagError ? styles.tagInputError : ''}`}
													placeholder={i18n._(SUFFIX_PLACEHOLDER_DESCRIPTOR)}
													maxLength={32}
													value={tag.suffix}
													onChange={(e) => handleTagChange(idx, 'suffix', e.target.value)}
													data-flx="persona.persona-edit-modal.tag-input.tag-change.text--2"
												/>
												{formData.tags.length > 1 && (
													<Button
														variant="danger"
														small
														square
														icon={<Trash size={remFromPx(14)} data-flx="persona.persona-edit-modal.trash" />}
														onClick={() => handleRemoveTagRow(idx)}
														aria-label={i18n._(REMOVE_TAG_PAIR_ARIA_DESCRIPTOR)}
														data-flx="persona.persona-edit-modal.button.remove-tag-row"
													/>
												)}
											</div>
											{tagError && (
												<div className={styles.tagErrorText} data-flx="persona.persona-edit-modal.tag-error-text">
													{tagError}
												</div>
											)}
										</div>
									);
								})}
								<Switch
									label={i18n._(AUTO_TAG_DISABLED_LABEL_DESCRIPTOR)}
									description={i18n._(AUTO_TAG_DISABLED_DESCRIPTION_DESCRIPTOR)}
									value={formData.autoTagDisabled}
									onChange={(value) => setFormData((prev) => ({...prev, autoTagDisabled: value}))}
									data-flx="persona.persona-edit-modal.switch.auto-tag-disabled"
								/>
							</div>

							{/* 7b. Signature Emojis */}
							<div className={styles.sectionBlock} data-flx="persona.persona-edit-modal.section-block--2">
								<div className={styles.tagsHeader} data-flx="persona.persona-edit-modal.tags-header--2">
									<span
										className={styles.fieldLabel}
										style={{margin: 0}}
										data-flx="persona.persona-edit-modal.field-label--2"
									>
										<Trans>Signature Emojis</Trans>
									</span>
									<Popout
										render={({onClose}) => (
											<EmojiPickerPopout
												channelId={null}
												handleSelect={(selectedEmoji) => {
													handleAddSignatureEmoji(selectedEmoji);
												}}
												filterEmoji={filterEmoji}
												onClose={onClose}
												data-flx="persona.persona-edit-modal.signature-emoji-picker"
											/>
										)}
										position="top-start"
										uniqueId={`persona-signature-emoji-picker-${formData.id ?? 'new'}`}
										data-flx="persona.persona-edit-modal.popout"
									>
										<Button
											variant="secondary"
											small
											leftIcon={<Plus size={remFromPx(14)} data-flx="persona.persona-edit-modal.plus--2" />}
											disabled={formData.signatureEmojis.length >= MAX_SIGNATURE_EMOJIS_PER_PERSONA}
											data-flx="persona.persona-edit-modal.add-signature-emoji-button"
										>
											<Trans>Add Emoji ({formData.signatureEmojis.length})</Trans>
										</Button>
									</Popout>
								</div>
								<div
									className={styles.modeHelperText}
									style={{marginTop: remFromPx(4), marginBottom: remFromPx(8)}}
									data-flx="persona.persona-edit-modal.mode-helper-text"
								>
									<Info
										size={remFromPx(16)}
										weight="bold"
										className={styles.modeHelperIcon}
										data-flx="persona.persona-edit-modal.mode-helper-icon"
									/>
									<span data-flx="persona.persona-edit-modal.span--2">
										<Trans>
											Reacting with a signature emoji will always react as this persona, regardless of active persona.
										</Trans>
									</span>
								</div>
								{formData.signatureEmojis.length > 0 && (
									<div className={styles.signatureEmojiGrid} data-flx="persona.persona-edit-modal.signature-emoji-grid">
										{formData.signatureEmojis.map((sigEmoji, idx) => (
											<SignatureEmojiChip
												key={sigEmoji.id ? `custom_${sigEmoji.id}` : `unicode_${sigEmoji.name}`}
												emoji={sigEmoji}
												onRemove={() => handleRemoveSignatureEmoji(idx)}
												data-flx="persona.persona-edit-modal.signature-emoji-chip"
											/>
										))}
									</div>
								)}
							</div>

							{/* 8. Visibility */}
							<div className={styles.sectionBlock} data-flx="persona.persona-edit-modal.section-block--3">
								<div
									className={styles.fieldLabel}
									style={{marginBottom: remFromPx(8)}}
									data-flx="persona.persona-edit-modal.field-label--3"
								>
									<Trans>Visibility</Trans>
								</div>
								<SegmentedTabs<PersonaVisibility>
									tabs={visibilityTabs}
									selectedTab={formData.visibility}
									onTabChange={(vis) => setFormData((prev) => ({...prev, visibility: vis}))}
									ariaLabel={i18n._(PERSONA_VISIBILITY_ARIA_DESCRIPTOR)}
									data-flx="persona.persona-edit-modal.segmented-tabs"
								/>
								<div
									className={styles.modeHelperText}
									style={{marginTop: remFromPx(6)}}
									data-flx="persona.persona-edit-modal.mode-helper-text--2"
								>
									<Info
										size={remFromPx(16)}
										weight="bold"
										className={styles.modeHelperIcon}
										data-flx="persona.persona-edit-modal.mode-helper-icon--2"
									/>
									<span data-flx="persona.persona-edit-modal.span--3">
										{visibilityDescriptions[formData.visibility]}
									</span>
								</div>
							</div>

							<div className={styles.sectionBlock} data-flx="persona.persona-edit-modal.section-block--mentions">
								<div
									className={styles.fieldLabel}
									style={{marginBottom: remFromPx(8)}}
									data-flx="persona.persona-edit-modal.field-label--mentions"
								>
									<Trans>Allow mentions by</Trans>
								</div>
								<SegmentedTabs<PersonaMentionableBy>
									tabs={mentionableByTabs}
									selectedTab={effectiveMentionable}
									onTabChange={(value) => setFormData((prev) => ({...prev, mentionableBy: value}))}
									ariaLabel={i18n._(MENTIONABLE_BY_ARIA_DESCRIPTOR)}
									data-flx="persona.persona-edit-modal.segmented-tabs-mentions"
								/>
								<div
									className={styles.modeHelperText}
									style={{marginTop: remFromPx(6)}}
									data-flx="persona.persona-edit-modal.mode-helper-text--mentions"
								>
									<Info
										size={remFromPx(16)}
										weight="bold"
										className={styles.modeHelperIcon}
										data-flx="persona.persona-edit-modal.mode-helper-icon--mentions"
									/>
									<span data-flx="persona.persona-edit-modal.span--mentions">
										{mentionableByDescriptions[effectiveMentionable]}
										{formData.mentionableBy === null && <> {i18n._(MENTIONABLE_BY_FOLLOWS_DESC)}</>}
									</span>
								</div>
								{formData.mentionableBy !== null && (
									<div style={{marginTop: remFromPx(6)}} data-flx="persona.persona-edit-modal.mentions-follow-row">
										<Button
											variant="secondary"
											small
											onClick={() => setFormData((prev) => ({...prev, mentionableBy: null}))}
											data-flx="persona.persona-edit-modal.button.mentions-follow-visibility"
										>
											{i18n._(MENTIONABLE_BY_FOLLOW_VISIBILITY_DESCRIPTOR)}
										</Button>
									</div>
								)}
							</div>

							<div className={styles.sectionBlock} data-flx="persona.persona-edit-modal.section-block--groups">
								<PersonaGroupsField
									selected={shownGroupIds(PersonaGroups.groups, formData.id, formData.groupEdits)}
									onToggle={(groupId, checked) =>
										setFormData((prev) => ({...prev, groupEdits: {...prev.groupEdits, [groupId]: checked}}))
									}
									data-flx="persona.persona-edit-modal.groups-field"
								/>
							</div>

							{/* 9. Bottom actions: Duplicate and Delete only when editing existing persona */}
							{formData.id && (
								<div className={styles.detailBottomActions} data-flx="persona.persona-edit-modal.detail-bottom-actions">
									<Button
										variant="secondary"
										leftIcon={<CopyIcon size={14} data-flx="persona.persona-edit-modal.copy-icon" />}
										onClick={handleDuplicate}
										disabled={isSubmitting}
										data-flx="persona.persona-edit-modal.button.duplicate-persona"
									>
										<Trans comment="Button in a persona's editor that starts a new persona as a copy of this one">
											Duplicate Persona
										</Trans>
									</Button>
									<Button
										variant="danger"
										className={styles.deleteButton}
										leftIcon={<Trash size={remFromPx(14)} data-flx="persona.persona-edit-modal.trash--2" />}
										onClick={handleDeletePersona}
										aria-label={i18n._(DELETE_PERSONA_ARIA_DESCRIPTOR)}
										data-flx="persona.persona-edit-modal.button.delete-persona"
									>
										<Trans>Delete Persona</Trans>
									</Button>
								</div>
							)}
						</div>

						{/* Right column: Live Profile Preview */}
						{currentUser && (
							<div className={styles.previewColumn} data-flx="persona.persona-edit-modal.preview-column">
								<div className={styles.liveCardWrapper} data-flx="persona.persona-edit-modal.live-card-wrapper">
									<ProfileCardLayout
										borderColor={previewColor != null ? ColorUtils.int2hex(previewColor) : 'var(--border-color)'}
										showPreviewLabel={true}
										className={popoutStyles.profilePopoutCard}
										style={PROFILE_POPOUT_GEOMETRY_STYLE}
										data-flx="persona.persona-edit-modal.profile-card-layout"
									>
										{/* A copy looks like the persona it came from: the badge on its banner, where people look, says
										    which one this is (tyne-chat/tyne#599). */}
										{isCopy && (
											<span
												className={styles.copyPreviewBadge}
												data-flx="persona.persona-edit-modal.copy-preview-badge"
											>
												<Plus
													size={remFromPx(12)}
													weight="bold"
													aria-hidden={true}
													data-flx="persona.persona-edit-modal.copy-preview-badge-icon"
												/>
												{i18n._(NEW_PERSONA_DESCRIPTOR)}
											</span>
										)}
										<ProfileCardBanner
											bannerUrl={
												formData.pendingBanner ??
												(formData.bannerHash
													? AvatarUtils.getPersonaBannerURL({
															userId: currentUser?.id ?? '',
															banner: formData.bannerHash,
														})
													: null)
											}
											hoverBannerUrl={
												formData.pendingBanner ??
												(formData.bannerHash
													? AvatarUtils.getPersonaBannerURL(
															{userId: currentUser?.id ?? '', banner: formData.bannerHash},
															true,
														)
													: null)
											}
											bannerColor={previewColor != null ? ColorUtils.int2hex(previewColor) : 'var(--bg-secondary)'}
											user={currentUser}
											avatarUrl={
												formData.pendingAvatar ??
												(formData.avatarHash.trim()
													? AvatarUtils.getPersonaAvatarURL({
															userId: currentUser?.id ?? '',
															avatar: formData.avatarHash.trim(),
														})
													: AvatarUtils.getUserAvatarURL(currentUser, false))
											}
											hoverAvatarUrl={
												formData.pendingAvatar ??
												(formData.avatarHash.trim()
													? AvatarUtils.getPersonaAvatarURL(
															{userId: currentUser?.id ?? '', avatar: formData.avatarHash.trim()},
															true,
														)
													: AvatarUtils.getUserAvatarURL(currentUser, true))
											}
											disablePresence={true}
											isClickable={false}
											data-flx="persona.persona-edit-modal.profile-card-banner"
										/>
										<ProfileCardContent data-flx="persona.persona-edit-modal.profile-card-content">
											<ProfileCardUserInfo
												displayName={formData.name.trim() || i18n._(PERSONA_NAME_FALLBACK_DESCRIPTOR)}
												displayNameClassName={popoutStyles.profileDisplayName}
												user={currentUser}
												pronouns={formData.pronouns.trim() || null}
												showUsername={false}
												isClickable={false}
												actions={
													tagText.trim() || tagIcon ? (
														<PersonaTag
															subprofile={{
																id: 'preview',
																name: formData.name.trim() || 'Persona',
																display_tag_text: tagText.trim() || null,
																display_tag_icon: tagIcon || null,
															}}
															rootUser={currentUser}
															data-flx="persona.persona-edit-modal.persona-tag"
														/>
													) : undefined
												}
												data-flx="persona.persona-edit-modal.profile-card-user-info"
											/>
											{formData.bio.trim() ? (
												<section className={sharedStyles.bioContainer} data-flx="persona.persona-edit-modal.section">
													<div
														className={clsx(
															markupStyles.markup,
															markupStyles.bio,
															markupStyles.mutedSpoilerContext,
															styles.previewBioContent,
														)}
														data-flx="persona.persona-edit-modal.preview-bio-content"
													>
														<SafeMarkdown
															content={formData.bio.trim()}
															options={{context: MarkdownContext.RESTRICTED_USER_BIO}}
															data-flx="persona.persona-edit-modal.safe-markdown"
														/>
													</div>
												</section>
											) : null}
											<div
												className={sharedStyles.connectionsCompactSeparator}
												data-flx="persona.persona-edit-modal.div--2"
											/>
											<div className={sharedStyles.connectionsContainer} data-flx="persona.persona-edit-modal.div--3">
												<div className={sharedStyles.connectionsTitle} data-flx="persona.persona-edit-modal.div--4">
													<Trans>Main account</Trans>
												</div>
												<div
													className={clsx(sharedStyles.connectionCard, styles.rootAccountCard)}
													data-flx="persona.persona-edit-modal.root-account-card"
												>
													<Avatar
														user={currentUser}
														size={32}
														className={styles.rootAccountAvatar}
														data-flx="persona.persona-edit-modal.root-account-avatar"
													/>
													<div
														className={styles.rootAccountInfo}
														data-flx="persona.persona-edit-modal.root-account-info"
													>
														<span
															className={sharedStyles.connectionCardName}
															data-flx="persona.persona-edit-modal.span--4"
														>
															{currentUser.globalName || currentUser.username}
														</span>
														<span
															className={styles.rootAccountUsername}
															data-flx="persona.persona-edit-modal.root-account-username"
														>
															@{currentUser.username}
														</span>
													</div>
												</div>
											</div>
										</ProfileCardContent>
									</ProfileCardLayout>
								</div>
							</div>
						)}
					</div>
				</div>
			</Modal.Content>
		</Modal.Root>
	);
});

PersonaEditModal.displayName = 'PersonaEditModal';

export const PERSONA_EDIT_MODAL_KEY = 'persona-edit-modal';

export const PERSONA_COPY_MODAL_KEY = 'persona-copy-modal';

/**
 * Close the persona's editor and open a new persona's, filled in from `source` (tyne-chat/tyne#599).
 * A key of its own, so the copy mounts afresh instead of taking over the open editor's state.
 */
export function openPersonaDuplicateModal(source: Persona): void {
	ModalCommands.popWithKey(PERSONA_EDIT_MODAL_KEY);
	ModalCommands.pushWithKey(
		ModalCommands.modal(() => (
			<PersonaEditModal
				copyOf={source}
				onClose={() => ModalCommands.popWithKey(PERSONA_COPY_MODAL_KEY)}
				data-flx="persona.persona-edit-modal.open-persona-duplicate-modal.persona-edit-modal"
			/>
		)),
		PERSONA_COPY_MODAL_KEY,
	);
}

export function openPersonaEditModal(persona?: Persona | null): void {
	ModalCommands.pushWithKey(
		ModalCommands.modal(() => (
			<PersonaEditModal
				persona={persona}
				onClose={() => ModalCommands.popWithKey(PERSONA_EDIT_MODAL_KEY)}
				data-flx="persona.persona-edit-modal.open-persona-edit-modal.persona-edit-modal"
			/>
		)),
		PERSONA_EDIT_MODAL_KEY,
	);
}
