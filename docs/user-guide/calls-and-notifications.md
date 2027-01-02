# Calls and notifications

How to join voice channels and calls, use your camera and share your screen, set up your microphone
and speakers, and control notifications on every app.

<!-- checked: fluxer_app/src/features/app/components/layout/ChannelItem.tsx, fluxer_app/src/features/channel/components/channel_view/GuildChannelView.tsx, fluxer_app/src/features/voice/hooks/usePendingVoiceConnection.tsx, fluxer_app/src/features/user/components/modals/tabs/advanced_settings_tab/AdvancedAppearanceControls.tsx, fluxer_app/src/features/app/components/layout/UserArea.tsx, fluxer_app/src/features/voice/utils/VoiceMessageDescriptors.ts, tyne-mobile: lib/features/channels/utils/navigation/navigate_to_channel_content.dart, tyne-mobile: lib/features/voice/presentation/sheets/voice_channel_join_bottom_sheet.dart -->
## Join a voice channel

- **Web and desktop:** click the voice channel in the channel list. You join straight away.
- **Android and iPhone:** tap the voice channel, then **Connect to voice**.

If Tyne says **You don't have permission to join this voice channel**, the community hasn't given
you access to it.

To be asked first, turn on **Require double-click to join voice channels** or **Confirm before
joining voice channels** in **User Settings** > **Advanced**.

In the web and desktop app, the buttons next to your name at the bottom left are **Mute microphone**
and **Deafen yourself** (stop hearing everyone); they work during any call. **Disconnect** leaves the
call.

<!-- checked: fluxer_app/src/features/channel/components/channel_header_components/CallButtons.tsx, fluxer_app/src/features/voice/components/IncomingCallUI.tsx, fluxer_app/src/features/channel/components/channel_view/dm_channel_view/shared.ts, fluxer_app/src/features/user/components/modals/tabs/privacy_safety_tab/CommunicationTab.tsx -->
## Call someone in a direct message or group

1. Open the direct message or group DM.
2. In the header, click **Start voice call**, or **Start video call** to start with your camera on.

When someone calls you, Tyne shows **Incoming call** with **Accept**, **Ignore** and **Reject**. If a
call is already going on in a conversation, its header offers **Join call**.

Who can call you is set in **User Settings** > **Privacy** > **Incoming calls**. Turn on **Receive
calls silently** to let calls through without ringing.

<!-- checked: fluxer_app/src/features/voice/utils/VoiceMessageDescriptors.ts, fluxer_app/src/features/voice/components/modals/screen_share_picker_modal/WebStreamSetupModal.tsx, fluxer_app/src/features/voice/components/modals/ScreenSharePickerModal.tsx, fluxer_app/src/features/voice/components/ActiveScreenShareMenu.tsx, fluxer_app/src/features/user/components/modals/tabs/UserVideoTab.tsx, tyne-mobile: lib/features/voice/utils/screen_share/screen_share_capability.dart, tyne-mobile: lib/features/voice/presentation/widgets/voice_connection_status/voice_connection_local_controls.dart, fluxer_app/src/features/voice/components/ForkOwnCameraControls.tsx, tyne-mobile: lib/features/voice/presentation/widgets/fork_own_camera/fork_own_camera_minimize_button.dart, tyne-mobile: lib/features/voice/presentation/widgets/fork_own_camera/fork_own_camera_corner.dart, tyne-mobile: lib/features/voice/presentation/widgets/fork_own_camera/fork_own_camera_stream_pane.dart -->
## Turn on your camera or share your screen

In a call, use the call controls:

- **Turn on camera** / **Turn off camera**.
- **Share your screen.** On the web, Tyne first asks for the stream quality, then your browser asks
  what to share. In the desktop app, you pick a screen or app window and choose **Share screen**.
  To stop, use **Stop streaming**.

On phones, **Share your screen** is in the call controls on Android 10 or newer, and on iPhone and
iPad.

You can move your own picture out of the way while somebody else is in the call, with your camera on or
off. In a browser or the desktop app, click **Minimize my own picture** in the top corner of your picture.
On phones and tablets, tap the button with two arrows that point at each other, on your picture. If you
do not see it, tap the call once. The picture shrinks into the bottom corner of the call, and the others
get its space. Others can still see you if your camera is on. To bring it back, click or tap the small
picture in the corner (**Show my own picture**). In the phone app, while you watch somebody's shared
screen, the small picture is below or beside the other people's pictures. It is hidden whenever they
are, as in full screen or while the chat is in their place.

