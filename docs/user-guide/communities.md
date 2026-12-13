# Communities

A community is a group with its own channels, roles and members (other apps call it a server).
This page covers joining and creating communities, channels and categories, roles, community
settings, moderation and the signal bar switch.

The steps are for the web app and the desktop app, which work the same. What you can do on
Android and iOS is under [On Android and iOS](#on-android-and-ios).

Most of what follows needs a permission in the community. If you don't see a menu item or a
settings tab, you probably don't have the permission for it.

## Joining a community with an invite

<!-- checked: fluxer_app/src/features/invite/components/modals/InviteAcceptModal.tsx, fluxer_app/src/features/invite/utils/InviteMessageDescriptors.ts, fluxer_app/src/features/channel/components/InviteEmbed.tsx, fluxer_app/src/features/app/components/layout/sidebar_nav/AddGuildButton.tsx, fluxer_app/src/features/guild/components/modals/add_guild_modal/LandingView.tsx, fluxer_app/src/features/guild/components/modals/add_guild_modal/GuildJoinForm.tsx -->

Someone in the community has to send you an invite link.

**To open an invite link:** click it. A window shows the community. Click **Join community**.

- If you are already a member, the button says **Go to community**.
- If the community lets people look before joining, the button says **Preview**.
- **Invites paused** means the community is not taking new members through invites right now.
- If you are not signed in, the invite page offers **Create account** and **Sign in** first.

On temple.hypersystem.xyz most accounts have no **+** in the community list, so they join by
opening an invite link: click it in a browser or in the desktop app, or tap an invite someone posted
in a Tyne chat. Accounts allowed to create communities, and members of other instances that show the
**+**, can also paste a link:

**To paste an invite link:**

1. Click the **+** in the community list (**Create or join a community**, or **Join a community**).
2. Choose **Join community**.
3. Paste the link into **Invite link** and click **Join community**.

You can also right-click the **+** and choose **Join community**.

**"Invite not found"** ("This invite may have expired or been deleted.") means the link no longer
works. An invite in a message shows **Unknown invite** for the same reason. Ask for a new invite.

**"Too many communities"** means you are in as many communities as the instance allows. Leave one
before joining another.

### Inviting people

<!-- checked: fluxer_app/src/features/guild/components/popouts/GuildHeaderPopout.tsx -->

Click the community's name at the top of the channel list and choose **Invite members**, then send
the link it gives you.

## Creating a community

<!-- checked: fluxer_app/src/features/guild/components/modals/add_guild_modal/GuildCreateForm.tsx, fluxer_app/src/features/guild/components/modals/AddGuildModal.tsx, fluxer_common/js/fluxer-limits/src/ForkCommunityCreation.ts, fluxer_api/src/api/guild/controllers/GuildBaseController.ts, fluxer_app/src/features/app/components/layout/GuildsLayout.tsx -->

1. Click the **+** in the community list (**Create or join a community**).
2. Choose **Create community**.
3. Give it a **Community name** (up to 100 characters) and, if you like, an icon (**Upload icon**).
   The icon can't be animated here.
4. Click **Create community**.

**The instance may limit who can create communities.** If you are not allowed to, Tyne doesn't show
an error: depending on the instance, the **+** says **Join a community** and only offers joining,
or isn't there at all. On temple.hypersystem.xyz only some accounts may create communities, and the
others don't see the **+**. Ask the people who run the instance if you need a community created.

Each community you create also counts towards how many communities you can be in.

## Channels and categories

<!-- checked: fluxer_app/src/features/guild/components/popouts/GuildHeaderPopout.tsx, fluxer_app/src/features/ui/action_menu/ChannelListContextMenu.tsx, fluxer_app/src/features/channel/components/modals/ChannelCreateModal.tsx, fluxer_app/src/features/channel/utils/ChannelCreateModalUtils.ts, fluxer_app/src/features/ui/action_menu/items/ChannelMenuData.tsx, fluxer_app/src/features/ui/action_menu/items/CategoryMenuData.tsx, fluxer_app/src/features/user/components/settings_utils/ChannelSettingsConstants.ts, fluxer_app/src/features/app/components/layout/ChannelItem.tsx -->

You need the **Manage channels** permission for these.

**To create a channel:**

1. Click the community's name at the top of the channel list and choose **Create channel**, or
   right-click an empty part of the channel list.
2. Pick a **Channel type**: **Text**, **Voice**, **Announcement**, **Forum**, **Media**, or
   **Link** (a link to a web page that sits in the channel list).
3. Type the **Channel name**.
4. To make it visible only to some people, turn on **Private channel**, then add the members or
   roles who may see it (or **Skip** and do it later).

**To create a category:** community name > **Create category**, give it a **Name**, and click
**Create category**.

**To change or delete a channel:** right-click it and choose **Edit channel**, **Duplicate
channel** or **Delete channel**. Deleting can't be undone. For a category: **Edit category** or
**Delete category**.

**To reorder:** drag channels and categories in the channel list.

A channel's settings have the tabs **Overview**, **Permissions**, **Invites** and **Webhooks**.

## Roles and permissions

<!-- checked: fluxer_app/src/features/guild/components/modals/guild_tabs/GuildRolesTab.tsx, fluxer_app/src/features/guild/components/modals/guild_tabs/guild_roles_tab/RoleEditor.tsx, fluxer_app/src/features/ui/action_menu/items/GuildMemberMenuItems.tsx, fluxer_app/src/features/channel/components/modals/channel_tabs/channel_permissions_tab/ -->

Roles give members permissions and a colour. You need **Manage roles** for these.

**To create a role:** community name > **Community settings** > **Roles** > **Create role**. Set
its **Role name**, **Role color** and **Permissions**. **Show this role separately** lists its
members apart in the member list; **Allow mentions for this role** lets people @mention it.

**To give someone a role:** right-click them (in the member list or on their name in a message),
open **Roles**, and tick the role.

**To change what a role can do in one channel:** right-click the channel > **Edit channel** >
**Permissions** > **Access overrides** > **Add override**. **Sync with category** makes the
channel use its category's permissions again.

## Community settings

<!-- checked: fluxer_app/src/features/user/components/settings_utils/GuildSettingsConstants.ts, fluxer_app/src/features/guild/components/popouts/GuildHeaderPopout.tsx -->

Open them from the community's name at the top of the channel list > **Community settings**. You
only see the tabs you have permission for:

- **Overview** (name, icon and the like), **Roles**, **Moderation**, **Activity log**
- **Emoji** and **Stickers**
- **Signal Bar** and **Commands** (under **Message Tools**)
- **Webhooks**
- **Members**, **Invites** and **Bans** (under **People**)
- **Explore** and **Vanity URL**, only when the instance offers them

The same menu has your own options for the community: **Notification settings**, **Privacy
settings**, **Edit community profile**, **Hide muted channels** and **Leave community**.

### Custom emoji

<!-- checked: fluxer_app/src/features/guild/components/modals/guild_tabs/GuildEmojiTab.tsx, fluxer_common/js/fluxer-constants/src/AssetFormatPolicy.ts, fluxer_common/js/fluxer-constants/src/LimitConstants.ts, fluxer_app/src/features/emoji/state/GuildEmojiListPrefs.ts -->

You need **Create emoji & stickers** or **Manage emoji & stickers**.

**To add emoji:** **Community settings** > **Emoji** > **Upload emoji**, or drag image files onto
the tab. You can add several at once.

- File types: PNG, JPEG, WebP, GIF, APNG, AVIF, HEIC, HEIF, JPEG XL and SVG.
- Names need at least 2 characters: letters, numbers and underscores.
- Each emoji must be under 512 KB. Still images are resized to 128×128 pixels and compressed for
  you. Animated emoji and SVGs must already fit the limit.

The list in the **Emoji** tab is sorted by name (A–Z) unless you choose **Recently added** in its
**Sort by** menu. That choice only changes how the list looks on your device.

### Stickers

<!-- checked: fluxer_app/src/features/guild/components/modals/guild_tabs/GuildStickersTab.tsx, fluxer_app/src/features/expressions/utils/ForkStickerUpload.ts, fluxer_common/js/fluxer-constants/src/AssetFormatPolicy.ts -->

**To add a sticker:** **Community settings** > **Stickers** > **Upload sticker**, one file at a time.
Give it a **Name** (2 to 30 characters).

- File types: PNG, JPEG, APNG, GIF, WebP, AVIF and SVG.
- Stickers keep their own size, up to 2048 pixels on each side, and must be under 512 KB. Larger
  still images are shrunk and compressed for you. Animated stickers and SVGs must already fit the
  limit.

How many emoji and stickers a community can have is set by the instance.

## Moderation

<!-- checked: fluxer_app/src/features/ui/action_menu/GuildMemberContextMenu.tsx, fluxer_app/src/features/moderation/components/modals/TimeoutMemberModal.tsx, fluxer_app/src/features/moderation/components/modals/TimeoutMemberOptions.ts, fluxer_app/src/features/moderation/components/modals/BanMemberModal.tsx, fluxer_app/src/features/moderation/constants/BanDeleteMessageOptions.ts -->

Right-click a member (in the member list or on their name in a message) to moderate them. Each
action needs its own permission.

- **Timeout**: the member can't take part for a while. Pick a **Timeout duration** (60 seconds,
  5 minutes, 10 minutes, 1 hour, 1 day or 1 week) and an optional reason. To end it early, choose
  **Remove timeout**.
