# The signal bar in the web app

The web half of the signal bar, also used by the desktop app: `SignalBarStore`, the bar above the
composer, the managers' menu, the DM menu item, and the community settings tab with the bar editor and
the channel tree. Every file here is the fork's. What the signal bar is, its data and events, the
rules every client follows and where the web and mobile clients differ are in the server guide,
`fluxer_api/src/api/signal_bar/AGENTS.md`; read it first. This guide covers the web's side.

## Where things are

| Concern | File |
|---|---|
| State, REST, events, re-pointing | `state/SignalBarStore.ts` (a MobX singleton) |
| Gateway events | `events/SignalBarEvents.ts`, registered in upstream's `gateway/events/EventRouter.ts` |
| The bar, its buttons, rights, drag to reorder | `components/SignalBar.tsx` |
| Managers' right-click menu | `components/SignalContextMenu.tsx` |
| Signals everywhere: the globe, its panel, the restore dialog | `components/SignalsEverywhereButton.tsx`, `SignalsEverywherePanel.tsx`, `SignalsRestoreModal.tsx`; shared rows and icons in `SignalChatParts.tsx` |
| The profile popout's "Signals" row | `components/UserAreaSignalsRow.tsx`, in upstream's `UserAreaPopout.tsx` |
| DM switch | `components/SignalBarDMMenuItem.tsx`, in `DMContextMenu` and `GroupDMContextMenu`; never in the system DM, where nobody writes |
| Community settings tab | `components/GuildSignalBarTab.tsx`: `SignalBarEditor.tsx`, `SignalBarChannelTree.tsx` |
| Channel tree model | `utils/SignalBarTree.ts` |
| Labels, emoji addresses, names, `moveSignal` | `utils/SignalUtils.ts` |
| Shapes, `resolveSignalBarEnabled` | `fluxer_common/js/fluxer-schema/src/domains/signal_bar/SignalBarSchemas.ts` (shared with the API) |
| Whether the instance has a bar | `RuntimeConfig.signalBarGuildId` (instance discovery) |

## Where the bar shows

- **In every composer:** one line in `channel/components/LexicalChannelTextareaContent.tsx` mounts
  `<SignalBar attached>`. Channels and DMs get it, and so do threads (`ThreadComposerArea`, with the
  thread), forum posts (`ForumPostComposer`, with the forum) and the thread create pane (with the
  parent channel). A new composer built on it gets the bar too.
- **Above barriers:** `withSignalBar` in `GuildChannelView.tsx` adds a bar when the chat area is a
  barrier rather than a `ChannelTextarea` (verification, a limited account);
  `showsSignalBarAboveBarrier` in `DMChannelView.tsx` does the same for a blocked recipient, a limited
  account or an unclaimed account.
- The bar renders nothing until the instance has signals and the channel is known to be on. Known
  includes the device's copy (below), so at start a chat opened before shows its bar at once.

## State and flows

| Field | Meaning |
|---|---|
| `signals`, `version` (-1 until loaded this session), `guildId` (home community), `canManage` | from `GET /instance/signal-bar`; `signals` may come from the device's copy first, with `version` still -1, so the bar still asks |
| `entriesByChannel` | lit entries of each channel loaded or kept on the device; emptied only for another account |
| `enabledByChannel` | whether the bar is on; an unknown channel counts as off |
| `confirmedChannels` (private) | channels answered since the latest READY (`isConfirmed`); the others show their copy, unconfirmed |
| `wantedSignals` (private) | clicks on unconfirmed channels, the state each asks for, waiting for the channel's answer |
| `refusedRepoints` (private) | per channel, the last move to a persona that failed and when; `affirmPersona` does not send that move again for `REPOINT_COOLDOWN_MS` (10 s) |
| `snapshot` | the device's last copy (`SignalBarSnapshot`: the bar, the 50 most recently loaded channels, the summary), persisted with `collapsed`; written by a `reaction` after every change, read at start and on an account switch (tyne-chat/tyne#645) |
| `ownerId` (private) | the account the copy in memory belongs to |
| `composerPersonas` | per channel, whom the mounted composer writes as (`null`: the account) |
| `epoch` | bumped by `invalidate()`, so mounted bars refetch; a channel answer confirms only if no READY came since its request |
| `myChats`, `restoreAvailable` | the account's own signals in every chat (`GET /users/@me/signals`), null until loaded or seeded from the device's copy; kept by the events that name the account, in loaded channels or not. Unconfirmed after READY until loaded again |
| `everywhereBusy` | a change everywhere is on its way; the panel's buttons wait |
| `collapsed` | the caret: one value per account on this device, for every channel, kept in app storage (`makePersistent`, key `SignalBar`), not synced. Collapsed, the bar keeps the lit signals and drops the rest; with none lit only the caret is left (as on mobile) |