Screen share quality and frame rate are set in **User Settings** > **Voice & video** > **Video**.
The server may limit them; the settings say so (**This instance currently allows screen sharing up
to …**).

<!-- checked: fluxer_app/src/features/user/components/modals/tabs/UserVoiceTab.tsx, fluxer_app/src/features/user/components/modals/tabs/UserVideoTab.tsx, fluxer_app/src/features/user/components/settings_utils/section_registry/VoiceVideoSections.ts, tyne-mobile: lib/features/settings/presentation/widgets/user_audio_and_video.dart -->
## Choose your microphone, speakers and camera

**Web and desktop:** **User Settings** > **Voice & video**.

- **Audio:** **Input device** (microphone), **Output device** (speakers or headphones), **Input
  volume**, **Output volume**, and the **Mic test**.
- **When your microphone sends:** whenever you speak loudly enough (the activity threshold, or
  **Auto-set activity threshold**), or only while you hold a key, with **Push to talk**. In a
  browser, push-to-talk only works while the Tyne tab is focused; the desktop app works
  system-wide.
- **Voice processing:** **Focused voice** (recommended; cleans up your mic for speech), **Direct
  input** (your audio untouched, for external audio software), or **Custom** (choose **Noise
  suppression**, **Echo cancellation** and **Automatic gain control** yourself).
- **Video:** **Camera**, **Camera quality**, **Mirror camera**, **Screen share quality**.

**Android and iPhone:** **Audio & video** in the settings list has the same input and output
devices and volumes, the input mode, voice processing, the mic test, video, and **Use speaker**.

<!-- checked: fluxer_app/src/features/voice/components/VoiceE2EEIndicator.tsx, fluxer_app/src/features/voice/state/ChannelE2EEStatus.ts, fluxer_app/src/features/voice/utils/VoiceMessageDescriptors.ts, fluxer_app/src/features/voice/engine/media_engine_facade/shared.ts, fluxer_app/src/features/i18n/locales/en-US/messages.po, tyne-mobile: lib/l10n/fluxer_en.arb (voiceChannelE2eeEncrypted, voiceCallE2eeEncrypted, voiceCallE2eeBroken) -->
## Are calls encrypted?

Tyne only says a call is end-to-end encrypted when it is. Look under the **Join** button and in the
call:

- **Microphone, camera, and screen share content are end-to-end encrypted.** or, for a direct or
  group call on the web and desktop, **This call is end-to-end encrypted.**: everyone in the call
  can encrypt, and your microphone, camera and screen are encrypted end to end.
- **End-to-end encryption is unavailable because an unsupported participant is in this call** (or
  **voice channel**): someone in the call can't encrypt, so it isn't.
- **No such line:** the call is not end-to-end encrypted. Only some communities have encrypted
  voice channels.

Other things to know:

- Screen share preview images (the thumbnails people see) are stored by Tyne for a short time and
  are **not** end-to-end encrypted. The stream settings say so and let you turn previews off.
- A call marked **P2P** is a direct connection: audio and video go straight between the people in
  the call, who can see each other's IP address. Tyne doesn't call these calls end-to-end
  encrypted.
- If a browser can't encrypt calls, it can't join an encrypted voice channel; the app says **This
  voice channel uses end-to-end encryption, and this browser can't join encrypted calls.** Use the
  desktop app, a phone app or another browser.

<!-- checked: fluxer_app/src/features/guild/components/modals/GuildNotificationSettingsModal.tsx, fluxer_app/src/features/ui/action_menu/items/GuildMenuData.tsx, fluxer_app/src/features/ui/action_menu/items/ChannelMenuData.tsx, fluxer_app/src/features/channel/components/MuteOptions.ts, fluxer_app/src/features/app/config/TimeWindowPresets.ts, tyne-mobile: lib/features/guilds/presentation/widgets/guild_menu_data.dart -->
## Notification settings for a community or channel

### For a whole community

Right-click the community in the community list (long-press it on a phone) and choose **Notification
settings**. There you can set:

- the community notification level: **All messages**, **Only mentions** or **Nothing**;
- **Mute (community name)**, which hides its unread badge and stops its notifications;
- **Suppress @everyone and @here** and **Suppress all role mentions**;
- **Mobile push notifications**, for push notifications from this community on your phone;
- **Unread badges**, and the community's **Reply mention preference**;
- **Notification overrides**: pick a channel or category and give it its own setting (**All**,
  **Mentions** or **Mute**).

To mute quickly, choose **Mute community** in the same menu.

### For one channel

Right-click the channel (long-press on a phone) and choose **Mute channel** or **Notification
settings**.

