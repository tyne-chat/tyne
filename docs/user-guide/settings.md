# User Settings

A tour of **User Settings**: what each section holds and where to find common options. The first
part covers the web and desktop app; the second covers the Android and iPhone apps, which are laid
out differently.

<!-- checked: fluxer_app/src/features/app/components/layout/UserArea.tsx, fluxer_app/src/features/app/components/dialogs/components/DesktopSettingsView.tsx, fluxer_app/src/features/user/components/settings_utils/SettingsConstants.tsx, fluxer_app/src/features/user/components/settings_utils/SettingsNavigationGroups.ts, tyne-mobile: lib/features/profile/presentation/widgets/user_profile_view.dart -->
## Open User Settings

- **Web and desktop:** click the gear button (**User settings**) next to your name at the bottom
  left.
- **Android and iPhone:** tap **You** in the bottom bar, then the gear button (**Open settings**).

To find an option quickly, type in **Search settings…** at the top of the list.

In a narrow window, the settings show either the list of sections or the open section, not both.

## Web and desktop app

The list is grouped into **Your account**, **Billing** (only if the server offers paid features),
**App settings** and **Developer**. **Sign out** is at the bottom.

<!-- checked: fluxer_app/src/features/app/components/dialogs/shared/UnsavedChangesBannerContent.tsx, fluxer_app/src/features/ui/unsaved_changes/ForkDiscardChangesModal.tsx, tyne-mobile: lib/features/ui/settings/fluxer_save_bar.dart, tyne-mobile: lib/features/ui/settings/fluxer_unsaved_changes_banner.dart, tyne-mobile: lib/features/ui/settings/fork_discard_changes_sheet.dart, fluxer_app/src/features/user/components/settings_utils/ForkUnsavedSettingsTab.ts, fluxer_app/src/features/user/components/modals/UserSettingsModal.tsx, fluxer_app/src/features/guild/components/modals/GuildSettingsModal.tsx, tyne-mobile: lib/features/ui/settings/fork_unsaved_page_guard.dart, fluxer_app/src/features/ui/unsaved_changes/ForkLeaveGuard.tsx, fluxer_desktop/src/main/ForkUnsavedEdits.ts -->
### Unsaved changes

When a section has changes you have not saved, a bar shows **Reset** and **Save changes**. Until you
use one of them, the section stays open: closing the settings, clicking another section, following a
settings link or searching only makes the bar flash. A search you typed meanwhile shows its results
as soon as the changes are saved or reset. Community settings keep unsaved changes in the same way.

Leaving Tyne asks too. In a browser, reloading the page or closing the tab brings up the browser's own
question, such as "Leave site?". The desktop app asks **Discard unsaved changes?** before you quit it,
close or reload the window, or restart it for an update. Closing a window that only hides Tyne in the
tray does not ask: your changes are still there when you open it again.

**Reset** asks first (**Discard unsaved changes?**): **Keep editing** goes back to your changes,
**Discard changes** throws them away. **Keep editing** is the one selected, so pressing Space or
Enter again keeps your changes, and **Discard changes** does nothing for the first moment after
the question opens, so a double click on **Reset** cannot reach it. Escape also keeps your changes.

The Android and iPhone apps work the same way: Back, the arrow at the top or closing the page only
makes the bar flash while a settings, community or channel page has unsaved changes, and they ask the
same question when you tap **Reset** in the bar.
**Keep editing** is at the bottom of the sheet, and **Discard changes** ignores taps for the first
moment there too.

<!-- checked: fluxer_app/src/features/user/components/modals/tabs/MyProfileTab.tsx, fluxer_app/src/features/user/components/modals/tabs/my_profile_tab/MyProfileTabUsernameSection.tsx, fluxer_app/src/features/user/components/modals/tabs/my_profile_tab/ProfileTypeSelector.tsx, fluxer_app/src/features/user/components/modals/tabs/my_profile_tab/TimezoneProfileSettings.tsx, fluxer_app/src/features/user/components/modals/tabs/my_profile_tab/ProfileBadgeSettings.tsx -->
### Profile