- **Loading.** `fetchConfig` shares the request in flight. `fetchChannel` is neither shared nor
  cached: it replaces the channel's entries and flag, and `rememberEntries` writes each entry's `user`
  and `subprofile` into `Users.cacheUsers` and `PersonaStore.recordKnownPersona`. Its answer confirms
  the channel and sends the clicks waiting for it, unless a READY came after the request was sent:
  then it only updates the copy, and the bar's newer request confirms. Such an older answer is
  dropped once a newer one has confirmed the channel (`loadingChannels` holds the requests sent
  since the latest READY).
- **The device's copy** (tyne-chat/tyne#645). `makePersistent(this, 'SignalBar', ['collapsed',
  'snapshot'])` keeps it per account. After hydration a `reaction` writes `snapshot` after every
  change (app storage debounces), and `seedFromSnapshot` puts it into whatever is not loaded yet,
  unconfirmed. A snapshot of another account is ignored. On an account switch, `onRehydrated` drops
  the previous account's channels and summary and seeds the new account's copy; the bar's signals
  stay until the next `fetchConfig`. Seeding tries `rememberEntries`; if the user store refuses that
  early, the badges come with the answer.
- **Events.** `handleChannelUpdate` applies `added`/`removed` to loaded channels and ignores others.
  `handleEnabledUpdate` sets the flag; off empties the channel. A newer `version` or `bar_version`
  starts `fetchConfig`.
- **READY.** `GatewayReady` calls `invalidate()` on every READY, `ForkAccountReadyWork` on a
  promoted resume (a desktop switch with no READY), and again when a sign-in or account switch is
  released. It drops nothing (tyne-chat/tyne#644): every channel and the summary stay shown,
  unconfirmed, `epoch` makes mounted bars ask again, and the bar and the summary load again. Only a
  copy of another account (`ownerId` is not the current user) is dropped. The store has no
  `AccountScopedWork` cancellation and no logout hook.
- **Signals everywhere** (tyne-chat/tyne#223; design and routes in the server guide). `invalidate()`
  forgets the summary and, after the bar, calls `ensureMyChats()`, which shares or skips a request a
  bar mounting meanwhile already sent; a mounting bar calls `ensureMyChats()`
  (once, then not for a minute after a failure); opening the panel calls `fetchMyChats()`.
  `setEverywhere(signalId | null, channelId, personaId)` and `restoreEverywhere()` are one request
  each, take the summary from the answer, and on a failure reload it once. The chats themselves
  change through their `CHANNEL_SIGNAL_UPDATE` events. A channel switched off
  (`CHANNEL_SIGNAL_BAR_UPDATE`) leaves the summary, since the server clears it without a signal
  event. No toasts: Restore is the undo.
- **Clicks.** The bar's buttons call `toggle`. On a confirmed channel it is `deactivate` for one's own
  lit signal, else `activate` as `getEffectivePersonaId`. On an unconfirmed one it records the state
  asked for (the last click winning; turning off still shows at once) and `sendWanted` sends it with
  the channel's answer, only if the answer differs, or as it is when that request fails. With no
  request for the channel on its way (the last one failed), the click sends one.
- **Writes.** `activate` is not optimistic: the signal shows lit when the event arrives.
  `deactivate` and `removeUser` remove the entry first; `reset` and `setDmEnabled` wait for the event.
  `affirmPersona` re-points first and sends one request for the channel (below). A failed write
  refetches the channel once. `saveSignals` shows the new list at once and, on failure, restores its
  snapshot and refetches the bar. Every method catches and logs.

## Signals and personas

`affirmPersona(channelId, subprofile)` is the one place that re-points: the account's own lit entries
in that channel whose persona differs change locally at once, and one
`PUT /users/@me/signals/persona` with `{persona_id, channel_ids: [channelId]}` moves them all on the
server (`sendPersona`, tyne-chat/tyne#310), however many there are. It names only that channel. After
a failure the channel is refetched once, which brings the server's persona back, and the same
persona is not sent for that channel again for 10 s (`REPOINT_COOLDOWN_MS`): the keystrokes meanwhile
send nothing and move nothing. Another persona, or the same one after 10 s, is sent. It does nothing
in an unconfirmed channel: the next change after the channel's answer re-points. It is called for:

- **typing:** `useTextareaDraftAndTyping` calls `setComposerPersona` on every value change. That
  records the persona and affirms when `decideComposerTyping` answers `start`, the typing indicator's
  own test. It does not affirm while editing a message, while a tag is half typed, or when the
  composer sends no typing indicators;
- **a pick in the pill:** `PersonaComposerPill` (`affirmPick`);
- **every send:** `MessageCommands.send`, with the message's `subprofile`.

Opening a channel, or a selection made elsewhere, moves nothing. A click lights a signal as
`getEffectivePersonaId`: the composer's recorded persona or, with no composer mounted (above a
barrier), the persona resolved from the draft. Badges draw `entry.subprofile` with `PersonaAvatar`;
`getSignalEntryName` takes the persona's name, then the member's nickname, then the username.

## The globe and its panel

- **The end of the bar:** a full-height divider, then the globe and the caret. Side by side while
  the signals fit on one row beside that pair, stacked otherwise (`signalsWrapBesidePair`, measured
  by `measureSignalBar` with a `ResizeObserver`); trying the pair first keeps it from flipping.
  Collapsed with nothing lit in the chat, only the caret is left. The globe shows how many known
  chats have the account's signals on: brand colour, grey at 0, nothing until loaded.
- **Panel** (`Popout` from the globe, and the same panel from the profile popout): "Set everywhere
  (N chats)" over the signals ticked `everywhere`, N being the chats listed below. A tile changes
  only those, never the open chat besides (Seraphim, tyne-chat/tyne#995). Then Turn all off and
  Restore…, then every known chat,
  newest first, as in the Quick Switcher: icon with the channel type in the corner (a DM: the
  person), bold name, community (or Direct message / Group DM), and the chat's signals in columns
  against the right edge, each row filling them from the first, as large as the chat's icon and
  animated as lit signals on the bar are (`LitSignalEmoji`, `useShouldAnimate` with the row's hover);
  the tiles, the size of the bar's signals, stay still. A tile or Turn all off acts and closes the
  panel (Chiara, 2026-11-11). A click or Enter on a row opens the chat; arrow keys move between rows.
  A right-click offers "Turn off signals" for that chat (`turnOffChat`), and the panel stays open.
  Chats the client does not know are left out of the list and the count, but Turn all off and the
  profile row go by every chat the server lists, so signals left in such chats (tyne-chat/tyne#305)
  can still be cleared. Each chat keeps the persona of its newest signal.
- **Restore…** loads the preview (one GET); when it would change nothing (`restoreChangesSomething`)
  it says there is nothing to restore. Otherwise upstream's `ConfirmModal`: what the last change
  was and when, every chat with what is on now and after (past ten it scrolls under sticky
  headings), and the chats left out.
- **Profile popout:** `UserAreaSignalsRow` after the status row, handed upstream's `ActionButton`;
  shown while the account has a signal on anywhere or Restore has something to put back.
- **Editor:** an "Everywhere" tick per signal, next to its label; the save sends `everywhere`.

## Rights and settings

- `canToggle`: always in a DM; Send Messages in a community. `canReset`: Manage Community; anyone in a
  one-to-one DM; a group DM's owner. A right-click opens `SignalContextMenu` only with `canReset`.
- At most three badges, then `+N`; the tooltip lists the names one per line.
- Collapsed, each lit signal keeps its index in the whole list, so dragging still reorders the bar
  correctly.
- `canManage` (the home community's managers) lets a manager drag the instance-wide bar inside any
  channel's bar; the drop is one `PUT /instance/signal-bar`.
- The settings tab (`signal_bar`, in the `message_tools` category) needs Manage Community and is
  offered only while `RuntimeConfig.signalBarGuildId` is set. The editor shows only in the home
  community, the tree in every community.
- **Editor:** adds through the expression picker; labels save on blur; removal and reorder (its own
  `DndProvider`) save at once. Each change is a full-list PUT, which the API fans out to every
  community.
- **Tree:** tri-state checkboxes for the community, uncategorised channels and categories; text and
  announcement channels only. Each click is one PUT, rolled back to the click-time settings on
  failure. `normalize` folds the ticks into the smallest settings (a category whose channels all
  agree becomes a category default), so channels created later inherit.

## Network calls

The REST transport does not retry. After a 429 it answers the same method and path locally until
`retry_after`; other paths still go out. Without a bar on the instance, only config GETs are sent.

| Action | Requests |
|---|---|
| READY | 1 config GET (shared) and 1 `GET /channels/:id/signals` per mounted bar; once more after a sign-in or account switch. The bars keep showing their copy meanwhile |
| Start | nothing more for the device's copy: it is read from app storage |
| A click on an unconfirmed channel | nothing until the channel's answer, and 1 channel GET if none is on its way; then 1 PUT or DELETE only if the answer differs (or as it is after a failed answer) |
| Opening a channel, thread or forum | 1 channel GET per mounted bar, every time (A → B → A is 3), also where the bar is off, since that is how the store learns it. Threads and forums answer 400 |
| Hovering a channel or DM for 220 ms, or pressing it (upstream's `useChannelHoverPreload`) | 1 channel GET (`preloadChannel`), only with a bar, only for a chat not answered since READY, none while one is on its way. The bar mounting next takes it over (`loadForBar`): it waits for that request, or skips its own GET once if the preload answered less than 10 s ago. So opening it is still 1 GET, sent earlier; a hover without a click costs 1 |
| Typing, a pill pick, a send | none, unless own lit signals in the channel name another persona: 1 `PUT /users/@me/signals/persona` for the channel, however many signals; none more while it is on its way. If it fails, 1 channel GET, and nothing for the same persona there for 10 s |
| Clicking a signal; the managers' menu | 1 PUT or DELETE, and 1 channel GET if it fails |
| Opening a DM's context menu | 1 channel GET; the item sends 1 PUT |
| READY, for signals everywhere | 1 `GET /users/@me/signals` after the config, when the bar has signals; a bar mounting before it shares it |
| Opening the globe panel | 1 summary GET; a tile, Turn all off or Restore: 1 PUT or POST, and 1 summary GET if it fails; Restore… 1 preview GET first |
| A row's "Turn off signals" | 1 DELETE per own signal in that chat, all at once; if any fails, 1 summary GET and 1 channel GET (when loaded) |
| Settings tab | 1 config GET (shared) and 1 `GET …/signal-bar/channels`; then 1 PUT per click, label, removal, addition or drop |
| `SIGNAL_BAR_UPDATE` (one copy per community) | the first with a newer version starts 1 config GET; the rest share it |

A failed `fetchConfig` or `fetchChannel` is logged and not retried. While `version` stays -1, each bar
mount and each newer-version event tries the config again. `state/SignalBarStore.test.ts` counts the
store's requests ("the requests SignalBarStore sends").

## Rules and traps

- Change a signal's persona only through `affirmPersona`, and only for something done in that channel.
- `SignalBarStore` is the only caller of the signal routes (the fork's `ForkEndpoints.ts`); keep it so.
- `normalize` rewrites the settings on every click: check a tree change with `SignalBarTree.test.ts`.
- Strings go in `fork_locales` (root `AGENTS.md`), and every element carries a `data-flx` attribute
  (`CHECKS.md` checks it).

## Known gaps

- Threads and forum posts mount the bar and send a GET the API refuses: one logged 400 per open (tyne-chat/tyne#309).
- Lit signals carry copies made when they were lit, and `rememberEntries` writes them over newer data
  in `Users` and `PersonaStore`: opening a channel can bring back an old name or avatar there
  (tyne-chat/tyne#311).
- At start, the globe's count can show 0 until the channels are known, since it counts only chats
  the client knows (not checked in a browser).
- Keyboard use of the bar is tyne-chat/tyne#112.
- The bar shows above a blocked recipient's barrier, and the server does not check blocks.

## Where this code hooks into upstream files

- `useChannelHoverPreload.ts`: the fork import and one `SignalBarStore.preloadChannel` call at the
  end of `preloadChannelNow`, so a chat not opened before shows its bar with the composer
  (tyne-chat/tyne#645). Tested in the fork's `useChannelHoverPreloadSignalBar.test.tsx`.
- One line or element each: `LexicalChannelTextareaContent.tsx`, `DMContextMenu.tsx`,
  `GroupDMContextMenu.tsx`, `GuildSettingsTabComponents.ts`, `EventRouter.ts` (three `registry.set`),
  `GatewayReady.ts` (`invalidate()`), `MessageCommands.tsx` (`affirmPersona` in `send`, under
  `// Fork:`), `DndTypes.ts` (`SIGNAL`), `UserAreaPopout.tsx` (`<UserAreaSignalsRow>` after the
  status row, and its fork import).
