# The desktop app

Upstream's Electron app: a main process that owns windows, tray, menus, links, notifications and
updates, a preload that gives the web app a `window.electron` bridge, and a production build of
`fluxer_app` packed inside. The fork builds it as **Tyne** (its own name, IDs, data folder and
`tyne://` scheme), starts it on a default homeserver, updates it from this repository's GitHub
releases through a workflow of its own, and adds extra app windows that come back at the next
launch. `native/` is upstream's and unchanged.

## Where things are

| Concern | File |
|---|---|
| Entry, start-up | `src/main/Bootstrap.ts`, then `src/main/index.ts` (`MainApp`) |
| Windows (the fork's at the end) | `src/main/Window.ts`, `ForkWindowSession.ts`, `ForkWindowCoordination.ts`, `ForkWindowTabs.ts` |
| The bridge | `src/preload/index.ts`, typed by `ElectronAPI` in `src/common/Types.ts` |
| IPC | contracts in `fluxer_common/js/fluxer-desktop-ipc/src/`; handlers in `IpcHandlers.ts` and `*Ipc.ts` |
| Serving the web app, API proxy | `LocalAppProtocol.ts`, `LocalAppRequestHandler.ts` |
| Name and IDs per channel | `src/common/DesktopIdentity.ts`, `Constants.ts`, `UserDataPath.ts` |
| Asking about unsaved settings (fork) | `ForkUnsavedEdits.ts`, with `ForkUnsavedEditsPreload.ts` |
| Updates | `DesktopUpdateGate.ts`, `Updater.ts`, `ShellSelfUpdate.ts`, `ShellDownloadFormats.ts`, `ForkShellUpdate.ts` |
| Build, packaging, releases | `scripts/build.mjs`, `electron-builder.config.cjs`, `scripts/fork-*` |

## Three processes

- **Main** (`src/main`) serves the web app from `fluxer-app://app/` and forwards its
  `/api/<instanceKey>/…` requests to the chosen instance, one for one, without retries.
- **Preload** (`src/preload/index.ts`) runs in each app window and exposes `window.electron`
  through `contextBridge`.
- **Renderer**: the web app, which reaches the bridge through `getElectronAPI()`
  (`features/ui/utils/NativeUtils.ts`), typed by `fluxer_app/src/types/electron.d.ts`.

A new channel takes its name from a constant in a `fluxer_common/js/fluxer-desktop-ipc` contract (upstream's older
ones in `IpcHandlers.ts` are literals) and needs a handler in main, `invoke` or `send` in a preload
module, and the method in both `src/common/Types.ts` and `electron.d.ts` (optional there: the web
app also runs in browsers). Fork channels go in a fork contract (names prefixed `fork-`) with a
fork-owned preload module, as `ForkAppWindowContract.ts` and `ForkAppWindowPreload.ts` do.

**Trust.** Navigation away from the bundled app is cancelled and other links open in the browser.
A handler that touches accounts, storage or windows checks its sender with
`requirePrivilegedRendererDocumentSender` or `createPrivilegedRendererDocumentOwners`
(`PrivilegedRendererDocuments.ts`); the latter accepts only windows for which
`isAppDocumentWindowContents` (`Window.ts`) holds, extra windows included. Under the identity
switch the bundled app's CSP names no Fluxer host, except an instance the app is set up for (the
block at the end of `LocalAppCSP.ts`, one call before its `return`; tyne-chat/tyne#1035).

## The web app inside

- **No module system.** Upstream's releases set `FLUXER_MODULES=1` and download the web app as
  modules behind a splash. Fork builds do not, so `Bootstrap.ts` imports `MainApp` at once: no
  splash, no module updater. Never import `SplashWindow` from `MainApp` code
  (`SplashBundleOwnership.test.mjs`).
- **Build.** `scripts/build.mjs` runs `pnpm --filter fluxer_app build:desktop`, copies
  `fluxer_app/dist` to `dist/renderer`, bundles main and preload, and builds the native add-ons.
  Unless given `--use-shared-renderer` it rewrites `fluxer_app/dist`, which the dev server serves,
  so never run it in the dev container while the dev stack runs (root `AGENTS.md`).
- **A release carries the web app of its commit**: a web fix reaches desktop users only with a new
  release.
- **The instance.** `DesktopRuntimeDiscovery` reads the instance's `/.well-known/fluxer`, a
  transaction activates the plan, and the proxy forwards only to that plan's API. The fork starts
  on `DEFAULT_HOMESERVER_URL` (`common/Constants.ts`, not behind the identity switch), which the
  preload also pins in the instance picker through `localDevelopmentInstanceUrl`.

## Identity: Tyne, not Fluxer

- `scripts/build.mjs` compiles `FLUXER_FORK_IDENTITY` (`'1'` unless built with `=0`) and
  `FLUXER_FORK_RELEASES` (default `tyne-chat/tyne`). Under the first, code at module load
  overwrites the `stable` entry of upstream's per-channel tables (name, bundle, desktop-entry,
  Velopack and Windows IDs, tray GUID, data folder `tyne`, scheme `tyne`, Linux flags files
  `tyne-flags.conf` and `tyne_desktop-flags.conf`); the block after
  `CHANNELS` in `electron-builder.config.cjs` packages the same.
