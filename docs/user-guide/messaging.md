# Messaging

How to write, format and send messages, and what you can do with them afterwards: replies,
forwards, mentions, reactions, edits, pins, threads and search. Also direct messages, friends and
blocking.

"Community" is what Tyne calls a server. The web app and the desktop app work the same; where the
Android and iOS apps differ, this page says so. Writing as one of your personas is covered in
[Personas](personas.md), and the row of emoji above the message box in [Signals](signals.md).

## Format your message

<!-- checked: fluxer_common/js/fluxer-markdown-parser/AGENTS.md, fluxer_common/js/fluxer-markdown-parser/rust/src/block.rs, fluxer_common/js/fluxer-markdown-parser/rust/src/outer.rs, fluxer_common/js/fluxer-markdown-parser/rust/src/ast.rs, fluxer_app/src/features/lexical/composer/SelectionFormattingToolbar.tsx, fluxer_app/src/features/lexical/composer/ComposerMarkdownShortcuts.ts, tyne-mobile/packages/fluxer_markdown/lib/src/contexts/fluxer_markdown_features.dart, tyne-mobile/lib/features/chat/utils/composer/composer_markdown_wrap.dart (parser features re-checked) -->

Messages use Markdown, the same on the web and on phones:

| Type | To get |
|---|---|
| `**bold**` | **bold** |
| `*italic*` or `_italic_` | *italic* |
| `__underline__` | underlined text |
| `~~strike~~` | ~~struck-through~~ text |
| `\|\|spoiler\|\|` | text hidden until clicked |
| `` `code` `` | `code` |
| three backticks on their own lines around text (optionally a language after the first three) | a code block |
| `# `, `## `, `### ` at the start of a line | a heading |
| `-# ` at the start of a line | small grey subtext |
| `- `, `* ` or `1. ` at the start of a line | a list (indent by two spaces to nest) |
| `> ` at the start of a line | a quote; `>>> ` quotes the rest of the message |
| `> [!NOTE]` on a quote's first line | a coloured alert box; also `TIP`, `IMPORTANT`, `WARNING`, `CAUTION` |
| `[text](https://example.com)` | a link showing "text" |