- Inside upstream's lines, the likeliest conflicts:
  - `DMChannelView.tsx`: `showsSignalBarAboveBarrier`, and upstream's barrier ternary wrapped in a
    fragment and re-indented. A sibling element before the ternary would leave upstream's lines alone.
  - `GuildSettingsConstants.ts`: two union members, the tab descriptor, the `message_tools` label, the
    `isGuildSettingsTabOffered` filter and an unused `_guildId?` parameter.
  - `useTextareaDraftAndTyping.ts`: the `clearComposerPersona` effect, `setComposerPersona` and an
    early return inside upstream's typing effect, and a widened dependency list (shared with personas).
  - `GuildChannelView.tsx`: `withSignalBar` around two `renderChatArea(…)` calls.
  - `RuntimeConfig.ts` and `RuntimeConfigSnapshot.ts` (`signalBarGuildId`, among other policy
    fields). The routes are in the fork's `ForkEndpoints.ts`.
- In fork-owned files: `PersonaComposerPill.tsx`, `ForkAccountReadyWork.ts`.
- Upstream's `useTextareaDraftAndTyping.test.tsx` mocks `SignalBarStore`, which upstream's hook now
  imports.

## Tests

- `state/SignalBarEverywhere.test.ts`: the summary loaded once, the minute's wait after a failure,
  events in loaded and unloaded channels, one request per action, the busy guard, the reload after
  a failure, READY. `components/SignalsEverywhere.test.tsx`: the globe's count (grey 0, unknown
  chats left out), no globe when collapsed with nothing lit, ticked tiles and the globe setting
  only the listed chats, rows, columns and navigation, Turn all off and Restore, the profile row,
  `signalsWrapBesidePair`.
