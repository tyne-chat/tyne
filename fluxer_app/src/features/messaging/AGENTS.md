# Messages in the web app

The web client's message engine: each channel's loaded messages, paging and jumps, the gateway's
message events, sending, editing, deleting, reactions, uploads and markdown. It is upstream's
design, and code upstream changes often. The fork threads personas through sending, editing,
reactions, mentions and typing, mostly inside upstream's files. The screens (list, rows, chips,
composer) are in `channel` (`../channel/AGENTS.md`), the choice of persona in `persona`
(`../persona/AGENTS.md`), the server side in `fluxer_api/src/api/channel/AGENTS.md`. Paths are
relative to this folder; other features are named from `fluxer_app/src/features/`.

## Where things are

| Concern | File |
|---|---|
| Store facade | `state/MessagingMessages.ts` (`Messages`) |
| One channel's window, buffers, jump state | `state/ChannelMessages.ts` |
| A message | `models/MessagingMessage.ts` (`Message`) |
| Fetch, jump, send, edit, delete | `commands/MessageCommands.tsx` |
| Send queue, local limit, failures | `state/MessageQueue.tsx` |
| Composer submit → send | `hooks/useTextareaSubmit.ts` → `hooks/useMessageSubmission.tsx` |
| Optimistic copy, request bodies, retry | `utils/MessageSubmitUtils.ts`, `MessageRequestUtils.ts`, `MessageRetryUtils.ts` |
| Reactions | `state/MessageReactions.ts`, `PersonaReactionStateMachine.ts`, `ReactionUsersStateMachine.ts`, `commands/ReactionCommands.tsx` |
| Uploads | `upload/CloudUpload.ts`, `AttachmentUploadPlan.ts`, `ChunkedAttachmentUploader.ts` |
| Gateway events | `events/`, registered in `gateway/events/EventRouter.ts` |
| Markdown | `utils/markdown/` (parser in `parser/`, WASM), `components/markdown/renderers/` |

## The message store

- **Not MobX.** What components observe is `Messages.version` (`updateCounter`) and
  `cacheGeneration`. `ChannelMessages` and `Message` are plain objects, never mutated. Every change
  builds a new `ChannelMessages`, stores it with `commitMessages` (which re-indexes messages by
  author and by persona) and calls `notifyChange()`; skip either and nothing re-renders.
- **Readers** subscribe with `Messages.subscribe` (`channel/components/ChannelMessages.tsx`) or
  read `Messages.version` in an observer (`channel/state/PublishNudge.ts`); `getMessage` alone
  tracks nothing. The list is keyed by `cacheGeneration`, which changes when a session
  invalidation discards loaded messages.
- **`ChannelMessages`** is copy-on-write, kept in a static LRU of 50 channels that never evicts the
  selected channel or one held by `retainChannel`. Beside the visible list it keeps `beforeBuffer`
  and `afterBuffer` (up to 250 each), so scrolling back over them needs no request. Pages are 50;
  the window is kept to 100–200 messages, the rest moving to the buffers. Jump fields
  (`jumpDestinationId`, `jumpTicket`) are read by `platform/utils/ScrollManager.ts`.
- **`Message`** changes through `withUpdates`. Reactions are not on it: `message.reactions` reads
  `MessageReactions` by message id.
- **Loading:** `MessageCommands.fetchMessages` decides with a pure preflight: share an identical
  request in flight, wait out an account switch, skip a gated channel, serve the buffers, or fetch.
  A page is `cached` (stale) if the gateway connection changed meanwhile; `refetchStaleWindow`
  reloads it at most every 10 s. A replacing load keeps the sending and failed messages it lacks
  (`collectUnsentMessages`). On READY, `handleGatewayReady` reloads the selected channel and marks
  the others not ready, and `MessageReactions` is emptied.
