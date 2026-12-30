# The channel view in the web app

The screens of an open conversation: the guild and DM views, the header, the message list and its
rows, the composer, pickers, search, pins, member and DM lists and the channel modals; plus the
`Channel` model, the `Channels` store and the `CHANNEL_*` events. Upstream's design (about 94,000
lines) and the web folder with the most fork changes: personas in rows, the composer and search, the
signal bar, a timestamp modal, collapsible panels, emoji-picker extras. Message state, sending and
reactions are `messaging`'s, the editor `lexical`'s (folders named from `fluxer_app/src/features/`).

## Where things are

| Concern | File (under `components/` unless a folder is given) |
|---|---|
| Views | `channel_view/GuildChannelView.tsx`, `channel_view/DMChannelView.tsx`, `channel_view/ChannelViewScaffold.tsx`, `ChannelChatLayout.tsx` |
| Header | `ChannelHeader.tsx`, `channel_header/`, `channel_header_components/` |
| Message list | `ChannelMessages.tsx` (`Messages`), `ChannelMessageStream.tsx`, `MessageGroup.tsx` |
| Row | `ChannelMessage.tsx` (shell), `UserMessage.tsx`, `CompactMessageLayout.tsx`, `MessageUsername.tsx`, `MessageAvatar.tsx`, `MessagePersonaAccount.tsx` |
| Replies | `ChannelReplyBar.tsx` (`ReplyBar`, above the composer), `ReplyPreview.tsx` (in the row) |
| Actions, reactions | `MessageActionBar.tsx`, `MessageActionMenu.tsx`, `MessageActionUtils.tsx`, `MessageReactions.tsx`, `state/QuickReactionStore.ts` |
| Composer | `ChannelTextarea.tsx` → `LexicalChannelTextareaContent.tsx`; `textarea/`, `UploadManager.tsx`, `useChannelComposerPaste.tsx`, `TypingUsers.tsx`, `modals/TimestampModal.tsx` |
| Pickers, autocomplete menu | `EmojiPicker.tsx`, `emoji_picker/`, `pickers/`, `Autocomplete*.tsx` |
| Search, pins | `message_search_bar/`, `ChannelSearchResults.tsx`; `popouts/ChannelPinsPopout.tsx`, `state/ChannelPins.ts` (which copy of a pin counts: "Lists with requests of their own" in `../messaging/AGENTS.md`) |
| Settings (no fork changes) | `modals/ChannelSettingsModal.tsx`, `modals/channel_tabs/` |
| Model, store, events | `models/Channel.ts`, `state/Channels.ts`, `commands/ChannelCommands.ts`, `events/` |

## How the view is put together

- `ChannelIndexPage` mounts `GuildChannelView` or `DMChannelView`. Each builds a
  `ChannelViewScaffold` (header, chat area, side panel) around `ChannelChatLayout`:
  `<Messages key={channel.id}>` and either `ChannelTextarea` or a barrier; a thread gets
  `ThreadComposerArea` (`threads`).
- **Remounts:** the list per channel and per messaging's `cacheGeneration` (an account switch), the
  composer per account and channel. State that must survive them belongs in a store.
- **The list does not observe the message store.** `CachedMessages` subscribes to seven stores and
  copies a shallow-compared snapshot (`readFromState`) into local state. A new input to the list
  goes into `readFromState`, with its store subscribed.
- `createChannelStream` (messaging; a change of persona starts a new group) → `renderChannelStream`
  → dividers, `BlockedMessageGroups` and `MessageGroup`s, `memo`'d by message identity. Not
  virtualised. Scrolling, paging and jumps are `platform/utils/ScrollManager.ts`'s; the list also
  auto-acks (`shouldAutoAck`; fork: not while AFK) and handles `ComponentBus` events.
- Search results, pins and other popouts reuse the row (`ChannelMessage`) with `previewContext` and
  `behaviorOverrides`.

