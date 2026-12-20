# Personas on the server

This folder is the server half of personas: several identities under one account (see "Personas" in
the root `AGENTS.md`). It owns the persona rows and the account's persona settings, the routes under
`/users/@me/personas`, the lookups other people make, the gateway events that keep clients in step,
and the ownership check every other path uses. The whole folder is the fork's: upstream never
touches it, so changes here cannot conflict. Its hooks into upstream files are listed at the end
and follow the placement rules in the root `AGENTS.md`.

## Where things are

| Concern | File |
|---|---|
| Routes, OAuth scopes | `PersonaController.ts` (registered in the fork block of `app/ControllerRegistry.ts`) |
| Rules, settings, events | `PersonaService.ts` |
| Rows | `PersonaRepository.ts` (behind `IPersonaRepository.ts`), plus `PersonaChannelStateStore.ts`, `ThreadOwnerPersonaStore.ts`, `PersonaImageSourceStore.ts`, `PersonaGroupStore.ts`, `PersonaBlockStore.ts` |
| New persona IDs | `PersonaIdGenerator.ts` |
| The three response shapes | `models/Persona.ts` (outside this folder) |
| Which persona a request names, and whether the caller owns it | `PersonaOwnership.ts` |
| A new message sent as whoever is selected (`use_persona_selection`) | `PersonaSelection.ts` |
| An edit that changes only the persona, allowed on a forward too (tyne-chat/tyne#817) | `PersonaOnlyEdit.ts` |
| Who is typing as whom | `TypingPersona.ts` |
| Image import from links | `PersonaAvatarImporter.ts`; the upload and link routes are in `user/controllers/UserAccountController.ts` |
| Deleting the images with the account | `PersonaImageDeletion.ts`, called from `UserDeletionService` |
| Keeping the images when the account's own picture changes | `PersonaAssetReferences.ts`, asked by upstream's `worker/tasks/ProcessAssetDeletionQueue.ts` |
| Export zip | `PersonaExportService.ts`, with the PluralKit mapping in `fluxer_common/js/fluxer-schema/src/domains/persona/PluralKitFormat.ts` |
| Reviewed import: classifying a file's members | `PersonaImportPlanner.ts` (pure), called by `PersonaService.previewImport`; `applyImport` writes the actions |
| How tags compare | `PersonaTagKeys.ts` (trimmed, case-sensitive), shared by the service and the planner |
| Persona mentions on message rows | `MessagePersonaMentions.ts` |
| Old settings bytes | `RetiredSyncedPreferenceFields.ts` (a workaround; removal is tyne-chat/tyne#127) |
| Request and response schemas | `fluxer_common/js/fluxer-schema/src/domains/persona/` |
| The `subprofile` object on messages | `channel/services/message/MessageResponseDataService.ts` |
| Account deletion | the fork block in `user/services/UserDeletionService.ts` |

## Rules that hold everywhere

- **Messages store an id, not a copy.** A message, reaction, thread or typing event carries only
  `persona_id`. The `subprofile` object clients draw is built from the current persona row every
  time a message is read or dispatched (`hydratePersonas` in `MessageResponseDataService`), so a
  renamed persona shows its new name on old messages. Never store persona fields on a message; add
  them to the persona and to `toSubprofileResponse` in `models/Persona.ts`.
- **A persona id is unique only within its account.** Look personas up by (user, persona): batch
  results are keyed by `personaLookupKey(userId, personaId)`, never by the persona id alone.
  New ids come from `PersonaIdGenerator.ts`: the 22 low bits are random, and each id has a
  millisecond of its own, so ids sort in the order personas were made (the export relies on it).
  Keep both; never make persona ids with `generateSnowflake`.
- **Ownership is checked in one place, with three exceptions.** A request names its persona through
  `requestedPersonaId` (`undefined`: the request says nothing; `null`: the account itself; an id).
  `resolveOwnedPersona` then accepts only a numeric id of the caller's own, live persona, and answers
  `UNKNOWN_PERSONA` otherwise. Send, edit, threads, forum posts and typing use these two. Reactions
  (`MessageReactionService.addReaction`), the signal bar (`SignalBarService`) and the channel
  selection (`PersonaService`) repeat the check inline: change all of them together. The reaction
  check runs only when `MessageReactionService` was given a persona repository; unlike send and edit
  it has no fallback to `getPersonaRepository()`.
- **The server stores the selection and applies it only when asked.** Which persona a user has
  selected, globally or per channel, is kept for their clients, which decide a message's persona
  themselves: a request without `persona_id` is sent as the account. The one exception is a new
  message with `use_persona_selection` and no `persona_id`, for senders that cannot see the
  selection (notification replies, tyne-chat/tyne#343): `PersonaSelection.ts` decides by the
  clients' rule (the channel's selection with the per-channel scope, else the latched persona, and a
  tag in the text first, through the shared `matchPersona`) and takes the tag out of the content. It
  changes nothing: the unlatch escape only sends as the account, and "last" mode does not move.
- **Deletion is soft.** `delete` stamps `deleted_at`. `findById`, `findByUserId` and `count` skip
  deleted rows, so a deletion frees the 250-persona cap, the tags and the signature emojis.
  `findByUserAndPersonaIds`, which hydration uses, does not skip them, so old messages keep showing
  the persona. Rows are removed only when the account is deleted. A deleted persona can come back as
  itself: `restorePersona` (Settings) and the import's `restore` action clear `deleted_at` on the same
  row (`writeImport`'s `restore` step), leaving off tags and signature emojis another persona holds
  by then. Its image sources stay through the deletion, so a restored persona's pictures still
  compare at the next import.
- **Private hides the profile, not the identity.** Visibility is `public`, `unlisted` (the default)
  or `private`. A private persona still speaks: its name and avatar appear on its messages,
  reactions, typing and signals, and in `mention_personas`. Only its profile (bio, banner, pronouns,
  profile card) is withheld: `GET /users/:id/personas/:pid` answers 403 `PRIVATE_PERSONA`, not 404,
  because the asker has already seen the persona on a message. Other people's lookups also pass
  upstream's `validateProfileAccess` first.
- **Bots read the card and nothing else** (tyne-chat/tyne#1050). `GET /users/:id/personas/:pid` is
  the one persona route open to bot tokens, under the same rules as for members (the profile check,
  private refused), so a bot sees what clicking the persona's avatar shows. Every other persona route
  is `DefaultUserOnly`; bearer tokens are refused by `LoginRequired` as usual
  (`tests/PersonaCardBots.test.ts`).
- **Suggestions follow the mention setting, not visibility** (tyne-chat/tyne#652). `mentionable_by`
  (`everyone`, `self`, `nobody`) decides who gets a persona in the mention route
  (`getChannelPersonaMentions`), which also feeds both clients' `from:`/`mentions:` suggestions:
  another account's persona only for `everyone`, one's own unless `nobody`. It is a convenience
  setting for copies of other people's personas, not a privacy one: it changes nothing a message,
  the profile or the gallery shows, and a typed `<@user:persona>` still works. Stored null (rows
  from before, and every persona until its owner picks a value) follows visibility through
  `effectiveMentionableBy` in `@fluxer/schema` (private: `self`, otherwise `everyone`), so "make
  private" keeps hiding an untouched persona; `Persona.storedMentionableBy` is what is stored and
  written back, `mentionableBy` the effective value. Mention suggestions always carry `bio: null`
  and `banner_hash: null` (clients do not show them there), and a private persona offered to
  everyone also hides `pronouns` from anyone other than its owner. Full usage counters
  (`use_count`, `last_used_at_ms`) and recency ranking apply only to the caller's own personas;
  other accounts' personas always carry `last_used_at_ms: null` and a quantized 4-tier ranking
  weight in `use_count` (`coarsePersonaUseCountTier`: `0` → `0`, `1–9` → `1`, `10–99` → `3`, `100+`
  → `10`), used for both server sorting/`limit` truncation and client ranking among personas without
  local in-channel message recency — keeping common variants above rare ones without exposing exact
  counts, timestamps, or fine-grained cross-user ordering. Clients take other accounts' personas
  only from the route, never from messages they have loaded, so the setting applies in one place.
- **Knowing a persona's ID entitles anyone signed in to what a message from it shows**, whatever
  its visibility: `POST /personas/lookup` takes up to 100 `{user_id, persona_id}` pairs and returns
  `toSubprofileResponse` with the owner (`lookupPersonas`), deleted personas included. That shape
  carries nothing of the profile, pronouns included. An ID is only learned from something already
  seen, so no event names a private persona: `GUILD_PERSONAS_DIRTY` carries only the account for it,
  and clients that show its personas fetch them again by ID (tyne-tools#7). Public and unlisted
  personas still travel with the event for clients released before the lookup (tyne-chat/tyne#206).
- **Every image is stored here, never linked.** A persona's avatar and banner and the account's
  display tag icon are hashes of images this instance stores under the account (`avatars/<user
  id>/`, `banners/<user id>/`); clients build the address from the media endpoint, the owner's id
  and the hash. The schemas accept only `PERSONA_ASSET_HASH_PATTERN`, and images given as links are
  fetched into storage first (below). The tag icon links stored before the route checked were
  migrated to hashes once. As a backstop, values read from storage pass through
  `personaAssetHashOrNull` (in the `Persona` constructor for avatars and banners, in
  `PersonaRepository` for the tag icon), which drops anything that is not a hash, and the response
  schemas declare the pattern, so dev and tests fail on a response that breaks it. The clients
  turn a hash into an address only through helpers that refuse anything else. A link stored and
  shown would tell its server who reads the account's messages.
- **A picture under the account's keys survives only if the deletion queue knows of it.** When the
  account's own avatar or banner changes, upstream's asset deletion queue deletes the old key after
  checking only the account's row. `PersonaAssetReferences.ts` (one call in upstream's check)
  keeps it while a persona, deleted ones included, or the display tag icon uses it
  (tyne-chat/tyne#377). New code that stores pictures there (a gallery, say) teaches that file
  where it keeps the hash, then lists itself in `ACCOUNT_KEY_PICTURE_STORES`
  (`fluxer_app/scripts/fork-lint/passes/backend-desktop-roadmap.mjs`): `api-persona-and-message-hygiene`
  reports a fork `prepareAssetUpload({entityType: 'user'})` outside that list.
- **Aliases are for finding, never for showing** (tyne-chat/tyne#707). `aliases` (a JSON list in
  the row, up to 10, stored trimmed and without repeats) come with the owner's, the public and the
  persona-mention shapes, and the mention route's `q` matches them (`PersonaNameSearch.ts`), but
  never with `toSubprofileResponse`: messages do not carry them. Each is checked against the profile
  blocklist as a name. PluralKit has no aliases, so the export keeps them in `tyne.json`. A request
  that leaves `aliases` out keeps the stored ones (an empty list clears them): clients from before
  aliases send none, and keep what is stored, on edits and imports alike.
- **Counters and other concurrent fields need partial writes.** `update` and `recordUsage` write
  every other column from a read made earlier, so two concurrent edits can revert each other. An
  `upsertAll` row with columns missing becomes a partial update; use that for new counters.

## Blocked personas

A user can block one persona of another account (tyne-chat/tyne#921) without blocking the account.
The server only keeps the list (`PersonaBlockStore.ts`, one row per block, so two blocks at the same
moment cannot undo each other) and tells the user's own sessions; nothing else on the server reads
it. The clients collapse the blocked persona's messages, or hide them with the setting that hides
blocked accounts' messages, exactly as for a blocked account, and change nothing else: the persona
still shows in lists, mentions, reactions and typing, and its owner is not told. One's own persona is
refused, and so is an id that names no persona; a deleted persona can be blocked, since its old
messages still show it. Up to 1000 per account (`PERSONA_BLOCKS_MAX`).

## Data

The tables are declared in the `// Fork: this fork's tables` block at the end of `api/Tables.ts`,
with their types in `database/types/PersonaTypes.ts`. Like every table here, they are rows of the
single Postgres key/value table.

| Table | Key | Holds |
|---|---|---|
| `personas` | (user_id, persona_id) | profile fields, `aliases` among them; tags and signature emojis as JSON strings; usage counters; `visibility`; `mentionable_by` (null follows visibility); `external_uuid` (the PluralKit member id); `deleted_at` |
| `user_persona_settings` | user_id | mode (`manual` or `last`), scope (`global` or `channel`), the selected persona and whether it is latched, the account-wide display tag, `multi_persona_reactions` (several identities may react with one emoji; a row without it means on) |
| `persona_channel_states` | (user_id, channel_id) | the per-channel selection; no row means the account |
| `thread_owner_personas`, `thread_owner_personas_by_user` | thread_id; (user_id, thread_id) | which persona started a thread; the by-user row is written first, so account deletion finds it |
| `persona_image_sources` | (user_id, persona_id) | the PluralKit link an image came from, and the hash it produced; only the export reads it |
| `persona_blocks` | (user_id, target_user_id, target_persona_id) | another account's persona the user blocked (tyne-chat/tyne#921), with when; only the user who blocked reads it |
| `persona_groups` | (user_id, group_id) | a group of the account's personas (tyne-chat/tyne#829): its name and its members as a JSON list of persona ids, in the order they were added |

The persona columns on upstream's tables (`persona_id` and `mention_personas` on `messages`,
`persona_id` in the key of `message_reactions`) are the one exception to "fork data in fork tables";
see the root `AGENTS.md`.

Limits: 250 live personas per account, 5 tags per persona (unique across the account's live
personas), 10,000 signature emojis per persona (unique across personas), 10 aliases per persona of
100 characters each, 250 persona groups per account (PluralKit's default).

**Persona groups** (tyne-chat/tyne#829) sort the account's personas, as PluralKit's groups sort
members; a persona can be in any number of them. They are private: only the owner lists them, and no
event about them reaches anyone else. The members live on the group's row, so putting thirty personas
in a group is one write and editing a persona never touches its groups. A deleted persona stays in
its groups, so restoring it puts it back; the clients show only live personas. Adding checks that each
persona is the caller's and live (`liveByIds`); taking out accepts any id. Group ids come from the
persona id generator, so groups list in the order they were made. Folding a group is the clients'
own, per device, and never reaches the server. Not built yet: order, colour, icon, description,
groups others can see, and the PluralKit import and export of `groups` (the issue has the design).

## Routes and OAuth

- `@me` routes: list and create, `/:persona_id`, `/import`, `/import/preview`, `/import/apply`,
  `/deleted`, `/deleted/:persona_id/restore`, `/visibility`, `/mentions`, `/bulk-delete`, `/settings`,
  `/channel-states[/:channel_id]`, `/groups`, `/groups/members`, `/groups/:group_id`,
  `/blocks`, `/blocks/:user_id/:persona_id` (PUT blocks, DELETE unblocks), `/export`,
  `/import-image`. Restore lives under `/deleted` because the
  OpenAPI check refuses `/{persona_id}/restore` as ambiguous with `/channel-states/{channel_id}`.
- `/visibility` and `/mentions` (PATCH) and `/bulk-delete` (POST) change or delete many personas in one write
  (tyne-chat/tyne#542), through `writeImport` like the import: all or nothing (`liveByIds` refuses a
  persona that is not the caller's and live), the whole list to the account's sessions and one
  `GUILD_PERSONAS_DIRTY` per community, never one per persona. A bulk delete clears what deleting
  each would (`planRetirement`, shared with the import's `replace`). Each visibility or mention
  entry names its own value (a mention entry may be null), so an undo is one request. Other people's: `/users/:user_id/personas`
  and `/users/:user_id/personas/:persona_id`.
- `/users/:user_id/personas` feeds the Personas tab, sheet and pill (tyne-chat/tyne#189): the
  account's display tag and its public personas, the most used first, also for the owner. The order
  is the only thing it gives away of the usage counters; never add `use_count` or `last_used_at_ms`
  to it, since for a system they would show who is fronting. One's own unlisted and private
  personas come from the `@me` list.
- **Route order:** a new literal path (`/users/@me/personas/<word>`) must be registered before
  `/:persona_id`, or the parameter route takes it.
- **OAuth:** the `@me` routes check `personas.read` or `personas.write` with
  `requireOAuth2ScopeForBearer`. A route without that call refuses bearer tokens, whatever its
  OpenAPI block says.
- **Schemas:** a change to `PersonaApiSchemas.ts` needs `pnpm openapi:generate`, then a regeneration
  of the Dart SDK for the mobile app (root `AGENTS.md`, "Generated code").

## Events

| Event | Sent to | When |
|---|---|---|
| `USER_PERSONA_CREATE`, `_UPDATE`, `_DELETE` | the account's own sessions | each write |
| `USER_PERSONAS_UPDATE` | own sessions | after a bulk import (the whole list) |
| `USER_PERSONA_SETTINGS_UPDATE` | own sessions | a settings save |
| `USER_PERSONA_CHANNEL_STATE_UPDATE` | own sessions only, on purpose | a per-channel selection |
| `USER_PERSONA_GROUPS_UPDATE` | own sessions only, on purpose | every change to the groups (the whole list) |
| `USER_PERSONA_BLOCKS_UPDATE` | own sessions only, on purpose | every block and unblock (the whole list) |
| `GUILD_PERSONAS_DIRTY` | every guild the account is in, plus each DM and group-DM recipient | create (public, or offered to everyone in suggestions, only), every update and delete, a bulk import, a display-tag change; carries the persona only when it is public or unlisted |

- `GUILD_PERSONAS_DIRTY` costs one gateway RPC per guild and per DM partner for every persona edit.
  Keep it off paths that run often.
- **Adding an event:** add the name to `constants/Gateway.ts` and document it in `fluxer_docs`
  (`gateway/events.md`; nothing checks that since upstream dropped the docs verifier). The gateway
  takes any name of capitals, digits and underscores, so it needs no change, except that a
  community event needs a decision on channel scope and passive sessions (`fork/events.gleam`,
  `fluxer_gateway/AGENTS.md`, "How an event reaches a session").

## Import, export and images

- **Reviewed import** (tyne-chat/tyne#243; the design is tyne-tools `notes/persona-import-redesign.md`):
  `POST /import/preview` classifies each member against the live and deleted personas and changes
  nothing (`PersonaImportPlanner`): identity is the member's id, never the name; then name and tag,
  one to one; then name or tag (can't tell); then tags held elsewhere or shared by two members; else
  new. Pictures compare exactly, by hash: the stored copy's, own media's, a recorded image source's,
  or the hash a Tyne media link names (on any instance, since the link converts the format,
  tyne-chat/tyne#572); otherwise `not_compared`, which never makes a persona "differs". `POST
  /import/apply` takes actions (`add`, `link`, `restore`, `use_file`), re-checks tags, emojis and the
  cap on the end state, and writes one batch; nothing is deleted. `link` writes only `external_uuid`;
  `use_file` connects the persona too if it was not (tyne-chat/tyne#573), on a deleted persona
  brings it back with the file's details in the same write (#574), and never changes
  visibility or the mention setting, nor signature emojis or tag matching from a PluralKit file. An
  `add` from a Tyne zip keeps the mention setting `tyne.json` carries. Connecting a persona to a
  member unlinks any other persona linked to it (duplicates, #571), unless an action of its own
  connects it (one of two duplicates given to another member, #575). Two actions naming one persona,
  or connecting one member, answer `PERSONA_IMPORT_CONFLICT`.
- **Older import**, kept for desktop apps that have not updated: the client reads a PluralKit export
  or a Tyne zip, sends the images first, then the
  whole file in one `POST /import` (at most 250 personas, the account's limit). `importPersonas`
  matches an existing persona by `external_uuid` or by its own id, so re-importing an export updates
  it. It is all or nothing: everything is checked before anything is written, and
  `IPersonaRepository.writeImport` writes the personas, their image sources and any settings or
  channel selections that change as one atomic batch (one transaction on Postgres). With
  `?replace=true` that batch also soft-deletes every live persona, so "Replace all" keeps them if the
  import is refused (tyne-chat/tyne#359); events go out only after it is written. A new write that
  has to go with an import joins that batch, through `alongside`. The zip's tag icon is stored the
  same way as the images, through `/import-image` or, for an older export's `tag_icon_url`, the batch
  link import; the settings then get its hash, in a request of their own after the import.
- **Image sources are a record, not images.** `persona_image_sources` keeps the PluralKit link each
  imported image came from. A link there is never sent to a client, in a response or an event, and
  never used as an image address; the one place it leaves the server is the account's own export,
  in `pluralkit.json`, so PluralKit keeps its links. The import preview reads them only to compare
  pictures, and answers with hashes, never links. Keep `loadPersonaImageSources` out of every other
  path.
- **Images from links** (`PersonaAvatarImporter`): the fetch goes through the media proxy, which
  enforces the network policy (public addresses only, redirects checked hop by hop, a size cap).
  This code refuses only non-http(s) links, links with credentials and links on the media
  endpoint's own host. All three image routes share one quota (2,500 per 10 minutes); a batch runs
  one at a time per account, under a Valkey lock.
- **Export:** `GET /export` streams a zip: the images and the tag icon as files, a README,
  `pluralkit.json` (PluralKit v2) and `tyne.json`. An image that has not changed since it was
  imported links back to its PluralKit source in `pluralkit.json`. Exports no longer write
  `tag_icon_url`; the import still reads it from older files.

## Mentions for search

`withMentionedPersonas` runs on every write of a message row (called from
`MessageRepository.upsertMessage`). When the content and `mention_users` are unchanged it keeps the
stored value, and it calls the messages service's parser only for a text that has `mention_users`
and looks like `<@id:id>`. It keeps a `<@user:persona>` pair only when its account is in
`mention_users`, so `allowed_mentions` applies.
If the parser fails the message is still written, without its persona mentions. Search indexes
`personaId` and `mentionedPersonaIds` (`search/message/PersonaMessageSearch.ts`).

## Account deletion

`UserDeletionService` gives each persona, deleted ones included, a new id with a "Deleted Persona"
row under the deleted user's id, rewrites the messages to that mapping, deletes and purges the
images (persona avatars and banners and the tag icon, `PersonaImageDeletion.ts`), then hard-deletes
every persona row, setting and fork-table row.

## Known gaps

- Removing a reaction without `persona_id` removes the account's persona reactions too
  (tyne-chat/tyne#123).
- Persona edits and deletions reach every mutual guild whatever the persona's visibility.
- Persona images share the account's `avatars/<user id>/` prefix, and deletion purges only the
  current hashes: an image a persona or the tag icon used before is left in storage.

## Where this code hooks into upstream files

- Wiring: `app/ControllerRegistry.ts`, `api/Tables.ts`, `ServiceMiddleware.ts`,
  `ServiceSingletons.ts`, `GuildStackServiceFactory.ts`, `WorkerDependencies.ts`, `HonoEnv.ts`.
- One-line hand-overs: `MessageRepository.upsertMessage`, `UserAccountSettingsService`,
  `ThreadRepository`, `MessageReadStateService`, `ProcessAssetDeletionQueue.isQueuedAssetStillCurrent`.
- Inside upstream lists, without a marker: the event names in `constants/Gateway.ts`, error codes in
  `ApiErrorCodes.ts` and `ErrorCodeMappings.ts`, one entry in `UserRateLimitConfig.ts`, the scopes in
  `OAuth2Constants.ts`.
- The largest blocks: about 240 lines of image routes inside `UserAccountController`, and the
  persona part of `UserDeletionService` (its image deletion has moved to `PersonaImageDeletion.ts`).
  Move code out of these when you touch it, not into them.

## Tests

- `persona/tests/` uses `createApiTestHarness` (in-memory database, a gateway with spies, in-memory
  search): no network needed. `PersonaService.test.ts`, `PersonaErrors.test.ts` and
  `MessagePersonaMentions.test.ts` are unit tests with mocks.
- `PersonaTagIcon.test.ts` covers the tag icon rule (route, rows holding a link, messages) and
  `PersonaImageDeletion.test.ts` the image deletion, and `worker/tests/ProcessAssetDeletionQueuePersona.test.ts`
  the images kept when the account's picture changes. `PersonaImportAtomic.test.ts` covers the
  all-or-nothing import, with a failing batch injected; the in-memory database does not roll back,
  so it proves that nothing is written outside the batch, not the transaction itself.
- Elsewhere: `user/tests/PersonaAvatarUpload.test.ts` and `PersonaAccountDeletionCompliance.test.ts`,
  `channel/tests/` (`MessagePersona*`, `ChannelPersonaMentions`, `MessageReactionPersona`),
  `search/message/PersonaMessageSearch.test.ts`, the schema package's tests, and the end-to-end specs
  `e2e/web/*/persona-*.spec.ts`.
- Not covered: that a private persona stays out of the payloads it should not be in.
- Before committing, run the full list in `CHECKS.md`: a persona
  change counts as one that touches personas.
