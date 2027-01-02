# Checks before committing

The gate before every commit in this repository: `AGENTS.md` sends you here. The nightly rebase runs
the same checks before it starts and stops if one fails, so a commit that skips them can block the
next night's rebase.

- Run them once the change is done, not during research or planning.
- The web typecheck is always required. A change that touches personas, messaging or schemas needs
  the whole list, which covers what the nightly rebase gate checks. Folder guides name the extra
  tests for their folder.
- Each block says where it runs; the loops are in parentheses so a failure does not close an
  interactive shell.
- In the commit's description, say which checks you ran and how they ended. A check you did not run
  has not passed.

In the dev container, from the repository root:

```bash
# Web typecheck: zero errors, including unused declarations (TS6133).
pnpm --filter fluxer_app typecheck:only
# Typecheck and tests of every other workspace package the fork changed.
(B=$(git merge-base upstream/main HEAD); for c in typecheck test; do pnpm -r --filter "[$B]" --filter "!fluxer" --filter "!fluxer_app" --filter "!fluxer_api" --filter "!fluxer_desktop" --if-present $c || exit 1; done)
# API, desktop and web tests and typechecks. A few API test files are known to fail on the fork;
# the maintainers keep that list outside this repository.
pnpm --filter fluxer_api test
pnpm --filter fluxer_api typecheck
pnpm --filter fluxer_desktop typecheck && pnpm --filter fluxer_desktop test
pnpm --filter fluxer_app test
# Fork catalogues (`fork-i18n.mjs`) and unified AST/CFG safety lints (`fork-lint.mjs`:
# string, px, render-fetch, web-safety, backend-desktop, device-media over ESLint 10 `Linter`/`CodePath` CFG +
# shared TsModuleIR/CssStylesheetIR/MaskedBracedIR; `--upstream` uses merge-base diff subtraction;
# legacy `fork-*-lint.mjs` wrappers delegate to the same pipeline).
# `web-safety`'s `mobx-stale-memo` rule requires `useMobxMemo` or a reactive property/version
# dependency on the read MobX store (tracking aliases and same-store snapshot/version bindings).
# Sizes as upstream writes them (`px` pass): the desktop app zooms by the root font size
# (--custom-zoom): rem follows it, px does not. So rem throughout: 1px is 0.0625rem, shadows, outlines
# and radii too, a pill var(--radius-full), remFromPx(n) in style objects. px only where upstream keeps
# it (0px, @media queries, Floating UI options, IntersectionObserver margins) or a size is about device
# pixels (a seam strip). Mark observer margins and device-pixel sizes `px-ok: <reason>` (above a CSS
# rule, it covers the rule).
# @media, matchMedia and innerWidth never see the zoom, in rem neither (a media query's rem is 16px): a
# layout that must follow it uses @container app-viewport in rem or Window.designSize, phone design the
# device class (`zoom-blind-viewport`). A size computed in script is in screen px: Floating UI options
# take appZoomPx(n) (`zoom-blind-popover-offset`), a <canvas> gets a CSS size in rem
# (`zoom-blind-canvas`, tyne-chat/tyne#1298); never cap a box in one unit around content capped in the
# other. Check UI changes at 150% zoom.
# A middle click (`onAuxClick`) on anything but an <a> needs `onMouseDown={preventMiddleScroll}`, or on Windows
# the middle button scrolls instead (`middle-click-scrolls`, tyne-chat/tyne#1311).
# A CSS module's class in a selector needs `CSS.escape` (`css-module-unescaped-selector`, tyne-chat/tyne#1372).
# A text that calls this app Fluxer says Tyne instead, as a fork string (`upstream-app-name`, tyne-chat/tyne#1401).
# Phone or desktop follows the device (`device-media`, tyne-chat/tyne#1143): every rule in a size @media
# or `@container app-viewport` query under src/ is classified, with a hash, in `scripts/build/postcss/fork-device-media.json` (`device` rules
# move under `:root.mobile-layout` at build time, `window` rules stay); `matchMedia` with a size query or
# the window's size compared with a constant is fixed (MobileLayout.enabled) or reviewed.
# Multi-rule inline ignores require rule scope (`*-ignore[<rule>]: <reason>`); unused/unscoped ignores fail.
# Reviewed upstream `--all` exceptions live in `fluxer_app/scripts/fork-lint-reviewed.json`
# (`--check-reviewed`, `--include-reviewed`, optional `count`, never suppresses fork lines), never inline
# in untouched upstream files. Each entry records a `hash` of the code it was reviewed against; when that
# code changes the entry goes stale: re-check the finding, then run `--update-reviewed-hashes`. Changes under `fluxer_app/scripts/fork-lint*`, `fork-*-lint.mjs` or
# `fork-i18n.mjs` must also pass `node scripts/fork-lint.mjs --all --check-reviewed` (default `--all`
# keeps `px` fork-only; pass `--linter px --all` for full px) and their Vitest/`__fixtures__` tests.
(cd fluxer_app && node scripts/fork-i18n.mjs check --upstream upstream/main && node scripts/fork-lint.mjs --upstream upstream/main) && pnpm --filter fluxer_app lingui:compile
# Upstream's lint job (Biome, ESLint with no warnings, data-flx attributes), plus Biome warnings in
# files the fork added or changed, committed or not (a fork change can leave one on upstream's line).
pnpm exec biome ci . && pnpm exec eslint . --max-warnings 0 && pnpm --filter fluxer_app theming:data-flx:check && pnpm exec biome ci --error-on-warnings --files-ignore-unknown=true --no-errors-on-unmatched $(git diff --name-only --no-renames --diff-filter=AM $(git merge-base upstream/main HEAD)) $(git ls-files --others --exclude-standard)
# Rust formatting and Clippy, as upstream's CI runs them. The desktop crates are members of the root
# workspace; their check also lints the Windows add-ons for x86_64-pc-windows-msvc, as upstream's CI
# does: needs `rustup target add x86_64-pc-windows-msvc` once.
cargo fmt --all -- --check && cargo clippy --all-targets --all-features --locked -- -D warnings && tools/ci/check-desktop-native-crates.sh inventory && tools/ci/check-desktop-native-crates.sh clippy
# cargo deny over the root workspace, every crate included: licenses, bans and sources must pass.
# Needs `cargo install cargo-deny --version 0.20.2 --locked` once.
cargo deny --locked check -D warnings licenses bans sources
# Dependency advisories, report only: npm, and every Cargo.lock as upstream's daily job checks them.
# They fail while any published advisory is open, which never holds a commit; read what they list,
# and report one that affects the fork as `.github/SECURITY.md` says.
pnpm audit --prod
tools/ci/check-cargo-lockfiles.sh
# Gateway (upstream's seven steps, as its CI runs them: Gleam and Rust formatting, Clippy, the build
# with warnings as errors, the Rust tests, the Gleam tests with the fork's, and the bouncer's tests;
# Gleam 1.19.2, Erlang/OTP 28 and Cargo, fluxer_gateway/AGENTS.md "Tests"), Knip, synced catalogues,
# API docs, and a check of the admin, messages and media-proxy crates.
(for s in gateway_fmt gateway_rust_fmt gateway_clippy gateway_compile gateway_rust_test gateway_test gateway_bouncer_test knip; do tools/ci/run.sh ci --step $s || exit 1; done)
pnpm i18n:compile && git diff --exit-code -- fluxer_common/js/fluxer-errors/src/i18n/weblate fluxer_api/pkgs/email/src/email_i18n fluxer_api/src/api/content_i18n/weblate
pnpm --filter fluxer_docs build
cargo check -p fluxer_admin -p fluxer-messages -p fluxer-media-proxy
# Rust tests.
cargo test --workspace --exclude "fluxer-voice-*" --exclude libfluxvoice --exclude libfluxplayout --all-features --locked
# Upstream's voice crates, as its CI checks them (tyne-chat/tyne#1365), with the OpenSSL 3.5 they need built
# first (about a minute, kept in target/native-cache).
deps=fluxer_voice/desktop/third-party/build-ffmpeg.sh; triple=x86_64-unknown-linux-gnu
$deps openssl $triple
export FLUXER_VOICE_OPENSSL_CANDIDATES="$($deps openssl-prefix $triple)" FLUXER_VOICE_DAVE_STATIC=1
tools/ci/check-voice-crates.sh clippy && tools/ci/check-voice-crates.sh test
```