Click your name and avatar at the top of the list (**Edit your profile**). Here you change your
**Display name**, **Change username**, avatar, banner, **About me**, **Pronouns**, **Accent
color**, time zone (**Profile local time**) and which **Badges** people see. A live preview shows
the result. Click **Save changes** when you are done.

**Profile type** switches between your **Global profile** and a per-community profile, which only
that community sees (for example a **Community nickname**).

<!-- checked: fluxer_app/src/features/user/components/modals/tabs/account_security_tab/AccountSecuritySections.tsx, fluxer_app/src/features/user/components/modals/tabs/account_security_tab/AccountTab.tsx, fluxer_app/src/features/user/components/modals/tabs/account_security_tab/SecurityTab.tsx, fluxer_app/src/features/user/components/modals/tabs/account_security_tab/DangerZoneTab.tsx, fluxer_app/src/features/auth/components/modals/AccountDeleteModal.tsx, fluxer_app/src/features/auth/components/modals/AccountDisableModal.tsx, fluxer_api/src/api/auth/AuthUtility.ts, fluxer_common/js/fluxer-config/src/ConfigLoader.ts -->
### Account

- **Sign-in details:** your **Email address** (**Change email**) and **Password** (**Change
  password**, with when it was last changed).
- **Security:**
  - **Two-factor authentication**: **Authenticator app** and **Backup codes**.
  - **Passkeys**: add, rename and delete passkeys, and **Require a passkey as your second factor**.
  - **Apps and devices**: **Manage** next to **Authorized apps** (apps you allowed to use your
    account) and next to **Devices** (where you are signed in).
- **Danger zone:** **Disable account** and **Delete account**.
- **Blocked users:** people you have blocked.

[Signing in and account security](signing-in.md) explains passkeys, two-factor authentication and
devices step by step.

#### Disable or delete your account

- **Disable account** signs you out everywhere. Sign in again whenever you want to turn it back on.
- **Delete account** schedules your account for deletion. The app says you can cancel within 14
  days: sign in again to cancel. After that the account is deleted permanently, and you can no
  longer delete the messages you sent. To export your data or delete your messages first, use
  **Privacy** > **Data export** and **Data deletion** before you delete the account.

Both ask you to confirm it's you.

<!-- checked: fluxer_app/src/features/user/components/settings_utils/section_registry/PrivacySafetySections.ts, fluxer_app/src/features/user/components/modals/tabs/privacy_safety_tab/ProfilePrivacyTab.tsx, fluxer_app/src/features/user/components/modals/tabs/privacy_safety_tab/ConnectionsTab.tsx, fluxer_app/src/features/user/components/modals/tabs/privacy_safety_tab/CommunicationTab.tsx, fluxer_app/src/features/user/components/modals/tabs/privacy_safety_tab/ActiveNowTab.tsx, fluxer_app/src/features/user/components/modals/tabs/privacy_safety_tab/SensitiveContentTab.tsx, fluxer_app/src/features/user/components/modals/tabs/privacy_safety_tab/DataExportTab.tsx, fluxer_app/src/features/user/components/modals/tabs/privacy_safety_tab/data_request_modal/DataRequestModal.tsx, fluxer_app/src/features/ui/action_menu/items/GuildMenuData.tsx -->
### Privacy

**Who can DM you or send you friend requests:**

- **Friend requests:** **Everyone**, or turn that off and pick groups: **Friends of friends**
  (people who share at least one friend with you) and **Members of a community** (people who share a
  community with you).
- **Direct messages:** friends can always message you. **Allow direct messages from community
  members** and **Allow direct messages from community bots** cover people and bots you only share a
  community with. They apply to communities you join from now on. To change one community, right-click
  it in the community list (long-press on a phone) and choose **Privacy settings**.

**Other sections:**

- **Profile privacy** (**Who can see your full profile**): **Friends and all communities**,
  **Friends and small communities only** (communities with 200 or fewer members) or **Friends
  only**.
- **Communication:** **Incoming calls** (who can call you, and **Receive calls silently**) and
  **Group chats** (who can add you to a group chat without asking).
- **Activity sharing:** whether friends see which voice channel you're in on their **Active now**
  list. You can change this once every 24 hours.
- **Sensitive content:** **Show**, **Blur** or **Block** sensitive media, separately for direct
  messages from friends, direct messages from others, and messages in community channels.