Tables written with `|` and a separator row work too. Put `\` before a character to show it as
typed instead of formatting.

Formatting carries across blank lines: `**first paragraph` … `last paragraph**` makes both bold.
Markers around a whole message also reach into the headings, lists, quotes and tables inside it.
Code blocks stay as they are.

Only Tyne turns `tyne/101` and `tyne-tools/101` into links to Tyne's issue tracker on GitHub.

**Formatting toolbar (web and desktop only):** select text in the message box and a toolbar appears
with **Bold**, **Italic**, **Underline**, **Strikethrough**, **Inline code** and **Spoiler**. The
shortcuts are Ctrl+B, Ctrl+I, Ctrl+U and Ctrl+Shift+S (Cmd on a Mac). Phones have no toolbar; type
the Markdown, or use the same shortcuts with a hardware keyboard.

## Emoji

<!-- checked: fluxer_app/src/features/messaging/utils/SlashCommandUtils.ts, fluxer_app/src/features/expressions/components/popouts/ExpressionPickerPopout.tsx, fluxer_app/src/features/user/components/settings_utils/search_index/ForkChatSettingsIndex.ts, fluxer_app/src/features/accessibility/state/Accessibility.ts, fluxer_app/src/features/ui/action_menu/items/EmojiContextMenuItems.tsx, tyne-mobile/lib/features/chat/services/composer_autocomplete_trigger.dart, tyne-mobile/l10n_fork/fork_en.arb -->

- **Picker:** the smiley button in the message box opens the picker, with **GIFs**, **Stickers**
  and **Emojis** tabs (and **Media** on the web).
- **By name:** type `:` and at least two letters, for example `:smi`, and pick from the list. A
  full `:name:` turns into the emoji by itself.
- **Custom emoji** from other communities need the **Use external emoji** permission in the
  community where you post.

**Keep your favourite emoji at hand:** right-click an emoji in the picker (long-press on phones) and
choose one of these. Both follow you to all your devices.

- **Pin to emoji picker** puts it in the **Pinned** section at the top of the picker. **Unpin from
  emoji picker** takes it out.
- **Mark as frequently used** puts it first in the **Frequently used** section and in quick reactions,
  however often you use it. With personas, **Mark as frequently used by this persona** does so only
  for the persona you are using. **Unmark as frequently used** ends that, but an emoji you use a lot
  still shows in **Frequently used**.

**Add a space after emoji:** on at first, so an emoji you pick from the picker or the `:` list is
followed by a space. Turn it off to put emoji right next to each other, for pictures made of
several emoji: **User settings** › **Advanced**, under **Chat** (on phones, **Settings** ›
**Advanced** › **Chat**).

## Stickers and GIFs

<!-- checked: fluxer_api/src/api/instance/InstanceController.ts, fluxer_app/src/features/channel/components/pickers/gif/GifPickerGridItem.tsx, fluxer_app/src/features/expressions/utils/StickerSendUtils.ts, fluxer_common/js/fluxer-schema/src/domains/message/MessageRequestSchemas.ts, tyne-mobile/lib/l10n/fluxer_en.arb, fluxer_app/src/features/i18n/fork_locales/en-US/messages.po -->

- **GIFs:** open the **GIFs** tab in the picker and search. GIFs come from KLIPY. You can also type
  `/gif` and some words. On the web, picking a GIF sends it straight away; Shift-click puts it in
  the message box instead. To change that, turn off **Automatically send GIFs when selected**
  (**User settings** › **Advanced**).
- **Stickers:** open the **Stickers** tab. On the web, a sticker picked with an empty message box is
  sent at once; with text or files in the box, it goes with your message. A message can have up to
  3 stickers. Stickers from other communities need **Use external stickers**.

## Upload files

<!-- checked: fluxer_app/src/features/channel/components/textarea/TextareaPlusMenu.tsx, fluxer_app/src/features/messaging/components/alerts/FileSizeTooLargeModal.tsx, fluxer_app/src/features/messaging/components/alerts/TooManyAttachmentsModal.tsx, fluxer_app/src/features/messaging/utils/ForkFileNotSentText.ts, fluxer_common/js/fluxer-constants/src/LimitConstants.ts, tyne-mobile/lib/features/chat/presentation/widgets/pickers/attachment_panel_source_bar.dart, tyne-mobile/lib/features/chat/presentation/widgets/message_actions/message_bottom_sheet.dart, tyne-mobile/lib/shared/utils/fork_file_not_sent.dart, tyne-mobile/lib/l10n/fluxer_en.arb -->

- **Web and desktop:** click **+** next to the message box, then **Upload file**. Or drag files onto
  the window, or paste them. With text in the box, **+** also offers **Upload your message as a
  file**.
- **Android and iOS:** tap **+**, then **Photos** or **Files**. On tablets the menu says **Gallery**
  and **Browse files**.

Limits:

- How many files a message can carry, and how big each can be, are set by your instance. Past the
  number, Tyne says "Whoa, this is heavy"; for a file that is too big it shows
  **File size too large** and says what the limit is.
- On temple.hypersystem.xyz (December 2026) the limits are generous: files up to 10 GiB each, up to
  1,000 per message. Each instance publishes its current limits at `/.well-known/fluxer`.
- Pasting text longer than the message limit turns it into a `message.txt` file.

Before a photo, video or song is sent, Tyne removes hidden details from it, such as where a photo was
taken. If it can't do that for a file, the message isn't sent, and Tyne names the file. Your text and
files are then back in the message box. In the phone app the message stays in the chat as failed: tap it
to try again, copy its text or delete it. Files you upload to **Favorites** and entrance sounds are
treated the same way.

## Paste as plain text

<!-- checked: fluxer_app/src/features/messaging/utils/PlainPasteUtils.ts, fluxer_app/src/features/channel/components/textarea/TextareaContextMenu.tsx -->

To paste only the text from your clipboard, with no pictures, files or formatting: press
**Ctrl+Shift+V** (**Cmd+Shift+V** on a Mac) in the message box. In the desktop app you can also
right-click the message box and choose **Paste as plain text**. Mentions and custom emoji written in
the text still become mentions and emoji.

This is on the web and desktop only.

## Insert a timestamp everyone sees in their own time zone

<!-- checked: fluxer_app/src/features/channel/components/modals/TimestampModal.tsx, fluxer_app/src/features/channel/components/textarea/TextareaPlusMenu.tsx, fluxer_app/src/features/lexical/composer/nodes/ComposerTimestampPill.tsx, tyne-mobile/l10n_fork/fork_en.arb, tyne-mobile/lib/features/chat/presentation/widgets/pickers/attachment_panel_source_bar.dart -->

A timestamp shows each reader the time in their own time zone, so "the meeting is at 15:00" means
the same moment for everyone.

1. Open the timestamp dialog:
   - **Web and desktop:** **+** › **Insert timestamp**.
   - **Android and iOS:** **+** › **Time** (on tablets, **Insert timestamp**).
2. Type when, for example "tomorrow at 3pm", "in 2 hours" or "now". Or set the **Date**, **Time**
   and **Time zone** yourself. The time zone starts as yours.
3. Under **Format preview**, pick how it should look: time only, date only, both, or how long until
   or since ("in 2 hours"). Each option shows the time as it will appear.
4. Click **Insert**.

In the message box the timestamp shows as a small pill. On the web, double-click it to change it, or
right-click it for **Edit timestamp**, **Copy timestamp** and **Delete timestamp**; on phones, tap
it.

Readers see the time in the time zone of their profile, or else their device's. Relative times
("in 2 hours") keep counting.

## How long a message can be

<!-- checked: fluxer_common/js/fluxer-constants/src/LimitConstants.ts, fluxer_app/src/features/channel/components/MessageCharacterCounter.tsx, tyne-mobile/lib/features/chat/utils/composer/composer_limit_toast.dart, tyne-mobile/lib/l10n/fluxer_en.arb -->

On the web, a counter appears near the limit and turns red when you are close. Over the limit it
says **Message is too long** and the message can't be sent. On phones, sending a message that is too
long shows "Messages can be up to … characters. Shorten this one to send it."

Mentions count by their hidden code, not by the name you see, so a message with many mentions
reaches the limit sooner.

The limit is set by your instance. On temple.hypersystem.xyz (December 2026) it is 999,999
characters, so in practice you won't meet it.

## Reply to a message

<!-- checked: fluxer_app/src/features/channel/components/ChannelReplyBar.tsx, fluxer_app/src/features/accessibility/state/ForkMessageDoubleClick.ts, tyne-mobile/lib/features/settings/providers/preferences/message_ui_preferences_providers.dart, fluxer_app/src/features/i18n/locales/en-US/messages.po -->

- **Web and desktop:** hover the message and click **Reply**, or choose **Reply** from its menu. To
  reply by double-clicking, turn on **Double-click to reply** (see [Edit a message](#edit-a-message)).
- **Android and iOS:** long-press the message and tap **Reply**, or swipe the message from right to
  left. The swipe can be changed under the gestures settings in **Settings** › **Chat**.

A bar above the message box shows who you are replying to. Its **@** switch decides whether the
reply notifies them: hover it to read "Click to disable pinging the user you're replying to." Some
people ask to be mentioned on replies; Tyne then checks before you send without the mention.

## Forward a message

<!-- checked: fluxer_app/src/features/messaging/components/modals/ForwardModal.tsx, fluxer_app/src/features/app/components/dialogs/shared/ForwardDestinationSelection.ts, fluxer_app/src/features/persona/components/ForwardAsPersonaRow.tsx, tyne-mobile/lib/features/chat/presentation/sheets/forward_message_sheet.dart -->

1. Choose **Forward** from the message's menu (on phones, the long-press sheet).
2. Pick up to 5 channels or DMs. The button shows how many, for example **Send (2/5)**.
3. Optionally type a comment under **Add a comment (optional)**.
4. Send.

If you have personas, a **Forward as** row shows who the forward and its comment come from, and lets
you change it (see [Personas](personas.md#forward-as-a-persona)). A forward's content can't be
edited afterwards.

## Mention people, personas, roles and channels

<!-- checked: fluxer_app/src/features/lexical/composer/useLexicalAutocomplete.ts, fluxer_app/src/features/lexical/composer/specialMentions.ts, fluxer_app/src/features/permissions/utils/PermissionLabelDescriptors.ts, fluxer_app/src/features/channel/components/MentionEveryonePopout.tsx, fluxer_api/src/api/channel/services/message/MessageSendService.ts, fluxer_messages/src/mention_extractor.rs -->

- Type `@` and a name to mention a person, a role or a persona; pick from the list.
- Type `#` and a name to link a channel.
- A persona mention notifies the account that owns the persona. Who appears in the list depends on
  each persona's **Allow mentions by** (see [Personas](personas.md#mention-a-persona)).