- **Kick member**: removes them from the community. They can come back with a new invite.
- **Ban member**: removes them and stops them from rejoining. Choose a **Ban duration**
  (**Permanent** by default, or from 1 hour to 1 month, or a custom time) and how much of their
  recent **Delete message history** to delete (up to 7 days; 24 hours by default).

**To see or lift bans:** **Community settings** > **Bans**. Click a ban to see the reason and who
banned them, and **Revoke ban** to lift it.

**To see who changed what:** **Community settings** > **Activity log**. Reasons you give for
timeouts and bans show here.

## Reporting a message, a person or a community

<!-- checked: fluxer_app/src/features/moderation/components/report_flow/ReportFlowModal.tsx, fluxer_app/src/features/ui/action_menu/items/ReportUserProfileMenuItem.tsx, fluxer_app/src/features/ui/action_menu/UserContextMenu.tsx, fluxer_api/src/api/report/flows/ReportFlowScreens.ts -->

- **A message:** open the message's menu and choose **Report message**.
- **A person:** right-click their name or avatar and choose **Report profile**.
- **A community:** right-click its icon in the community list and choose **Report community**. Invite
  windows have a **Report community** link too.

Pick the reason that fits best, check your report, and click **Send report**. Reports go to the
people who run the instance, not to the community's moderators. To tell a community's moderators
about something, contact them directly.

