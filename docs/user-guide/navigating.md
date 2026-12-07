# Finding your way around Tyne

How Tyne is laid out on the web, on the desktop app and on phones, how to get between communities,
direct messages and channels, and the keyboard shortcuts.

"Community" is what Tyne calls a server. The web app and the desktop app look and work the same;
where they differ, this page says so.

## The layout on the web and the desktop app

<!-- checked: fluxer_app/src/features/app/components/layout/GuildsLayout.tsx, fluxer_app/src/features/app/components/layout/sidebar_nav/FluxerButton.tsx, sidebar_nav/FavoritesButton.tsx, sidebar_nav/DiscoveryButton.tsx, sidebar_nav/AddGuildButton.tsx, sidebar_nav/DownloadButton.tsx, sidebar_nav/HelpButton.tsx, fluxer_app/src/features/app/components/layout/UserArea.tsx -->

From left to right, the window has:

1. **The community list**, a narrow column of round icons. From the top:
   - **Direct messages**: your DMs and friends. DMs with unread messages also show here as small
     avatars below it.
   - **Favorites** (a star): channels and DMs you marked as favourites (see below).
   - Your communities. Drag one to move it.
   - **Explore communities** (a compass): browse communities that are listed publicly.
   - **Create or join a community** (a plus). If you are not allowed to create communities on this
     instance, the button only says **Join a community**. See [Communities](communities.md).
   - **Download desktop app** (only in a browser) and **Help center**.

   Which of these buttons show depends on the instance, and you can hide the download and help
   buttons: right-click them and choose **Hide download button** or **Hide help center button**. On
   temple.hypersystem.xyz there is no **Explore communities** or **Help center**, and the **+** shows
   only for accounts allowed to create communities; everyone else joins through invite links (see
   [Communities](communities.md#joining-a-community-with-an-invite)).
2. **The channel list** of the community you are in, or your list of DMs when you are in
   **Direct messages**. At the bottom is your own name with **Mute microphone** and
   **User settings** (the gear).
3. **The conversation**, with the channel's name, its buttons and the **Search** box at the top.
4. **The member list** on the right, in channels that have one.

### Favourites

<!-- checked: fluxer_app/src/features/ui/action_menu/items/ChannelMenuItems.tsx, fluxer_app/src/features/channel/components/direct_message/DMListItemMenuGroups.tsx, fluxer_app/src/features/user/components/modals/tabs/advanced_settings_tab/AdvancedAppearanceControls.tsx -->

To add a channel or DM to your favourites: right-click it and choose **Favorite channel** or
**Favorite DM** (**Favorite group DM** for a group). To remove it, right-click it again and choose
**Unfavorite channel** (or DM). Open your favourites with the star in the community list.

If you don't use favourites, you can switch them off: **User settings** > **Advanced** >
**Enable favorites**.

### Hiding the side panels

<!-- checked: fluxer_app/src/features/channel/components/channel_header/shared.ts, fluxer_app/src/features/channel/components/ChannelHeader.tsx, fluxer_app/src/features/ui/state/LayoutState.ts, fluxer_app/src/features/ui/components/EdgeProximitySensor.tsx, fluxer_app/src/features/ui/components/RightPeekStrip.tsx, fluxer_app/src/features/channel/components/channel_view/ChannelViewScaffold.tsx, fluxer_app/src/features/user/components/settings_utils/search_index/ForkAppearanceIndex.ts, fluxer_app/src/features/user/components/modals/tabs/AdvancedSettingDirectControls.tsx -->

You can hide the panels on either side to give the conversation more room.

- **To hide the community and channel lists:** click **Hide channel list**, the sidebar button at
  the left end of the bar at the top of the conversation. Both lists hide together. Click **Show
  channel list** to bring them back. While they are hidden, that button shows when you have unread
  messages, and how many mentions.
- **To hide the member list:** click **Hide members** at the top of the conversation, or press
  <kbd>Ctrl</kbd>+<kbd>U</kbd> (<kbd>⌘</kbd>+<kbd>U</kbd> on a Mac) in the desktop app. **Show
  members** brings it back. In a very narrow window the button says **Member list unavailable at
  this screen width**.

A hidden panel peeks back when you move the pointer to its edge of the window, and hides again
when you move away. The channel lists peek from anywhere along the left edge; the member list only
from the right edge beside the messages, not from beside the bar at the top or the message box.
To turn the peeking off: **User settings** > **Advanced** > **Auto-peek hidden sidebars**. It is on
unless you turn it off.

Tyne remembers whether the lists are hidden. In the desktop app, each window hides its own.

### The inbox

<!-- checked: fluxer_app/src/features/messaging/components/popouts/InboxPopout.tsx, fluxer_app/src/features/channel/components/channel_header_components/UtilityButtons.tsx -->

The **Inbox** button at the top right of the conversation opens a panel with three tabs:

- **Unread**: channels with messages you have not read. **Mark all as read** clears them.
- **Bookmarks**: messages you bookmarked.
- **Mentions**: messages that mention you.

In the desktop app, <kbd>Ctrl</kbd>+<kbd>I</kbd> (<kbd>⌘</kbd>+<kbd>I</kbd>) opens and closes the
inbox.

### Searching messages

<!-- checked: fluxer_app/src/features/channel/components/channel_header/shared.ts, fluxer_app/src/features/search/utils/SearchUtils.ts -->

Click **Search** at the top of the conversation, or press <kbd>Ctrl</kbd>+<kbd>F</kbd>
(<kbd>⌘</kbd>+<kbd>F</kbd>). Type words to find, and narrow the search with filters such as
`from:` (a person), `mentions:`, `has:`, `before:`, `after:`, `on:`, `in:` (a channel, in a
community) and `pinned:`. `has:` takes `image`, `video`, `link`, `file`,
`embed`, `sound`, `poll` or `sticker`. Several filters have an excluding form with `-` in front,
such as `-from:` and `-has:`. The search box suggests filters as you type.

### Jumping anywhere with the quick switcher

<!-- checked: fluxer_app/src/features/search/components/quick_switcher/QuickSwitcherModal.tsx, fluxer_app/src/features/search/utils/QuickSwitcherModalUtils.tsx -->

Press <kbd>Ctrl</kbd>+<kbd>K</kbd> (<kbd>⌘</kbd>+<kbd>K</kbd>) and type part of a name to jump to a
channel, a person or a community. Start with `@` to find only people, `#` for text channels, `!`
for voice channels and `*` for communities. Arrow keys move through the results, <kbd>Enter</kbd>
opens one, <kbd>Esc</kbd> closes the switcher.

### On a phone's browser

<!-- checked: fluxer_app/src/features/app/components/layout/MobileBottomNav.tsx, ARCHITECTURE.md ("Mobile layout") -->

If you open the web app in a phone's browser, it switches to a phone layout with buttons along the
bottom: **Home**, **Notifications** and **You** (and **Voice** while you are in a voice channel).
A small browser window on a computer keeps the normal layout. For phones, the
[Android and iOS apps](apps.md) work better.

## Keyboard shortcuts

<!-- checked: fluxer_app/src/features/input/state/InputKeybind.ts, fluxer_app/src/features/input/utils/KeyboardShortcutLayoutUtils.ts, fluxer_app/src/features/input/state/input_keybind/shared.ts, fluxer_app/src/features/user/components/modals/tabs/keybinds_tab/ -->

To see every shortcut, press <kbd>Ctrl</kbd>+<kbd>/</kbd> (<kbd>⌘</kbd>+<kbd>/</kbd> on a Mac;
on keyboards where <kbd>/</kbd> needs <kbd>Shift</kbd>, <kbd>Ctrl</kbd>+<kbd>.</kbd>), or open
**User settings** > **Keybinds**. There you can also change a shortcut (**Set custom
keybind**), turn one off, or add your own.

On a Mac, use <kbd>⌘</kbd> wherever this list says <kbd>Ctrl</kbd> (except where it says "Ctrl on
a Mac too"), and <kbd>Option</kbd> for <kbd>Alt</kbd>.

**In a browser, some shortcuts are off** because the browser uses the same keys (for example
<kbd>Ctrl</kbd>+<kbd>1</kbd>, <kbd>Ctrl</kbd>+<kbd>Tab</kbd> and the zoom keys). They are marked
"desktop app" below. You can give those actions other keys in **User settings** > **Keybinds**.

### Getting around

| Shortcut | What it does |
|---|---|
| <kbd>Ctrl</kbd>+<kbd>K</kbd> | Quick switcher |
| <kbd>Ctrl</kbd>+<kbd>F</kbd> | Search messages |
| <kbd>Alt</kbd>+<kbd>↑</kbd> / <kbd>↓</kbd> | Previous / next channel |
| <kbd>Alt</kbd>+<kbd>Shift</kbd>+<kbd>↑</kbd> / <kbd>↓</kbd> | Previous / next unread channel |
| <kbd>Ctrl</kbd>+<kbd>Alt</kbd>+<kbd>Shift</kbd>+<kbd>↑</kbd> / <kbd>↓</kbd> | Previous / next unread channel with a mention |
| <kbd>Ctrl</kbd>+<kbd>Alt</kbd>+<kbd>↑</kbd> / <kbd>↓</kbd> | Previous / next community |
| <kbd>Ctrl</kbd>+<kbd>Alt</kbd>+<kbd>→</kbd> | Switch between the last community and your DMs |
| <kbd>Ctrl</kbd>+<kbd>1</kbd> | Direct messages (desktop app) |
| <kbd>Ctrl</kbd>+<kbd>2</kbd> … <kbd>9</kbd> | Your first … eighth community (desktop app) |
| <kbd>Ctrl</kbd>+<kbd>Tab</kbd> / <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>Tab</kbd> | Next / previous community or DMs (desktop app; Ctrl on a Mac too) |
| <kbd>Alt</kbd>+<kbd>←</kbd> / <kbd>→</kbd> (Mac: <kbd>⌘</kbd>+<kbd>[</kbd> / <kbd>]</kbd>) | Back / forward through the channels you viewed (desktop app) |
| <kbd>Ctrl</kbd>+<kbd>Alt</kbd>+<kbd>Shift</kbd>+<kbd>V</kbd> | Jump to the call you are in |
| <kbd>Ctrl</kbd>+<kbd>,</kbd> | Open your settings |
| <kbd>Ctrl</kbd>+<kbd>/</kbd> | Show the list of shortcuts |

### Panels and pickers

| Shortcut | What it does |
|---|---|
| <kbd>Ctrl</kbd>+<kbd>I</kbd> | Inbox (desktop app) |
| <kbd>Ctrl</kbd>+<kbd>U</kbd> | Member list (desktop app) |
| <kbd>Ctrl</kbd>+<kbd>P</kbd> | Pinned messages (desktop app) |
| <kbd>Ctrl</kbd>+<kbd>E</kbd> | Emoji picker (desktop app) |
| <kbd>Ctrl</kbd>+<kbd>G</kbd> | GIF picker (desktop app) |
| <kbd>Ctrl</kbd>+<kbd>S</kbd> | Sticker picker (desktop app) |
| <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>N</kbd> | Create or join a community (desktop app) |
| <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>T</kbd> | Start a group DM (desktop app) |

### Reading and writing

| Shortcut | What it does |
|---|---|
| <kbd>Esc</kbd> | Mark the channel as read |
| <kbd>Shift</kbd>+<kbd>Esc</kbd> | Mark the community as read |
| <kbd>Shift</kbd>+<kbd>Page Up</kbd> | Jump to the oldest unread message |
| <kbd>Page Up</kbd> / <kbd>Page Down</kbd> | Scroll the conversation |
| <kbd>Tab</kbd> | Go to the message box |
| <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>U</kbd> | Upload a file |
| <kbd>Ctrl</kbd>+<kbd>↑</kbd> / <kbd>↓</kbd> | Reply to the message above or below |
| <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>↑</kbd> / <kbd>↓</kbd> | Edit your message above or below |

When a message has keyboard focus (the arrow keys then move between messages): <kbd>E</kbd>
edits it, <kbd>R</kbd> replies, <kbd>+</kbd> adds a reaction, <kbd>P</kbd> pins it, <kbd>F</kbd> forwards it,
<kbd>Backspace</kbd> deletes it, <kbd>Alt</kbd>+<kbd>Enter</kbd> marks it unread, and
<kbd>Esc</kbd> goes back to the message box.

### Voice

| Shortcut | What it does |
|---|---|
| <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>M</kbd> | Mute or unmute your microphone |
| <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>D</kbd> | Deafen or undeafen |
| <kbd>Ctrl</kbd>+<kbd>Enter</kbd> | Answer an incoming call |
| <kbd>Esc</kbd> | Decline an incoming call |

Push to talk has no key until you set one in **User settings** > **Keybinds**. In the desktop app,
mute, deafen and push to talk can work while Tyne is in the background (**Global keybind**).

## On Android and iOS

On a phone, the conversation fills the screen, and your communities, channels and DMs are on a
panel beside it.

### What opens first

<!-- checked: tyne-mobile: lib/core/router/app_location_persistence.dart, lib/core/router/guild_root_redirect.dart -->

The app reopens where you were last: a channel, a DM, your favourites or a tab. If it can't, it
opens your last DM. On a phone, going to **Direct messages** also opens your last DM, as opening a
community opens its last channel.

### Getting between communities, DMs and channels

<!-- checked: tyne-mobile: lib/features/shell/presentation/sidebar_drawer.dart, lib/features/shell/navigation/shell_back_resolver.dart, lib/features/chat/presentation/widgets/channel/channel_header.dart, lib/features/guilds/presentation/widgets/guild_navbar.dart, lib/features/shell/presentation/app_bottom_nav_bar.dart -->

**To see your communities and channels:** swipe right on the conversation, or tap the back arrow
at the top left of the conversation (it shows a count when other conversations are unread). On
Android, the Back button does the same.

The panel has:

- **The community list** down the left edge: **Direct messages**, **Favorites**, DMs that are
  pinned or unread, then your communities and folders. At the end: **Explore communities**, **Add
  a community** and **Help** (the instance chooses which of these show; on temple.hypersystem.xyz
  only **Add a community**, and only for accounts allowed to create communities).
- **The channel list** of the community you picked, or your DMs.
- **Buttons along the bottom:** **Home** (this panel), **Notifications** and **You**.

Tap a channel or DM to open it. On Android, Back closes the panel and returns you to the
conversation you were in.

**The Notifications tab** lists **Unreads** and **Mentions**, has a **Bookmarks** button, and its
menu has **Notification settings**.

**The You tab** shows your profile. The gear (**Open settings**) opens your settings.

### Members, pins and search on a phone

<!-- checked: tyne-mobile: lib/features/chat/presentation/widgets/channel/channel_header.dart, lib/features/chat/presentation/widgets/channel/channel_details_sheet.dart, lib/features/channels/presentation/widgets/guild_sidebar/guild_sidebar_members_tile.dart -->

- **Tap the channel's name** at the top of the conversation. A sheet opens with the **Members** and
  **Pins** tabs and the buttons **Mute**, **Search** and **More**.
- The magnifier at the top of the conversation searches the channel.
- The star at the top adds the channel to your favourites (**Add to favorites**).
- A community's whole member list is the **Members** row in its channel list.

### The quick switcher on a phone

<!-- checked: tyne-mobile: lib/features/quick_switcher/presentation/widgets/quick_switcher_fab.dart, lib/features/dm/presentation/widgets/dm_list.dart, lib/features/channels/presentation/widgets/guild_sidebar/guild_sidebar_quick_switcher_fork.dart, l10n_fork/fork_en.arb -->

To jump to any channel, DM or person, open the quick switcher:

- tap the round button at the bottom right of the DM list or a community's channel list;
- or tap the magnifier at the top of the DM list;
- or, when the message box is empty, tap the switcher button that replaces the voice message
  button. You can turn this off: settings > **Advanced** > **Quick Switcher button**.

### Swiping on a message

<!-- checked: tyne-mobile: lib/features/settings/presentation/widgets/user_messages_media.dart, lib/features/settings/utils/user_settings/user_settings_nav_l10n.dart, lib/l10n/fluxer_en.arb -->

Swiping a message from right to left replies to it. To make that swipe show the channel details
instead: settings > **Chat** > **Gestures** > **Swipe right to left** > **Show channel details**.

### The Back button on Android

<!-- checked: tyne-mobile: lib/features/shell/navigation/shell_back_resolver.dart, lib/features/shell/presentation/mobile_shell_back_scope.dart -->

- In a conversation, Back opens the panel with your communities and channels. Back again closes it
  and returns you to the same conversation.
- On the **Notifications** and **You** tabs, Back returns to **Home**.
- Back from a conversation never closes the app. Use your phone's home button or gesture to leave
  it.

### Tablets

<!-- checked: tyne-mobile: lib/features/shell/presentation/responsive_layout.dart, lib/features/shell/presentation/desktop_shell_scaffold.dart -->

On a tablet that is wide enough, the channel list stays beside the conversation. On a very wide
screen, such as a
large tablet held sideways, the app looks like the desktop app: community list, channel list and
conversation side by side, with your name and settings at the bottom left and no buttons along the
bottom.