- **These IDs never change once shipped**: the system would take the app for another one.
  `ForkIdentityConsistency.test.mjs` holds the app, packaging, workflow and release scripts to them.
- **New upstream tables are not covered.** When upstream adds a `Record<BuildChannel, …>` table of
  names or IDs, Tyne ships Fluxer's value until the fork overrides it. Look for one after a rebase.
- **YouTube embeds** carry Tyne's website (`FORK_WEBSITE_URL`) as their Referer instead of upstream's
  web app, which YouTube needs to play them (`ForkEmbedFrameReferrer.ts`, one hand-over in
  `DesktopRuntimeSecurity.ts`; tyne-chat/tyne#1015).
- **Icons: upstream's files, Tyne's artwork.** `build_resources/icons-tyne/` has the files of
  upstream's `icons-stable/` in their formats and sizes, written from Tyne's icon kit by the
  maintainers' installer; only the artwork differs (the `.ico` files keep the kit's extra sizes).
  When upstream adds or changes a file there, give `icons-tyne/` the same. The Windows taskbar badges
  carry no logo and are packaged from `icons-stable/badges/` (the last block of the builder config):
  a copy in `icons-tyne/` went stale when upstream changed their format, and Tyne showed no badge
  from 2.1.3 on (tyne-chat/tyne#461, `ForkWindowsBadges.test.mjs`).
- **The macOS icon** is upstream's Icon Composer document with Tyne's plate colour and glyph
  (`icons-tyne/AppIcon.icon/`). Its `_compiled/` folder (`Assets.car`, the Liquid Glass icon; the
  `.icns` for older macOS) is compiled by `scripts/fork-compile-macos-icon.sh`, which needs Xcode 26,
  through the workflow `fork-macos-icon.yaml`, and committed, as upstream's is (tyne-chat/tyne#868).
- **The packages' scheme comes from the environment**: `FLUXER_FORK_LINK_SCHEME`, which the
  workflow sets, because upstream's `ChannelIsolation.test.mjs` expects stable to declare `fluxer`.
  A stable package built without it declares `fluxer://`, and on Linux the package is the only
  place `tyne://` is registered (tyne-chat/tyne#332).
- **In tests the defines are absent**, so upstream's tests see upstream's values; only the builder
  config's fork block is on (off only with `FLUXER_FORK_IDENTITY=0`). A fork test that needs Tyne's
  values sets `process.env.FLUXER_FORK_IDENTITY = '1'` before importing.

## Windows and links

- **Extra app windows** open from "Open in new window" (`fork-app-window:open`; web side
  `features/platform/utils/ForkAppWindows.ts`), File > New window or `--new-window` on a second
  launch: at most 12, on routes that pass `isForkAppWindowRoute`. Each is a full app document with
  its own gateway connection. All windows share the app's storage, so what is stored about where the
  app is belongs to the main window: a store that keeps such a thing asks `isForkExtraAppWindow()`
  (web, `ForkExtraAppWindow.ts`), as `Location.ts` does.
- **Every window has its own place tabs** (upstream's "Tabs" switch, `location_tabs_enabled`, which
  the fork offers: `FORK_OFFERED_FEATURES` in the web app's `ForkDesktopTabsOffer.ts`;
  tyne-chat/tyne#1311). Upstream keeps the tabs in the app's storage, which all windows share, so
  only the main window does that. An extra window reports its tabs to the main process
  (`ForkWindowTabs.ts`; web side `features/desktop_tabs/state/ForkWindowTabs.ts`), which gives them
  back when the document reloads, saves them with the window's entry in `window-session.json`, and
  carries a tab to another window. The window a tab leaves closes it only once told that another has
  it. What upstream sends to the main window about tabs, extra windows need too
  (`sendToForkExtraAppWindows`). On Wayland an app knows neither the pointer's nor its windows'
  places, so a tab dragged out always gets a new window there.
- **With upstream's account tabs on ("Multiple accounts", `tabs_enabled`) there is one app window**,
  as account views belong to one: the entries above are left out, and the saved layout is neither
  restored nor changed (`offersExtraAppWindows`, web `canOpenRouteInNewWindow`). Upstream
  shows that switch in stable builds since fluxerapp/fluxer#5036; `ForkDesktopTabsOffer.ts` keeps it
  hidden here (unless it is already on), as everyone here has one account and personas.
- They load one at a time (`ForkWindowLoadQueue`, 8 s at most each): upstream's runtime activation
  fails when two documents overlap. An account change in one window reloads the others. For each
  new message one window announces it (`claimNotification`), none when the focused window shows
  that channel. The layout (`window-session.json`) is saved on change and at quit, and restored
  once the main window is signed in and visible.
- **`getMainWindow()` returns the frontmost extra window** once the main window is closed. Deep
  links, notification clicks, `updater-event`, badges and the tray go to it. For a new caller,
  choose between the main window and the one that asked (`BrowserWindow.fromWebContents`).
- **Unsaved settings are asked about before anything closes** (`ForkUnsavedEdits.ts`; web side
  `features/ui/unsaved_changes/ForkLeaveGuard.tsx`; tyne-chat/tyne#1271). Electron shows no dialog for a
  page that refuses to unload, and a refused quit leaves the app half shut down until the watchdog
  ends it, so the page never refuses: it reports whether it holds unsaved edits, and the action calls
  `forkAsksAboutUnsavedEdits(again)` first and stops if that is true; `again` runs after "Discard
  changes". Asked by: a window's `close`, reload (menu), tray quit and restart, the restarts in
  `Troubleshooting.ts` and the update's (`forkMayLoseUnsavedEdits`), and every other quit through
  `before-quit`, which is held back in `app.emit`, because upstream's own listeners shut parts down that
  nothing starts again. A new way to close, reload or restart asks too, before it changes or wipes
  anything. Not asked: an account change that reloads the other windows, crash recovery, a system
  shutdown, and account views (`tabs_enabled`).
- **`openAppWindow` copies `createWindow`'s per-window setup**, so a listener upstream adds there
  does not reach extra windows; one added in `attachAppContentsHandlers` does, as both call it.
  Missing today: the Windows badge overlay, and the screen-share clean-up on navigation or crash
  (`drainPendingDisplayMediaRequests`; tyne-chat/tyne#337). After a rebase that changes
  `createWindow`, compare the two.
- **Extra windows do not use upstream's account engine.** It serves one renderer, the one
  `getMainWindow()` returns, so `index.ts` answers an extra window's `account-engine:is-available`
  with no (`isForkExtraAppWindowContents`) and each extra window keeps its own gateway session.
  Otherwise extra windows are refused, or take the engine's one connection from each other once the
  main window is closed.
- **`tyne://`**: `DeepLinks.ts` registers it at run time in packaged Windows and macOS builds,
  turns `tyne://<path>` into an in-app route, and refuses a link that names an instance. Links
  inside messages keep the `fluxer:` form. `tyne://handoff` ends a browser sign-in; an instance
  that knows only `fluxer://` answers 400, and `initiateWithReturnLink` asks again without the
  link, so the sign-in ends with the browser's code.

## Updates and releases

- **URLs**: the block at the end of `ShellDownloadFormats.ts`, on when `FLUXER_FORK_RELEASES` is
  set (each helper returns null otherwise, and the caller uses upstream's URL):
  `tyne-latest-<platform>-<arch>.json` from the latest release (version, files, sha256), the bare
  repository URL for Velopack (it reads releases through the GitHub API), and
  `…/download/desktop-v<version>/<asset>`. These names are permanent; `tyne-latest` is not
  `latest` so that builds from before the rename never take a Tyne release.
- **Controller**: `armForkShellUpdate` (`ForkShellUpdate.ts`, called in `index.ts` after
  `registerUpdater`) arms upstream's `DesktopUpdateGate` for self-updating installs (Windows,
  AppImage, macOS). An update runs `runShellSelfUpdate` with a progress window and a "Restart now"
  question (`confirmRestart`); on macOS, which has no update feed yet (tyne-chat/tyne#202), it
  opens the releases page. Other Linux installs use upstream's manual check in `Updater.ts`, which
  reads the same JSON.
- **Update prompts never take focus** (`ForkUpdatePrompt.ts`, tyne-chat/tyne#299): `askQuietly` takes
  a native message box's options, so every update question goes through it, upstream's `ask`
  included. Do not add a `dialog.showMessageBox` to the update flow: a native box takes focus from
  the composer, and its default button can catch the next Enter. The window is a child of the focused
  Tyne window, not `alwaysOnTop`, so it stays above Tyne but not other apps, and moves to whichever
  Tyne window comes to the front. F6 and "Check for updates" move focus in; no button takes focus
  until then, so a window system that focuses it anyway (Wayland may) cannot press one. A system
  notification announces it to screen readers, which do not read an unfocused window. Linux X11 is
  checked in real Electron; Windows, macOS, Wayland and real screen readers are checked by hand.
- **`ShellDownloadFormats.ts` may import only `@electron/common/BuildChannel`**:
  `fork-release-assets.mjs` runs it in a `vm` and stops on any other import
  (`ForkReleaseFeed.test.mjs` stubs two more, so it does not catch those).
- **The workflow** (`.github/workflows/fork-desktop-release.yaml`) runs by hand; a push to
  `desktop-test/<name>` builds artifacts only. It builds Windows x64 (unsigned Velopack), Linux x64
  and macOS arm64 (ad hoc in the build, then signed with the Developer ID and notarized by the
  `sign-macos` job, `scripts/fork-sign-macos.sh`, which runs only Apple's tools; `test-macos` then
  checks that the signed DMG passes Gatekeeper and the app starts,
  `scripts/fork-test-macos-launch.sh`; `macos_signing=ad-hoc` skips both and publishes the ad-hoc
  build when notarization is too slow), publishes the release as latest, and
  `fork-verify-update-feed.cjs` asks Velopack (the version in `package.json`) whether an installed
  Tyne is offered it. Versions are semver, higher than the last. Its token is read-only except in
  the publish and `retire-feeds` jobs, which run only `gh` and GitHub's own actions; keep builds,
  installs and anything from npm out of them. Every action is pinned to a commit.
- **Only the newest release keeps its update feed.** Velopack's GitHub source reads the ten newest
  releases and downloads `releases.win.json` from each one that has it, one after another: with ten
  that is 21 connections per check, which overran the check deadline while GitHub was slow
  (tyne-chat/tyne#508). Windows packages are built with `--delta None`, so only the newest feed is
  needed. After publishing, the `retire-feeds` job renames every older desktop release's feed to
  `releases.win.json.old`, then `verify` runs. If a release is ever deleted, name the previous
  release's feed back (`releases.win.json`), or installed Windows apps find no update. Publish no
  other kind of release in this repository: Velopack reads only the first page of ten, so ten of
  them after the last desktop release would hide its feed.
- **When GitHub has no macOS runner**, the macOS build is dropped unbuilt and the release run
  fails. `fork-desktop-release-retry.yaml` then waits 20 minutes and reruns only the failed jobs
  (the other platforms' builds are kept), up to six attempts of the run in all; it leaves any
  other failure alone (tyne-chat/tyne#259). Its token can rerun runs (`actions: write`) and does
  nothing else; it runs only `gh`.
- **Signed releases**: the publish job signs the release's `SHA256SUMS.txt` with an Ed25519 key
  (secret of the `desktop-release` environment, usable from `tyne` only), and installed apps install
  a Windows package or AppImage only if that signed list gives its name and SHA-256
  (`ForkReleaseSignature.ts`, called from `ShellSelfUpdate.ts`). Any new way of installing an update
  goes through the same check. Signing is `scripts/fork-sign-release-checksums.sh`; a test run from
  `tyne` without publishing runs it too (`check-release-signing`) and keeps the signed list. After
  publishing, `scripts/fork-check-published-signature.sh` checks the files at their public address, and
  tries again for five minutes: adding the macOS build replaces both, and GitHub hands out the old list
  for a moment (tyne-chat/tyne#1384). The public keys are in `ForkReleaseSignature.ts` and
  `scripts/fork-release-signing-keys.pem`, kept equal by its test; rotating the key is described there.
- **Breaks without a rebase conflict**: the workflow calls 15 `build-desktop --step` names from
  upstream's `tools/ci/src/desktop.rs` and copies its `vpk` arguments. Check both when upstream
  changes its desktop build.
- **Linux Electron**: upstream packages Linux only with its patched Electron (a VA-API fix compiled
  from Chromium source, given through `FLUXER_ELECTRON_DIST`; `electron/build-linux.sh`). GitHub's
  runners cannot compile it. Upstream publishes its build as the release named in
  `electron/runtime.json`, which pins the archive's SHA-256, and `scripts/custom-electron.cjs`
  accepts no other archive. The fork's release workflow downloads that release from upstream's
  public repository and checks it against the pin, so it follows upstream's Electron and patch with
  no work of ours. (Until upstream published it on 2026-10-21, the maintainers built their own,
  tyne-chat/tyne#187; upstream's pin refuses such builds.)
  `FLUXER_FORK_STOCK_LINUX_ELECTRON=1` still packages stock Electron for a local build (it skips
  those checks and leaves `VaapiOnNvidiaGPUs` off, `ChromiumRuntime.ts`). A new upstream
  requirement of this kind fails only at release time: the nightly rebase does not build the
  desktop app.
- **NVIDIA hardware video decoding** (`VaapiOnNvidiaGPUs`) is off unless the build sets
  `FLUXER_FORK_NVIDIA_VAAPI_DECODE=1`, although upstream turns it on. With nvidia-vaapi-driver, X11
  sessions show black video: three bugs in Chromium's X11 dma-buf import (ANGLE's GLX pixmap
  binding, DRI3 1.0 without modifiers, cached pixmaps). Wayland worked in a nested test.
  Details, test harness and reproducers in tyne-chat/tyne#187.

## Native add-ons

- 22 Node-API add-ons in Rust plus two helper crates, each its own Cargo workspace and `Cargo.lock`
  (24). Each add-on is a package `@fluxer/<name>` in `optionalDependencies`
  (`file:./native/<name>`), built for the current OS by `build.mjs` through `tools/ci`.
- At start, `NativeModulePreflight` loads those listed in `NativeModulePreflightModules.json` in a
  child process: a `fatal` failure stops the app, a `degraded` one (`app-store`, `gateway-socket`)
  is logged. Callers load add-ons lazily and treat a failure as a missing feature.
- A new add-on needs `DESKTOP_NATIVE_ADDONS` (`tools/ci/src/desktop_native.rs`), both lists in
  `build.mjs`, `package.json`, an OS list in `tools/ci/check-desktop-native-crates.sh`, a member
  line in the root `Cargo.toml`, `nativeRuntimeFilePatterns`, perhaps the preflight list, and skips
  in the root `deny.toml` (with `-D warnings`, a new duplicate version fails `cargo deny`).
- The crates are members of the root Cargo workspace since upstream's #3989 (2026-11-09), with no
  lockfile of their own. The script's `clippy` runs on Linux only and also checks the Windows add-ons
  for `x86_64-pc-windows-msvc`: install that target (`rustup target add`; upstream's CI does,
  `.devcontainer/Dockerfile` does not). macOS and Windows code is otherwise compiled only by a
  release or `desktop-test/` build.

## Where the fork hooks into upstream's files

- **Fork-owned**: `src/main/Fork*.ts`, `src/common/ForkLinks.ts`, `ForkAppWindowPreload.ts`,
  `ForkUnsavedEditsPreload.ts`, `ForkAppWindowContract.ts`, `ForkUnsavedEditsContract.ts`,
  `scripts/fork-*`, `build_resources/icons-tyne/`, the workflows (`fork-desktop-release*.yaml`,
  `fork-macos-icon.yaml`).
- **Appended blocks** in `Window.ts`, `ShellDownloadFormats.ts` and the builder config; override
  blocks after the tables they change in `DesktopIdentity.ts`, `Constants.ts`, `UserDataPath.ts`,
  `DesktopTray.ts`, `ChromiumRuntime.ts`; one-line hand-overs in `index.ts`, `DeepLinks.ts`, `DesktopRuntimeDiscovery.ts`,
  `Updater.ts`, `UpdaterDownloads.ts`, `Troubleshooting.ts`, `preload/index.ts`, `common/Types.ts`,
  `build.mjs`.
- **Inside upstream's lines**, where conflicts come: `Window.ts` (`getMainWindow`,
  `isAppDocumentWindowContents`, `showWindow`, `setQuitting`, the fullscreen guard, `createWindow`'s
  handlers), `ShellSelfUpdate.ts`, `BrowserHandoff.ts`, `Menu.ts`, `DisplayMedia.ts`,
  `MainI18n.ts`, the builder config's package and signing lines, and "Fluxer" strings.

`ShellDownloadFormats.ts` keeps, unmarked above its fork note, four Linux format helpers upstream
deleted; `forkReleaseAssetName` uses them. A main-process string needs `FALLBACK_STRINGS` in
`MainI18n.ts`, a descriptor in `DesktopLocaleBridge.ts`'s `NATIVE_MESSAGES` (fork ones in
`ForkAppWindowMessageDescriptors.ts`) and the fork catalogues.

## Network calls

- **Updates** go to github.com, not the Tyne API. Self-updating installs: one GET of the JSON 2
  minutes after start, then every 6 hours, and one per click on "Check for updates"; overlapping
  checks share one request; a failed check waits for the next; nothing installs or retries without
  the user. Other Linux installs: the web app asks every 5 minutes and on focus, and main caches the
  JSON for 5 minutes.
- **The API**: proxied requests count against the user's rate limit as a browser's do. A restored
  layout of N extra windows boots the web app N+1 times, spaced only by the load queue; an account
  change reloads every other window. No test counts these requests.
- **Spellcheck dictionaries** (Hunspell: Linux, and the other systems when chosen) are in the
  build, never downloaded: upstream fetches them from Fluxer's static host (`STATIC_CDN_URL`).
  `build.mjs` calls `scripts/fork-spellcheck-dictionaries.mjs`, which takes each catalogue entry
  (`SpellcheckDictionaries.ts`) from its npm package, checks it against the catalogue's SHA-256 pin
  and writes it gzipped to `dist/fork-spellcheck-dictionaries/` (39 packages, about 30 MB; 151 MB
  unpacked), cached in `node_modules/.cache`. `ForkSpellcheckDictionaries.ts` reads them first and
  refuses downloads (hand-overs in `Spellcheck.ts`); a language missing from the build falls back
  as after a failed download: the system's Hunspell dictionary where upstream allows it, or none on
  Linux, the system spellchecker elsewhere (tyne-chat/tyne#1034). When upstream changes a pin, the
  build fetches the new version, and stops if npm has no matching file.

## Tests and checks

- `pnpm --filter fluxer_desktop typecheck` and `test` (`CHECKS.md`). `src/common/BuildChannel.ts`
  reads `__FLUXER_BUILD_CHANNEL__`, which `scripts/build.mjs` defines from `BUILD_CHANNEL` (default
  `stable`). `test` is upstream's `vitest run` (its `*.test.ts`, since #4225); the fork's tests run
  after it as `posttest`, which pnpm runs after `test` and which preloads
  `scripts/fork-test-build-channel.mjs`, defining it the same way, as most modules the tests import
  read it. The fork's tests are `node --test` over `src/**/*.test.mjs`, with Electron stubbed (`installElectronStub` in
  `src/main/ForkLocalAppTestSupport.test.mjs`, a copy of the helper upstream removed).
- Fork tests: `src/main/Fork*.test.mjs`; web side `ForkAppWindows.test.ts`,
  `ForkAppWindowBridge.test.ts`. Put logic that needs no Electron in a `Fork*.ts` module so it can
  be tested. The `Window.ts` block is tested through upstream's `createWindow` with fake windows
  (`ForkExtraAppWindows.test.mjs`, a fresh copy of the module per test); a new step in the block
  gets a case there. A `fluxer_common/js/fluxer-desktop-ipc` change also needs the root guide's "every other
  workspace package" loop and the web typecheck.
- Native code: the Rust lines in `CHECKS.md`. As members of the root workspace, the crates' tests
  run in its `cargo test --workspace`, with `tools/ci`'s tests of the add-on registry and of the
  preload's imports
  (`the_real_preload_closure_resolves`, which fails on an import it cannot follow).
- Packaging or workflow: a `desktop-test/<name>` build. Only a real release exercises publishing:
  check the run's conclusion, the release, and the verify step's output.
