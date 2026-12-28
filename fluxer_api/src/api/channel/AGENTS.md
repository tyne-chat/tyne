# Channels and messages on the server

The API's channel domain: the `/channels/...` routes (messages, reactions, pins, typing, uploads,
threads and forums, calls, settings) and the services that check access, write rows and send gateway
events. It is upstream's design, and code upstream changes often. The fork threads personas through
it: a message, reaction or thread stores only a persona id, checked on the way in, and the API builds
`subprofile` and `mention_personas` on the way out. The persona rules are in `../persona/AGENTS.md`.

## Where things are

| Concern | File |
|---|---|
| Routes | `controllers/`: `MessageController` (messages, typing), `MessageInteractionController` (reactions, pins), `ThreadController`, `ForumController` and others |
| Route request → response | `services/message/MessageRequestService.ts` |
| Facades | `services/ChannelService.ts`, `services/MessageService.ts` (`send`, `edit`, `deletion`, `retrieval`, …) |
| Access | `services/BaseChannelAuthService.ts` (`getChannelAuthenticated`) |
| Send, edit, delete | `services/message/MessageSendService.ts`, `MessageEditService.ts`, `MessageDeleteService.ts` |
| Row writes | `services/message/MessagePersistenceService.ts` → `repositories/MessageRepository.ts` |
| Rewriting a message | `services/message/MessageWriteLock.ts` (`withFreshMessage`); `ForkLockedMessageRewrite.ts` (`rewriteMessageLocked`) where no lock is at hand |
| Message JSON, persona hydration | `services/message/MessageResponseDataService.ts` (the `svc.messages` client) |
| Events | `services/message/MessageGatewayDispatch.ts`, `services/ChannelGatewayDispatch.ts` |
| Reactions | `services/interaction/MessageReactionService.ts`, `repositories/MessageInteractionRepository.ts` |
| Pins, typing | `services/interaction/MessagePinService.ts`, `MessageReadStateService.ts` |
| Uploads | `services/AttachmentUploadService.ts`, `services/message/AttachmentProcessingService.ts`; the fork converts animated AVIF uploads to animated WebP first (`services/message/ForkAnimatedAvifConversion.ts`, tyne-chat/tyne#854) |
| Threads, forums | `services/thread/`, `repositories/ThreadRepository.ts` |
| Persona mention candidates (fork) | `controllers/ChannelPersonaMentionController.ts` |
| Rows, models, schemas | `api/Tables.ts`, `api/database/types/MessageTypes.ts`, `api/models/`, `fluxer_common/js/fluxer-schema/src/domains/message/` |

## How a message moves

`ARCHITECTURE.md` ("Sending a message") has the path from composer to screen. Inside this folder:

1. `MessageController` parses JSON or multipart (`parseMessageRequestBody`) →
   `MessageRequestService.sendMessage` → `MessageSendService.sendMessage`.
2. Channel access (guild channels ask the gateway), **the persona check**, the personal-notes branch
   (`sendPersonalNoteMessage`), permissions, the nonce (a repeated nonce returns the existing
   message), reply or forward, uploads, the id, mentions (`ExtractMentions` on `svc.messages`),
   slowmode.
3. `MessagePersistenceService.createMessage` builds the row, `persona_id` included, and calls
   `MessageRepository.upsertMessage`.
4. Once the row exists the request must not fail: `settlePostCreateWork` runs the DM, mention,
   read-state and dispatch work with `Promise.allSettled` and only logs failures.
5. `dispatchMessageCreateBroadcast` builds the event copy (viewer = author, no reactions) and
   `dispatchChannelEvent` sends it to the guild, each DM recipient, or the owner of personal notes.
6. The HTTP response is a second build: `MessageRequestService.sendMessage` calls `buildMessage`
   for the sender, with reactions. Persona hydration runs for each copy.

**Edit:** `MessageEditService.editMessage`. Someone else's message goes to `handleNonAuthorEdit`,
which cannot change its persona. The author's edit writes through
`MessagePersistenceService.updateMessage` inside `withFreshMessage` and dispatches
`MESSAGE_UPDATE`. **Delete:** `MessageDeleteService` → `MESSAGE_DELETE` or `MESSAGE_DELETE_BULK`.
**Read:** `MessageRetrievalService` decides access (history cutoff, read permission), then
`svc.messages` reads the rows itself (`ListResponses`, `GetResponseById`).

## Where personas enter

- **Request:** `persona_id` on send, edit and typing (`MessageRequestSchemas.ts`; `null` means the
  account). The older `subprofile` object is read only for its id, only when `persona_id` is absent
  (`requestedPersonaId`).
- **Send:** `MessageSendService.resolveMessagePersonaId` → `resolveOwnedPersonaId`, right after
  channel access, before the personal-notes branch and the nonce. `validateForumStarter` calls it
  too, so a forum post naming someone else's persona is refused before the post exists.
- **Edit:** checked in `editMessage` before the lock. Re-sending the message's current persona skips
  the check, so a message stays editable after its persona is deleted. A persona-only edit
  (`persona/PersonaOnlyEdit.ts`) is allowed on a forward too, whose snapshot cannot otherwise be
  edited (tyne-chat/tyne#817), and skips the content checks. It sets no `edited_timestamp`, and `MessageValidationService` counts the stored content, attachments, embeds
  and stickers when an edit leaves them out, so such an edit is not "empty".
- **Storage:** `persona_id` and `mention_personas` on upstream's `messages` table.
  `MessageRepository.upsertMessage` runs `withMentionedPersonas` (persona guide) on every write.
- **Hydration:** `MessageResponseDataService.hydratePersonas`, called by `listMessages`,
  `getMessage`, `buildMessage` and `buildMessages`, so for every response and event. It sets
  `subprofile` (`null` for the account), walks `referenced_message`, and shows "Deleted Persona" when
  the author's account is deleted and "Unknown Persona" when the row is missing. It takes
  `persona_id` and `persona_mentions` off the response and turns the latter into `mention_personas`
  (absent when empty). The gateway's `push/fork_message.gleam` and the clients read both fields.
- **Typing:** `MessageReadStateService` puts the server's own `subprofile`
  (`resolveTypingSubprofile`) on `TYPING_START`.
- **Threads:** `services/thread/ForkThreadOwnerPersona.ts` checks the persona before the thread
  exists; the owner is kept in the fork's tables, sent as `owner_persona_id` (`ThreadMappers`), and
  the "thread created" system message carries `persona_id`.

## The version of a message

Upstream's rows have a `version`, raised by each write; the fork sends it on every copy of a message
(`fluxer_messages`, `MessageResponseSchemas.ts`). Copies reach an app out of order: an event can overtake
the answer or the page that was read before it, and two changes made at almost the same time can be
announced the wrong way round, because the announcement is built after the lock is released. The apps never
put a copy with a lower version in the place of a higher one (tyne-chat/tyne#1402, #1403, #1404). So:

- **Every write that changes what a message shows raises the version**, in the same write.
  `upsertMessage` does it by itself and returns the message with its new number: dispatch that one, not the
  row handed in. `updateEmbeds`, which writes a link's embeds alone (`worker/tasks/ExtractEmbeds.ts`),
  gets the new number from its caller; upstream leaves it as it was. A write that forgets it is taken for
  the same copy, and an app may keep the one without the change.
- **What is not in the row does not raise it:** reactions, poll votes, a thread's counts, a new name or
  picture. An event with the same version is applied.
- **A version means something only within one run of the database.** Restoring a backup sets it back, so an
  app does not trust a version it kept from an earlier session over what the server says now.
- **When a change is announced and a request answered** is in a model of both apps (`fluxer_app/formal/tla/Shown.tla`,
  "The server"), and their tests play the server by it. Change it there too; only a recording of the real server
  shows whether the two still agree (`fluxer_app/formal/README.md`, "Changing something").
- Tests: `tests/ForkMessageVersion.test.ts`. The rules come from a TLA+ model (tyne-chat/tyne#1405).

## Reactions

- **The key:** `message_reactions` is keyed `(channel_id, bucket, message_id, emoji_id, emoji_name,
  user_id, persona_id)`, with `0n` for the account. A stored key is those values joined in that
  order, so moving or dropping `persona_id` in a rebase compiles but strands every stored reaction;
  `api/database/MessageReactionsPersonaKey.test.ts` pins it. Always write a `bigint`: `'0'` or
  `null` would be a different key.
- **Add:** `PUT …/reactions/:emoji/@me` with an optional JSON body `{persona_id}`.
  `MessageReactionService.addReaction` checks ownership itself, not through `PersonaOwnership`
  (change both together), and puts `persona_id` and `subprofile` on `MESSAGE_REACTION_ADD`. The
  check runs only when the service was given a persona repository; there is no fallback.
- Each persona's reaction is its own row, so it counts in `count` and toward the per-reaction user
  cap. Which of the viewer's identities reacted (`me_root`, and `persona_reactions`, the viewer's own
  personas only) comes from `fluxer_messages`, from the rows or alongside upstream's counters
  (`fluxer_messages/AGENTS.md`, "Reactions").
- **Upstream's counters** (`MessageReactionCountStore.ts`): every write or delete of a reaction row
  goes through `writeReactionCounted` / `deleteReactionCounted`, with the row's `persona_id` (and its
  `created_at` on delete). A bulk change made outside them calls `recountReactions` for each message
  it touched, as upstream's own bulk deletes do; otherwise the totals drift until a recount.
- **Remove:** `?persona_id=` (`0` is the account). See "Known gaps" for a request without it.
- **Users list:** items are `ReactionUserItemResponse`: the user plus `persona_id` and `subprofile`.

## Rules and traps

- **Message JSON comes only from `svc.messages`** through `MessageResponseDataService`.
- **Rewrite an existing message only inside `withFreshMessage`** (a lock and a re-read), and build the
  new row from the fresh copy: `upsertMessage` writes every column that differs from the old row it is
  given, and its pin rows. A service without a lock uses `rewriteMessageLocked` (tyne-chat/tyne#1010).
- **`hydratePersonas` touches no repository when nothing names a persona.** Upstream's
  `MessageResponseDataService.test.ts` builds the service without one. The method is `protected`
  because the API's test stand-in subclasses the service and calls it.
- **Two meanings of `mention_personas`.** On the row it is a set of persona ids for search, kept only
  for accounts in `mention_users`. On a response it is a list of persona objects built at read time
  from the messages service's parse, not filtered by `mention_users`. The service never returns the
  stored column.
- **Hydration cost:** one point query per distinct (user, persona) pair and one settings query per
  100 authors, on every list and build, so twice per send. Keep lookups batched per call.
- **The optional `personaRepository`** (last constructor parameter of `ChannelService`,
  `MessageService` and the interaction services): send, edit and hydration fall back to
  `getPersonaRepository()`; reactions and `recordUsage` (an un-awaited usage count after a persona
  send) do not. The API passes it (`GuildStackServiceFactory`); `WorkerDependencies.ts` does not.
- **Order on Postgres:** a limited or cursored query on messages or pins must give `orderBy`; the
  store answers oldest first (`api/database/NewestFirstQueryGuard.test.ts`).
- **`GET /channels/:id/persona-mentions`** loads every member of the guild, and their users, on each
  request. Do not add callers or call it per keystroke.

## Where the fork's code sits

Fork-owned: `controllers/ChannelPersonaMentionController.ts` (one line in `controllers/index.ts`),
`services/thread/ForkThreadOwnerPersona.ts` and the tests. Inside upstream's files, largest first:

- `MessageResponseDataService.ts`: helpers before the class, `hydratePersonas` and
  `findDeletedUserIds` in it, the constructor widened, two lines in each build and list method.
- `MessageSendService.ts` (upstream's most-changed file here): `resolveMessagePersonaId` and its two
  calls, and a `recordUsage` block repeated at the end of `sendMessage` and `sendPersonalNoteMessage`.
- Reactions: `MessageReactionService.ts`, `MessageInteractionRepository.ts` (`removeReaction`
  rewritten), `MessageInteractionService.ts`, `MessageInteractionController.ts` (schemas swapped).
- `MessageValidationService.ts`: upstream's empty-message condition rewritten.
- A file added by an edit marks the message edited and gets its own expiry record dated by the edit
  (`trackAttachmentsAddedByEdit` in `MessagePersistenceService.ts`, tyne-chat/tyne#289). Without the
  record, a read dates it from the message, and `ExpireAttachments` deletes it on a message older
  than the file's lifetime.
- `AttachmentProcessingService.isExplicitStoredMedia` answers "not explicit" without asking the media
  proxy when the proxy runs no NSFW classifier (`services/message/ForkNsfwClassifier.ts`,
  tyne-chat/tyne#888). Forwards, crossposts and favourite media sent as a message probe stored files
  only for that answer. The API reads the media proxy's own setting, `FLUXER_NSFW_SERVICE_ENDPOINT`:
  given and empty means no classifier; not given, the API probes as upstream does. Deployments pass
  the variable to the api and worker as well as to the media proxy. Tests:
  `tests/ForkNsfwClassifierOff.test.ts`. Discovery reports the same as
  `features.nsfw_classifier_enabled`, and the apps hide a community's content filter when it is
  false (tyne-chat/tyne#1049; `instance/tests/ForkDiscoveryNsfwClassifier.test.ts`).
- `MessageContentService.isNSFWContentAllowed` reads a community's stored `explicit_content_filter`
  also when it is listed in Explore; upstream forces "Filter everyone" on every listed community
  (tyne-chat/tyne#1049; `MessageContentServiceExploreFilter.test.ts`).
- `MessageDataRepository.updateEmbeds` and `worker/tasks/ExtractEmbeds.ts`: one line each, raising the
  version ("The version of a message").
- Smaller hand-overs: `MessageEditService.ts`, `MessagePersistenceService.ts`, `MessageRepository`,
  `MessageAuthorRepository.anonymizeMessage` (account deletion), typing, the thread files (imports
  under `// Fork: threads started as a persona.`, elsewhere `// Fork imports.`), and an `orderBy` in
  upstream's pin query.

When upstream changes one of these, keep the hand-over shape and move fork lines out of upstream's.

### Threads in DMs (tyne-chat/tyne#699)

`services/thread/ForkDmThreads.ts` (rules, access, event fan-out), `ForkDmThreadKeys.ts` (telling a DM
thread apart; no service imports, so repositories can use it), `ForkDmThreadReady.ts` (READY's
`fork_dm_threads`) and `../read_state/ForkDmThreadReadStates.ts`. A DM thread's channel row has no guild
and no recipients; its thread rows store `guild_id` 0 (`DM_THREAD_GUILD_KEY`), which also routes upstream's
`dispatchThreadEvents`, archive sweep, audit log and active-thread cap to the fork's code. Hand-overs, one
or a few lines each: the thread route guard, `getChannelAuthenticated`, `ThreadServiceContext.parentActor`,
thread creation (authorization, participants, the guild key, the system message's reference),
`ThreadRepository.create` and `countActiveThreads`, `dispatchThreadEvents`, `dispatchChannelEvent`,
`ThreadMessageActivity.dispatch`, the member service's `add`, update and delete in `ThreadModifyService`,
`ThreadListService.authorizeParent`, the DM send rules in `MessageSendService`, `updateDMRecipients` and
`updateReadStates` in `MessageProcessingService`, the read-state marker and acks, `GuildAuditLogService.record`,
and READY in `RpcService`. Tests: `tests/ForkDmThreads.test.ts`.

Upstream's DM rules read the channel's recipients, which a DM thread's row lacks: `dmRulesChannel` (an
authenticated channel) and `dmRulesChannelOf` (a channel) give the parent DM instead. They stand in for the
DM at pins, reactions and typing (`MessageInteractionService`), mention checks (`MessageMentionService`),
persona mentions, the DM's sensitive-media settings (`MessageContentService`), hidden system DMs, bulk
self-deletion and data harvests, and search hits (`searchableDmThreads` in `MessageSearchResponseMapper`).
In a 1:1 DM, renaming or reopening a thread follows the DM's block rules (`assertDmThreadWriteAllowed`). A
push carries `fork_thread_context` for its title; the gateway reads, buffers, files in its outbox and tags a
DM thread's pushes by the thread (`fork/dm_thread_push.gleam` `read_channel`).

Upstream strips thread chips, "thread created" notices and starter messages from every channel without a
guild. An app that knows DM threads sends the client feature `fork_dm_threads` (`DM_THREADS_CLIENT_FEATURE`)
and keeps them: `ForkDmThreadViewer.ts` marks its viewer in `viewerFromCtx`, and `maskThreadArtifactsFor` and
`ThreadMessageResponses.shape` let it through. Older apps still get them stripped.

## Tests

- `tests/` holds integration tests on `createApiTestHarness` (in-memory database, gateway and
  search; no network). `svc.messages` is replaced by
  `api/test/mocks/RepositoryBackedMessageResponseDataService.ts`, which reads mentions with the WASM
  build of the markdown parser, persona mentions included (`ForkMessagePersonaMentions.ts`). A
  change to what `fluxer_messages` returns needs the same change there.
- Fork tests: `tests/MessagePersona.test.ts` (send, edit, ownership, hydration, replies, forum
  posts, threads), `MessagePersonaMentions.test.ts`, `MessageReactionPersona.test.ts`,
  `ChannelPersonaMentions.test.ts`, `MessageAuthorRepository.test.ts`,
  `services/message/MessageValidationServicePersona.test.ts`, `tests/ForkMessageVersion.test.ts`; typing is in
  `../persona/tests/TypingPersona.test.ts`.
- A new fork test goes in a fork-owned file: `tests/<Feature>Persona.test.ts`, or
  `<UpstreamFile>Persona.test.ts` next to an upstream unit test. One file:
  `pnpm --filter fluxer_api test src/api/channel/tests/MessagePersona.test.ts`. Before committing, the
  whole list in `CHECKS.md`: a change here touches messaging.
- End to end: `e2e/web/*/persona-{messaging,replies,reactions-*,mention-pipeline,typing}.spec.ts`.
- Not covered: the reaction breakdown (the stand-in's `mapReactions` leaves it out), the reaction
  events' payloads, removing without `persona_id` while persona reactions exist, and the users list
  with several persona rows per user.

## Known gaps

- Removing a reaction without `persona_id` deletes every row of that user for the emoji and sends
  one `MESSAGE_REACTION_REMOVE` without `persona_id`, the same event as removing only the account's
  (tyne-chat/tyne#123).
- The reaction users list pages by user id, so a page that ends inside one user's persona rows skips
  the rest of them (tyne-chat/tyne#328).