- **Data export:** **Export my data** builds an archive of your messages and account data. Choose
  **Everything** or a **Custom selection**. Tyne emails you when it is ready; the download expires
  after 7 days. You can also download it from this section when it is ready.
- **Data deletion:** **Delete my messages** permanently deletes the messages you sent, everywhere or
  where you choose. It can't be undone.

<!-- checked: fluxer_app/src/features/user/components/modals/tabs/LinkedAccountsTab.tsx, fluxer_app/src/features/persona/components/settings -->
### Connections

Link outside accounts and domains to your profile with **Add connection**. You can always verify a
domain you own; a Bluesky account can be linked if the server offers it. Verified connections show
on your profile.

### Personas

Create and manage your personas: their names, avatars and tags, and how Tyne picks the persona you
write as. See [Personas](personas.md).

<!-- checked: fluxer_app/src/features/user/components/modals/tabs/AppearanceTab.tsx, fluxer_app/src/features/user/components/modals/tabs/appearance_tab/ScalingTab.tsx, fluxer_app/src/features/user/components/modals/tabs/appearance_tab/AppFontTab.tsx, fluxer_app/src/features/user/components/modals/tabs/appearance_tab/MessagesTab.tsx, fluxer_app/src/features/user/components/modals/tabs/appearance_tab/StreamerModeTab.tsx, fluxer_app/src/features/user/components/settings_utils/AppZoomLevelUtils.ts, fluxer_app/src/features/accessibility/state/Accessibility.ts, fluxer_app/src/features/input/state/InputKeybind.ts -->
### Appearance

- **Theme:** links to **Themes**, where the theme is chosen.
- **App zoom level** (desktop app only): makes the whole app larger or smaller, from 50% to 200%.
  In a web browser, use the browser's own zoom instead.
- **App font:** **Use system font** shows the app in your device's own font.
- **Messages:** **Comfy** or **Dense** layout, the space between message groups, and **Hide user
  avatars**.
- **Chat font scaling:** the **Chat font size** of messages.
- **Interface**, **Channel list** and **Active now:** typing indicators in the channel list, unread
  marks on muted channels, and the Active now panel.
- **Streaming privacy:** hides private details, invite links, sounds and alerts while you share your
  screen. It can turn on by itself when OBS or XSplit is running.

<!-- checked: fluxer_app/src/features/theme_settings/ThemesTab.tsx, fluxer_app/src/features/theme_settings/components/ThemeSelector.tsx, fluxer_app/src/features/theme_settings/components/BaseThemeSection.tsx, fluxer_app/src/features/theme_settings/components/ThisAccountSection.tsx, fluxer_app/src/features/user/components/settings_utils/section_registry/ThemesSections.ts -->
### Themes

- **Base theme:** System, Dark, Dark (legacy), Coal or Light. System follows your device's light or
  dark setting. **Sync theme across devices** keeps the same theme on all your devices; turn it off
  to keep this device on its own theme.
- **Your themes**, **Colors and fonts**, **Assets**, **Share and back up** and **Quick CSS**: make
  and share your own themes.
- **This account** (desktop app): with several accounts in the desktop app, choose whether this
  account uses the desktop app's theme or its own.

<!-- checked: fluxer_app/src/features/user/components/modals/tabs/NotificationsTab.tsx, fluxer_app/src/features/user/components/modals/tabs/notifications_tab/Notifications.tsx, fluxer_app/src/features/user/components/modals/tabs/notifications_tab/PushSettings.tsx, fluxer_app/src/features/user/components/modals/tabs/notifications_tab/NotificationsTabSounds.tsx, fluxer_app/src/features/user/components/modals/tabs/notifications_tab/MentionPreferenceTab.tsx -->
### Notifications

- **General:** **Enable desktop notifications** (desktop app) or **Enable browser notifications**
  (web), **Enable unread message badge**, and **Push notification inactive timeout**.
- **Mention preference:** whether replies to your messages @mention you by default.
- **Sounds:** master volume, per-sound volume, your own sound files, and **Disable all notification
  sounds**.
- **Text-to-speech notifications:** whether incoming messages are read aloud.

Notification settings for one community or channel are not here: see [Calls and
notifications](calls-and-notifications.md).