## How a row is drawn

`ChannelMessage.tsx` (`Message`) is the shell: hover, focus, context menu, double-click, long-press,
a lazy `MessageActionBar`. It reads per-message state from stores (`MessageEdit`, `MessageReply`,
the fork's `MessageChangePersona`) unless `behaviorOverrides` sets it, and calls messaging's
`getMessageComponent`, which picks `UserMessage` or a system row. `UserMessage` draws the cozy
layout or `CompactMessageLayout` (`CompactAuthorPrefix`), with `ReplyPreview`,
`EditingMessageInput`, attachments and reactions.

**Double-click** (tyne-chat/tyne#611): upstream's `handleDoubleClick` edits your own message or
replies to anyone else's while `messageDoubleClickActions` is on. One fork line asks
`accessibility/state/ForkMessageDoubleClick.ts` first, so each action has its own switch (the
"Double-click to edit" and "Double-click to reply" rows of advanced settings,
`user/components/settings_utils/search_index/ForkChatSettingsIndex.ts`, which hide upstream's row
for both); without stored switches it edits and does not reply.

**The persona is `message.subprofile`**, built by the server (by the client for a pending message).
The rules are in `persona/AGENTS.md`; this is where each part is drawn:

- **Name:** `MessageUsername` puts `subprofile.name` before the nickname; so do
  `SystemMessageUsername`, `ReplyPreview`, `ReplyBar`, `MessageReactionsSheet` and `TypingUsers`.
- **Avatar:** `MessageAvatar` and `ReplyPreview` spread `personaAvatarUrls(user.id, subprofile)`
  into upstream's `<Avatar>`; without a persona avatar the account's shows.
- **Badge:** `<PersonaTag>` after `MessageUsername` (both layouts) hands over to
  `MessagePersonaAccount`: the account's display tag (`display_tag_text`, `display_tag_icon`) or its
  avatar at 16 px, in a `PreloadableUserPopout` with `ignoreSubprofile`, so it opens the account.
- **Profile:** `PreloadableUserPopout` opens `PersonaProfilePopout` (mobile:
  `PersonaProfileMobile.open`) when the message has a `subprofile`.
- **OP tag:** only when `originalPosterTagAppliesToMessage` matches the message's persona with the
  thread's `Channel.ownerPersonaId`.
- **"Change persona":** a `MessageActionMenu` item (one's own user message, interactive, also a
  forward, when the account has personas; tyne-chat/tyne#817) calls
  `MessageChangePersona.startChangePersona`; an effect in `ChannelMessage` opens
  `PersonaPickerSheet` on the row, and a pick sends one edit carrying only the persona. The inline
  edit's selector differs: its pick waits for Save in `MessageChangePersona`, and Escape discards it.
- **Delete attachment on the mobile layout** (tyne-chat/tyne#294): the trash buttons are hover
  actions, which touch never reaches, so `DeleteAttachmentMenuGroup.tsx` adds the item to the
  long-press sheets: `MediaActionBottomSheet`, and `MessageActionBottomSheet` for an attachment with
  no long press of its own, which `ChannelMessage` finds by the marker `Attachment.tsx` puts on it.
  The media viewer's sheets carry it too (`MobileMediaActions`, and for video `MobileMediaOptionsSheet`).
- **Reactions:** chips, quick reactions, the action bar, the message menu and the emoji picker ask
  `PersonaStore.getEffectiveReactionPersona(channelId, emoji, draft)` and toggle that persona's
  reaction (`hasPersonaReacted`), not `reaction.me`. Each reads the channel's draft, so all
  re-render when the draft is saved. Quick reactions follow that persona's pinned and frequent
  emojis. Exception: once any of the account's identities reacted with a chip's emoji, a click on
  that chip opens "Your reactions" instead (`persona/AGENTS.md`, "Reactions").

## The composer

- `ChannelTextarea` decides whether writing is allowed and mounts `LexicalChannelTextareaContent`.
  `ThreadCreatePane` (`threads`) and `ForumPostComposer` (`forum`, `bare`) mount it with their own
  `onSubmit`.
- It keeps `value` (shown) and `wireValue` (sent: mentions as `<@…>`), both set by the editor's
  `onChange` (`lexical/AGENTS.md`).
- **Sending:** messaging's `useTextareaSubmit` sends `getWireValue()` through the composer's
  `handleSendMessage`, which calls the host's `onSubmit` or `useMessageSubmission.sendMessage`, then
  clears the editor, `value`, `wireValue` and segments. The persona is picked in `sendMessage`, not
  here (`messaging/AGENTS.md`). The @everyone confirmation passes the real `hasAttachments` (fork;
  upstream passes `false`), so a tag alone with files can go out.
- **Stickers, GIFs, favourites:** `useTextareaExpressionHandlers` gets the fork's `clearComposer`,
  used only when the text was used up (a tag or escape alone; tyne-chat/tyne#122).
- **Shift-drop:** `UploadManager` builds its own optimistic message and calls `MessageCommands.send`
  itself, sent as the channel's selection (`getActiveSubprofile`) and without `reserveSend`.
- **Fork additions:** `PersonaComposerPill` after the plus button, given `wireValue` and
  `hasAttachments`; hidden by `showPersonasButton` and in a `bare` composer, whose host draws its
  own from `onWireValueChange`. `<SignalBar attached>` above the box (`signal_bar/AGENTS.md`).
  `handleInsertTimestamp` opens `TimestampModal` from both plus menus.
- **The inline edit's controls:** `InlineEditControls.tsx` puts a plus menu (Upload file, Insert
  timestamp) and a persona selector in the edit's footer row. They stay out of the box because beside the text they
  would narrow every line of a long message (tyne-chat/tyne#289). Each control acts on its own box:
  the channel composer's plus menu writes to the composer during an edit too. What has no box of
  its own, like a mention from a name, follows the caret (tyne-chat/tyne#287). `useInlineEditCaret.ts`
  knows which editor last held it: `INSERT_MENTION` asks it first and lands at the edit's caret, and
  it gives the edit focus back when the composer's plus menu or `TimestampModal` closes without
  inserting: left outside it, what is typed next goes to the composer, where Enter sends it. Files for an edit are `messaging`'s `InlineEditUploads`: they wait
  under a key of their own, drawn by `ChannelAttachmentArea`, and the edit stays open until they
  land, so a failed upload can be retried. A pasted file lands there too (`InlineEditFiles.tsx`):
  paste handling is registered per editor, so the composer's never sees a paste in the edit. With
  the mobile layout there is no edit box: the composer edits, `useTextareaSubmit` sends its files
  through the same save, and the composer's own plus menu is the edit's (tyne-chat/tyne#292).
- **Plain paste** (`messaging/utils/PlainPasteUtils.ts`) is decided per paste event: ask
  `isPlainPasteEvent(event)`, never keep state of your own. It skips files and the composer's
  clipboard format; mentions and emoji still become pills, as in Discord. `TextareaContextMenu`'s
  Paste items hand a contenteditable the text as a synthetic paste
  (`pasteTextIntoContentEditable`), so the composer's paste checks run for them too.
- `ActiveComposer` (`threads`) picks the composer for a `ComponentBus` event that names no channel.

## Search, header and panels (fork)

Search suggests personas for `from:`, `mentions:` and plain words (tyne-chat/tyne#46):
`useSearchPersonaSuggestions` hands them to upstream's `useMessageSearchAutocomplete` after the
accounts, `PersonasSection` draws them, and a pick inserts a persona segment
(`replaceTokenWithPersona`).

A sidebar toggle with badges (`useCollapsedPanelBadges`) replaces the header's desktop back button.
The member toggle shows at every width (`useCanFitMemberList() || true`, so upstream's narrow-width
branches are dead). With a panel collapsed, hovering the edge shows a second mount of the member or
DM list as an overlay (`isMemberListPeeking`, `data-peek-drawer`), driven by `ui`'s `LayoutState`.

**A narrow header** (tyne-chat/tyne#233): `channel_header/HeaderOverflow.tsx`, one line at the end of
the action row in `ChannelHeader.tsx` and in `voice/components/VoiceCallView.tsx`, measures the
header and gives way in the order `HeaderOverflowLayout.ts` sets: the topic and a call's screen-share
info hide, the search box narrows and becomes a magnifier, a long name shortens to 10 rem, then actions
move into a "More options" menu. It works on its sibling elements in the DOM (attributes
`data-header-*`, styled by the fork block at the end of `ChannelHeader.module.css`), recognising each
by its `data-flx` (`HEADER_ITEM_RULES`). A folded action stays mounted, inert and invisible where the
menu button is, so its popout, menu and keybind work as before and open there; the menu clicks it,
and focus that would return to it goes to the menu button. Nothing moves while a header popout or
menu is open. A folded button's menu item takes its plain name from `data-header-label`, shows its mark
(a dot, or a badge whose count it reads from `data-header-badge`, never from the badge's formatted text),
and gives screen readers what the button's aria-label says of that mark (tyne-chat/tyne#704). The loading skeletons clip their action rows (fork blocks at the end of
`BootShell.css` and `ChatSkeleton.module.css`). A collapsed search box closes when it loses focus and
takes its ✕ with it, so the results panel ends its header with a close of its own,
`channel_search_results/SearchResultsCloseButton.tsx` (tyne-chat/tyne#518): it clears and closes the
search like that ✕, at every width, and moves focus to the message box.

## Where the fork's code sits

- **Fork-owned:** `MessagePersonaAccount.tsx`, `channel_header/useCollapsedPanelBadges.ts`,
  `channel_header/HeaderOverflow.tsx` and `HeaderOverflowLayout.ts`,
  `channel_search_results/SearchResultsCloseButton.tsx`,
  `message_search_bar/PersonaSearchSuggestions.ts` and `PersonasSection.tsx`,
  `modals/TimestampModal.tsx` and `modals/TimestampModalPreview.ts`, `InlineEditControls.tsx`, `InlineEditFiles.tsx`, `useInlineEditCaret.ts`,
  `DeleteAttachmentMenuGroup.tsx`, `emoji_picker/hooks/useForkSearchFirstResultSelection.ts`.
- **Renamed and wrapped from outside:** `ChannelViewScaffold` (`ChannelViewScaffoldBase` in an
  `observer`), `EmojiPicker` (`EmojiPickerBase` inside the `EmojiPickerReactionContext` provider),
  `EmojiRenderer` (`EmojiRendererBase` in an `observer`). When upstream changes one, keep its body
  under the `…Base` name and the fork's export at the end of the file.
- **One fork element beside an upstream call:** `<PersonaTag>`, `<PersonaComposerPill>`,
  `<SignalBar>`, `withSignalBar(renderChatArea())` in `GuildChannelView`. `QuickReactionButton`
  takes the fork's props in `...fork`. `<HeaderOverflow>` at the end of the header's action rows.
  `<SearchResultsCloseButton>` at the end of `SearchResultsHeader`, which takes the channel as its
  first prop.
  `channel_header/shared.ts`, `ChannelHeader.module.css`, `MessageReactions.module.css`,
  `ChannelPageHeaderTitle.module.css` (the title's ellipsis, tyne-chat/tyne#505),
  `ChannelSearchResults.module.css` (room for the close button, tyne-chat/tyne#518),
  `direct_message/DMFriendsView.module.css` (the folded tabs scroll and fade where even they do not fit,
  tyne-chat/tyne#504) and
  `Autocomplete.module.css` (the list's cap by the space above the composer, in rem so it follows the
  desktop zoom, tyne-chat/tyne#636) end with appended blocks.
- **Inside upstream's lines** (conflicts first): `LexicalChannelTextareaContent.tsx` and
  `ChannelMessage.tsx` (both among upstream's most changed here; the picker effect could move to a
  fork hook), `MessageReactions.tsx`, `MessageActionBar.tsx`, `MessageActionMenu.tsx`,
  `MessageActionUtils.tsx` (removing a bookmark from the menu or the shortcut asks first, like
  "Unpin": `handleSaveMessage` and `requestToggleBookmark` call messaging's `ForkBookmarkRemoval`,
  tyne-chat/tyne#742; the bookmarks lists, the phone layout's sheet included, are Favorites'
  `BookmarkCard` since fluxerapp/fluxer#4771, see `messaging/AGENTS.md`), `UserMessage.tsx` (the inline edit runs `matchEditMessage`, and hands
  edits with files to `InlineEditUploads`), `EditingMessageInput.tsx` (its controls and files),
  `AutocompleteMention.tsx` (`renderPersona`), `Autocomplete.tsx` (the `size()` middleware passes the
  space above as `--fork-autocomplete-space`), `EmojiRenderer.tsx` (drag-and-drop in upstream's
  render), `PreloadableUserPopout.tsx`, `DMChannelView.tsx` (upstream's barrier ternary re-indented
  in a fragment), the search-bar hook, `MessageSearchBar.tsx` (the suggestions dropdown's
  `flip`/`shift` keep it inside the window, tyne-chat/tyne#232), `ChannelPermissionsTab.tsx` (a
  narrow settings dialog takes the phone path; the editor registers as the level below Permissions),
  `QuickReactionStore.ts`.
- **Copies to keep in step:** `usePresentableTypists` copies upstream's `usePresentableTypingUsers`;
  `formatRelativeGap` (`modals/TimestampModalPreview.ts`) copies the wording of upstream's
  `formatRelativeTime` (`messaging/utils/markdown/DateFormatter.ts`) for a gap from a moment of its
  own, so a time typed as "in 10 minutes" reads as typed until Insert (tyne-chat/tyne#389); its test
  compares the two;
  the display-tag icon address is worked out in `PersonaTag`, `MessagePersonaAccount` and
  `AutocompleteMention`.

## Rules and traps

- Never mutate a `Message` or `Channel` (`withUpdates` makes a new one): the group memo compares by
  identity, so a mutated message is not redrawn.
- A new per-message state read from a store needs a `MessageBehaviorOverrides` key, `false` in
  `DETACHED_MESSAGE_BEHAVIOR` (`channel_search_results/ChannelSearchResultsShared.tsx`), as
  `isChangingPersona` has.
- `ComponentBus` handlers ignore payloads for another channel.
- Every element carries a `data-flx` attribute (`theming:data-flx:check` in `CHECKS.md`).

## Network calls

| Action | Requests |
|---|---|
| Opening a channel | none from the views (the first page is messaging's). While the window is a placeholder and the gateway is connected, one recovery `fetchMessages`; a failure shows the load-error bar and waits for its button. One `fetchSlowmodeState` per composer mount in a slowmode community channel (shared in flight, capped, timed out). Signal bar: its guide |
| Scrolling | one page per entry into a trigger region, none while one loads; a page that grew the list under 100 px pauses loading until the user scrolls away |
| Typing in search | per `from:`/`mentions:` value and per plain word, `GET /channels/:id/persona-mentions?q=…&limit=500` 60 ms after the last change, unless an answer under the limit from the last 15 minutes holds the word (it contains that answer's query, `''` included; tyne-chat/tyne#321; `lexical/composer/useAutocompletePersonaSearch.ts`). Not shared, failures not remembered: a word no answer holds costs one request per pause (tyne-chat/tyne#317) |
| Opening pins | one GET the first time; a failure is recorded, not retried. Upstream's popout also acks unseen pins (one POST) and loads the authors' missing members |
| Shift over a message | one `GET /channels/:id/messages/:id?with_saved=true` for the bar on show, when its bookmark state is missing or stale (10 minutes, or a resumed connection). The bars of messages hovered before stay mounted but hidden: they do not listen for Shift (`useShiftKey(… && isActive)`), so they neither ask nor redraw (tyne-chat/tyne#1344, tyne-chat/tyne#1353). The bar shows and starts listening in one render, so it never appears compact while Shift is held |
| A reaction, "Change persona" | one request each (429 retries are messaging's). In "Your reactions" and "React as…", one per toggle; opening them sends none ("React as…" refreshes the personas, behind `fetchPersonas`' 2 s cooldown) |
| Saving an inline edit with new files | one plan request, one PUT per file (or its parts), one completion when an upload was in parts, one PATCH; or, with no presigned uploads or when the plan request fails, one multipart PATCH. Only on Save. A failure shows once, is not retried, and leaves the files in the box |

Nothing here fetches while rendering; rows render mentions through messaging's `MentionRenderer`,
which looks an unknown persona up after render (`persona/hooks/useMentionedPersona.ts`,
tyne-chat/tyne#121). Do not add persona-search callers without a test
that counts requests (root `AGENTS.md`, "Network calls").

## Tests

- **Here (fork):** `MessagePersonaAccount.test.tsx`, `MessageActionBarQuickReaction.test.tsx` (also
  `EmojiRenderer` pins), `ForkMessageActionBarShift.test.tsx` (counts Shift's requests and redraws),
  `MessageReactionsContextMenu.test.tsx`, `useCollapsedPanelBadges.test.ts`,
  `HeaderOverflowLayout.test.ts`,
  `PersonaSearchSuggestions.test.ts`, `TimestampModal.test.tsx`, `TimestampModalPreview.test.ts`,
  `useInlineEditCaret.test.tsx`, `InlineEditFiles.test.tsx`, `InlineEditUploads.test.ts` (in
  `messaging`),
  `MobileTextareaPlusBottomSheet.test.tsx`, `ChannelOwnerPersona.test.ts`. Upstream's:
  `ChannelFrecency.test.ts`, `useVirtualPickerGrid.test.tsx`, four benches. Component tests use
  `// @vitest-environment happy-dom`, `installVoiceMenuTestBootstrap`, mocked Lingui macros, and
  `createRoot` with `act`.
- **Elsewhere:** `PersonaComposerPill.test.tsx`, `PersonaTag.test.tsx`,
  `MessageChangePersona.test.ts`, `AutoAckPredicate.test.ts` (AFK).
- **End to end:** `e2e/web/desktop/persona-*.spec.ts` (rows, replies, reactions, "Change persona",
  the inline edit's selector, typing, mentions), `channel-timestamp-pills.spec.ts`,
  `channel-inline-edit-upload.spec.ts`, `window-activation-quick-reaction.spec.ts`,
  `channel-header-narrow.spec.ts`, `composer-autocomplete-zoom.spec.ts` (the last suggestion at 100,
  140 and 175% zoom), `signal-bar.spec.ts`, `e2e/web/mobile/persona-picker.spec.ts`.
- **`ScrollManager`** (`platform/utils`): only `ScrollManagerJumpRetarget.test.tsx` (tyne-chat/tyne#595)
  and `ScrollManagerRestoredHistory.test.tsx` (tyne-chat/tyne#635), which drive the real class with a
  real `Scroller`.
- **Not covered:** no unit tests for `ChannelMessages`, the composer or `UserMessage`; nothing counts the search requests; no end-to-end test of persona search
  suggestions or collapsible panels.
- Run `pnpm --filter fluxer_app test features/channel`, the specs above, then the list in
  `CHECKS.md` (all of it for a persona change).
