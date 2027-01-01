# Troubleshooting

Common problems and what to do about them. If yours isn't here, or the fix doesn't help, see
[Reporting a bug](#reporting-a-bug).

## Tyne looks out of date after an update

<!-- checked: fluxer_app/src/features/app/state/Updater.ts, fluxer_app/src/features/channel/components/channel_header_components/UpdaterIcon.tsx, fluxer_desktop/src/main/ForkShellUpdate.ts -->

Each app updates differently:

- **Web:** open tabs keep the version they loaded until you reload. Click the update icon at the
  top of the conversation (**Reload Tyne to use web update**), or reload the page. If it still
  looks old, do a hard refresh: <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>R</kbd>
  (<kbd>⌘</kbd>+<kbd>Shift</kbd>+<kbd>R</kbd> on a Mac).
- **Desktop app:** it changes only when you install a new desktop version; reloading doesn't help.
  Right-click the Tyne icon in the tray (on macOS, click the menu bar icon), choose **Check for
  updates**, and let Tyne restart.
- **Android:** settings > **Check for updates**.
- **iPhone and iPad:** update Tyne in the TestFlight app.

Details for each app are in [Updating the apps](apps.md#the-app-looks-out-of-date).

## Signed out, or everything failing at once

<!-- checked: fluxer_api/src/api/middleware/RateLimitMiddleware.ts, fluxer_app/src/features/platform/transport/RestTransport.ts, fluxer_app/src/features/i18n/utils/RateLimitDuration.ts, fluxer_app/src/features/app/components/alerts/RateLimitedConfirmModal.tsx -->

Tyne limits how many requests each account can make per second, counting all your devices and tabs
together. When the apps go over it, the server turns requests away for a moment. Then many things
fail at the same time: messages or images don't load, and actions fail with messages such as
**Too many requests. Try again later.** or **You're being rate limited. Wait … before trying
again.**

What to do:

1. **Wait a minute.** The apps wait and try again by themselves.
2. **Don't keep reloading.** Each reload sends many requests at once and makes it last longer.
3. Close Tyne on devices and tabs you aren't using.
4. If it happens again, report it (see [Reporting a bug](#reporting-a-bug)) with the time it
   happened, what you were doing, and which devices had Tyne open. That tells the developers which
   part of the app sent too many requests.

Going over the limit doesn't sign you out; requests are only refused for a moment.

You are signed out on a device when your session there is ended from another device
(**User settings** > **Devices**).

**"You're sending messages too quickly"** is a different, smaller limit on sending messages. Wait a
moment and send again.

## The desktop app won't update

<!-- checked: fluxer_desktop/src/main/DesktopUpdatePrompt.ts, fluxer_desktop/src/main/MainI18n.ts -->

- **"Tyne couldn't finish updating."** Click **Try again**. If it fails again, click **Download**
  and install the new version from the [releases page](https://github.com/tyne-chat/tyne/releases)
  over the old one.
- **"The update is still downloading. Try again in a few minutes."** Wait, then **Try again**.
- **"Tyne couldn't check for updates."** Check your internet connection, then **Try again**.
- **With the Linux .deb or .rpm, and on a Mac running 2.1.41 or older,** Tyne doesn't install
  updates itself: download and install the new version yourself.

More in [How the desktop app updates](apps.md#how-the-desktop-app-updates).

## Android notifications don't arrive

<!-- checked: tyne-mobile: lib/features/settings/presentation/widgets/user_notifications_settings.dart, lib/core/push/unified_push/unified_push_distributor_ui.dart, android/app/build.gradle.kts, packages/fluxer_android_notifications/android/src/main/kotlin/com/fluxer/notifications/NotificationCancelPlugin.kt, lib/core/notifications/system_notification_sound_policy.dart, lib/l10n/fluxer_en.arb, l10n_fork/fork_en.arb; fluxer_app/src/features/user/components/modals/tabs/notifications_tab/PushSettings.tsx -->

Check these in order:

1. **Notifications are on in Tyne.** In the app: settings > **Notifications** > **General** >
   **Enable notifications**.
2. **Android lets Tyne notify you.** If Tyne shows "Enable notifications so you don't miss messages
   and mentions.", tap **Enable notifications**, or **Open settings** if Android has blocked it,
   and allow notifications for Tyne.
3. **Android lets Tyne work in the background.** In settings > **Notifications**, if **Background
   delivery** says **Restricted**, tap it and allow Tyne to run without battery restrictions.
4. **A push service is set up.** In the same place, **Distributor** should not say **Not
   selected**. Tyne comes with Google's push service built in. On a phone without Google's
   services, install a UnifiedPush distributor app and choose it under **Distributor**.
5. **You aren't active on a computer.** Tyne doesn't send push notifications to your phone while
   you are using Tyne on a computer, until you have been inactive there for a while. Set how long in
   the web or desktop app: **User settings** > **Notifications** > **Push notification inactive
   timeout** (1 to 10 minutes).
6. **The community or channel isn't muted.** Check its **Notification settings** in the community's
   menu.

Also good to know:

- When the phone is on silent, on vibrate or in Do Not Disturb, Tyne's notification sound and
  ringtone stay quiet.
- With **Alert for every message** off (settings > **Notifications**), a busy conversation alerts
  you once, then updates quietly until you read it or dismiss it.

## An upload fails

<!-- checked: fluxer_app/src/features/channel/components/UploadManager.tsx, fluxer_app/src/features/messaging/components/alerts/FileSizeTooLargeModal.tsx, fluxer_app/src/features/messaging/components/alerts/TooManyAttachmentsModal.tsx, fluxer_app/src/features/messaging/components/alerts/AttachmentPermissionDeniedModal.tsx, fluxer_app/src/features/messaging/components/alerts/AttachmentUploadConnectivityModal.tsx, fluxer_app/src/features/messaging/utils/ForkFileNotSentText.ts, fluxer_common/js/fluxer-limits/src/LimitDefaults.ts, fluxer_common/js/fluxer-constants/src/LimitConstants.ts -->

The instance sets the size limit for files, and the same limit applies on every app. What the web
and desktop apps show:

- **"File size too large"**: the file is bigger than the limit, which the message states. Make the
  file smaller (for example, compress a video), or share a link to it instead.
- **"Whoa, this is heavy"**: you picked more files than one message can carry. The message says how
  many you can send at once (usually 10). Send them in several messages.
- **"Can't upload files here"**: you don't have permission to attach files in this channel. Ask
  the community's moderators.
- **"Attachment upload unavailable"**: Tyne couldn't reach the upload service. Try again later.
- **"Tyne is busy and couldn't get photo.jpg ready"** (with the name of your file): many files are
  being handled at once. Your text and files are back in the message box; send them again in a moment.
- **"photo.jpg couldn't be sent. Tyne removes hidden details…"**: Tyne takes details such as location
  out of photos, videos and songs before it sends them, and couldn't do that for this file. Sending it
  again won't help. Save a new copy of a picture as PNG or JPEG, or convert a video or song to another
  format. Your text and your other files are still there. When you upload a file to Favorites, the same
  message starts "photo.jpg can't be added to Favorites".

Emoji, stickers, avatars and banners have their own, smaller limits; the error names the limit.
See [Custom emoji](communities.md#custom-emoji) and [Stickers](communities.md#stickers).

## Voice doesn't connect

<!-- checked: fluxer_app/src/features/voice/components/voice_connection_status/VoiceConnectionStatusInner.tsx, fluxer_app/src/features/permissions/system/components/MediaPermissionBlockedModal.tsx, fluxer_app/src/features/voice/components/alerts/VoiceChannelFullModal.tsx, fluxer_app/src/features/voice/components/alerts/VoiceConnectionConfirmModal.tsx, tyne-mobile: lib/l10n/fluxer_en.arb -->

- **"Connection failed"** in the voice panel at the bottom left: click **Try again**. If it
  keeps failing, check your internet connection; a VPN or a strict firewall can block calls.
 
- **"Microphone permission required"**: Tyne can't use your microphone.
  - In a browser, allow the microphone in the browser's site settings, then try again.
  - In the desktop app, allow it in your operating system's privacy settings, then restart Tyne.
  - On a phone, the app shows **Enable permission**; tap **Open settings** and allow the
    microphone.
- **"Voice channel full"**: the channel is at its user limit. Try later or join another channel.
- **Already connected from another device:** if you are in the channel on another device, Tyne
  asks what to do. Choose **Switch to this device**, **Just join (keep other connections)**, or
  **Do nothing, I don't want to join**.
- **Others can't hear you:** check your microphone in **User settings** > **Voice & video**, and
  make sure you aren't muted (the microphone button next to your name).

## Reporting a bug

<!-- checked: .github/ISSUE_TEMPLATE/bug_report.yml, fluxer_app/src/features/app/components/dialogs/components/ClientInfo.tsx, fluxer_desktop/src/main/MainI18n.ts (desktop.tray.copyBuildInfo), tyne-mobile: lib/features/settings/presentation/user_settings_modal.dart -->

Ask in Tyne's **Technical Support** channel, or open an issue on GitHub at
https://github.com/tyne-chat/tyne/issues (one issue per bug). Issues for the phone apps go there
too.

Include:

- **Where it happens:** web (which browser), desktop (Windows, macOS or Linux), Android or iOS.
- **The app version:**
  - Web and desktop: at the bottom of the list on the left of **User settings**. Click it to copy
    it. In the desktop app, the tray menu's **Copy build info** copies it too.
  - Android and iOS: at the very bottom of the settings list, after "v". Tap it to copy the app's
    details.
- **Steps to reproduce:** what you did, what you expected, and what happened instead.
- **How often:** every time, sometimes, or once so far.
- **Screenshots or a screen recording**, if you can.

GitHub issues are public: remove other people's messages, names and private details from
screenshots and logs.

## Security problems

<!-- checked: .github/SECURITY.md -->

**Don't report a security problem in public**: not in an issue, a pull request, a Tyne community,
the Technical Support channel or a DM. Email it to **security@tyne.chat**, with what is affected,
the impact, the steps to reproduce it and any evidence. Leave out unrelated personal data and
secrets.
