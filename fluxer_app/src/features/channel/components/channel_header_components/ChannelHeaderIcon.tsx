// SPDX-License-Identifier: AGPL-3.0-or-later

import {useMergeRefs} from '@app/features/app/hooks/useMergeRefs';
import styles from '@app/features/channel/components/ChannelHeader.module.css';
import type {KeybindCommand} from '@app/features/input/state/InputKeybind';
import FocusRing from '@app/features/ui/focus_ring/FocusRing';
import {TooltipWithKeybind} from '@app/features/ui/keybind_hint/KeybindHint';
import MobileLayout from '@app/features/ui/state/MobileLayout';
import {Tooltip} from '@app/features/ui/tooltip/Tooltip';
import type {Icon, IconWeight} from '@phosphor-icons/react';
import {clsx} from 'clsx';
import {observer} from 'mobx-react-lite';
import React, {useCallback, useRef} from 'react';

// Fork imports.

import {MentionBadge} from '@app/features/ui/components/MentionBadge';

interface ChannelHeaderIconProps extends Omit<React.ButtonHTMLAttributes<HTMLButtonElement>, 'children'> {
	icon: Icon;
	iconWeight?: IconWeight;
	label: string;
	tooltipHint?: string;
	isSelected?: boolean;
	onClick?: React.MouseEventHandler<HTMLButtonElement>;
	onContextMenu?: React.MouseEventHandler<HTMLButtonElement>;
	disabled?: boolean;
	keybindAction?: KeybindCommand;
	badgeCount?: number;
	hasUnread?: boolean;
}

export const ChannelHeaderIcon = observer(
	React.forwardRef<HTMLButtonElement, ChannelHeaderIconProps>((props, ref) => {
		const {
			icon: Icon,
			iconWeight,
			label,
			tooltipHint,
			isSelected = false,
			onClick,
			disabled = false,
			keybindAction,
			className,
			badgeCount,
			hasUnread,
			...rest
		} = props;
		const mobile = MobileLayout.enabled;
		const buttonRef = useRef<HTMLButtonElement | null>(null);
		const mergedRef = useMergeRefs([ref, buttonRef]);
		const hasPopup = rest['aria-haspopup'] !== undefined;
		const ariaPressed = rest['aria-pressed'] ?? (!hasPopup && isSelected ? true : undefined);
		const tooltipText = useCallback(
			() => (
				<TooltipWithKeybind
					label={label}
					hint={tooltipHint}
					action={keybindAction}
					data-flx="channel.channel-header-components.channel-header-icon.tooltip-text.tooltip-with-keybind"
				/>
			),
			[label, tooltipHint, keybindAction],
		);
		// Fork: the mention badge or unread dot on a collapsed panel's button, and the label that says so.
		const showBadge = badgeCount !== undefined && badgeCount > 0;
		const plainLabel = hasUnread ? `${label} (*)` : label;
		const button = (
			<FocusRing
				offset={-2}
				enabled={!disabled}
				data-flx="channel.channel-header-components.channel-header-icon.focus-ring"
			>
				<button
					data-header-label={label}
					data-flx="channel.channel-header-components.channel-header-icon.icon-button.undefined"
					{...rest}
					ref={mergedRef}
					type="button"
					className={clsx(
						mobile && styles.iconButtonMobile,
						!mobile && (isSelected ? styles.iconButtonSelected : styles.iconButtonDefault),
						className,
					)}
					aria-label={showBadge ? `${label} (${badgeCount})` : plainLabel}
					aria-description={tooltipHint}
					aria-pressed={ariaPressed}
					onClick={disabled ? undefined : onClick}
					disabled={disabled}
					style={{opacity: disabled ? 0.5 : 1, cursor: disabled ? 'not-allowed' : 'pointer'}}
				>
					<Icon
						weight={iconWeight}
						className={mobile ? styles.buttonIconMobile : styles.buttonIcon}
						data-flx="channel.channel-header-components.channel-header-icon.button-icon"
					/>
					{showBadge ? (
						<div
							className={styles.headerButtonBadge}
							data-header-badge={badgeCount}
							data-flx="channel.channel-header-components.channel-header-icon.header-button-badge"
						>
							<MentionBadge
								mentionCount={badgeCount}
								size="small"
								data-flx="channel.channel-header-components.channel-header-icon.mention-badge"
							/>
						</div>
					) : null}
					{!showBadge && hasUnread ? (
						<span
							className={styles.headerButtonUnreadDot}
							aria-hidden="true"
							data-flx="channel.channel-header-components.channel-header-icon.header-button-unread-dot"
						/>
					) : null}
				</button>
			</FocusRing>
		);
		if (disabled) {
			return (
				<Tooltip
					text={tooltipText}
					position="bottom"
					data-flx="channel.channel-header-components.channel-header-icon.tooltip"
				>
					<div style={{display: 'inline-flex'}} data-flx="channel.channel-header-components.channel-header-icon.div">
						{button}
					</div>
				</Tooltip>
			);
		}
		return (
			<Tooltip
				text={tooltipText}
				position="bottom"
				data-flx="channel.channel-header-components.channel-header-icon.tooltip--2"
			>
				{button}
			</Tooltip>
		);
	}),
);

ChannelHeaderIcon.displayName = 'ChannelHeaderIcon';