## Switching the signal bar on for channels

<!-- checked: fluxer_app/src/features/signal_bar/components/GuildSignalBarTab.tsx, fluxer_api/src/api/signal_bar/SignalBarService.ts, fluxer_app/src/features/signal_bar/components/SignalBarDMMenuItem.tsx -->

The signal bar is off in every channel until someone switches it on. You need the **Manage
community** permission.

1. Open **Community settings** > **Signal Bar**.
2. Under **Where the signal bar appears**, tick the channels that should have it.

Ticking a category, or the whole community, also covers channels created there later.

In a DM, right-click the conversation and choose **Turn on signal bar** (or **Turn off signal
bar**).

If there is no **Signal Bar** tab, the instance has no signal bar. What signals are and how to use
them: [Signals and the signal bar](signals.md).

## Server commands

<!-- checked: fluxer_app/src/features/user/components/settings_utils/GuildSettingsConstants.ts, fluxer_api/src/api/guild_command/AGENTS.md -->

A community can define its own slash commands in **Community settings** > **Commands** (you need
**Create commands** or **Manage commands**). Its members can then use them from the `/` menu in
the message box.

## Importing history from Discord

<!-- checked: fluxer_api/src/api/discord_import/ImportPlan.ts, fluxer_app/src/features/guild/components/modals/add_guild_modal/LandingView.tsx, fluxer_app/src/features/user/components/ForkImportedTag.tsx, fluxer_app/src/features/user/components/ForkImportedConversationButton.tsx, fluxer_app/src/features/channel/components/barriers/ForkImportedDmBarrier.tsx -->

You can't import a Discord export yourself. Imports are done by the people who run the instance;
ask them.

**Import Discord template** in the **+** window copies only a Discord template's structure
(channels and roles), not messages.

People from an imported history who are not on Tyne show an **Imported** tag after their name.
You can't message them. If you had a conversation with them on Discord that was imported, their
profile has **Open DM** to read it; new messages can't reach them.

## On Android and iOS

<!-- checked: fluxer_api/src/api/signal_bar/AGENTS.md ("Where the clients differ today"), tyne-mobile: lib/features/guilds/presentation/widgets/guild_navbar.dart, lib/features/guilds/presentation/widgets/guild_menu_data.dart, lib/features/channels/presentation/widgets/guild_sidebar.dart, lib/features/profile/presentation/menus/guild_member_moderation_menu_items.dart, android/AGENTS.md, lib/l10n/fluxer_en.arb, l10n_fork/fork_en.arb -->

The phone apps can do most of the above too.

- **Join or create:** in the community list, tap **Add a community**, then **Join community**
  (paste the link into **Invite link**; a bare invite code works too) or **Create community**. A
  broken link shows "This invite is invalid or has expired." On temple.hypersystem.xyz only accounts
  allowed to create communities see **Add a community**; everyone else joins by tapping an invite
  posted in a Tyne chat, or in the web app.
- **Invite links:** tapping an invite in a message opens it in Tyne. A link opened in your phone's
  browser does not open the app: join in the browser (the web app), and the community then appears
  in the app too. Or paste it into **Join community**, if your app shows **Add a community**.
- **The community menu:** long-press a community's icon, or tap its name above its channel list.
  It has **Invite members**, **Notification settings**, **Report community** and the community's
  settings: **General**, **Roles & permissions**, **Emoji**, **Stickers**, **Safety &
  moderation**, **Members**, **Invites**, **Bans** and more, as your permissions allow.
- **Moderating someone:** long-press them in the member list for **Timeout**, **Kick** and **Ban**.
- **Reporting:** **Report message**, **Report profile** and **Report community** are in the menus
  of a message, a profile and a community.
- **Signal bar:** in a DM, long-press it in the list and choose **Turn on signal bar**. Choosing
  the channels that have the bar in a community can only be done on the web or the desktop app.
