# Tyne architecture

How the server, web app and desktop app fit together: the components, where data lives, how the
main requests flow through them, and where the fork's features sit. Read it before changing
something that crosses folders. Rules for making changes are in `AGENTS.md`; folders with traps of
their own have an `AGENTS.md` too (listed at the end). When a change makes this file wrong, fix it in
the same commit.

Paths are from the repository root; `api/` means `fluxer_api/src/api/` and `features/` means
`fluxer_app/src/features/`. In the flows, web paths are under `fluxer_app/src/features/` and
gateway paths (`.gleam`) under `fluxer_gateway/src/fluxer_gateway/`. Upstream (Fluxer) renames and moves files often:
trust a file name here less than a function or folder name, and check before relying on either.
Checked against the code on 2026-10-18.

## The system

Tyne is Fluxer (a chat server with a web and desktop app) plus the fork's features, chiefly
personas. A TypeScript **API** owns writes and rules, and runs a **worker** from the same image for
background jobs. A **gateway** written in Gleam (on Erlang/OTP) holds the clients' WebSockets and
each guild's live state (members, roles, permissions): the API asks it for permission checks and
hands it events to fan out. Rust services behind **NATS** build message objects, look up users,
issue IDs, unfurl links and search GIFs, and a Rust **media proxy** serves stored and external
media. Nearly all data is rows in one **PostgreSQL** key/value table. The React and MobX **web app**
also runs inside the Electron **desktop app**. The Flutter mobile app (tyne-chat/tyne-mobile) uses
the same API, through a Dart SDK generated from this repository's OpenAPI spec, and the same
gateway.

## Components