- `state/SignalBarStore.test.ts`: entries, the persona rules (typing, other channels), version
  refetch, rollbacks, the enabled flag; after READY: the copy kept and unconfirmed, an older answer
  not confirming, clicks remembered and sent only when the answer differs or as they are after a
  failure, no re-pointing while unconfirmed, another account's copy dropped; moving to a persona:
  one request for 50 signals, the reload and the 10 s wait after a refusal or a network failure (a
  fake clock), another persona sent at once, nothing sent when nothing would move.
  `state/SignalBarSnapshot.test.tsx`: the device's copy (bar, 50 most recent chats, summary), another
  account starting empty, and the bar drawn from the copy before any request answers. `state/SignalBarCollapsedStorage.test.ts`: the caret is kept
  per account in app storage. `components/SignalBar.test.tsx`: rendering, badges, toggling,
  rights, off, collapsed, the bar staying as it was while its request after READY is on its way. `components/SignalBarMenus.test.tsx`: the managers' menu, reset, editor
  removal. `utils/SignalBarTree.test.ts`: order, mixed states, folding.
  `user/components/settings_utils/GuildSettingsTabsSignalBar.test.ts`: no tab without a home community.
- End to end: `e2e/web/desktop/signal-bar.spec.ts`: two accounts toggling in real time, the persona
  rules across channels and a second window, per-channel management.
- Not covered: threads and forums, rendering of `SignalBarChannelTree` and `SignalBarDMMenuItem`.
- After a change: `pnpm --filter fluxer_app test signal_bar SignalBar useTextareaDraftAndTyping`, the
  end-to-end spec, then the list in `CHECKS.md`.
