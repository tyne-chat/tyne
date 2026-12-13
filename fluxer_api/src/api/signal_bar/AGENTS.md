# The signal bar on the server

The signal bar is a row of emoji above the message box. Anyone who may write in a channel switches a
signal on ("lights" it) or off, as the account or as one of its personas, and everyone in the channel
sees who has which on. This folder is the server half, and this guide holds the design the clients
share. The folder is the fork's; its hooks into upstream files are listed near the end. The clients'
guides: `fluxer_app/src/features/signal_bar/AGENTS.md` (web, desktop) and tyne-chat/tyne-mobile
`lib/features/signal_bar/AGENTS.md`.

## What people see

- One bar per instance: up to 50 signals (`MAX_SIGNAL_BAR_SIGNALS`), each an emoji with an optional
  label (32 characters). An instance admin picks a home community in the admin panel; its managers
  (Manage Community) edit the bar on the web. No home community, no bar.
- The bar is off in every channel until switched on: in a community by its managers (a default, per
  category, per channel), on the web only; in a DM or group DM by anyone in it, on the web and the
  phone. Neither offers the switch in the system DM, where nobody writes.
- Managers turn one person's signal off or reset a signal for everyone.
- A signal stays lit while its owner is online and for 12 hours after they go offline
  (tyne-chat/tyne#89).
- Signals everywhere (tyne-chat/tyne#223): from the globe button at the end of the bar, a user sets
  one signal in every chat where they have one on, turns all of theirs off, or
  restores what the last such change replaced. Managers tick which signals may be set everywhere.

## Where things are

| Concern | File |
|---|---|
| Routes, rate-limit buckets | `SignalBarController.ts` |
| Every rule, the Valkey layout, events, the sweep | `SignalBarService.ts` |
| The two switch tables | `SignalBarSettingsRepository.ts` (declared here, not in `api/Tables.ts`) |
| Unknown signal: 404 with upstream's `UNKNOWN_EMOJI` code | `UnknownSignalError.ts` |
| Shapes, limits, `resolveSignalBarEnabled` (the web imports it too) | `fluxer_common/js/fluxer-schema/src/domains/signal_bar/SignalBarSchemas.ts` |
| The sweep | `worker/tasks/SweepSignalBar.ts`, scheduled in `worker/WorkerMain.ts` |
| Home community | `signal_bar_guild_id` in the instance policy (`instance/InstanceConfigRepository.ts`); the admin panel's `signal_bar_form` in `fluxer_admin` |
| Delivery | `fluxer_gateway`: `fork/events.gleam` (channel scoping, passive sessions) |
| Public docs | `fluxer_docs` (`http-api/signal-bar.mdx`, `gateway/events.md`) |

## What is stored where

| What | Where | Shape |
|---|---|---|
| The bar | upstream's `instance_configuration` table, key `signal_bar` (cached in memory by `InstanceConfigRepository`) | `{version, signals: [{id, emoji_id, emoji_name, animated, label, everywhere}]}`; `everywhere` missing reads false |
| Home community | `signal_bar_guild_id` in the policy row | null: `getConfig` returns no signals, but keeps the stored list and version |
| Community switches | fork table `guild_signal_bar_settings`, key `guild_id` | JSON `{default, categories, channels}`, ids to booleans; no row: off |
| DM switch | fork table `dm_signal_bar_settings`, key `channel_id` | `enabled`; no row: off |
| Lit signal | Valkey `signalbar:entry:<channel>:<signal>:<user>`, TTL 10 minutes | `{signal_id, user, persona_id, subprofile, activated_at}` |
| Indexes | Valkey sets `signalbar:channel:<channel>`, `signalbar:user:<user>`, `signalbar:users` | TTL 7 days, renewed only when a signal is lit or re-pointed |
| Offline clock | Valkey `signalbar:offline_since:<user>`, TTL 24 hours | when the sweep first saw the account offline |
| Restore | Valkey `signalbar:restore:<user>`, no TTL | `{created_at, action: {kind, signal_id}, chats: [{channel_id, signals: [{signal_id, persona_id}]}]}`: what the last change everywhere replaced, in the chats it changed |

- A community channel takes its own setting, then its category's, then the community default
  (`resolveSignalBarEnabled`). A DM reads its row.
- **A lit signal stores copies.** `user` (`mapUserToPartialResponse`) and `subprofile`
  (`toSubprofileResponse`, with the display tag) are taken when it is lit and served as stored. Unlike
  messages, a renamed account or persona keeps its old name and avatar on a signal until it is turned
  off, or re-lit as someone else.
- No synced settings are involved. Clients hold the state in memory, keep their last copy of it on
  the device (per account, not synced: tyne-chat/tyne#645), and the collapsed caret.
  Deleting a community, channel, account or persona removes no row or key.

## Routes and who may do what

Every route needs a login. Bearer tokens are refused (no `requireOAuth2ScopeForBearer`), whatever
the `OpenAPI` block says; bots may call every route without `DefaultUserOnly`. Buckets
(`UserRateLimitConfig.ts`): read 60 per 10 s, toggle 30 per 10 s (lighting, turning off, moving to a
persona), mutate 30 per minute, everywhere 10 per minute; all count toward the global limit.

| Route | Who | Effect |
|---|---|---|
| `GET /instance/signal-bar` | anyone | the bar, `guild_id`, `can_manage` |
| `PUT /instance/signal-bar` | Manage Community in the home community; no bots | replaces the list; `SIGNAL_BAR_UPDATE` |
| `GET /channels/:id/signals` | can see the channel | `{enabled, bar_version, entries}`; off: no entries |
| `PUT /channels/:id/signals/:sid/@me` | can see; Send Messages in a community; not timed out; bar on; signal on the bar; owns `persona_id` | lights, or re-points the caller's entry |
| `DELETE …/:sid/@me` | can see | the caller's entry off |
| `DELETE /channels/:id/signals/:sid`, `…/:sid/users/:uid` | a manager | everyone off; one account off |
| `PUT /channels/:id/signal-bar` | anyone in the DM or group DM; no bots | the DM switch; off clears the DM's signals |
| `GET`, `PUT /guilds/:id/signal-bar/channels` | Manage Community; no bots | the community switches |
| `GET /users/@me/signals` | anyone | `{chats: [{channel_id, signals, updated_at}], restore_available}`, newest first |
| `PUT /users/@me/signals` | no bots; a signal ticked `everywhere` (else 403), or null | sets it everywhere, or turns all off; returns the summary |
| `PUT /users/@me/signals/persona` | no bots; owns `persona_id` (null or `'0'`: the account) | moves the caller's signals in `channel_ids` (1 to 200, each once) to the persona where they may still light; returns `changed_channel_ids` |
| `GET /users/@me/signals/restore` | anyone | per chat `{available, now, after}`, for the confirm dialog |
| `POST /users/@me/signals/restore` | no bots | puts back the snapshot where the user may still light; returns the summary |

- **Manager** (`assertCanManageChannel`): Manage Community in a community channel; either person in
  a one-to-one DM; the owner of a group DM. The DM switch is not theirs alone: anyone in a group DM
  may flip it (tyne-chat/tyne#265).
- Listing, lighting and the DM switch call `ensureTextChannel`: threads and forums get 400.
- `updateBar` keeps an item's `id` only if it is on the current bar and not repeated, so a reorder
  keeps ids and the signals lit under them. A custom emoji must exist (in any community); Unicode
  text must be exactly one emoji (upstream's `isValidSingleUnicodeEmoji`). Every signal in the
  request is checked, unchanged ones too.
- `updateGuildSettings` keeps only category, text and announcement channel ids, writes, then for each
  text channel whose state changed clears its signals (when off) and sends `CHANNEL_SIGNAL_BAR_UPDATE`.
- `updateBar` keeps a signal's `everywhere` tick when the item leaves it out (an older client's edit).

## Signals everywhere

- **Scope.** `setEverywhere` works on the chats in `signalbar:user:<id>` (signals still on the bar),
  plus `channel_id` when setting (no client sends it since tyne-chat/tyne#995); at most
  `MAX_USER_SIGNAL_CHATS` (200), that chat first. Each
  chat is opened through `getChannelAuthenticated` (the controller's `chatAuthenticator`; a chat the
  user cannot see is null).
- **Set** lights the signal and turns the user's others there off. A chat where they may no longer
  light (`canLight`: the same checks as lighting, without throwing) is left as it is. Each chat keeps
  the persona of its newest signal; a `channel_id` chat takes `persona_id`, checked like lighting. A
  persona deleted since falls back to the account.
- **Off** (`signal_id: null`) clears every chat, including ones the user can no longer see.
- **Snapshot.** Each change everywhere saves, for the chats it changed, the signals and personas it
  replaced, over the previous snapshot. A change that changed nothing keeps the previous one, so
  pressing Set twice does not lose the way back. Kept until the next change everywhere
  (Chiara, 2026-11-10: indefinitely for now).
- **Restore** puts each saved chat back exactly (lights its saved signals one millisecond apart, so
  their order and the newest's persona survive, and turns the rest off) where
  the user may still light, skips the others, and saves what it replaced: a second restore swaps
  back. It may bring back signals that are not ticked `everywhere`. The preview lists every saved
  chat with `available: false` for the skipped ones.
- One `CHANNEL_SIGNAL_UPDATE` per chat changed; no new event. Clients keep their summary from
  `GET /users/@me/signals` and the events that carry their own user id.

## Events

| Event | Sent on | Payload | Delivery |
|---|---|---|---|
| `SIGNAL_BAR_UPDATE` | every bar write (edit, emoji pruning) | `{version}` | `dispatchGuild` to every community, bypassing the passive filter: one copy per community a session is in, none for an account in no community |
| `CHANNEL_SIGNAL_UPDATE` | lighting, re-pointing, turning off, reset, removal, the sweep | `{channel_id, bar_version, added: [entry], removed: [{signal_id, user_id}]}` | `dispatchChannelEvent`: channel-scoped in a community, each recipient in a DM |
| `CHANNEL_SIGNAL_BAR_UPDATE` | a switch changing a channel's state | `{channel_id, enabled}` | as above. Switching off sends no `CHANNEL_SIGNAL_UPDATE` for the signals it clears |

- Passive sessions (in communities over 250 members) miss the two channel events (tyne-chat/tyne#313).
- Nothing is sent when the home community changes, a re-light keeps the persona, or an entry expires.
- A new event needs its name in `constants/Gateway.ts`, and a decision in the gateway's
  `fork/events.gleam`: whether it is channel-scoped (then it carries `channel_id`) and whether
  passive sessions get it. The gateway takes any event name.

## Lifetime: the sweep

`sweepSignalBar` runs once a minute (`30 * * * * *`, no ledger) and calls `sweep()`:

1. Custom-emoji signals whose emoji is gone leave the bar (a bar write).
2. Per account in `signalbar:users`: entries of signals no longer on the bar are stale. Online
   (`hasActivePresence`; a failed check counts as online), each TTL is renewed. Offline, the first
   sweep records `offline_since`; entries are renewed for 12 hours, then all are stale.
3. Stale entries are removed, with one `CHANNEL_SIGNAL_UPDATE` per channel.

Lit signals live on the sweep: if the worker stops for 10 minutes, they expire with no event.

## Signals and personas

- One entry per (channel, signal, account). The persona is an attribute, not part of the key.
- `persona_id` absent or `'0'` means the account. Otherwise ownership is checked inline (`findById`,
  not deleted, else `UNKNOWN_PERSONA`); the persona guide lists it among the checks to change together.
- Another persona replaces the entry in place, keeps `activated_at` (the order) and is sent under
  `added`. The same persona only renews the TTL and sends nothing.
- `PUT /users/@me/signals/persona` (`setPersona`, tyne-chat/tyne#310) does that for all of the
  caller's signals in each listed chat at once: the persona is checked once, a chat the user cannot
  see or may no longer light in (`canLight`) is left as it is, and each chat changed gets one
  `CHANNEL_SIGNAL_UPDATE` with the moved entries under `added`. It reads the signals from
  `signalbar:user:<id>` (those still on the bar) and opens only chats where something would move.
  `repointEntry` never lights: an entry turned off since it was read stays off.
- A private persona's name and avatar show on its signals, as on its messages.
- The server never re-points a signal itself; that is the clients' rule below.

## Keeping the clients in step

The server holds the truth; each client keeps a copy in memory. A client that breaks one of these
rules shows wrong signals to everyone in the channel, not only to its user.

- Load the bar with `GET /instance/signal-bar` and each channel with `GET /channels/:id/signals`. A
  channel not loaded counts as off.
- Apply `added` and `removed` only to loaded channels, replacing an account's entry in place.
- Refetch the bar, with one shared request, when a `version` or `bar_version` is newer than the copy.
- On READY, drop nothing (tyne-chat/tyne#644): the bar, every channel and the account's summary stay
  shown, unconfirmed, are fetched again as before, and each copy is replaced when its answer arrives.
  An answer to a request sent before that READY updates the copy but does not confirm it. A copy that
  belongs to another account is dropped.
- Keep the last copy on the device, per account (tyne-chat/tyne#645): the bar, the enabled flag and
  entries of the 50 most recently loaded channels, and the summary. Read it at start, before the
  first bar draws, and show it as it is, unconfirmed, until each channel's answer.
- A click on a signal of an unconfirmed channel records the state wanted (on, or off), the last click
  winning, and is sent once the channel's answer has arrived, only if the answer differs; if that
  request fails, it is sent as it is. With no request for the channel on its way, the click sends
  one. Turning off still removes one's own entry at once. An answer to a request sent before READY
  never replaces one sent after it.
- Re-point nothing in an unconfirmed channel; the next change after its answer does.
- Lighting waits for the event; turning off may remove the entry first. After a failed write,
  refetch the channel once.
- Re-point a channel's own signals with one `PUT /users/@me/signals/persona` naming that channel,
  never one request per signal. After a failure, refetch the channel once, and do not send the same
  persona for that channel again for 10 s: the refetch brings the old persona back, so the next
  keystroke would otherwise send it again (tyne-chat/tyne#310).
- Light as the persona the composer in that channel writes as. Re-point one's own signals only for
  something done in that channel (typing, a persona pick in its composer, a send), and not while a
  persona tag is half typed. Never because the selection changed elsewhere or on another device, or
  because the channel was opened.

Where the clients differ today:

| | Web | Mobile |
|---|---|---|
| Where | every composer, and above DM and community barriers | the open channel's composer, not while editing; none where a barrier replaces it |
| Channel `GET` | on every mount, or earlier on hover or press (a preload the mount takes over) | on entering a chat, at most once per chat every 10 s whatever the answer; once more when an accepted write does not show within 2 s |
| Managers | as the server | Manage Community, every DM, or a channel missing from the channel list |
| Names | persona, else the community nickname | persona, else the copy's `global_name`, else `username` |
| Configuration | editor, drag to reorder, channel tree, DM switch | DM switch (a DM's long-press menu, and More in its details) |
| Retries | none | replays transient failures |

## Network calls inside the API

- `PUT /instance/signal-bar`: one emoji read per custom emoji, then one `dispatchGuild` per community
  on the instance (pages of 100), all inside the request; a failed dispatch is logged and skipped.
- `PUT /guilds/:id/signal-bar/channels`: clearing and one dispatch per channel whose state changed, in
  sequence.
- `PUT /users/@me/signals` and `POST …/restore`: per chat one channel authentication, permission and
  switch reads, a few Valkey calls and one dispatch, in sequence; the preview authenticates every
  saved chat at once.
- `PUT /users/@me/signals/persona`: one persona read, one user read, the bar, one read of the
  account's index and its entries; then, only for listed chats with a signal to move, in sequence:
  one channel authentication, the permission and switch reads, a read and a write per signal, and one
  dispatch.
- The sweep, each minute: one emoji read per custom-emoji signal; one presence RPC per account with
  signals and two Valkey calls per entry; one channel read and dispatch per channel with removals.

## Rules and traps

- Shapes live only in `SignalBarSchemas.ts`; run `pnpm openapi:generate` after a change. The mobile
  app parses signal payloads by hand, not through the SDK: change its models too.
- No fork error codes: reuse upstream's (`MISSING_PERMISSIONS`, `UNKNOWN_EMOJI`,
  `CANNOT_SEND_MESSAGES_IN_NON_TEXT_CHANNEL`, communication disabled).
- Only lighting checks the switch; turning off, reset and removal work in a switched-off channel.
- Every bar write must bump `version`: the clients refetch on it.

## Known gaps

- Bar writes and community switches read, then write, without compare-and-set: concurrent edits can
  lose one, and two bar writes can share a version (tyne-chat/tyne#307).
- Nothing ends a signal when its owner loses access (kick, ban, removal from a group DM, a deleted
  channel; tyne-chat/tyne#305), and lighting in a DM does not check blocks (`validateDMSendPermissions` is not called).
- Voice channels pass `ensureTextChannel` but are left out of the community switches: they follow
  their category or the default, are never announced and are never cleared (tyne-chat/tyne#306).
- The sweep does not renew the index sets, which expire 7 days after their last lighting or
  re-point. Then a channel's GET stops listing its signals (channel index), or the sweep stops
  renewing an account's signals, or everyone's (`signalbar:users`), and they expire with no event
  (tyne-chat/tyne#304).
- The home community is not checked for existence; changing it reaches clients at their next READY
  (tyne-chat/tyne#308).

## Where this code hooks into upstream files

- Wiring: `app/ControllerRegistry.ts` (fork block), `types/HonoEnv.ts`,
  `middleware/ServiceMiddleware.ts` (a field and the `signalBarService` getter among upstream's),
  `worker/WorkerTaskRegistry.ts`, `worker/WorkerDependencies.ts` (`personaRepository`, for the sweep).
- One line each, no marker: the cron in `WorkerMain.ts`, the task in `WorkerLaneConfig.ts`, three
  event names mid-union in `constants/Gateway.ts`. The buckets sit in the fork's block at the end of
  `UserRateLimitConfig.ts`, with the server commands' ones.
- Gateway: the fork-owned `fork/events.gleam`, called from the catch-all arm of upstream's
  `is_channel_scoped` and of the passive rule's `bypasses`.
- Home community: `signal_bar_guild_id` among the fork's other policy fields in
  `InstanceConfigRepository.ts`, `InstanceConfigAdminController.ts`, `AdminSchemas.ts` (a `// Fork:`
  `register` line), `InstanceSchemas.ts`, `instance_bootstrap/src/Discovery.ts` and `fluxer_admin`.

## Tests

- `tests/SignalBarEverywhere.test.ts`: set everywhere with personas and the open chat, the tick and
  its 403, turning off where the user cannot post, restore and swapping back, a change that changes
  nothing, a deleted persona.
- `tests/SignalBarPersona.test.ts`: moving to a persona: every own signal moved in place with one
  event per chat changed and none otherwise, null and `'0'`, the order of the answer, the persona
  check, chats the user cannot see or post in, a signal turned off meanwhile, the limits, bots.
- `tests/SignalBar.test.ts` (`createApiTestHarness`, in memory): home community, edit rights and
  stable ids, persona re-pointing, manager rights, group DMs, the 12-hour sweep with a fake clock
  (`createSweepService`), switches and inheritance, clearing, the 50 cap, emoji checks and pruning,
  failed presence checks, paged fan-out, the worker task. Helpers: `setHomeGuild`,
  `enableEverywhere`, `setBar`.
- Elsewhere: the schema package's `SignalBarSchemas.test.ts`, the gateway's
  `fork/events_test.gleam` and `guild/scenario/fork_signal_events_test.gleam`, the E2E contract
  specs `e2e/web/gateway/fork-gateway-{signal-routing,passive}.spec.ts`, the `fork_tests` module at
  the end of `fluxer_admin/src/routes/system_actions.rs`, `e2e/web/desktop/signal-bar.spec.ts`.
- Not covered: blocked DMs, voice channels, lost access, concurrent bar writes, index expiry.
- After a change: `pnpm --filter fluxer_api test src/api/signal_bar` and the gateway's Gleam tests,
  then the full list in `CHECKS.md`.