An edge Caddy server routes by path (upstream's: `fluxer_native/internal/edge/Caddyfile.native`):
`/api/*` to the API, `/gateway` to the gateway, `/media/*` to the media proxy, `/livekit/*`, `/admin`,
static paths, `/.well-known/fluxer` to the API, and everything else to the app proxy, which serves
the web app. Since 2026-11-25 upstream's self-hosting runs every part in one image under a supervisor,
`fluxerd` (`fluxer_native/`, `packaging/monolith/Dockerfile`), with `rexctl` (`fluxer_rexctl/`) as an
optional installer; it replaced the per-service compose stack. Each part's own Dockerfile
(`fluxer_*/Dockerfile`) is still in the tree, and Tyne's production runs those images, built from
`tyne`, so that deploys can replace parts one at a time (`tyne-chat/tyne#222`).

| Component | Folder | Role | Talks to |
|---|---|---|---|
| API | `fluxer_api` (`src/AppEntrypoint.ts`, routes in `api/app/ControllerRegistry.ts`) | REST (Hono); `/internal/rpc` for the gateway and push | gateway over NATS `rpc.gateway.<method>` (`api/infrastructure/GatewayService.ts`); Rust services over `svc.<name>`; the media proxy over HTTP |
| Worker | same image, `src/WorkerEntrypoint.ts` | jobs and cron (`api/worker/tasks/`) | JetStream `jobs.<task>` |
| Gateway | `fluxer_gateway` (Gleam on Erlang/OTP, Rust NIFs) | sessions, presence, guild state, calls, push fan-out | serves `rpc.gateway.*`; calls the API's `/internal/rpc`; sends `push.job.*` requests through a per-node outbox that retries them (`push/outbox/`) |
| Messages | `fluxer_messages` (Rust) | builds API message objects from stored rows; extracts mentions; deletes rows with neither author nor webhook (its only write) | `svc.messages`; calls `svc.users` and `rpc.gateway.guild.resolve_channel_mentions` |
| Users, snowflakes, unfurl, gifs | `fluxer_users`, `fluxer_snowflakes`, `fluxer_unfurl`, `fluxer_gifs` | user partials, ID batches, link previews, GIF search | `svc.<name>` |
| Push | `fluxer_push` (Rust) | APNs, FCM, Web Push; the same binary is the public push relay (`--mode relay`) | answers `push.job.*` requests in a queue group; reads devices and badge counts from the API's `/internal/rpc` |
| Media proxy | `fluxer_media_proxy` (Rust) | object storage and signed external media, image transforms; internal `/_metadata`, `/_sniff`, `/_thumbnail`, `/_frames`; the upload relay, which writes into `uploads` | HTTP |
| App proxy | `fluxer_app_proxy` (Rust) | serves the built web app with its CSP | HTTP |
| Static | `fluxer_static` (a Caddy image, no code) | default avatars, badges, emoji, favicons and app icons, spellcheck dictionaries (Tyne's desktop app carries its own, tyne-chat/tyne#1034) | HTTP |
| Admin | `fluxer_admin` (Rust) | server-rendered admin panel | the API's admin routes |
| Web app | `fluxer_app` (React, MobX, Rspack) | the client (see "Web app") | REST, gateway, media |
| Desktop | `fluxer_desktop` (Electron; 22 native add-ons in `native/`, loaded as `optionalDependencies`) | a shell around a bundled build of the web app | as the web app |

Each Rust service runs as a **router** and one or more **shards** on the `fluxer_svc` library:
routers take `svc.<name>` and forward to `svc.<name>.shard.<n>`, choosing the shard by rendezvous
hashing on a route key (`fluxer_common/rs/fluxer-svc/src/hash_ring.rs`; snowflakes takes turns instead). Payloads
are JSON or msgpack with field names (`to_vec_named`), never positional (`fluxer_common/rs/fluxer-svc/src/router.rs`,
`shard.rs`). At boot the shards also create the Postgres table and its indexes and run its
migrations (`fluxer_common/rs/fluxer-svc/src/postgres.rs`). The markdown parser (`fluxer_common/js/fluxer-markdown-parser`, Rust)
is shared: the web app runs it as WASM, `fluxer_messages` and the gateway's push previews natively,
and the mobile app builds it from its `fluxer` submodule.

## Data stores

- **PostgreSQL** holds one table (`fluxer_kv`: `table_name`, `partition_key`, `row_key`, `row_data`
  as JSON, `expires_at`). Tables are declared Cassandra-style with `defineTable`, mostly in
  `api/Tables.ts` (a few next to their repository: voice's, and the signal bar's settings in
  `SignalBarSettingsRepository.ts`), and run on Postgres (`api/database/PostgresKvQueryExecutor.ts`;
  the Rust side is `fluxer_common/rs/fluxer-svc/src/postgres.rs`). The API and worker write; the messages and users
  shards read (the messages shard also deletes rows with neither author nor webhook). Cassandra is
  still selectable (`FLUXER_DATABASE_BACKEND`), but Tyne runs Postgres. The fork's tables are rows
  here too, declared in a fork block at the end of `api/Tables.ts`. A query loads and sorts every
  candidate row before applying its `limit`, and a query on a table declared newest first must state
  its order on Postgres (`NewestFirstQueryGuard.test.ts`).
- **Valkey**: caches, rate limits, KV queues and locks for the API and worker, and the signal bar's
  lit signals.
- **NATS with JetStream**: `rpc.gateway.*`, `svc.*`, `jobs.*` and `dlq.*`, `push.job.*`, and a few
  feeds.
- **Meilisearch** in the compose files and in development (the config's own default is
  Elasticsearch, `fluxer_common/js/fluxer-config`): the API searches (`api/search`), and the worker indexes a
  channel the first time a search touches it, the search answering `{indexing: true}` until then.
  The fork's persona filters are written for Meilisearch
  (`api/search/message/PersonaMessageSearch.ts`).
- **S3 (SeaweedFS)**: buckets `cdn`, `uploads`, `reports` and `harvests`. The API and worker write;
  the media proxy reads, and writes into `uploads` through its upload relay.
- **LiveKit** for voice and video: the API issues tokens and takes webhooks.

## Main flows

### Sending a message

1. **Web:** the composer (`channel/components/LexicalChannelTextareaContent.tsx`) →
   `messaging/hooks/useTextareaSubmit.ts` → the composer's `handleSendMessage` →
   `messaging/hooks/useMessageSubmission.tsx`, which works out the persona
   (`resolveOutgoingPersona`, which calls `PersonaStore.matchOutgoingMessage`) and adds the
   optimistic copy (its id is the nonce) → `messaging/commands/MessageCommands.tsx` `send` → text
   through `messaging/state/MessageQueue.tsx` → `POST /channels/:id/messages`, with `persona_id` when
   sent as a persona.
2. **API:** `api/channel/controllers/MessageController.ts` → `MessageRequestService` →
   `MessageSendService`: permissions come from the gateway (`getGuildAuthContext`,
   `getUserPermissions`); the persona is checked (`resolveOwnedPersonaId` in
   `api/persona/PersonaOwnership.ts`); the ID comes from `svc.snowflakes`.
3. `MessagePersistenceService.createMessage` → `MessageRepository.upsertMessage`, which also stores
   the persona mentions (`withMentionedPersonas`). Link embeds are queued to the worker
   (`ExtractEmbeds`, which calls `svc.unfurl` and dispatches a `MESSAGE_UPDATE`).
4. `MessageGatewayDispatch.ts` → `MessageResponseDataService` → `svc.messages` builds the message
   object, and the API adds `subprofile` from the current persona row (`hydratePersonas`). The
   sender's HTTP response is built separately (`MessageRequestService`), so this runs twice per send.
5. `ChannelGatewayDispatch.ts` sends a guild message through `rpc.gateway.guild.dispatch`, and a DM
   through `rpc.gateway.presence.dispatch` per recipient.
6. **Gateway:** `guild.dispatch` hands the event to the guild process (loading the guild if it is
   not in memory) and returns before delivery. The guild process filters per session, encodes the
   payload once, sends it to the sessions and queues push notifications (`guild/dispatch.gleam`,
   `guild/push/`, `push/outbox/`). Each session (`session/dispatch.gleam`) numbers the event, keeps
   it for replay and forwards the encoded JSON to its socket.
7. **Web:** `gateway/transport/GatewaySocket.ts` → `gateway/events/EventRouter.ts` →
   `messaging/events/MessageCreate.ts` → `messaging/state/MessagingMessages.ts` → re-render.

### Connecting to the gateway

1. The WebSocket opens at `/gateway` (`gateway/socket.gleam`, HELLO). The protocol is
   documented in `fluxer_docs/src/content/docs/gateway/`.
2. IDENTIFY (`gateway/identify.gleam`) → the session manager (`session/manager/`), which fetches
   the session's data from the API
   (`POST /internal/rpc` `{type: "session"}`, `api/rpc/RpcService.ts`): user, settings, read states,
   private channels, relationships, guild IDs. If the session cannot start yet (draining, at
   capacity, the API answering 429 or 5xx or not at all), the gateway holds the IDENTIFY without
   replying and retries every 1–2 s; a bad payload, token or shard closes the socket.
3. The session joins the account's presence process (`session/presence_link.gleam`) and each
   guild (`session/guilds.gleam`); a guild not in memory is loaded from the API.
4. READY goes out with the guilds inline once presence and every guild have answered, or after 5 s
   at most with the slow guilds marked unavailable (they follow as GUILD_CREATE). On the web,
   `gateway/events/GatewayReady.ts` handles it, and the fork's `ForkAccountReadyWork.ts` then fetches
   the personas over REST. A desktop account switch that resumes the session upstream's account
   engine kept warm gets no READY; `completePromotedResume` (`PooledGatewayConnection.ts`) runs the
   same work (tyne-chat/tyne#141).
5. Heartbeat acks trim the replay buffer. RESUME (`gateway/resume.gleam`, `session/server.gleam`)
   finds the session and replays what the client missed. A session is kept for 300 s after its socket drops (the fork's value; upstream's
   is 60 s), but a client close with 1000 or 1001 ends it at once. Details:
   `fluxer_gateway/AGENTS.md`.

### Uploads and media

1. With presigned uploads (otherwise a multipart POST with the message):
   `messaging/upload/AttachmentUploadPlan.ts` → `POST /channels/:id/attachments` →
   `AttachmentUploadService.ts` returns presigned URLs into `uploads`, or a media-proxy relay URL;
   the client PUTs the bytes. See `fluxer_docs` `topics/uploads.md`.
2. The send names the upload; `AttachmentProcessingService.ts` sniffs it, reads its metadata, scans
   it, copies it to `cdn` and deletes the upload.
3. `/media/attachments/…` → the media proxy checks the URL's signature, reads S3 and transforms.
4. Avatars and icons go through `api/infrastructure/EntityAssetService.ts` (validate, hash, upload
   to `cdn`) and are served at `/media/avatars/<id>/<hash>`. Persona images use the same path.

## Web app

- Boot: `fluxer_app/src/index.tsx` → `fluxer_app/src/app/AppBootstrap.tsx`.
- **State:** MobX singletons in `features/<x>/state/`, read by `observer` components, with pure
  `*StateMachine.ts` decision functions. Messages are the exception: plain copy-on-write objects
  behind one observable counter in `MessagingMessages`; reactions and uploads are not MobX either.
- **Actions:** `features/<x>/commands/` call REST through `http`
  (`platform/transport/RestTransport.ts`, endpoints in `app/constants/Endpoints.ts`) and update the
  stores.
- **Gateway:** events reach `features/<x>/events/` through the handler registry in
  `gateway/events/EventRouter.ts`.
- **Storage:** production builds remove `localStorage` and `sessionStorage` from `window`
  (`platform/state/ProtectedWebStorage.ts`); go through `AppStorage`
  (`platform/state/PersistentStorage.ts`), never the raw objects (tyne-chat/tyne#140).
- **Routing:** its own router (`platform/components/router/`, routes in `fluxer_app/src/app/Routes.ts`).
- **Folders:** one per domain, each with `commands components events hooks models state utils`;
  cross-cutting `platform`, `ui`, `app`, `lexical` (the editor) and `i18n` (the fork's strings in
  `fork_locales/`). Shared types are in `fluxer_common/js/fluxer-schema` (Zod; also the source of the OpenAPI spec).

**Mobile layout** (`MobileLayout.enabled`) depends on the device, which Bowser reads from
`navigator.userAgent` (`platform/types/Platform.ts`); iPadOS, which claims to be a Mac, counts as a
tablet through `maxTouchPoints`.

| Device | Tyne | Upstream |
|---|---|---|
| Phone | always mobile | always mobile (user agent matches `iPad`, `iPhone`, `iPod` or `Android`) |
| Tablet | always mobile, iPadOS included | always mobile by the same match, except iPadOS, which reads as a Mac and goes by width |
| Anything else, the desktop app included | never mobile, at any width | by width, as for tablets here |

So a small window is not a phone here: to test mobile layout, use a phone user agent, as E2E's
`mobile-chromium` project does. The device class `mobile-layout` is on `<html>` before anything paints
(`MobileLayout`'s constructor, and `inline_scripts/boot-shell.js` for the loading skeleton). Upstream's
CSS switches to phone styles by window width in places; the fork's PostCSS plugin
(`scripts/build/postcss/fork-device-media.mjs`) moves each such rule under that class at build time,
from a catalogue that classifies every rule in a size media query (or a size query on upstream's
`app-viewport` container, the window in rem) as phone or desktop design
(`device`) or fitting a narrow window (`window`), and the `device-media` lint keeps it complete
(tyne-chat/tyne#1143). Mobile layout is a different code path, not a narrower page: a
message is edited in the channel composer, not an inline box.

**Narrow windows** keep the desktop UI, and the desktop app has no minimum window width (upstream's
is 800 px), so desktop UI has to fit any width by itself (tyne-chat/tyne#232). Dialogs are never
wider than the window (a fork block in `app/components/dialogs/Modal.module.css`), and a narrow
settings dialog shows its list of sections or the open section, not both
(`app/components/dialogs/shared/SettingsNarrowNav.tsx`); it opens on the list unless a section was
asked for, and the two tabs that replace the sidebar wide (channel Permissions, community Roles) take
upstream's phone list and editor narrow, the editor a level below with the path in the title. A narrow channel header keeps the name and
the sidebar toggle: its search box collapses to a magnifier and its actions move into a "More options"
menu (`channel/components/channel_header/HeaderOverflow.tsx`, tyne-chat/tyne#233). Desktop app zoom scales the root font size
(`ui/utils/AppZoomUtils.ts`): rem widths grow while the window's px stay the same, so a
`@media (min-width: …px)` rule ignores zoom. Decide layout on the element's own width in rem, with a
container query (as `persona/components/modals/PersonaEditModal.module.css` does) or by measuring it.

## The fork's features

### Personas

Several identities under one account. The pieces, end to end:

- **Server** (`api/persona/`, guide in its `AGENTS.md`): persona rows and settings in fork tables;
  routes under `/users/@me/personas`; the ownership check every path uses; `USER_PERSONA_*` and
  `GUILD_PERSONAS_DIRTY` events; PluralKit-compatible import and export.
- **Messages store only ids:** `persona_id` and `mention_personas` on `messages`, `persona_id` in
  `message_reactions`' key. The **`subprofile`** object clients draw is built from the current
  persona row on every read and dispatch, never stored. (Lit signals are the exception: each keeps
  the `user` and `subprofile` it was lit with.)
- **Mentions:** `<@user:persona>`, a fork form in the shared parser (`fluxer_common/js/fluxer-markdown-parser`).
  The messages service collects the pairs; the API stores them for search.
- **Gateway:** any event name passes (upstream's Gleam gateway has no table of names); personas in
  the reaction buffer (`session/fork_reaction_persona.gleam`) and in push notifications
  (`push/fork_push_personas.gleam`).
- **Web** (`features/persona/`, guide in its `AGENTS.md`): `PersonaStore` (own personas, which
  persona is selected, tag matching), the composer pill and picker, `PersonaTag`, profiles, settings,
  import and export. About 50 upstream components call into it: message rendering, sending,
  reactions, mentions, the emoji picker.
- **Mobile:** its own implementation in tyne-mobile, with the same API.

A message sent as a persona: the composer asks `PersonaStore` which persona the text goes out as
(a typed tag, or the selection for the channel) → the request carries `persona_id` → the API checks
the persona is the sender's own and stores the id → building the message adds `subprofile` from the
persona row → clients draw the persona's name and avatar, followed by a badge for the account (its
display tag, or its avatar).

### Signal bar

A row of emoji above the message box. A click lights a signal or turns it off, as the account or as
the persona the composer is writing as; a lit signal shows who lit it. There is one bar per
instance, edited in its home community, and switched on or off per channel. Server
`api/signal_bar/` (`/instance/signal-bar`, `/channels/:id/signals…`): the bar in upstream's
`instance_configuration` table, the per-channel switches in two fork tables, lit signals in Valkey
with time limits; events `SIGNAL_BAR_UPDATE` and `CHANNEL_SIGNAL_*`. Web `features/signal_bar/`
(`SignalBar.tsx` above every composer and above barriers). Doing something in a channel as another persona moves one's
own lit signals there to that persona (`SignalBarStore.affirmPersona`). The design all clients share
is in the server folder's `AGENTS.md`.

### Server commands

Slash commands a community defines (`/tuck`), usable by its members in its channels, in other
communities' channels and in DMs. Server `api/guild_command/`: the server fills in the command's
Liquid template and posts an ordinary message through upstream's send path, which records the
command so messages carry a `command` field; fork tables, three fork permission bits, event
`GUILD_COMMANDS_UPDATE`. Web `features/guild_commands/`: the commands join the composer's `/` menu,
Enter runs `/name input` (`runForkGuildCommand` in `useTextareaSubmit.ts`), a chip after the
timestamp, and a Commands tab under Message Tools with a basic editor and a script editor. The
design, including the mobile part still to come, is `docs/design/server-commands.md`
(tyne-chat/tyne#246).

### Threads in DMs

DMs and group DMs hold threads as community channels do (tyne-chat/tyne#699). A DM thread is a
`PUBLIC_THREAD` whose parent is the DM, with no guild; who sees it follows the parent's recipients,
everyone in the DM follows a new thread, and a 1:1 DM has no moderator (a group DM's owner moderates).
`fluxer_common/js/fluxer-constants/src/ForkDmThreadConstants.ts` puts DMs first in `TEXT_THREAD_PARENT_CHANNEL_TYPES`;
server `api/channel/services/thread/ForkDmThread*.ts` and `api/read_state/ForkDmThreadReadStates.ts`
stand in for the guild where upstream's thread code needs one (thread tables store `guild_id` 0); every
event about a DM thread goes to each recipient wrapped as `FORK_DM_THREAD_EVENT`, and READY carries
`fork_dm_threads`, so older apps never see them; REST keeps thread chips and starter messages in DMs
only for apps that send the client feature `fork_dm_threads`. Pushes go through the gateway's DM path
(`fork/dm_thread_presence.gleam`, `fork/dm_thread_push.gleam`) with `fork_thread_id`; reading, buffering,
the outbox and their tags go by the thread.
Web `features/threads/fork/`: the envelope, READY, an account's DM threads kept across a warm account switch
on the desktop (`ForkDmThreadAccounts.ts`), the DM views and breadcrumb, and the marks of thread news (Threads
button, chip, list, DM row). Who may
start one: the API setting `TYNE_DM_THREADS`. Design: the mockups doc linked from the issue.

### Other

- Desktop (`fluxer_desktop/AGENTS.md`): built as Tyne with its own IDs and `tyne://`; extra app
  windows (end of `src/main/Window.ts`); updates from this repository's GitHub releases
  (`ShellDownloadFormats.ts`, `ForkShellUpdate.ts`), built by `fork-desktop-release.yaml`, and
  installed only if the release's signed checksums list them (`ForkReleaseSignature.ts`). Each
  release carries the web app of its commit.
- Getting the apps: `/download/<target>` (`windows`, `mac`, `linux-deb`, `linux-rpm`,
  `linux-appimage`, `android`) is a fixed link the app proxy redirects to the newest release's file
  on GitHub, looked up at most every 10 minutes (`fluxer_app_proxy/src/routes/fork_downloads.rs`).
  The web app's public `/download` page (`fluxer_app/src/features/app_download/`, added to both root
  route trees in `RouterRoutes.ts` and `AuthRootRoutes.tsx`, and to upstream's list of pages that
  need no gateway connection, `StandaloneRoutes.ts`) offers the visitor's platform first, with
  install steps for unsigned Windows and un-notarized macOS builds. The same "Get the Tyne app"
  panel sits below the sign-in card on the login, register and invite pages (one line in
  `AuthLayout.tsx`) and in the dialog the sidebar's download button opens (`DownloadButton.tsx`);
  upstream's `DESKTOP_DOWNLOAD_URL` points at the page. The iPhone link waits for a public
  TestFlight link (`IOS_TESTFLIGHT_URL` in `utils/AppDownloadPlatform.ts`; tyne-chat/tyne#242).
- Community creation: the web app hides it from accounts the API would refuse, by evaluating
  upstream's rule itself (`fluxer_common/js/fluxer-limits/src/ForkCommunityCreation.ts`); the API test
  `ForkCommunityCreationClientRule.test.ts` checks that the two agree.
- Discord import placeholders: accounts a Discord import makes for people not on Tyne carry the
  imported flag (`fluxer_api/src/api/user/ForkImportedAccounts.ts`). Nobody uses them: their profiles
  show an "Imported" tag and no Message, and instead offer Open DM for the viewer's imported
  conversation with them when there is one (`GET /users/@me/imported-conversations/:user_id`; web
  `features/user/state/ForkImportedConversations.ts`, phone `imported_conversation_provider.dart`;
  tyne-chat/tyne#696), which `POST /users/@me/channels` reopens and no other DM with them. When the
  person joins, an import run hands the placeholder to their account
  (`fluxer_api/src/api/discord_import/ImportClaim.ts`; tyne-chat/tyne#1356): its DMs become theirs,
  merged into the DM they already have with that person if there is one, whatever else names it names
  them, and the placeholder is deleted.
- Link colours: on the web and desktop, links and mentions keep upstream's link colours, not the
  instance's brand colour that upstream gives them (`features/theme/styles/ForkLinkColors.css`,
  imported in `fluxer_app/src/index.tsx` after the generated colour system; tyne-chat/tyne#230).
- Issue shorthands: `tyne/101` and `tyne-tools/14` link to the issue on GitHub, shown as typed. The
  shared parser makes the link in the trees the apps display and in its analysis
  (`fork_issue_links.rs`), the API unfurls `tyne/` ones from that analysis
  (`fluxer_api/src/api/utils/ForkIssueShorthands.ts`), and the web's plaintext keeps them as typed;
  `fluxer_common/js/fluxer-markdown-parser/AGENTS.md` has the rule (tyne-chat/tyne#235).
- The media proxy's memory: every native job reserves what its file will need and is held to it, the
  container's memory is shared out by one plan, and work that finds no room waits for its turn, small
  pictures and the steps of an upload before large ones, where upstream refuses it
  (`server/fork_memory_plan.rs`, `server/native_task_executor/fork_line.rs`,
  `media_process/fork_job_memory.rs`; `fluxer_media_proxy/AGENTS.md`; tyne-chat/tyne#885).
- Files that cannot have their metadata removed are not sent: the API asks a busy media proxy again for
  a while, and then refuses the message, naming the file, with `MEDIA_PROCESSING_BUSY` (send it again)
  or `ATTACHMENT_CANNOT_BE_PROCESSED` (this file never will), where upstream stores the file as it came
  (`fluxer_api/src/api/infrastructure/ForkMediaProxyUploads.ts`,
  `fluxer_api/src/api/channel/services/message/ForkAttachmentStrip.ts`). Types the proxy has no stripper
  for are stored as they came. What people upload to Favorites, and entrance sounds and soundboards,
  which upstream stores as they came, go the same way (`favorites/ForkFavoriteStrip.ts`,
  `infrastructure/ForkSoundStrip.ts`). The lint rule `api-file-store` lists every call in the API that
  writes a file to a bucket others can read, each with why nothing is left in it; a new one fails the
  lint until somebody has looked (`fluxer_app/scripts/fork-lint/passes/api-file-store.mjs`).
- MP3 repair: after the media proxy strips an MP3 upload's metadata, the fork clears the scale
  factors that granules without data claim, which make Chromium's MP3 decoder (Symphonia) drop the
  frame; FFmpeg decodes the result unchanged (`fluxer_media_proxy/src/media_process/fork_mp3_repair.rs`,
  called from `server/media_operations/strip.rs`; `examples/fork_mp3_repair.rs` repairs stored
  files; `fluxer_media_proxy/AGENTS.md`; tyne-chat/tyne#245).
- Animated AVIF uploads: before an attachment is read, an upload whose `ftyp` names the `avis`
  brand is converted by the media proxy (`POST /_fork/animated_avif_to_webp`) to an animated WebP,
  which replaces it and is handled like any other; the file name becomes `.webp`. libvips reads no
  animated AVIF, so such uploads were stored as plain files. One too long or too large to decode is
  refused (`ANIMATION_TOO_LARGE_TO_CONVERT`) (`fluxer_api/src/api/channel/services/message/ForkAnimatedAvifConversion.ts`,
  `fluxer_media_proxy/src/media_process/fork_animated_avif.rs`; `fluxer_media_proxy/AGENTS.md`;
  tyne-chat/tyne#854).
- Audio player: audio attachments play in the fork's player on every platform: the name (its
  extension always shown), a waveform that is also the seek bar, and the embedded cover, which opens
  in a viewer. At upload the API asks the media proxy (`POST /_fork/audio_extras`) for the cover and
  a voice-message-style waveform. It checks the cover like an image upload, stores it at
  `attachment-covers/<channel>/<attachment>` and flags the attachment `HAS_COVER` (`1 << 21`,
  `fluxer_common/js/fluxer-constants/src/ForkAttachmentConstants.ts`). `cover=1` on the attachment's signed URL
  serves the cover. The waveform is also stored as an object, for pasted links to the file: a link
  embed's audio gets the same flags (`infrastructure/ForkLinkedAudioExtras.ts`) and the apps load
  the waveform once with `waveform=1`. A favourite keeps both: a stored copy gets them copied
  with the file and loses them with it (hooks in `FavoritesService`), and a favourite sent again
  gets them, as an upload does (`processFavoriteItem`). An audio favourite in the Favorites grid
  shows its cover or else its waveform (`favorites/components/ForkFavoriteAudioTile.tsx`;
  tyne-chat/tyne#879). The strip retries without the cover when the container cannot hold one (WAV,
  AAC, Ogg). Files:
  `fluxer_api/src/api/channel/services/message/ForkAudioExtras.ts`,
  `fluxer_media_proxy/src/media_process/fork_audio_extras.rs`, web
  `features/channel/components/embeds/media/fork_audio/`, phone `attachment_audio_card_fork.dart`;
  `fluxer_media_proxy/AGENTS.md`; tyne-chat/tyne#873.
- Stored images: `?original=true` on an image asset makes the media proxy answer with the stored
  image itself rather than a resized copy (`fluxer_media_proxy/src/server/stored/fork_original_asset.rs`,
  called from `serve_asset_image`). The avatar and banner menus' "Copy URL" and "Open in browser"
  use it (`fluxer_app/src/features/user/utils/ForkOriginalImageUrl.ts`, called from upstream's
  `UserImageMenuItems.tsx`), and persona profiles have the same menus
  (`features/persona/utils/usePersonaImageMenus.tsx`; tyne-chat/tyne#471, #473).
- Animated emoji in step: on the web and desktop, animated custom emoji with the same loop length (a
  left and a right wing) always show the same frame, as on mobile, wherever upstream shows them:
  messages, reactions, the emoji picker, autocomplete, the composer, tooltips. Each loop length has
  one clock, started by the first such emoji shown and dropped when none is on screen; later ones
  join it at its current frame. A browser cannot pick the frame an `<img>` shows, so each emoji is
  fetched once and decoded with WebCodecs' `ImageDecoder` into its frames, at the size it is shown,
  and the clock's frame is drawn on a `<canvas>`. No upstream component changes for it: a listener on
  the document (`installForkSyncedEmoji`, called in `indexMain.tsx` next to upstream's
  `installImageRetention`) hears every `<img>` load, and for an animated custom emoji near the
  viewport puts the canvas right after the `<img>`, out of the flow, measured onto it. The `<img>`
  stays in the page, invisible, with its `src`, alt text, classes and events, so copying, menus,
  styles and layout are upstream's (`features/expressions/utils/ForkSyncedEmojiClock.ts`,
  `ForkSyncedEmojiFrames.ts`, `ForkSyncedEmojiPlayer.ts`, `ForkSyncedEmojiImages.ts`). Without
  `ImageDecoder` nothing happens (tyne-chat/tyne#612; mobile: #91).
- Instance mode: a Tyne server runs only in upstream's self-hosted mode, whoever hosts it. Upstream's
  hosted mode (`FLUXER_SELF_HOSTED=false`) is Fluxer's own service: Operator Pass and app-store billing on
  the server, and in the clients Fluxer's support address, status page, link hosts and artwork.
  `fluxer_api/src/Config.ts`, which the API, worker and migrations load, refuses it outside tests
  (`api/config/ForkSelfHostedMode.ts`, tyne-chat/tyne#1186). Code gated on "not self-hosted" therefore
  runs only on Fluxer's own instance, which the mobile app can reach, and the fork-lint catalogues
  review such findings as benign.
- Two-factor secrets: backup codes are stored only as argon2id hashes with a pepper, and TOTP secrets
  encrypted with AES-256-GCM, both keyed from one master key outside the database
  (`api/auth/ForkMfaSecrets.ts`; production reads it only from `FLUXER_MFA_SECRETS_KEY_FILE`, other
  environments fall back to a committed development key). Codes are shown once, when issued; every
  issuance replaces the set; the email routes to the codes are removed (`ForkBackupCodes.ts`). In
  production the API and worker refuse to start until the one-off conversion
  (`fluxer_api/src/ForkConvertMfaSecretsEntrypoint.ts`, run with both stopped) has recorded the key's
  check value and finished (`ForkMfaStartupCheck.ts`).
- Branding, the end-to-end suite in `e2e/`, and data migrations in `fluxer_api/scripts/migrate_*.ts`.

## Building, testing and running

- The dev stack is described in `AGENTS.md` ("Development environment"); the checks to run before
  committing are in `CHECKS.md`.
- Upstream's CI (`.github/workflows/tests.yaml`, `validate.yaml`) runs on pull requests and on pushes
  to `main`, not on pushes to `tyne`: the checks in `AGENTS.md` and the nightly rebase's gate are
  what hold the fork. `nightly-rebase.yaml` (on the `automation` branch) does the rebase;
  `fork-desktop-release.yaml` publishes the desktop app.
- Upstream publishes the single image as `ghcr.io/fluxerapp/fluxer` (`release-image-set.yaml`) and
  each part's image as `ghcr.io/fluxerapp/fluxer-<part>` (`build-<part>.yaml`), all started by hand.
- `fluxer_api/scripts/migrate_*.ts` are one-off data migrations for existing instances, run by hand
  and not part of start-up; read one before running it.

## Glossary

- **guild = community:** the code and API say guild, the UI says community.
- **persona, subprofile, root:** the stored identity; the copy of it the API builds into messages,
  reactions and typing on every read; the account itself.
- **svc:** `fluxer_svc` is the library the Rust services share. **Router, shard:** svc routing,
  unrelated to the web router, gateway bot shards or the gateway's `*_manager_shard_*` partitions.
- **Proxy:** the edge (Caddy), app, static and media proxies, the dev proxy, the upload relay. A
  "proxy tag" or "proxied message" is PluralKit's sense: sending as a persona.
- **Worker:** the API worker, the web service worker, or a gateway worker pool.
- **KV:** the Postgres table, Valkey, or NATS KV. **RPC:** NATS `rpc.gateway.*`, HTTP
  `/internal/rpc`, and `svc.*` are three different mechanisms.
- **Session:** a login session (a token), or a gateway session (resumable WebSocket state).
- **Fluxer, Tyne:** upstream, the fork. Folders keep their `fluxer_*` names.

## Folder guides

These folders have an `AGENTS.md` with their design and traps; read it before changing code under
the folder. A new folder guide is added to this list in the same commit.

- `fluxer_api/AGENTS.md`: the API and worker: how a route is put together, where fork code hooks in,
  and how to test in its shared test runtime.
- `fluxer_api/src/api/channel/AGENTS.md`: channels and messages on the server, and where personas
  enter them.
- `fluxer_api/src/api/persona/AGENTS.md`: personas on the server.
- `fluxer_api/src/api/guild_command/AGENTS.md`: server commands on the server: the run flow, the
  template engine's locks, `command` on messages.
- `fluxer_api/src/api/signal_bar/AGENTS.md`: the signal bar on the server, and the design its
  clients share.
- `fluxer_app/src/features/channel/AGENTS.md`: the channel view in the web app: views, message rows,
  composer, search.
- `fluxer_app/src/features/guild_commands/AGENTS.md`: server commands in the web app: the store and
  its requests, running from the composer, the chip.
- `fluxer_app/src/features/lexical/AGENTS.md`: the web message editor (Lexical): what is sent,
  pills, persona mentions.
- `fluxer_app/src/features/messaging/AGENTS.md`: messages in the web app: the store, sending,
  reactions, uploads.
- `fluxer_app/src/features/persona/AGENTS.md`: personas in the web app.
- `fluxer_app/src/features/signal_bar/AGENTS.md`: the signal bar in the web app.
- `fluxer_desktop/AGENTS.md`: the desktop app: its processes and IPC, Tyne's identity, extra
  windows, updates and releases, native add-ons.
- `fluxer_gateway/AGENTS.md`: the Gleam gateway: where things are, how events reach sessions,
  resume, passive sessions, upstream's handoff, Gleam traps, and the fork's hooks and tests.
- `fluxer_media_proxy/AGENTS.md`: the media proxy: its routes, how uploads are stripped, the MP3
  repair, and where fork code goes in its crate.
- `fluxer_messages/AGENTS.md`: the service that builds message objects and extracts mentions, and
  the persona fields it passes on.
- `fluxer_common/js/fluxer-markdown-parser/AGENTS.md`: the markdown parser shared by the web app, the server and the
  mobile app, its two output formats, the persona mention and the issue shorthands.
- `fluxer_common/js/fluxer-schema/AGENTS.md`: the shared Zod schemas behind the OpenAPI spec and the Dart SDK, and
  the synced-preferences protobuf.

## Design documents

`docs/design/` holds designs for fork features before they are built: what people will see, the
decisions taken and where the code will go. Its `README.md` lists them with their issues and
status. A design is a plan; once a feature is built, what stays true moves into the folder guides
and this file.
