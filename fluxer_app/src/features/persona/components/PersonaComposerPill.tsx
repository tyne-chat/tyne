// SPDX-License-Identifier: AGPL-3.0-or-later

import {PersonaAvatar} from '@app/features/persona/components/PersonaAvatar';
import SignalBarStore from '@app/features/signal_bar/state/SignalBarStore';
import {TextChannelIcon} from '@app/features/ui/components/icons/TextChannelIcon';
import FocusRing from '@app/features/ui/focus_ring/FocusRing';
import {Popout} from '@app/features/ui/popover/PopoverPopout';
import Users from '@app/features/user/state/Users';
import {msg} from '@lingui/core/macro';
import {useLingui} from '@lingui/react/macro';
import {clsx} from 'clsx';
import {observer} from 'mobx-react-lite';
import type React from 'react';
import {useState} from 'react';
import {normalizeSubprofile, PersonaStore} from '../state/PersonaStore';
import styles from './PersonaComposerPill.module.css';
import {PersonaPickerSheet} from './PersonaPickerSheet';

const MODE_MANUAL_DESCRIPTOR = msg({
	message: 'Manual',
	comment: 'Active persona mode manual',
});
const MODE_LAST_DESCRIPTOR = msg({
	message: 'Last used',
	comment: 'Active persona mode last used',
});
export const SENDING_AS_TAG_DESCRIPTOR = msg({
	message: 'Sending as {name} (Matched by tag) - Click to switch persona',
	comment: 'Tooltip when sending as a persona matched by persona tag',
});
const SENDING_AS_LATCHED_DESCRIPTOR = msg({
	message: '{name} ({mode}) - Click to switch persona',
	comment: 'Tooltip when sending as a latched persona',
});
const SENDING_AS_ROOT_DESCRIPTOR = msg({
	message: 'Sending as @{username} ({mode}) - Click to switch persona',
	comment: 'Tooltip when sending as root account with persona mode active',
});
const CHANNEL_MARK_DESCRIPTOR = msg({
	message: 'Active persona for this channel',
	comment:
		'Tooltip on the small # on the corner of the persona button in the message box, shown while each channel keeps its own persona',
});

interface PersonaComposerPillProps {
	channelId?: string;
	className?: string;
	text?: string;
	hasAttachments?: boolean;
	/** Sits in a row of icon buttons (the forum post composer) rather than beside the chat composer. */
	inButtonRow?: boolean;
}

export const PersonaComposerPill: React.FC<PersonaComposerPillProps> = observer(
	({channelId, className, text = '', hasAttachments = false, inButtonRow = false}) => {
		const {i18n} = useLingui();
		const [isMarkHovered, setIsMarkHovered] = useState(false);
		const currentUser = Users.getCurrentUser();
		const personas = PersonaStore.personas;
		// The persona selected for this composer's channel: the one for every channel, or this
		// channel's own when selections are kept per channel.
		const activePersona = PersonaStore.latchedPersonaFor(channelId ?? null);
		const isLatched = Boolean(activePersona);
		const mode = PersonaStore.activePersonaMode;
		const isPerChannel = PersonaStore.activePersonaScope === 'channel' && Boolean(channelId);

		// Hide if user has no personas configured
		if (!currentUser || personas.length === 0) {
			return null;
		}

		const {persona: effectivePersona, isFromTag} = PersonaStore.getEffectivePersonaForText(
			channelId ?? null,
			text,
			hasAttachments,
		);

		// A pick made here is made in this channel, so the signals lit in it follow what the pill
		// shows next. Signals in other channels keep the persona they were lit as.
		const affirmPick = (): void => {
			if (!channelId) return;
			const {persona} = PersonaStore.getEffectivePersonaForText(channelId ?? null, text, hasAttachments);
			SignalBarStore.affirmPersona(
				channelId,
				persona
					? normalizeSubprofile(persona, {
							display_tag_text: PersonaStore.displayTagText || null,
							display_tag_icon: PersonaStore.displayTagIcon || null,
						})
					: null,
			);
		};

		const modeLabel = mode === 'last' ? i18n._(MODE_LAST_DESCRIPTOR) : i18n._(MODE_MANUAL_DESCRIPTOR);

		let tooltipText: string;
		if (isFromTag && effectivePersona) {
			tooltipText = i18n._(SENDING_AS_TAG_DESCRIPTOR, {name: effectivePersona.name});
		} else if (isLatched && activePersona) {
			tooltipText = i18n._(SENDING_AS_LATCHED_DESCRIPTOR, {name: activePersona.name, mode: modeLabel});
		} else {
			tooltipText = i18n._(SENDING_AS_ROOT_DESCRIPTOR, {username: currentUser.username, mode: modeLabel});
		}

		// A function, because Popout makes a string tooltip the button's accessible name.
		const channelMarkTooltip = () => i18n._(CHANNEL_MARK_DESCRIPTOR);

		return (
			<div
				className={clsx(styles.pillContainer, inButtonRow && styles.inButtonRow, className)}
				data-flx="persona.composer-pill"
			>
				<Popout
					position="top-start"
					offsetMainAxis={8}
					tooltip={isPerChannel && isMarkHovered ? channelMarkTooltip : tooltipText}
					tooltipPosition="top"
					render={({onClose}) => (
						<PersonaPickerSheet
							onClose={onClose}
							showModes={true}
							selectedPersonaId={activePersona?.id ?? ''}
							perChannel={isPerChannel}
							onSelectPersona={(id) => {
								void PersonaStore.setActivePersona(id, true, undefined, channelId ?? null);
								affirmPick();
							}}
							onSelectAccount={() => {
								void PersonaStore.unlatch(false, channelId ?? null);
								affirmPick();
							}}
							data-flx="persona.persona-composer-pill.persona-picker-sheet"
						/>
					)}
					data-flx="persona.persona-composer-pill.popout"
				>
					<FocusRing offset={-2} data-flx="persona.persona-composer-pill.focus-ring">
						<button
							type="button"
							className={clsx(styles.pillButton, isPerChannel && styles.withChannelMark)}
							aria-label={tooltipText}
							data-flx="persona.persona-composer-pill.pill-button"
						>
							<PersonaAvatar
								user={currentUser}
								persona={effectivePersona ? PersonaStore.getKnownPersona(effectivePersona.id) : null}
								size={24}
								data-flx="persona.persona-composer-pill.persona-avatar"
							/>
							{/* "In each channel" is on: a switch to "Everywhere" shows here at once (tyne-chat/tyne#1355). */}
							{isPerChannel && (
								<span
									className={styles.channelMark}
									aria-hidden="true"
									onMouseEnter={() => setIsMarkHovered(true)}
									onMouseLeave={() => setIsMarkHovered(false)}
									data-flx="persona.persona-composer-pill.channel-mark"
								>
									<TextChannelIcon
										className={styles.channelMarkIcon}
										data-flx="persona.persona-composer-pill.channel-mark-icon"
									/>
								</span>
							)}
						</button>
					</FocusRing>
				</Popout>
			</div>
		);
	},
);