<!-- checked: fluxer_app/src/features/user/components/modals/tabs/ChatSettingsTab.tsx, fluxer_app/src/features/user/components/modals/tabs/chat_settings_tab/DisplayTab.tsx, fluxer_app/src/features/user/components/modals/tabs/chat_settings_tab/ChatSettingsTabInputTab.tsx -->
### Chat

- **Display:** reactions, link previews, how media is shown, and when spoilers are revealed.
- **Input:** for example **Turn text smileys into emoji**.

<!-- checked: fluxer_app/src/features/user/components/modals/tabs/VoiceVideoTab.tsx, fluxer_app/src/features/user/components/modals/tabs/UserVoiceTab.tsx, fluxer_app/src/features/user/components/modals/tabs/UserVideoTab.tsx -->
### Voice & video

- **Audio:** **Input device**, **Output device**, their volumes, push-to-talk, voice processing,
  **Mic test** and **Entrance sound**.
- **Video:** **Camera**, camera and **Screen share quality**, and frame rate.

[Calls and notifications](calls-and-notifications.md) explains these settings.

<!-- checked: fluxer_app/src/features/user/components/modals/tabs/AccessibilityTab.tsx, fluxer_app/src/features/user/components/modals/tabs/accessibility_tab/VisualTab.tsx, fluxer_app/src/features/user/components/modals/tabs/accessibility_tab/AnimationTab.tsx, fluxer_app/src/features/user/components/modals/tabs/accessibility_tab/MotionTab.tsx, fluxer_app/src/features/user/components/modals/tabs/accessibility_tab/KeyboardTab.tsx, fluxer_app/src/features/user/components/settings_utils/section_registry/AccessibilitySections.ts -->
### Accessibility

- **Visual:** saturation, **Dim strikethrough text**, **Always underline links**, and **DM message
  previews**.
- **Screen reader:** which chat updates are announced.
- **Text-to-speech:** speech settings.
- **Keyboard:** keyboard navigation and focus options.
- **Animation:** whether GIFs, animated emoji and stickers play.
- **Motion:** **Reduce motion**, or follow your device's setting.

<!-- checked: fluxer_app/src/features/user/components/modals/tabs/LanguageTab.tsx -->
### Language

**Interface language**, **Regional format** (how dates, times and numbers look), **Time format**
(**Auto**, **12-hour** or **24-hour**), **Date format** and **Spellcheck** (with your own
dictionary of words).

<!-- checked: fluxer_app/src/features/user/components/modals/tabs/KeybindsTab.tsx, fluxer_app/src/features/input/state/InputKeybind.ts -->
### Keybinds

Every keyboard shortcut, which you can search and change. Some defaults (Cmd instead of Ctrl on a
Mac):

| Shortcut | Action |
|---|---|
| Ctrl+K | Quick switcher |
| Ctrl+Shift+M | Mute or unmute your microphone |
| Ctrl+Shift+D | Deafen or undeafen |

In the desktop app, Ctrl+= and Ctrl+- zoom in and out, and Ctrl+0 resets the zoom.

<!-- checked: fluxer_app/src/features/user/components/modals/tabs/DesktopSettingsTab.tsx, fluxer_app/src/features/user/components/modals/tabs/advanced_settings_tab/AdvancedSettingsCategories.ts, fluxer_app/src/features/user/components/modals/tabs/advanced_settings_tab/AdvancedAppearanceControls.tsx -->
### Windows app, macOS app or Linux app

Only in the desktop app, named after your system. **Launch Tyne at login**, start minimised, the
tray or menu bar icon, minimise or close to the tray, the unread badge on the app icon, and on a Mac
the permissions the app has.

### Advanced

Extra options, grouped by topic (for example Voice, Appearance, Notifications, Privacy). Among them:
**Require double-click to join voice channels** and **Confirm before joining voice channels**.

### Developer

**Applications**, **Embed debugger** and **Design system** are for people who build bots and apps.

## Android and iPhone

<!-- checked: tyne-mobile: lib/features/settings/presentation/user_settings_nav.dart, tyne-mobile: lib/features/settings/utils/user_settings/user_settings_nav_l10n.dart, tyne-mobile: lib/features/settings/utils/user_settings/user_settings_staff_only_utils.dart, tyne-mobile: lib/core/platform/alternate_app_icon_settings.dart, tyne-mobile: lib/core/updater/app_update_service.dart -->
### The settings list

