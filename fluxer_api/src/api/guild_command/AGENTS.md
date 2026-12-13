# Server commands on the server

Per-community slash commands (`/tuck`): a community's members define them, and running one fills in
its Liquid template here and posts an ordinary message from the member and their current persona,
which then carries a `command` field. This folder is the fork's. The design, the decisions and the
client side are in `docs/design/server-commands.md`; this guide is what the code does today (phases 1
and 2, tyne-chat/tyne#269 and #270: basic templates and scripts; counters are phase 3).

## Where things are

| Concern | File |
|---|---|
| Routes, buckets | `GuildCommandController.ts`; buckets `GUILD_COMMANDS_*` at the end of `rate_limit_configs/UserRateLimitConfig.ts` |
| Rules, the run flow, the event | `GuildCommandService.ts` |
| The Liquid engine, escaping, basic or script | `GuildCommandTemplateEngine.ts` |
| Tables | `database/types/GuildCommandTypes.ts`, declared in `ForkTables.ts`; access in `GuildCommandRepository.ts` |
| `command` on messages: the send hook, the read lookup, edits | `GuildCommandUses.ts` |
| Turning Use External Commands on for existing @everyone roles, once | `UseExternalCommandsBackfill.ts`, worker task `backfillUseExternalCommands` |
| Shapes and limits | `fluxer_common/js/fluxer-schema/src/domains/guild_command/` |
| Error codes | `fluxer_common/js/fluxer-constants/src/ForkApiErrorCodes.ts`, `fluxer_common/js/fluxer-errors/src/i18n/ForkErrorCodeMappings.ts` |
| Public docs | `fluxer_docs` `http-api/guild-commands.mdx`, `gateway/events.md`, `http-api/permissions.mdx` |
| Script reference for LLMs and people | `docs/server-command-scripts.md`, kept short enough for a small local model (about 14,000 characters); `tests/GuildCommandScriptGuide.test.ts` checks it against the engine |

## Rules

- **Permissions** (fork bits, `fluxer_common/js/fluxer-constants/src/ChannelConstants.ts`): `CREATE_COMMANDS` (62)
  creates and edits one's own, `MANAGE_COMMANDS` (61) edits anyone's, `USE_EXTERNAL_COMMANDS` (59)
  runs another community's commands in a channel. Bit 60 is skipped because upstream's tests use it
  as an unknown bit.
- **Where a command runs:** its community's members only (404 for anyone else, so commands are not
  probed), in that community, in another community's channel with `USE_EXTERNAL_COMMANDS`, and in
  DMs. Everything else is the send path's: `MessageRequestService.sendMessage` applies the tier gate
  and every check of `MessageSendService.sendMessage`.
- **Names:** `^[a-z0-9_-]{1,32}$` (the web composer's draft persistence accepts nothing else), not a
  client built-in (`RESERVED_GUILD_COMMAND_NAMES`), unique per community (checked against the
  partition, so two simultaneous creates can both pass). At most 500 per community.
- **Templates:** anyone who creates a community can write them, and they render on the API's main
  thread, so the engine is locked down: tags and filters are allowlists in the schema package (the
  editors suggest from the same lists), there are no loops, `templates: {}` so nothing reads files,
  `strictFilters`, and liquidjs's `parseLimit`, `renderLimit` (checked between nodes) and `memoryLimit`.
  A new tag or filter must count what it allocates, as `CountedCaptureTag` and `random` do. Variables are `Drop`s: they print as mentions, compare by mention,
  give `.name`s escaped by the parser's `escape_markdown` (the messages service's `EscapeMarkdown`, one
  call for every name of a run or preview, `tyne-chat/tyne#1200`; never a list of our own), and stay `Drop`s through `default`, which liquidjs would turn into text. `classifyGuildCommandTemplate` (schema package) says `basic` or `script`.
- **Problems:** `describeTemplateProblem` turns liquidjs's English errors into an issue (code, name,
  line, column) by their wording, which the engine's tests pin. A failed save sends it as
  `template_issue`; the preview route returns it with a 200; someone running a broken command gets
  `GuildCommandBrokenError`, with no details.
- **`command` on messages:** the send hook writes `guild_command_uses` (and a per-channel marker)
  after the message is stored and before `MESSAGE_CREATE`; `hydratePersonas` looks it up, one query
  per channel, and only in channels whose marker exists (cached for 10 s when absent). An edit that
  changes the content deletes the use.
- **Counters** (`GuildCommandCounters.ts`): a JSON list on the command, counts in
  `guild_command_counts`, keyed by ids, never text. A run reads each count plus one before rendering
  and adds one in the send hook, only for a new use row, so refused runs and repeated nonces count
  nothing. `incrementCount` is one atomic add: `advanceRow` reports a row written even when its guard
  stopped the change, so its guard can never fail. A counter kept per `target` makes a run without a
  mention a 400.
- **`GUILD_COMMANDS_UPDATE`** (`{guild_id}`) goes to every session, passive ones too. Clients mark the
  community stale and fetch it on next use, never on the event itself.

## Hooks into upstream files

`MessageRequestService.ts` and `MessageSendService.ts` (a `fork` parameter and one hook line),
`MessageResponseDataService.ts` (one call in `hydratePersonas`), `MessageEditService.ts` (one line),
`constants/Gateway.ts`, `ChannelConstants.ts` (the bits, `DEFAULT_PERMISSIONS`,
`ElevatedPermissions`), `MessageResponseSchemas.ts` (the field), the worker's registry, lanes and
cron, and in the gateway `fork/events.gleam` (`GUILD_COMMANDS_UPDATE` reaches passive sessions). The shared registries
(`ForkControllerRegistry.ts`, `ForkTables.ts`, `ServiceMiddleware.ts`, `HonoEnv.ts`,
`ForkServiceSingletons.ts`) take one entry each.

## Tests

`tests/GuildCommands.test.ts` (routes, permissions, running in another community and a DM,
personas, input, the backfill), `tests/GuildCommandUses.test.ts` (query counts, edits),
`tests/GuildCommandTemplateEngine.test.ts` (the engine's limits and semantics),
`tests/GuildCommandCounters.test.ts` (scopes, persona or account, refusals, set and reset),
`tests/GuildCommandScriptGuide.test.ts` (every example and claim in `docs/server-command-scripts.md`), and
`fluxer_gateway/test/fluxer_gateway/guild/scenario/fork_signal_events_test.gleam`. After a change:
`pnpm --filter fluxer_api test src/api/guild_command`, then `CHECKS.md`.
