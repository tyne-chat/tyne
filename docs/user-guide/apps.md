# Tyne's apps: getting, installing and updating them

Tyne runs in a web browser, as a desktop app for Windows, macOS and Linux, and as an app for
Android and iPhone. They all use the same account, so you can sign in on all of them.

| Platform | Where to get it | How it updates |
|---|---|---|
| Web | https://temple.hypersystem.xyz | Reload the tab when Tyne says there is an update |
| Windows | [Download page](https://temple.hypersystem.xyz/download) or the [releases page](https://github.com/tyne-chat/tyne/releases) | Updates itself after asking you |
| macOS | Download page or releases page | Updates itself after asking you (versions after 2.1.41; older ones once by hand) |
| Linux AppImage | Download page or releases page | Updates itself after asking you |
| Linux .deb or .rpm | Download page or releases page | Tells you about updates; you install them yourself |
| Android | [Download page](https://temple.hypersystem.xyz/download) | Built-in updater, after asking you |
| iPhone and iPad | TestFlight, from the [download page](https://temple.hypersystem.xyz/download) | Through TestFlight |

## The web app

<!-- checked: fluxer_app/src/features/app/state/Updater.ts, fluxer_app/src/features/channel/components/channel_header_components/UpdaterIcon.tsx, fluxer_app/src/features/channel/components/ChannelHeader.tsx -->

Open https://temple.hypersystem.xyz in your browser and sign in. Nothing to install.

### "Reload Tyne to use web update": when the web app is updated

Open tabs check for a new version of Tyne every few minutes, and when the tab comes back into view.
When there is one, a small update icon appears in the bar at the top of the conversation. Point at
it to see **Reload Tyne to use web update** and the version. Click it to reload the page with the
new version.

The tab never reloads by itself, so you won't lose what you are typing. Until you reload, you keep
using the old version, which may lack fixes or behave differently from other people's.

On a phone's browser the icon is not shown: reload the page yourself to get updates.

## The desktop app

### Downloading and installing the desktop app

<!-- checked: .github/README.md ("Getting Tyne"), fluxer_app/src/features/app_download/components/AppDownloadPage.tsx, fluxer_app/src/features/app_download/components/GetAppPanel.tsx, fluxer_app/src/features/app_download/utils/AppDownloadPlatform.ts -->

Get it from the download page, https://temple.hypersystem.xyz/download, which offers your system's
version first (**Choose another platform** for the others), or from the
[releases page](https://github.com/tyne-chat/tyne/releases). In the web app, the **Download desktop
app** button in the community list opens the same choices.

- **Windows:** Windows 10 or 11. Open the file you downloaded. Windows shows "Windows protected your
  PC" because the installer is not code-signed. Click **More info**, then **Run anyway**. Windows
  warns about any app from a publisher it doesn't know yet; it doesn't mean the file is damaged.
  Tyne opens by itself when it is installed.
- **macOS:** Macs with Apple silicon (M1 or newer). Open the file you downloaded, drag Tyne into
  **Applications**, then open Tyne. The first time, macOS asks whether to open an app downloaded
  from the internet: click **Open**. It only asks once. The app is signed with Tyne's Developer ID
  and notarized by Apple.
- **Linux:** choose **Download .deb** (Ubuntu, Debian, Linux Mint), **Download .rpm** (Fedora,
  openSUSE) or **Download AppImage** (any other Linux). Open a .deb or .rpm file and click
  **Install**. For an AppImage, right-click it, open **Properties** and allow it to run as a
  program. Then open Tyne from your applications menu, or open the AppImage.

**Checking a download:** each release lists the SHA-256 of every file in `SHA256SUMS.txt`, signed
in `SHA256SUMS.txt.sig`. Compare it with your file, for example with
`sha256sum Tyne-Setup-2.1.31-win-x64.exe` on Linux, `shasum -a 256 <file>` on macOS, or
`Get-FileHash <file>` in PowerShell on Windows.

<!-- checked: fluxer_app/src/features/platform/utils/Autostart.ts, fluxer_app/src/features/user/utils/UserMessageDescriptors.ts -->

**Tyne starts when you log in.** The first time it runs, the desktop app turns on **Launch Tyne at
login** (except in Flatpak and portable installs). To turn it off: **User settings** > **Windows
app** (or **macOS app**, **Linux app**) > **Launch Tyne at login**.

### How the desktop app updates

<!-- checked: fluxer_desktop/src/main/ShellUpdateCapability.ts, fluxer_desktop/src/main/ForkShellUpdate.ts, fluxer_desktop/src/main/DesktopUpdatePrompt.ts, fluxer_desktop/src/main/MainI18n.ts, fluxer_desktop/src/main/ShellSelfUpdate.ts, fluxer_desktop/src/main/AppImageUpdate.ts, fluxer_app/src/features/app/state/Updater.ts, fluxer_app/src/features/channel/components/channel_header_components/UpdaterIcon.tsx -->

The desktop app carries its own copy of the web app, so it changes only when you install a new
desktop version. Reloading it does not update it.

The app checks for a new version two minutes after it starts and then every six hours. Updates
come from the [releases page](https://github.com/tyne-chat/tyne/releases), and Tyne installs only
files that the release's signed checksums list.

**Windows and Linux AppImage.** A small window says "Tyne *version* is available. Tyne will
restart to finish updating."

1. Click **Update now** (or **Later**).
2. When the download is done: "Tyne *version* is ready to install." Click **Restart now**.

If you choose **Later** at that point, on Windows the update is installed when you next quit Tyne.
While an update waits, the bar at the top of the conversation shows a **Restart to update** icon,
and the tray menu has **Restart Tyne to update**.

The update window doesn't take the keyboard focus from what you are doing. Press <kbd>F6</kbd> to
reach it with the keyboard.

<!-- checked: fluxer_desktop/src/main/ForkShellUpdate.ts, fluxer_desktop/src/main/ShellSelfUpdate.ts (getElectronUpdateFeedUrl), fluxer_desktop/src/main/ShellDownloadFormats.ts (forkElectronFeedUrl), fluxer_desktop/scripts/fork-release-assets.mjs, fluxer_desktop/src/main/DesktopUpdatePrompt.ts (reportDesktopUpdateFailure); tyne-chat/tyne#1068 -->

**macOS.** From the release after 2.1.41 on, the Mac app updates itself like the others: it asks,
downloads the update and installs it when it restarts. Versions up to 2.1.41 can't, and only open
the latest release on GitHub: download that one by hand once, replacing the old Tyne in
**Applications**, and later updates come by themselves. Keep Tyne in **Applications**: an app run
straight from the disk image can't replace itself. If an update fails, Tyne offers **Try again**
and **Download**.

**Linux .deb and .rpm.** These never update themselves. When a new version is out, an update icon
appears at the top of the conversation. Click it: "Tyne *version* is available. Update it with your
package manager, or download the new version." **Open desktop downloads** takes you to the
download page. An AppImage in a folder you can't write to is treated the same way.

### Checking for updates yourself

<!-- checked: fluxer_desktop/src/main/Menu.ts, fluxer_desktop/src/main/DesktopTray.ts, fluxer_desktop/src/main/MainI18n.ts -->

- **Any system:** right-click the Tyne icon in the system tray (on macOS, click the menu bar icon)
  and choose **Check for updates**.
- **macOS:** also **Tyne** menu > **Check for updates...**.

The answer is "Tyne is up to date. You have version *x*." or the update window above. "Tyne
couldn't check for updates" means the check didn't get through: check your internet connection and
click **Try again**.

### Zooming in and out

<!-- checked: fluxer_app/src/features/input/state/InputKeybind.ts, fluxer_desktop/src/main/Menu.ts, fluxer_app/src/features/user/components/modals/tabs/appearance_tab/ScalingTab.tsx, fluxer_app/src/features/ui/utils/AppZoomUtils.ts -->

In the desktop app:

- <kbd>Ctrl</kbd>+<kbd>=</kbd> zooms in, <kbd>Ctrl</kbd>+<kbd>-</kbd> zooms out and
  <kbd>Ctrl</kbd>+<kbd>0</kbd> goes back to 100% (<kbd>⌘</kbd> instead of <kbd>Ctrl</kbd> on a Mac).
- Or use the **App zoom level** slider in **User settings** > **Appearance**, with **Reset zoom**.

Zoom goes from 50% to 200% in steps of 10%. The whole app scales, text and layout together.

In a browser, use the browser's own zoom with the same keys.

### Opening a conversation in its own window

<!-- checked: fluxer_app/src/features/ui/action_menu/items/ForkOpenInNewWindowMenuItem.tsx, fluxer_app/src/features/platform/utils/ForkAppWindows.ts, fluxer_app/src/features/platform/utils/ForkAppWindowMessageDescriptors.ts, fluxer_app/src/features/desktop_tabs/utils/OpenInLocationTab.ts, fluxer_desktop/src/main/Menu.ts, fluxer_desktop/src/main/ForkWindowSession.ts, fluxer_desktop/src/main/Window.ts -->

The desktop app can show a channel, a DM or a community in a window of its own, so you can keep
several conversations open side by side.

- Right-click a channel, a DM, a group DM, a favourite or a community icon and choose **Open in new
  window**.
- Or hold <kbd>Shift</kbd> and click the channel, DM or community icon. (A thread or a forum post
  opens in full view instead.)
- Or middle-click it, unless you have [tabs](#tabs) on: then a middle click opens a tab.
- On a Mac, <kbd>⌘</kbd>+<kbd>N</kbd> (**File** > **New window**) opens another window showing
  what the current one shows.

You can have up to 12 extra windows. Each window keeps its own place and its own side panels.
When a message arrives, only one window notifies you.

**Windows come back when Tyne starts again**: the same extra windows reopen, where they were and
with their tabs, once the main window is open and signed in. This needs **Remember window size and
position** (on by default) in **User settings** > **Windows app** (or **macOS app**, **Linux app**).

In a browser, **Open in new window** opens a new tab instead.

### Tabs

<!-- checked: fluxer_app/src/features/user/components/settings_utils/search_index/AdvancedSettingsIndex.ts, fluxer_app/src/features/desktop_tabs/state/ForkDesktopTabsOffer.ts, fluxer_app/src/features/desktop_tabs/state/ForkWindowTabs.ts, fluxer_app/src/features/desktop_tabs/components/ForkTabTear.ts, fluxer_app/src/features/desktop_tabs/components/LocationTabContextMenu.tsx, fluxer_app/src/features/desktop_tabs/components/TabStripMessages.ts, fluxer_app/src/features/desktop_tabs/utils/OpenInLocationTab.ts, fluxer_app/src/features/desktop_tabs/model/ForkTabOrder.ts, fluxer_app/src/features/desktop_tabs/model/ForkSplitNeighbour.ts, fluxer_app/src/features/desktop_tabs/state/ForkTabFocus.ts, fluxer_app/src/features/desktop_tabs/components/ForkSplitTabMenuItem.tsx, fluxer_app/src/features/desktop_tabs/components/LocationSplitLayout.module.css, fluxer_app/src/features/input/state/InputKeybind.ts, fluxer_common/js/fluxer-desktop-ipc/src/DesktopTabsContract.ts -->

The desktop app can also keep conversations in tabs in the title bar, like a web browser. This is
experimental and off by default: turn on **Tabs** in **User settings** > **Advanced**.

To open a channel, a DM or a community:

| Click | Opens |
|---|---|
| Middle click, or <kbd>Ctrl</kbd> and click (<kbd>⌘</kbd> on a Mac) | a tab in the background |
| The same with <kbd>Shift</kbd> | a tab, and shows it |
| <kbd>Shift</kbd> and click | a new window |

Or right-click it and choose **Open in new tab** or **Open in new window**. A tab opens to the right
of the current one, and several opened in the background in a row stand in the order you opened them.

<kbd>Ctrl</kbd>+<kbd>T</kbd> opens a new tab and <kbd>Ctrl</kbd>+<kbd>W</kbd> closes the current one
(<kbd>⌘</kbd> on a Mac). <kbd>Ctrl</kbd>+<kbd>Tab</kbd> goes to the next tab. When you change tabs,
you can type in the new conversation at once.

Every window has its own tabs, up to 9. To move a tab to another window:

- Drag it off the tab bar and let go in the middle of the page or outside the window: it opens in a
  new window. (The left and right sides of the page are for [split view](#split-view).)
- Drop it on the tab bar of another Tyne window to add it there. (On Linux with Wayland, a tab
  dragged out always opens a new window.)
- Or right-click it and choose **Move to new window**. This works for a group of tabs too.

Closing the last tab of an extra window with the keyboard closes the window.

#### Split view

Split view shows two tabs side by side in one window, each with its own message box. You need at
least two tabs open. To start it:

- Drag a tab from the tab bar onto the left or right side of the page. The half it will take lights
  up; let go there. If you drag the tab you are looking at, the tab next to it fills the other half.
- Or right-click a tab and choose **Open in split view**.
- Or press <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>\</kbd> (<kbd>⌘</kbd> on a Mac) to show the current
  tab beside the one next to it. Press it again to leave split view.

Drag the line between the halves to change their width. Right-click either tab for **Reverse views**
and **Exit split view**. Both halves show only when the window is wide enough, about 1,100 pixels at
100% zoom; in a narrower one you see one half at a time.

### Back and forward buttons

<!-- checked: fluxer_app/src/features/user/components/settings_utils/search_index/AdvancedSettingsIndex.ts, fluxer_app/src/features/desktop_tabs/state/ForkDesktopTabsOffer.ts, fluxer_app/src/features/desktop_tabs/components/LocationTabStrip.tsx, fluxer_app/src/features/app/keybindings/keybind_manager/handlers/defaultHandlers.ts -->

The desktop app can show two arrows in the title bar that take you back and forward through the
places you visited, like in a web browser. This is experimental and off by default: turn on **Back
and forward buttons** in **User settings** > **Advanced**. It works with and without [tabs](#tabs);
with them, every tab has its own history.

### Closing the window, the tray and running in the background

<!-- checked: fluxer_desktop/src/main/MainWindowClose.ts, fluxer_desktop/src/common/DesktopConfig.ts, fluxer_desktop/src/main/DesktopTray.ts, fluxer_desktop/src/main/MainI18n.ts, fluxer_app/src/features/user/components/settings_utils/search_index/DesktopSettingsIndex.ts -->

- **Windows and Linux:** closing the main window keeps Tyne running in the system tray, so you
  still get messages and notifications. This is **Close to tray**, on by default, and it needs the
  tray icon (**Show system tray icon**, also on by default). With either off, closing the window
  quits Tyne.
- **macOS:** closing the window only hides it; Tyne keeps running. Quit it from the menu bar icon or
  the **Tyne** menu.

To quit Tyne completely, right-click the tray icon (on macOS, click the menu bar icon) and choose
**Quit Tyne**.

The tray menu also has **Show Tyne** / **Hide Tyne**, **Open settings**, **Status**, microphone
and deafen controls while you are in a call, **Check for updates**, **Restart Tyne** and **Quit
Tyne**.

These settings are in **User settings** > **Windows app** (or **macOS app**, **Linux app**):

- **Launch Tyne at login**
- **Start minimized**: when Tyne starts at login, it stays in the tray.
- **Remember window size and position**
- **Show system tray icon** (**Show menu bar icon** on macOS)
- **Minimize to tray** (off by default)
- **Close to tray** (**Close to menu bar** on macOS)

## The Android app

### Getting the Android app

<!-- checked: fluxer_app/src/features/app_download/components/AppDownloadPage.tsx, fluxer_app_proxy/src/routes/fork_downloads.rs, tyne-mobile: android/app/build.gradle.kts, lib/features/shell/presentation/instance_compatibility_gate_fork.dart -->

Tyne for Android is not in the Play Store. Install it from the download page:

1. On your phone, open https://temple.hypersystem.xyz/download and tap **Download for Android**
   (if the page shows another platform, use **Choose another platform**).
   This downloads the newest release from
   [Tyne's mobile releases](https://github.com/tyne-chat/tyne-mobile/releases).
2. Open the downloaded file. If your phone asks, tap **Settings**, turn on **Allow from this
   source**, go back and tap **Install**.
3. Open Tyne and sign in.

The app is called **Tyne**. It works on phones and tablets.

### How the Android app updates

<!-- checked: tyne-mobile: lib/core/updater/app_update_provider.dart, lib/core/updater/app_update_service.dart, lib/core/providers/app_startup_provider.dart, lib/features/updater/, lib/features/settings/presentation/user_settings_modal.dart, android/app/src/main/kotlin/com/fluxer/AppInstallBridge.kt, l10n_fork/fork_en.arb -->

Tyne has its own updater on Android. A few seconds after the app starts, it checks for a new
release. If there is one:

1. A sheet titled **Update Available** shows the version, its size and what's new. Tap
   **Download & Install**.
2. When the download is done, tap **Install Update**, then confirm in Android's installer.

The first time, Android may open the **Install unknown apps** setting for Tyne. Turn on **Allow
from this source** and go back to Tyne. If the installer didn't appear, tap **Install Update**
again.

**To check yourself:** open **You** > settings (the gear) and tap **Check for updates**, near the
bottom of the list or under the version number at the very bottom. It says **Tyne is up to date**
or shows the update sheet. **What's new** in the same list opens the release notes.

The app only checks when it starts, not while it stays open in the background.

**Things that stop an update:**

- **"Failed to check or download update."** The check or the download didn't get through, or the
  file failed its checks. Try again later.
- The updater only installs Tyne's own releases, signed with the same key as the app you have. If
  you installed Tyne from somewhere else, the update is refused (with the same message). Uninstall
  that copy and install Tyne from the download page.
- A work profile, or a phone managed by an employer or school, may block installing apps from
  outside the Play Store. Then neither the updater nor a downloaded file can install Tyne there.
  Install it in your personal profile instead.

There is no updater on iPhone.

## The iPhone and iPad app

<!-- checked: fluxer_app/src/features/app_download/components/AppDownloadPage.tsx, fluxer_app/src/features/app_download/utils/AppDownloadPlatform.ts, tyne-mobile: lib/core/updater/app_update_service.dart (isSupportedPlatform) -->

Tyne for iPhone and iPad is available through Apple's TestFlight. It needs iOS 16 or newer.

1. Install Apple's free **TestFlight** app from the App Store.
2. On your iPhone or iPad, open https://temple.hypersystem.xyz/download and tap **Get Tyne in
   TestFlight** (if the page shows another platform, use **Choose another platform**). Then tap
   **Install** in TestFlight.
3. Open Tyne and sign in.

New versions arrive through TestFlight, not through Tyne.

<!-- checked: tyne-mobile: ios/Runner/Info.plist (the usage descriptions), ios/Runner/InfoPlist.xcstrings, tool/fork_ios_identity.py (rebrand_usage_descriptions, tyne-chat/tyne#1066). Remove this paragraph once every TestFlight build in use says Tyne. -->

In TestFlight builds from before December 2026, iOS's prompts for the microphone, camera, photos and
Face ID name "Fluxer", the app Tyne is based on. It is Tyne asking. Newer builds say Tyne.

## Common problems

### The desktop app's update fails

<!-- checked: fluxer_desktop/src/main/DesktopUpdatePrompt.ts, fluxer_desktop/src/main/MainI18n.ts, fluxer_desktop/src/main/ShellSelfUpdate.ts -->

**"Tyne couldn't finish updating. The update did not download or install."** Click **Try again**.
If it fails again, click **Download** and install the new version by hand from the
[releases page](https://github.com/tyne-chat/tyne/releases): it installs over the old one.

**"The update is still downloading. Try again in a few minutes."** The download is slow or GitHub
is not answering. Wait a few minutes, then **Try again**.

**"Tyne couldn't check for updates."** Check your internet connection, then **Try again**, or check
later from the tray menu (**Check for updates**).

A failed check in the background shows nothing; Tyne tries again later.

### The app looks out of date

<!-- checked: fluxer_app/src/features/app/state/Updater.ts, fluxer_app/src/features/channel/components/channel_header_components/UpdaterIcon.tsx, fluxer_desktop/src/main/DesktopTray.ts -->

- **Web:** click the update icon at the top of the conversation (**Reload Tyne to use web update**),
  or reload the page. If it still looks old, do a hard refresh: <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>R</kbd>
  (<kbd>⌘</kbd>+<kbd>Shift</kbd>+<kbd>R</kbd> on a Mac).
- **Desktop:** a reload doesn't update the desktop app. Use **Check for updates** in the tray menu,
  install the update, and let Tyne restart (or choose **Restart Tyne** in the tray menu). With
  .deb or .rpm, or on a Mac running 2.1.41 or older, install the new version yourself (see above).
- **Android:** open settings and tap **Check for updates**, or close and reopen the app so it
  checks.
- **iPhone:** update Tyne in the TestFlight app.

To see which version you have, look at the bottom of **User settings** on the web and desktop, or
the bottom of the settings list in the phone apps. See also [Troubleshooting](troubleshooting.md).