Tap **You**, then the gear. The list has:

- **Your account:** **Profile**, **Security & login**, **Privacy dashboard**, **Authorized apps**,
  **Blocked users**, **Linked devices**, **Connections**, **Personas**.
- **Application:** **Look & feel**, **Notifications**, **Accessibility**, **Chat**, **Audio &
  video**, **Language & time**, **Default apps**, **Advanced**.
- **Developer:** **Applications**.
- A **Staff-only** group (**Developer tools**, **Limits config**, **Feature flags**). These are
  testing tools; you don't need them.
- **App licenses** and **Sign out**. On Android, **Check for updates** is at the bottom too.

<!-- checked: tyne-mobile: lib/features/settings/presentation/widgets/user_security_login.dart, tyne-mobile: lib/features/settings/presentation/widgets/app_lock_settings_row.dart, tyne-mobile: lib/features/settings/presentation/sheets/app_lock_sheet.dart, tyne-mobile: lib/features/settings/presentation/widgets/user_privacy_dashboard.dart, tyne-mobile: lib/features/settings/presentation/widgets/user_linked_devices.dart, tyne-mobile: lib/features/settings/presentation/widgets/user_look_and_feel.dart, tyne-mobile: lib/features/settings/presentation/widgets/user_audio_and_video.dart, tyne-mobile: lib/features/settings/presentation/widgets/user_language_and_time.dart, tyne-mobile: lib/features/settings/presentation/widgets/user_default_apps.dart, tyne-mobile: lib/features/settings/presentation/widgets/user_notifications_settings.dart, tyne-mobile: lib/features/settings/presentation/widgets/fork_notification_alert_every_message_switch.dart, tyne-mobile: lib/core/instance/instance_endpoint_normalizer.dart -->
### Where things are on the phone

| Web and desktop | Android and iPhone |
|---|---|
| **Account** | **Security & login**: email, password, two-factor authentication, passkeys, **App lock**, and the **Danger zone** (disable or delete your account) |
| **Privacy** | **Privacy dashboard**: the same choices, plus **Data export** and **Data deletion** |
| **Account** > **Devices** | **Linked devices** |
| **Appearance** and **Themes** | **Look & feel**: theme, **Theme colors**, **App zoom level**, **Chat wallpaper**, message layout |
| **Voice & video** | **Audio & video** |
| **Language** | **Language & time** |
| **Keybinds** | Not on phones |
| **Windows app** / **macOS app** / **Linux app** | Not on phones |

### Only on phones

- **App lock** (in **Security & login**): ask for a PIN, or your fingerprint or face if the phone
  supports it, before the app opens. It applies to every account on the device, and you choose how
  long the app can be in the background before it locks.
- **Default apps:** which web browser opens links.
- **App zoom level** in **Look & feel**: makes the whole app larger or smaller.
- **Use speaker** in **Audio & video**.
- **Android only:** in **Notifications**, how push notifications reach your phone, and **Alert for
  every message** (see [Calls and notifications](calls-and-notifications.md)). On some phones, **Use
  Material You colors** in **Look & feel**.

### Differences to know

- **iPhone and iPad:** **Security & login** has no **Passkeys** section. Add and manage passkeys on
  the web.
- Some option names differ slightly between the apps, for example **Linked devices** (phone) and
  **Devices** (web), or **Look & feel** and **Appearance**.
- Some screens in the phone apps still say "Fluxer", the app Tyne is based on.

## Common problems

### I can't find a setting

Use **Search settings…** at the top of the settings list. Settings for one community or one channel
are in that community's or channel's menu, not in User Settings: right-click it (long-press on a
phone) and choose **Notification settings** or **Privacy settings**.

### My theme changed on another device

**Sync theme across devices** is on in **Themes** (web and desktop) or **Look & feel** (phones).
Turn it off on the device that should keep its own theme.

### There is no App zoom level in my browser

**App zoom level** is only in the desktop app and the phone apps. In a browser, use the browser's
zoom (Ctrl and + or -, Cmd on a Mac).