When you mute a community or channel, choose how long: from 15 minutes to 3 days, or **Until I turn
it back on**. To still see unread marks on muted channels, turn on **Show unread indicator on muted
channels** in **User Settings** > **Appearance** > **Channel list**.

### Mentions and replies

With **Only mentions**, a community notifies you when someone @mentions you. **Suppress @everyone
and @here** and **Suppress all role mentions** keep those broader mentions from notifying you.

A reply can @mention the person it replies to. In **User Settings** > **Notifications** >
**Mention preference**, choose what replies to your messages do by default: **No preference**,
**Prefer @mention** or **Prefer no @mention**.

<!-- checked: fluxer_app/src/features/user/components/modals/tabs/notifications_tab/Notifications.tsx, fluxer_app/src/features/user/components/modals/tabs/notifications_tab/PushSettings.tsx, fluxer_app/src/features/user/components/modals/tabs/DesktopSettingsTab.tsx, fluxer_app/src/features/ui/state/Notification.ts, fluxer_app/src/features/platform/push/PushSubscriptionService.ts -->
## Notifications on the web and desktop app

Open **User Settings** > **Notifications** > **General**:

- **Enable desktop notifications** (desktop app; uses your system's notification centre) or **Enable
  browser notifications** (web). Your browser or system may ask you to allow notifications for Tyne.
- **Enable unread message badge.**

In a browser tab, notifications only appear while Tyne is open in the tab. The desktop app shows
them while it is running; to keep it running when you close the window, use **Close to tray** (or
**Close to menu bar** on a Mac) in **User Settings** > **Windows app** / **macOS app** / **Linux
app**.

<!-- checked: fluxer_app/src/features/user/components/modals/tabs/notifications_tab/PushSettings.tsx, tyne-mobile: lib/features/settings/presentation/widgets/user_notifications_settings.dart -->
### Why your phone is quiet while you're at your computer

Tyne doesn't send push notifications to your phone while you are active on a computer. **Push
notification inactive timeout** (in **Notifications**, on any app) sets how long you must be inactive
on the computer, from 1 to 10 minutes, before your phone gets push notifications again. Closing Tyne
on the computer also lets them through.

<!-- checked: tyne-mobile: lib/core/push/push_service_factory.dart, tyne-mobile: android/app/build.gradle.kts, tyne-mobile: lib/features/settings/presentation/widgets/user_notifications_settings.dart, tyne-mobile: lib/features/settings/presentation/widgets/user_notifications_push_delivery_details.dart, tyne-mobile: lib/features/settings/providers/commerce/push_delivery_details_provider.dart, tyne-mobile: lib/core/push/delivery/display.dart, tyne-mobile: lib/core/push/unified_push/unified_push_distributor_ui.dart, tyne-mobile: lib/core/push/relay_consent/push_relay_consent_sheet.dart, tyne-mobile: lib/features/settings/presentation/widgets/fork_notification_alert_every_message_switch.dart, tyne-mobile: lib/core/push/notification/fork_alert_every_message.dart, tyne-mobile: lib/features/settings/presentation/widgets/user_notifications_permission_banner.dart -->
## Push notifications on Android and iPhone

Open **Notifications** in the settings list. **Enable notifications** must be on, and the phone must
allow Tyne to show notifications. If it doesn't, the app shows **Notifications blocked** with **Open
settings**.

### How Android receives push notifications

The Android app receives push notifications through UnifiedPush. It has a built-in way to receive
them that uses Google Play services, and it also works with a UnifiedPush distributor app such as
ntfy.

In **Notifications**, the app shows how pushes reach this phone:

- **Push provider** and **Distributor**. If you have more than one distributor, tap **Distributor**
  (**Choose distributor**) to pick one. **Not selected** means no distributor is set up.
- **Background delivery: Restricted** means Android is stopping Tyne from running in the background,
  so notifications arrive late or not at all. Tap it and allow Tyne to run in the background.

If the app asks you to agree to a **Push notification relay** notice, choose **Agree and continue**
to get push notifications on this device. **Not now** leaves them off.

### "Alert for every message" (Android)

By default, a busy conversation alerts you once, then updates quietly until you read or dismiss it.
To be alerted for every message, turn on **Alert for every message** in **Notifications**.

### iPhone and iPad

The iPhone app uses Apple's push notifications. Allow notifications for Tyne when iOS asks, or later
in the iPhone's Settings.

<!-- checked: fluxer_app/src/features/app/components/floating/UserAreaPopout.tsx, fluxer_app/src/features/user/components/modals/StatusChangeBottomSheet.tsx, tyne-mobile: lib/features/profile/presentation/widgets/user_profile_self_card.dart, tyne-mobile: lib/features/profile/presentation/sheets/status_change_sheet.dart -->
## Do not disturb and your status

- **Web and desktop:** click your avatar next to your name at the bottom left and choose a status.
- **Android and iPhone:** tap **You**, then **Set status**.

| Status | What it does |
|---|---|
| **Online** | Shows you as online. |
| **Idle** | Shows you as idle. |
| **Do not disturb** | You won't receive notifications on desktop. |
| **Invisible** | You'll appear offline. |

You can also **Set a custom status**.

## Common problems

<!-- checked: tyne-mobile: lib/features/settings/presentation/widgets/user_notifications_push_delivery_details.dart, tyne-mobile: lib/features/settings/presentation/widgets/user_notifications_permission_banner.dart, fluxer_app/src/features/user/components/modals/tabs/notifications_tab/PushSettings.tsx, fluxer_app/src/features/guild/components/modals/GuildNotificationSettingsModal.tsx -->
### No notifications on Android

Go through these in order:

1. **Are you active on a computer?** While you are, your phone gets no push notifications. Wait for
   the **Push notification inactive timeout**, or close Tyne on the computer.
2. **Notifications allowed?** In **Notifications**, **Enable notifications** is on and there is no
   **Notifications blocked** message. If there is, tap **Open settings** and allow notifications for
   Tyne.
3. **Background delivery restricted?** If **Notifications** shows **Background delivery:
   Restricted**, tap it and allow Tyne to run in the background. Some phones also have their own
   battery or power saving modes that stop apps in the background; allow Tyne there too, or turn the
   mode off.
4. **Distributor set up?** If **Distributor** says **Not selected**, no way of receiving pushes is set
   up. On a phone without Google Play services, install a UnifiedPush distributor app such as ntfy,
   then open Tyne again and choose it.
5. **Muted?** Check the community's and channel's **Notification settings**: the level may be
   **Nothing** or **Only mentions**, or the community or channel may be muted.
6. **Only one alert in a busy chat?** That is the default; turn on **Alert for every message**.

**Work profiles:** if Tyne is installed in a work profile, Android doesn't show its notifications
while work apps are paused. Turn work apps back on, or install Tyne in your personal profile.

<!-- checked: fluxer_app/src/features/user/components/modals/tabs/UserVoiceTab.tsx, fluxer_app/src/features/voice/utils/VoiceMessageDescriptors.ts, tyne-mobile: lib/features/settings/presentation/widgets/user_audio_and_video.dart -->
### I can't hear people

- Check you are not deafened: the button next to your name says **Undeafen yourself** if you are.
- In **Voice & video** (phones: **Audio & video**), check **Output device** and **Output volume**.
- Someone may be turned down for you: right-click them in the call (long-press on a phone) and check
  **User volume**.
- In some browsers you can't choose the output device; Tyne says **Voice uses your system output
  device in this browser. Change it in your system settings.**
- On a phone, check the phone's volume, and **Use speaker** in **Audio & video**.

<!-- checked: fluxer_app/src/features/user/components/modals/tabs/UserVoiceTab.tsx, fluxer_app/src/features/user/components/modals/tabs/DesktopSettingsTab.tsx, fluxer_app/src/features/voice/components/modals/screen_share_picker_modal/ScreenSharePickerDisplayPermissionPrompt.tsx, tyne-mobile: lib/l10n/fluxer_en.arb (voiceMicPermissionRequired, voiceCameraPermissionRequired) -->
### Nobody can hear me, or the microphone doesn't work

- **Browser:** if Tyne says **Allow Tyne to access your microphone. Check your browser's address bar
  or settings.**, click **Allow microphone** and accept your browser's prompt. If you blocked it
  before, allow the microphone for the site in your browser's settings (usually the icon in the
  address bar).
- **No microphone found:** connect a microphone and try again, then pick it as **Input device**.
- **Mac desktop app:** macOS must allow Tyne to use the microphone, camera and screen recording. The
  desktop app settings show the permissions under **macOS permissions**. For screen sharing, allow
  Tyne under System Settings > Privacy & Security > Screen Recording, and restart Tyne if it was
  already allowed.
- **Android and iPhone:** if the app says **Allow microphone access to unmute in this call.**, allow
  the microphone for Tyne in the phone's settings. The camera needs its own permission (**Camera
  permission is required for video.**).
- Check you are not muted, and that push-to-talk is off or you are holding the key.
- Try the **Mic test** in **Voice & video** to see whether Tyne hears you.