**@everyone and @here** mention the whole channel. In a community they need the
**Use @everyone/@here and @roles** permission, which also covers roles that are not set as
mentionable. Without it, your message is still sent but does not notify anyone. In group DMs anyone
can use them. If a mention would notify more than 50 people, Tyne asks first.

## React to a message

<!-- checked: fluxer_app/src/features/channel/components/MessageActionBar.tsx, fluxer_app/src/features/ui/action_menu/MessageContextMenu.tsx, fluxer_app/src/features/messaging/utils/ReactionShorthandUtils.ts, fluxer_app/src/features/messaging/hooks/useTextareaSubmit.ts, fluxer_api/src/api/channel/services/interaction/MessageReactionService.ts, fluxer_common/js/fluxer-constants/src/LimitConstants.ts, tyne-mobile/lib/features/chat/presentation/widgets/message_actions/message_bottom_sheet.dart, tyne-mobile/lib/features/settings/providers/preferences/message_ui_preferences_providers.dart (labels checked in the catalogues) -->

**Web and desktop:**

- Hover the message: the bar that appears has quick reactions and **Add reaction**, which opens the
  emoji picker.
- Or right-click the message, open **Add reaction**, and pick an emoji or **Other reaction…**.
- Click an existing reaction under a message to add yours; click it again to remove yours.
- Hover a reaction to see who reacted, or choose **View reactions** in the message's menu.