- **Fork: a page that no longer fits is dropped.** `ScrollManager` asks for the page `before` the
  window's first message or `after` its last. Upstream joins the page on whatever the window has
  become meanwhile and clears that side's buffer: a live message that trims the window from the top
  (`applyIncomingMessage` with `truncateFromTop`), or a reload that replaced it, left a gap in the
  history until the channel was reloaded, and a page landing during a reload became the whole window
  (tyne-chat/tyne#212). `commands/ForkMessagePageFit.ts`, called in `fetchMessages` before the page
  is applied, applies a cursor page only if the window is ready and still starts (or ends) at its
  cursor. When a live message trimmed the window, the trimmed messages are in `beforeBuffer`: it
  first serves a page of them, as the next scroll would, and applies the page if that reaches the
  cursor (one trimmed message, the usual case). Otherwise it drops the page, and the load ends
  `loadingMore` only if it still owns the window (same `loadGeneration`, still loading); a newer load
  or the reload keeps it. The Android app drops such pages too (`applyOlderPage`, `applyNewerPage`).
- **Fork: the startup restore's held-back rows come back at the bottom.** Upstream's boot snapshot
  restore mounts a channel from 12 rows above the anchor and holds the older rows aside
  (`deferSeededOlderMessages`) behind a blank filler of their height; `ScrollManager` adds them back
  only while the list is not at the bottom or from `loadMore` near the top, so scrolling up from the
  bottom crossed the blank filler (tyne-chat/tyne#635). `boot_state/ForkDeferredOlderAtBottom.ts`, one
  call in `ScrollManager.restoreInitial`, adds them all once the restored list has settled at the
  bottom. A stopgap: its header says when to delete it.

## Which copy of a message is newer (fork)

Copies of a message come as events, as answers to a send or an edit, and in pages, and not in the order
the server read them. Upstream let the last to arrive win, so a late answer or page undid what an event had
brought: an embed, somebody's edit, a deletion, a new message (tyne-chat/tyne#1285, #1287, #1402, #1403,
#1404). The rules, taken from a TLA+ model of one message (tyne-chat/tyne#1405):

- **A copy with a lower `version` never replaces one with a higher.** The server sends `version` with every
  copy and raises it with every change (`fluxer_api/src/api/channel/AGENTS.md`). `Message.withUpdates`,
  `hydrateMessage` and `MessageReferences` check it through `forkIsOlderCopy`, and the `MESSAGE_UPDATE`
  handler drops an update older than one already heard, for every store at once.
- **An equal version is applied**, as reactions, poll votes and a renamed author do not raise it.
- **A page is caught up with the events that came while it was on its way.** A version cannot tell a page
  that was read too early to have a message from one read after its deletion, so `state/ForkMessageNews.ts`
  remembers the newest copy of the last 500 messages the gateway spoke of, and the last 1,000 deletions.
  `fetchMessages` notes `forkNewsMark()` when it asks; `forkWithoutDeletedMessages` and `forkNewsForPage`
  (`state/ForkLateAnswers.ts`) then drop what was deleted since and bring back or update the rest.
- **The answer to a send** changes a message already shown only if it is newer, and does not bring back one
  that is gone: deleted, taken away by a page after the gateway had delivered it, or missing from the page
  of a later session (tyne-chat/tyne#1407). `forkHandleSendAnswer`, which every way of sending uses.
- **A session is the limit of a comparison.** A restored database counts from lower numbers again. So
  `handleSessionInvalidated` forgets the news, the boot snapshot is written without versions, and a request
  of the former session is never shared with the new one (tyne-chat/tyne#1406).
- **Without versions** (Fluxer's servers, older Tyne ones) nothing counts as older, and the edit answer falls
  back on edit time and content. Keep that path working: these apps connect to other servers.

New code that puts a message from a response into a store goes through these, or checks
`forkIsOlderCopy` and `forkWasDeleted` itself.

**Lists with requests of their own** (`state/ForkAnsweredLists.ts`, tyne-chat/tyne#1412): a channel's pins
(`channel/state/ChannelPins.ts`), my mentions (`notification/state/MentionFeed.ts`) and the first messages of
posts (`forum/state/ForumPosts.ts`). An answer gives the newest copies heard of (`forkNewestCopy`), nothing the
server has deleted, and counts only if it is the last asked for and from this session.

Of the pins, **only an answer puts one on the list, and a change from before the pin takes none off.** An edited pin
stays where it is (tyne-chat/tyne#1481).

For mentions there is more:

- **One that the gateway has told of stays, even if it came before the question.** The server files a mention
  some time after it has announced the message, so its list can lack one that the app knows.
- **What has left the feed since the question does not come back.**
- **`RecentMentionCommands.fetch` asks once more** when a new session dropped its answer and nobody has asked
  since: the view asks only when `fetched` changes, and would show its spinner for good. A request that another one
  has overtaken never asks again.

Saved messages show the server's own copy, which stays as it was saved: leave them. Search results follow no
live events.

A `MESSAGE_UPDATE` goes to the stores through `forkMergeableUpdate`: a whole message without a persona is the
account's, and a store that merges it would keep the old one (tyne-chat/tyne#1482).

**To change one of these rules, change the model first** (`fluxer_app/formal/tla/Shown.tla`, for lists `Lists.tla`;
"Changing something" in `fluxer_app/formal/README.md`). `state/ForkShownRuns.test.ts` plays 2,000 random orders of
everything that can happen to a message, `state/ForkListRuns.test.ts` does the same to the pins and the mentions, and
what they record is compared with the models before a push.

## Where a message stands (fork)

The window claims to have everything from its first message to its last, and to the channel's start or end where
`hasMoreBefore` or `hasMoreAfter` is false. News does not come in the order of the ids: the server gives a message its
id first and announces it last, after handling its files. Upstream put each at the end of the list
(tyne-chat/tyne#1424). `state/ForkMessagePlace.ts` has the rules, and `applyIncomingMessage` applies them to all
that the server sends (`forkPlaceIncoming`):

- **Between older and newer messages that are shown, it goes there.** Newer than all, it goes to the end, below
  messages that are not sent yet; the app's own, when it is confirmed, stays above those written after it.
- **Beyond an end where the channel goes on, it is left out,** and comes with the next page. The buffer on that side
  then no longer counts as reaching the channel's start or end (`isBoundary`), and is emptied if the message belongs
  inside it.
- **If no message of the server is shown to compare it with,** and that is not the whole channel (all on the screen
  were deleted), the window turns not `ready`, and the list asks for the newest page (`windowNeedsPage` in
  `channel/components/ChannelMessages.tsx`).
- **The app's own ids say nothing about order.** A message not sent yet, a failed one and a local notice have their
  nonce for an id, made from this device's clock (`forkIsLocalMessage`).
- **"Jump to present" uses the buffer only while the window is `ready`,** as otherwise nobody adds the news to it, and
  does not forget that there is more above (tyne-chat/tyne#1426).

That no message is ever missing between two that are shown is proved for the model in `fluxer_app/formal/history/`,
for any number of messages. `state/ForkHistoryRuns.test.ts` plays 1,000 random orders of everything that can happen to
a channel, and what it records is compared with the model. **To change when a page is applied, what a buffer claims or
where a message goes, change that model first** (its README, "Changing something").

## Sending: composer to echo

1. The composer (`channel/components/LexicalChannelTextareaContent.tsx`) calls `useTextareaSubmit`:
   reaction shorthand, slowmode, edits, slash commands, mention confirmation, then
   `useMessageSubmission.sendMessage`.
2. Fork block: with a persona selected, a lone `\\` clears it and sends nothing;
   `resolveOutgoingPersona` strips the tag and gives the `subprofile`.
3. Nonce = `SnowflakeUtils.fromTimestamp(Date.now())`. `MessageCommands.reserveSend` applies the
   local limit (5 sends per 2 s per channel). Files are claimed into `CloudUpload` under the nonce.
4. `createOptimisticMessage` (id = nonce, `SENDING`, the `subprofile`) → `createOptimistic`.
5. `MessageCommands.send`: text through `MessageQueue.enqueue`, one serial queue for all channels
   (five waiting at most; a sixth fails at once); files through `prepareAttachmentsForSend` and
   `sendImmediately`, outside the queue. The request carries only `persona_id`.
6. The HTTP response (`forkHandleSendAnswer`, called in `send`) and `MESSAGE_CREATE` both reach
   `applyIncomingMessage`, unless the message is already there or gone.

Stickers, auto-sent GIFs and favourites use `sendOptimisticMessage`, which matches the draft for the
persona and clears the draft only when it was nothing but a tag (`utils/ExpressionDraftPersona.ts`).
A favourite's handler reads the draft before it refreshes the link, since the `:` autocomplete clears
the composer meanwhile (tyne-chat/tyne#122).
Callers that skip `reserveSend` (voice messages, `UploadManager`, share menus) are counted in
`send` itself.

## Optimistic copies and nonces

- `applyIncomingMessage` replaces the copy whose id is the incoming `nonce` and whose author
  matches (`ChannelIncomingMessageStateMachine.ts`); a copy still showing uploads is removed and the
  message appended. When the message itself is already in the window, brought by a page before the event,
  only the pending copy goes (fork, tyne-chat/tyne#1408); otherwise it would be there twice. A second event
  or a page merges by real id: `hydrateMessage` keeps the current object if the two are structurally equal,
  or if the incoming copy is older (fork). A copy whose place turns out to be another one moves there ("Where a
  message stands").
- `createOptimistic` goes through `handleIncomingMessage`, which ignores a window that is not
  `ready`: the request goes out, but no pending row shows. A pending copy already in a window that is then
  loaded again would stay for good, so the send's answer removes it (fork, tyne-chat/tyne#1408).
- A failed send gets `sendError` (`FAILED`); with files, `restoreFailedMessage` also puts the text
  and files back in the composer and deletes the copy. They come back as they were typed, persona tag
  included, and before what was typed or added meanwhile (`utils/ForkFailedSend.ts`, fork,
  tyne-chat/tyne#322). When one file is the reason, the modal names it and says whether sending it
  again can work (`utils/ForkFileNotSentText.ts`, fork; also for an edit, a post and a thread). A 429
  is retried at most twice, and only if the wait is 30 s or less; then a modal. Other errors show a
  modal or a local system message.
  "Retry" (`retryFailedMessage`) resends with the same nonce and persona; deleting a failed message
  is local (`deleteLocal`).

## Gateway events

`MESSAGE_CREATE` reaches typing, `Messages.handleIncomingMessage`, `MessageReferences`,
notifications, read states and the mention feed; `MESSAGE_UPDATE` reaches `handleMessageUpdate`
(loaded messages only), saved messages, pins and forum posts. Reaction events update
`MessageReactions`, then `Messages.handleReaction` clones the message so its row re-renders.

## Reactions

- `MessageReactions` is a plain store with per-message and per-emoji listeners, read through
  `useSyncExternalStore` (`hooks/useMessageReactionStore.ts`). `PersonaReactionStateMachine`
  (upstream's counted sets, with personas) is pure; its `knownMembers`/`removedMembers`
  tombstones stop a hydrate after a local change from counting twice. Passing `reactions` to
  `withUpdates` re-hydrates the store.
- `ReactionCommands` applies the change first, retries a 429 three times, and reverts on failure.
- **Personas:** a reactor is keyed `user:persona` (`getReactorKey`); `me` means any of one's
  identities, `me_root` the account, `persona_reactions` the breakdown. Commands take `personaId`
  or fall back to `PersonaStore.getEffectiveReactionPersona`; add sends `{persona_id}`, remove
  always sends `?persona_id=` (`0` for the account). Chips ask `hasPersonaReacted`.

## Uploads

`CloudUpload` holds the composer's attachments per channel and each send's upload per nonce, in
RxJS `BehaviorSubject`s. With `features.presigned_attachment_uploads`, `AttachmentUploadPlan` gets
plans from `POST /channels/:id/attachments` and PUTs the bytes (whole, or in parts), and the send
carries only metadata; with the pre-upload privacy setting this starts when files are added
(`MessageQueue.startTextareaAttachmentUploads`). Otherwise, or when that fails and the files are
small enough, they go in a multipart POST with the message.

Fork: `state/InlineEditUploads.ts` adds files to an existing message (tyne-chat/tyne#289). It uses
the same plans and PUTs, but not `MessageQueue.prepareAttachmentsForSend`, whose failure path
restores files to the composer. The save does not lock the box, because a read-only editor loses
focus and typing then goes to the composer: it saves what the box held at Enter, and what changed
since stays open for the next Save. Removing, renaming or spoilering a file being saved cannot wait,
so it stops the save, and so does closing the edit, but not opening another. While a save runs Enter
does nothing, or a newer text edit could land first and be overwritten. An `EditSession` says where the
edit lives: its own key and `MessageEdit`, or, with the mobile layout, the composer and
`MessageEditMobile`, so both share these rules. The E2E stack has no presigned
uploads, unlike production and dev, so a change here needs a check on chat-dev too.
It clears up after an edit through `MessageEdit.subscribe`, not the row, which can be unmounted when
the edit closes. An edit must name every attachment it keeps: the server drops the rest, so the
existing ones go first, read when the upload ends. In the API, `updateMessage` marks the message
edited and gives the file its own expiry record: with none, a read dates it from the message, and on
a message older than the file's lifetime the worker deletes it.

## Editing and deleting

- `MessageCommands.edit` PATCHes. Its last parameter is the persona: absent leaves it, `null` makes
  the message the account's. Text edits run `PersonaStore.matchEditMessage` first
  (`useTextareaSubmit`, `channel/components/UserMessage.tsx`); emptying the text or toggling embeds
  passes no persona. "Change persona" edits only the persona (`state/MessageChangePersona.ts`).
- Upstream waits for `MESSAGE_UPDATE`; the fork also applies the PATCH response (`forkHandleEditAnswer`,
  unless what is shown is as new), adding the sent persona if the response has none. In
  `handleMessageUpdate`, an update with `author` but no `subprofile` key means the account.
- Delete is not optimistic: one `DELETE`, shared while in flight; the row goes on `MESSAGE_DELETE`.

## Where the fork's code sits

Fork-owned: `state/MessageChangePersona.ts`, `state/InlineEditUploads.ts`,
`utils/ExpressionDraftPersona.ts`,
`utils/PlainPasteUtils.ts`, `utils/MarkdownPersonaMentionSegments.ts`, `commands/ForkMessagePageFit.ts`,
`commands/ForkBookmarkRemoval.tsx`, `state/ForkMessageNews.ts`, `state/ForkLateAnswers.ts`, `state/ForkAnsweredLists.ts`,
`state/ForkMessagePlace.ts` and the fork tests. Inside upstream's files, under `// Fork imports.`:

| File | Fork change |
|---|---|
| `favorites/components/BookmarkCard.tsx` (the bookmarks list of the inbox, the bookmarks page and the phone layout's bookmarks sheet, since fluxerapp/fluxer#4771) | `runBookmarkAction`'s remove (the ×, the card's menu, a missing bookmark's remove) calls `requestRemoveBookmarkItem`: removing a bookmark asks first, as the pins list's × does (tyne-chat/tyne#742). The card does not pass on the click, so Shift does not skip the question there; the message menu and the shortcut keep the Shift skip (`channel/AGENTS.md`) |
| `useMessageSubmission.tsx`, `useTextareaSubmit.ts`, `useTextareaExpressionHandlers.ts` | persona blocks in both send callbacks; `matchEditMessage` around the edit calls; the draft kept on expression sends (a favourite's read before its link is refreshed) |
| `MessageCommands.tsx` | `subprofile` on `SendMessageParams`; `SignalBarStore.affirmPersona` in `send`; `forward`'s `forwardAs` and its persona per send (tyne-chat/tyne#817); `edit`'s last parameter and response block; the page-fit check in `fetchMessages`; the session in the key of a shared fetch, and the page caught up in `handleMessageFetchSuccess`; both ways of sending hand their answer to `forkHandleSendAnswer`; `jumpToLiveEdge` asks whether the window is ready; `editWithFiles` appended |
| `MessageRequestUtils.ts`, `MessageSubmitUtils.ts`, `MessageRetryUtils.ts`, `MessageQueue.tsx` | `persona_id` in requests; `subprofile` carried through |
| `MessageCreate.ts`, `MessageUpdate.ts`, `MessageDelete.ts`, `MessageDeleteBulk.ts` | one or two statements at the top: the news is remembered, an update older than the last is dropped, a bulk deletion reaches pins and mentions (tyne-chat/tyne#1480) |
| `MessagingMessage.ts`, `ChannelMessages.ts` | `version` beside `subprofile`; `withUpdates` and `hydrateMessage` keep the newer copy; the pending copy of a message already shown, and each message at its place (`applyIncomingMessage`, `forkPlaceIncoming` appended); `jumpToLiveEdge` keeps `hasMoreBefore`; `subprofile` in constructor, `withUpdates`, `equals`, `toJSON`; `mention_personas` → `PersonaStore.recordKnownPersona`; `skipReactionHydration` |
| `components/pages/MessageListPage.module.css` | appended block: the Saved messages and Recent mentions titles end in an ellipsis (tyne-chat/tyne#505) |
| `MessagingMessages.ts` | persona index inside upstream's index methods; `patchPersonaMessages` (a copy of `patchAuthorMessages`); `handlePersonaUpdate`, `handleAuthorDisplayTagUpdate` (from `persona/events/PersonaEvents.ts`) |
| `CountedSetStateMachine.ts`, `CountedSetManager.ts`, `ReactionUsersStateMachine.ts`, `MessageReactions.ts`, `ReactionCommands.tsx`, reaction events, `ReactionUtils.ts` | `forkTransition` hands persona reactions to the fork's `PersonaReactionStateMachine.ts`; `forkMemberIdOf` and the manager's fork block key members `user:persona`; upstream's functions rewritten for persona reactors; widened signatures; `MessageReactionsModal.tsx`, `EmojiRenderer.tsx` pass ids to "React as…" |
| `components/popouts/ReactionTooltip.tsx` | a `...fork` `suppressed` prop and one statement keeping the tooltip closed while the chip's "Your reactions" is open (`persona/AGENTS.md`, "Reactions") |
| `Nodes.ts`, `MarkdownParserWasm.ts`, `MentionRenderer.tsx`, `Plaintext.ts` | `personaId` on user mentions; a persona branch at the top of the `User` case, in the persona's colour |
| `MessageGroupingUtils.ts`, `MessageReferences.ts`, `SystemMessageUtils.tsx` | a persona change starts a group; reply previews keep a known persona, and never take an older or deleted copy; persona names |
| `TypingStart.ts`, `useTextareaDraftAndTyping.ts` | the typist's persona; the composer's persona to typing and the signal bar, silent while a tag is half typed |
| `MarkdownToSegmentUtils.ts` | `segmentForToken` asks `personaMentionSegment` first, so an edited message's persona mentions become pills |
| `PasteSegmentUtils.ts` | `segmentForPastedToken` asks `personaMentionSegment` first, so pasted persona mentions become pills |

Smaller fork changes: emoji autocomplete limit, typed shortcode case, `<t:>` in the profile's
time zone, plain paste, an emptied composer deleting its draft. The mention parser is in
`fluxer_common/js/fluxer-markdown-parser/rust`; `pnpm --filter fluxer_app wasm:codegen` rebuilds the gitignored
`pkgs/markdown_parser/markdown_parser.wasm` from it, which `MarkdownParserWasm.ts` fetches at run time. `patchPersonaMessages` and the reaction state machines copy
or rewrite upstream's code: an upstream fix there has to be carried over by hand.

## Rules and traps

- `getMessage` and `getMessages` create an empty window for an unknown channel and touch the LRU;
  to look without creating, use `getCachedMessages`.
- Building a `Message` from one already in the store must not re-hydrate its reactions, or
  tombstones are subtracted twice: `withUpdates` and `hydrateMessage` pass `skipReactionHydration`.
  Upstream still re-hydrates; keep the option when upstream changes those lines.
- A persona-only edit sets no `edited_timestamp`: to tell such a copy from the one before it, compare
  `version`, never the edit time.
- Persona resolution is the send itself (`../persona/AGENTS.md`): a new send path calls
  `resolveOutgoingPersona` once per message.

## Network calls

- **Opening a channel:** none if the window is loaded and fresh or loading, else one page GET
  (retried twice on network and gateway errors). A failure shows the list's retry bar; nothing
  retries by itself.
- **Scrolling:** one page GET per load, none when the buffers hold the page. A dropped page is asked
  for again by a later scroll, once the buffer no longer holds what lies before it: one more GET
  for the same messages. Nothing re-asks by itself.
- **Jump to present:** none if the window is ready and its buffer reaches the channel's end, else one page GET.
- **News:** none, but for a window without anything to compare it with ("Where a message stands"): one page GET.
- **Send:** one POST; with files, first a plan request and one PUT per file or part. A 429 costs at
  most two more. Sending as another persona re-points one's lit signals in the channel, one request
  for all of them (`SignalBarStore.affirmPersona`).
- **Edit:** one PATCH, at most five retries (network and gateway errors, and 429s unless the
  message was published). **Delete:** one. **Reaction:** one; a 429 is retried three times.
- **Render:** none. `MentionRenderer` looks an unknown persona up after render, at most one
  `fetchPersona` per mention as it mounts (`persona/hooks/useMentionedPersona.ts`, tyne-chat/tyne#121).
  Add no fetches to rendering.

## Tests

- Vitest next to the code; one file: `pnpm --filter fluxer_app test src/features/messaging/<path>`.
  Before committing, the full list in `CHECKS.md`.
- Upstream removed its messaging tests on 2026-10-21; every test here is the fork's: the
  `*Persona.test.ts(x)` files, `ForkMessagePageFit`, `ForkLatePages`, `ForkMessageNews`,
  `ForkLateAnswers`, `ForkMessagePlace`, `ForkMessageOrder`, `ForkBookmarkRemoval`, `ReactionUsersStateMachine`,
  `MessageSubmitUtils`, `MessageRetryUtils`, `MessageGroupingUtils`, and the emoji, autocomplete,
  paste and parser tests. Several carry names upstream could take; name a new one
  `<File>Persona.test.ts`, or `Fork<Name>.test.ts` when it is not about personas.
- Tests mock stores with `vi.mock`, and `@lingui/core/macro` where a module uses `msg`. To drive
  loads through `fetchMessages` and count requests, mock `http` as `ForkMessagePageFit.test.ts`
  does; it holds each request until the test answers it, so the test sets the order things land in.
- `ForkLatePages.test.ts` holds pages, answers and events and lets them land in each order, with and
  without versions; a change to the rules above adds its order there.
- `ForkShownRuns.test.ts` does it in random orders from a fixed seed, and names each run in which the app ends with
  something else than the server has. `fluxer_app/formal/README.md`, "Recorded runs", says how to see its steps.
- `ForkAnsweredLists.test.ts` has one test for each rule of the lists with requests of their own, and
  `ForkListRuns.test.ts` the random orders. Both use `state/__fixtures__/AnsweredListsTestBootstrap.ts`: the real events,
  commands and stores, with a server that the test plays.
- `ForkMessageOrder.test.ts` has one test for each rule of "Where a message stands", and `ForkHistoryRuns.test.ts` the
  random orders, with pages of four messages. Both use `state/__fixtures__/MessageListTestBootstrap.ts`: the real
  events, commands and store, with a server and a gateway that the test plays.
- `utils/ForkFailedSend.test.ts` sends through `useMessageSubmission` and lets the queue refuse it. No
  other unit test covers that hook, the queue's failure and 429 paths, presigned uploads, or
  `ReactionCommands`' retry and revert. End to end: `e2e/web/desktop/persona-*.spec.ts`.

## Known gaps

- Both send paths resolve the persona before `reserveSend`, so a send the local limit refuses has
  already recorded the persona's use and, in `last` mode, moved the selection (tyne-chat/tyne#323).