On the host, from the repository root (these start containers of their own):

```bash
# Production build of the web app, in a container of its own.
docker compose -f e2e/docker-compose.e2e-build.yml build app-proxy
# Full E2E suite on an ephemeral stack (builds its own images; --skip-build reuses the last ones).
./e2e/scripts/ci-run.sh
# Its specs take `test` from e2e/web/support/watched-test.ts, which also fails one for what it does not look for itself:
# an error that nothing in the page catches, a 5xx answer, a flood of requests, messages that differ after a reload.
# Errors in the servers' logs are listed at the end, and do not fail the run yet (tyne-chat/tyne#1518).
# A change to the gateway's code (fluxer_gateway/src): its formal checks, which search the orders in
# which things can happen, and compare what it did with its models. About seven minutes; two at a time cannot run.
fluxer_gateway/formal/run.sh routine
# Also, for guild/remains.gleam or guild/handoff/freeze.gleam: about ten minutes.
fluxer_gateway/formal/run.sh long
# For fluxer_gateway/rust/crates/perm_core/src/, also for its `//@` lines alone, which only look like comments: does the
# proof about it still hold? Ten seconds, and part of `routine`. After a change to those lines or to
# fluxer_gateway/formal/verus/ also: does it refuse what it has to refuse? About 11 minutes.
fluxer_gateway/formal/run.sh verus
fluxer_gateway/formal/run.sh verus attack
# For a model in fluxer_gateway/formal/tla/, which comes before a change to who owns a community, an
# account or a session, or when it moves: three minutes, and about twenty for the ones with the most states.
fluxer_gateway/formal/run.sh tla
fluxer_gateway/formal/run.sh tla long
# A change to what an app shows of a message (messaging/{commands,events,models,state,utils} in the web app), or to
# fluxer_app/formal/. First, in the dev container, write down random runs of the web app:
#   cd fluxer_app && SHOWN_OUT=formal/.runs pnpm exec vitest run --config vitest.fork.config.ts src/features/messaging/state/ForkShownRuns.test.ts
# For the pins and the mentions (also channel/state/ChannelPins.ts, notification/state/MentionFeed.ts and their commands)
# the same with ForkListRuns.test.ts, which writes web-pins.tla and web-mentions.tla.
# Then: do the models allow them, and do they still say what they said? Four minutes in all.
fluxer_app/formal/run.sh runs fluxer_app/formal/.runs/web*.tla
fluxer_app/formal/run.sh tla
# A change to which messages the web app shows (when a page is applied, what a buffer claims, where a message goes:
# messaging/{commands,events,state}), or to fluxer_app/formal/history/. First, in the dev container:
#   cd fluxer_app && HISTORY_RUNS=2000 HISTORY_OUT=formal/history/.runs/web.txt pnpm exec vitest run --config vitest.fork.config.ts src/features/messaging/state/ForkHistoryRuns.test.ts
# Then: does the model allow them, and, for a change to the model or to tools/formal/veil/, does its proof hold? The
# first run builds Veil (five minutes, 7 GB). For another model in Veil: tools/formal/veil/veil.sh proof <file>.
fluxer_app/formal/history/run.sh runs fluxer_app/formal/history/.runs/web.txt
fluxer_app/formal/history/run.sh && fluxer_app/formal/history/run.sh kernel
# The same for the phone app's model, fluxer_app/formal/phone-history/, and also after a change to tools/formal/veil/:
# twenty minutes, then half an hour. tyne-mobile records its own runs for it (README.md there).
fluxer_app/formal/phone-history/run.sh && fluxer_app/formal/phone-history/run.sh kernel
# That the phone's chat comes to rest, fluxer_app/formal/phone-rest/, also after a change to tools/formal/veil/:
# half an hour, and nearly all of the 16 GB that it may have.
fluxer_app/formal/phone-rest/run.sh
# What it takes to hide a message from somebody, fluxer_api/formal/secrecy/, also after a change to tools/formal/veil/:
# six minutes.
fluxer_api/formal/secrecy/run.sh && fluxer_api/formal/secrecy/run.sh kernel
# A change to fluxer_media_proxy/formal/, which comes before a change to what a media proxy's job waits for or holds while
# it waits (src/server/native_task_executor/fork_admission.rs; its test orders.rs runs with the others): two minutes.
fluxer_media_proxy/formal/run.sh
# A change to the persona matcher's model in Lean, its proofs or its table of cases: do the proofs hold, and is
# the table the model's? A few seconds; the first run downloads Lean (1 GB). The nightly does not run this.
fluxer_common/js/fluxer-schema/formal/run.sh
```

To change who a message goes out as (`PersonaMatcher.ts`), start with that model and follow "Changing the
matcher" in `fluxer_common/js/fluxer-schema/formal/README.md`: tyne-mobile needs the new table too.

To change which copy of a message an app shows, start with the model in `fluxer_app/formal/tla/Shown.tla`, for the
pins and the mentions with `Lists.tla` beside it, and follow "Changing something" in `fluxer_app/formal/README.md`:
tyne-mobile records its own runs for the same models. To change which messages it shows, start with the model for that
app and its README: `fluxer_app/formal/history/History.lean` for web and desktop,
`fluxer_app/formal/phone-history/Phone.lean` for the phone. When the phone loads and checks them is in
`fluxer_app/formal/phone-rest/Rest.lean`.

`fluxer_gateway/formal/README.md` says what each of the gateway's checks shows and how to read a failure. The
nightly runs `routine` once its gate has passed, with other seeds each night; it reports a failure on
an issue and never stops the rebase.