**Android and iOS:**

- Long-press the message: the quick reactions are at the top of the sheet, with **Add reaction**.
- Double-tap a message to react with 👍. You can change the emoji, or make double-tap edit or do
  nothing, in **Settings** › **Chat** under the gestures settings.
- Tap a reaction under a message to add or remove yours. Long-press a reaction to see who reacted.

**From the message box (both):** send only `+:emoji:`, for example `+:thumbsup:`, to react with that
emoji. It reacts to the message you are replying to, or else to the last message in the
conversation, and sends no text.

Limits and permissions:

- A message can have a limited number of different emoji (999 on temple.hypersystem.xyz in December
  2026; set by the instance). Past that, Tyne says "This is one heavy message. Some
  reactions need to be removed before you can add more."
- In a community, adding a new emoji to a message needs the **Add reactions** permission. Adding
  yours to an emoji already there does not.
- Removing other people's reactions (**Remove reactions**, **Remove all reactions**) needs
  **Manage messages**, and works only in communities, not in DMs.

To react as one of your personas, see [Personas](personas.md#react-as-a-persona).

## Edit a message

<!-- checked: fluxer_app/src/features/channel/components/LexicalChannelTextareaContent.tsx, fluxer_app/src/features/input/state/InputKeybind.ts, fluxer_app/src/features/accessibility/state/ForkMessageDoubleClick.ts, fluxer_app/src/features/accessibility/state/Accessibility.ts, fluxer_app/src/features/user/components/settings_utils/search_index/ForkChatSettingsIndex.ts, fluxer_app/src/features/user/components/settings_utils/SettingsSearchIndex.ts, fluxer_app/src/features/messaging/utils/ForkMessageEditRules.ts, fluxer_api/src/api/channel/services/message/MessageEditService.ts, tyne-mobile/lib/features/chat/providers/core/chat_view_model.dart -->

You can edit your own messages at any time; there is no time limit. An edited message shows
**(edited)**.

**Web and desktop:**

- Hover your message and click **Edit message**, or choose it from the message's menu.
- Or press the Up arrow in an empty message box to edit your last message.
- Press Enter to save, Escape to cancel.

**Double-click to edit** and **Double-click to reply** are two separate switches in
**User settings** › **Advanced**, under **Chat**. Both are off at first. With them on,
double-clicking your own message edits it, and double-clicking someone else's replies to it.
(**Double-click to reply** is off at first so that double-clicking can still select a word.)

**Android and iOS:** long-press your message and tap **Edit message**. The message opens in the
message box under an "Editing message" bar; tap the X to cancel. You can also set double-tap to edit
(see [React to a message](#react-to-a-message)).

### Removing all the text from a message

- **Web and desktop:** if the message has files, emptying the text keeps the files, because Tyne
  turns on **Keep attachments when clearing an edit** (**User settings** › **Advanced**). If the
  message has only text, or you turned that setting off, saving it empty asks whether to delete the
  message.
- **Android and iOS:** saving a text-only message empty does nothing: the app says **No changes to
  save** and stops editing. To delete it, use **Delete message**.

## Delete a message

<!-- checked: fluxer_app/src/features/channel/components/MessageActionUtils.tsx, fluxer_app/src/features/messaging/commands/MessageCommands.tsx, fluxer_api/src/api/channel/services/message/MessageValidationService.ts, tyne-mobile/lib/l10n/fluxer_en.arb -->

**Web and desktop:** open the message's menu (right-click, or **More** in the hover bar) and choose
**Delete message**. Tyne asks "Delete this message? Can't be undone." Hold Shift while clicking to
skip that question; holding Shift while hovering also shows the delete button right in the hover
bar.

**Android and iOS:** long-press the message and tap **Delete message**, then confirm.

Who can delete what:

- You can always delete your own messages.
- In a community, deleting other people's messages needs **Manage messages**.
- In DMs and group DMs, only the author can delete a message, even the group's owner cannot delete
  other people's.

## Pin a message

<!-- checked: fluxer_api/src/api/channel/services/interaction/MessagePinService.ts, fluxer_app/src/features/channel/components/MessageActionUtils.tsx, tyne-mobile/lib/l10n/fluxer_en.arb, tyne-mobile/lib/features/chat/presentation/sheets/channel_details_sheet.dart -->

- **Web and desktop:** choose **Pin message** from the message's menu (or the hover bar with Shift
  held). Tyne asks first; hold Shift to skip that. To see a channel's pins, click
  **Pinned messages** in the channel's header.
- **Android and iOS:** long-press the message and tap **Pin message**. To see pins, tap the
  channel's header to open its details, then **Pins**.

To unpin, choose **Unpin message** the same way.

In a community you need the **Pin messages** permission. In DMs and group DMs anyone in the
conversation can pin. A forum can have only one pinned post.

## Threads and forum posts

<!-- checked: fluxer_app/src/features/threads/utils/ThreadMessageDescriptors.ts, fluxer_api/src/api/channel/services/thread/ForkDmThreads.ts, fluxer_api/src/api/channel/controllers/ChannelPersonaMentionController.ts, tyne-tools/deploy/prod/docker-compose.override.yml, tyne-mobile/lib/l10n/fluxer_en.arb -->

A thread is a side conversation started from a message or from a channel.

- To start one from a message: **Create thread** in the message's menu, or its hover bar with Shift
  held (on phones, in the long-press sheet).
- To start one in a channel, or see its threads: the **Threads** button in the channel's header.

In a community, starting threads needs **Create public threads** (or **Create private threads**),
and writing in them needs **Send messages in threads**. A private thread is seen only by people
invited to it and moderators. A closed thread opens again when someone sends a message in it; in a
locked one, only moderators can post.

**Threads in DMs and group DMs:** Tyne supports them, on the web and on phones. Everyone in the DM can
read and write in its threads; in a group DM the owner moderates them, and in a one-to-one DM either
person can rename or close one. Whether you can *start* one depends on your instance's settings:
it can allow everyone, nobody, or only some accounts. If **Create thread** doesn't appear in a DM,
your account can't start them there.

**Forums** hold posts instead of a stream of messages. Start one with **New post**; each post is its
own thread. A forum can have up to 20 tags.

Signals are not available in threads or forum posts (see [Signals](signals.md)).

## Search messages

<!-- checked: fluxer_app/src/features/search/utils/SearchUtils.ts, fluxer_app/src/features/channel/components/SearchScopeOptions.ts, fluxer_app/src/features/input/state/InputKeybind.ts, fluxer_app/src/features/search/utils/PersonaSearchFilters.ts, tyne-mobile/lib/features/chat/domain/channel_search_segments.dart, tyne-mobile/lib/features/chat/data/channel_search_query_parser.dart -->

- **Web and desktop:** click **Search** in the header, or press Ctrl+F (Cmd+F on a Mac). You can
  choose where to search: the current DM or community, all DMs, all communities, or both.
- **Android and iOS:** tap the channel's header, then **Search**.

Type words, filters, or both. Start typing a filter to get suggestions for its value.

| Filter | Finds messages… |
|---|---|
| `from:` | from a person, or one of their personas |
| `mentions:` | that mention a person or persona |
| `has:` | with an `image`, `video`, `link`, `file`, `embed`, `sound`, `poll`, `sticker` or `forward` |
| `before:`, `on:`, `during:`, `after:` | by date |
| `in:` | in a channel |
| `pinned:` | that are (`true`) or are not (`false`) pinned |
| `author-type:` | from a `user`, `bot` or `webhook` |
| `link:` | with a link to a site |
| `filename:`, `ext:` | with a file of that name or extension |
| `sort:`, `order:` | sorts by `timestamp` or `relevance`, `desc` or `asc` |

Put `-` in front to exclude: `-from:`, `-mentions:`, `-has:`, `-in:`, `-link:`, `-filename:`,
`-ext:`.

**Personas in search:** `from:` with a person finds their messages as any of their personas too;
`from:` with a persona finds only that persona's. Personas show in the suggestions as their
**Allow mentions by** setting allows (see [Personas](personas.md#choose-who-gets-a-persona-in--suggestions)).

**On phones** the app suggests `link-from:`, `file-name:` and `file-type:` for the last three, but
also accepts the web's names. `in:` is offered only in communities on phones.

## Direct messages and group DMs

<!-- checked: fluxer_api/src/api/channel/services/DMPermissionValidator.ts, fluxer_api/src/api/channel/services/group_dm/GroupDmOperationsService.ts, fluxer_common/js/fluxer-constants/src/LimitConstants.ts, fluxer_app/src/features/i18n/locales/en-US/messages.po -->

### Start a DM or a group DM

- **Web and desktop:** in **Direct messages**, use **Create DM** and choose friends. Pick one for a
  DM, several for a group DM. From an open DM you can also **Create group DM** or
  **Add friends to group**.
- **Android and iOS:** open the DM's details from its header and tap **Add friends to group**.
- You can also message someone from their profile with **Message**.

Only your friends can be added to a group DM, and only if their settings allow it. How many people a
group DM holds is set by the instance; on temple.hypersystem.xyz the limit is high enough not to
matter.

### Manage a group DM

Anyone in the group can add friends, rename the group, set their own nickname in it, and
**Leave group**. Only the group's owner can **Remove from group**, **Make group owner**, and change
other people's nicknames.

If the owner leaves, someone else in the group becomes the owner. When the last person leaves, the
group and its messages are deleted.

### Close a DM

Right-click the DM in your list (long-press on phones) and choose **Close DM**. Closing only hides
it; you can open it again any time, and nothing is deleted.

### Who can send you a DM

<!-- checked: fluxer_api/src/api/channel/services/DMPermissionValidator.ts, fluxer_app/src/features/i18n/locales/en-US/messages.po (labels) -->

- Your friends can always message you.
- Other people can only if you share a community, and both your settings and that community's allow
  it. Tyne has no message requests.
- Blocking, either way, stops DMs.

To change it: **User settings** › **Privacy**, under **Direct messages**, switch
**Allow direct messages from community members**. This applies to communities you join afterwards.
For one community: open the community's menu, **Privacy settings**, and switch
**Let members of this community DM you**. A community can also turn off DMs between members who
aren't friends.

## Friends

<!-- checked: fluxer_app/src/features/i18n/locales/en-US/messages.po, fluxer_api/src/api/user/services/UserRelationshipService.ts, fluxer_common/js/fluxer-constants/src/LimitConstants.ts -->

- **Add a friend:** in **Direct messages**, open **Friends**, then **Add friend**. Type their
  username under **Friend's username** and click **Send request**. On temple.hypersystem.xyz
  usernames carry a number, so type the whole thing as their profile shows it, for example
  `name#1234`.
- **Answer a request:** under **Pending**, **Accept** or **Ignore**.
- **Remove a friend:** **Remove friend** in their profile or menu.

The Friends page has **Online**, **All** and **Pending**. On phones it also has **Blocked**.

Who may send you friend requests: **User settings** › **Privacy**, **Friend requests**: **Everyone**,
**Friends of friends** or **Community members**.

## Block someone

<!-- checked: fluxer_api/src/api/user/services/UserRelationshipService.ts, fluxer_app/src/features/channel/components/BlockedMessageGroups.tsx, fluxer_app/src/features/i18n/locales/en-US/messages.po -->

To block someone: open their profile or their menu (right-click their name, or long-press on
phones) and choose **Block**. On the web, hold Shift to skip the confirmation.

Blocking:

- ends your friendship and any pending friend request;
- stops DMs between you, both ways;
- collapses their messages in channels into a "blocked messages" row you can open. Replies to them
  say "Reply hidden because the original author is blocked."

To hide their messages completely, turn on **Hide messages from blocked users** in
**User settings** › **Advanced**. It is experimental and off at first.

To unblock: **User settings** › **Blocked users**. On phones, also the **Blocked** tab on the
Friends page.

You can also block just one of someone's personas: see [Personas](personas.md#block-one-of-someones-personas).

## Common problems

<!-- checked: fluxer_app/src/features/channel/components/barriers/BarrierComponents.tsx, fluxer_app/src/features/channel/components/SlowmodeIndicator.tsx, fluxer_app/src/features/app/components/alerts/RateLimitedConfirmModal.tsx, fluxer_app/src/features/i18n/locales/en-US/messages.po, tyne-mobile/lib/l10n/fluxer_en.arb -->

### "You can't send messages in this channel."

You don't have **Send messages** in that channel. Other reasons the message box is replaced:

- "You're timed out. Messaging, reactions, and voice are paused until the timeout expires."
- "Your account is too new to send messages in this community."
- "You have blocked … Unblock them to send messages." Unblock them in **User settings** ›
  **Blocked users**.

### "Slowmode is active"

The channel lets each person send a message only every so often. The message box shows how long to
wait. People with **Bypass slowmode** are not affected. Forwarding with a comment into a channel with
slowmode on is not possible.

### "Slow down and wait a moment before trying again."

You sent too many requests in a short time. Wait a moment. Sending many reactions or messages very
quickly can trigger this.

### My file won't upload

- **File size too large**: the file is over your instance's limit; the message says what it is.
- "Whoa, this is heavy": more than 10 files at once.
- "You can't upload files in this channel.": you don't have permission to attach files there.
- "Tyne is busy and couldn't get photo.jpg ready.": send the message again in a moment.
- "photo.jpg couldn't be sent. Tyne removes hidden details…": that file won't go as it is. Save a new
  copy of a picture as PNG or JPEG, or convert a video or song to another format.

### My message is too long

Shorten it, or send it as a file: on the web, **+** › **Upload your message as a file**. Remember
that mentions count by their hidden code.

### I double-click a message and nothing happens

Double-click to edit or reply is off at first. Turn on **Double-click to edit** and
**Double-click to reply** in **User settings** › **Advanced**, under **Chat**.

### My edit asks to delete the message (web)

You emptied the text of a message that has no files. Cancel to keep it, or confirm to delete it.

### Bold or italic spread further than I meant

Formatting carries across blank lines until it is closed. Check you closed every `**`, `*` or `__`,
or put `\` before a marker you want to show as typed.

### I can't find a GIF or sticker I picked (web)

Picking a GIF sends it at once. Picking a sticker sends it at once if the message box is empty;
otherwise it waits for your message. Shift-click a GIF to put it in the box instead.

### I can't DM someone

You need to be friends, or share a community where both your settings and the community allow DMs
from members. Blocking, either way, also stops DMs. See [Who can send you a DM](#who-can-send-you-a-dm).
