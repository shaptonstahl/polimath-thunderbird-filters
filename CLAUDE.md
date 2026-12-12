# Polimath Filters — Agent Context

## What this is

A Thunderbird MailExtension (Manifest V2) that replaces the built-in filter editor. No server, no build step, no external runtime dependencies. Three JS files run directly in Thunderbird's extension context.

## Commands

```sh
npm test                  # Run the filter-engine test suite (Node 18+)
npm run build:confusables # Re-fetch Unicode confusables.txt and regenerate confusables-data.js
npm run sync-version      # Copy package.json's version into manifest.json
./scripts/export-stored-filters.sh  # Offline export from a profile folder (live or restored); safe while Thunderbird runs
./scripts/verify-xpi.sh <file.xpi>  # Assert a built .xpi contains every referenced file
./scripts/setup-dev.sh             # One-time clone setup: pre-commit hooks + webext-linter
./scripts/check-webext.sh [xpi]     # Run Thunderbird's webext-linter on the packaged files, or on a built .xpi
./scripts/check-version.sh          # Fail if package.json and manifest.json versions drift
./scripts/check-release-bump.sh     # Fail if packaged files changed without a version bump
./scripts/bump-version.sh <bump>    # Bump the version (patch|minor|major|x.y.z) and commit it
./scripts/screenshot-harness/take-screenshots.sh  # Regenerate ATN listing screenshots 01-06 (00-entry-point.png is captured by hand)
pre-commit run --all-files          # Run the hooks over the whole tree (pre-commit install enables them)
shellcheck scripts/*.sh scripts/*/*.sh   # Lint shell scripts (CI runs this on every push and PR)
```

`confusables-data.js` is a committed generated file. Regenerate it and commit the result when updating the Unicode data version. The XPI build does **not** regenerate it — CI packages the committed copy as-is, so a stale commit ships stale data.

## Architecture

```
confusables-data.js  Generated — sets self.CONFUSABLES_MAP (Unicode TR39 lookalike data)
filter-engine.js     Pure evaluation logic — no DOM, no Thunderbird API calls (except messenger, injected)
backup.js            Mail-folder backups (ADR-009) — build, rotate, find, read; depends on filter-engine
background.js        Listens for new mail in monitored folders, loads filters, calls filter-engine; schedules backups
options.js           Options page UI — filter list, condition tree editor, run-on-folder modal
scripts/
  build-confusables.js       Fetches confusables.txt from unicode.org, writes confusables-data.js
  export-stored-filters.sh   Decodes storage.local from a profile's IndexedDB (snappy + structured clone) in stdlib Python
  verify-xpi.sh              Checks a built .xpi against every path manifest.json and options.html reference
  check-release-bump.sh      Fails when a packaged change lands without a version bump
  bump-version.sh            Bumps the version and commits it; push to release
  setup-dev.sh               One-time setup: installs the pre-commit hooks and the linter clone
  check-webext.sh            Runs Thunderbird's webext-linter over the packaged file set
  xpi-files.txt              The packaged file set: read by the CI zip step and by check-webext.sh
```

`confusables-data.js` is loaded before `filter-engine.js` in both the background page and the options page. `filter-engine.js` accesses `CONFUSABLES_MAP` as a direct global; if the file is absent (e.g., in test contexts that don't load it), both confusables operators degrade gracefully.

`filter-engine.js` is loaded in both the background page and the options page. It must stay dependency-free and DOM-free so the test suite can run it in Node.js via `vm.runInContext`.

## Testing approach

`test/backup.test.js` loads `filter-engine.js` then `backup.js` into one VM context with a mock mail folder (`makeBackupContext`). Pass Node's `File` into the context; TextEncoder/btoa are absent there, which is why `backup.js` encodes base64 itself. Compare arrays from the VM with `Array.from(...)` — cross-realm arrays fail `deepEqual`, and cross-realm Sets fail `instanceof` (duck-type them).

`test/background.test.js` loads the whole background set (`confusables-data.js`, `filter-engine.js`, `backup.js`, `background.js`) with a mock `messenger` whose timers are recorded rather than run (`makeBackgroundContext`). A test fires a timer, an alarm or a message itself. `Date.now()` is stubbed to 0 there (`stubDate`), so the startup staleness check always finds the backup due whatever the local date is; pass the real clock when a test needs a fresh backup not to be due.

The test suite (`test/filter-engine.test.js`) uses Node.js built-in `node:test` and `node:vm`. It creates isolated VM contexts to inject a mock `messenger` object, then loads `filter-engine.js` into that context. This allows testing a browser-extension script in Node without a browser.

- Pure-function tests share a single context (`const E = makeContext()`).
- Action-tracking tests create a fresh context per test via `makeContext(messages, fullMessages, contactEmails)` so `calls` arrays don't bleed between tests. `contactEmails` is an array of address strings used to populate the mock `messenger.addressBooks`/`messenger.contacts`.
- Tests that need confusables operators pass a fourth argument `confusablesMap` to `makeContext()`. Do not load `confusables-data.js` in tests — inject a small hand-crafted `Map` instead. `TEST_CONFUSABLES_MAP` at the top of the test file is the shared fixture.

Do not introduce external test dependencies. Do not mock the DOM — options.js is not tested by the automated suite.

## Key design decisions

- **All-match semantics with a terminal `ending`**: for each message, filters are evaluated in list order and every matching filter's actions run. Each filter ends in exactly one mutually-exclusive way, stored in `filter.ending`: `{ type: "continue" }` (default — later rules still run), `{ type: "stop" }` (end processing but keep the message), `{ type: "move", folderId, folderName }`, or `{ type: "delete" }`. Stop/move/delete all end the message's processing. Move and delete are no longer actions in `actions`. See `docs/decisions/ADR-007-all-match-and-stop-processing.md`.
- **Source-folder scoping**: a filter declares `sourceFolderIds`, a subset of the global `monitoredFolders` list. The background listener runs a filter only when new mail appears in one of its source folders; this is what makes a move ending idempotent (a moved message no longer matches the filter that moved it). See `docs/decisions/ADR-006-multi-folder-monitoring-and-source-folder-scoping.md`.
- **`filterAppliesToFolder(filter, folderId, accountId)`**: the single scope check used by `runFiltersOnFolder` (and the background listener's equivalent). New filters use `sourceFolderIds`; legacy `accountIds` filters are still honored when an `accountId` is supplied.
- **`detectMoveCycle(filters, focusFilterId)`**: builds the move graph (source scope → move destination, from each filter's `ending`) for enabled filters and returns the first cycle (or `null`). `options.js` rejects saves/enables that would create a cycle — the one shape source scoping alone cannot make idempotent. Passing a filter id scopes detection to cycles that filter participates in, so a pre-existing loop in an unrelated filter does not block editing/enabling this one.
- **Schema versions and `migrateFilters(filters, fromSchema, env)`**: the single migration pipeline (ADR-008). `CURRENT_SCHEMA` is 4; the schema table lives at the top of the section in `filter-engine.js`. It is pure — `env` supplies `inboxByAccount`, and optionally `folderIds`/`tagKeys` to validate references — and returns `{ filters, warnings, changed }` with each warning naming its filter. Schema 1 (≤1.10.1) is the only one where an empty `accountIds` means *every* account, which is why imports must know their source version: `importSchema(envelope)` reads `schemaVersion`, then `extensionVersion`, then assumes 2. Stored data goes through `migrateStoredFilters` (unversioned = schema 2, because 2.0.0 shipped the empty-list change without rewriting storage) and `saveMigratedFilters`, which stamps `schemaVersion` only once no `accountIds` remain. Imports use `buildMigrationEnv` + `migrateFilters` per filter and show the warnings in the import dialog. A legacy `stopProcessing` flag without move/delete becomes a `stop` ending. Add the next format change as a step inside `migrateFilters`, bump `CURRENT_SCHEMA`, and extend `schemaForExtensionVersion`. `migrateFiltersToSourceFolders`/`migrateFiltersToEnding` remain as thin legacy wrappers.
- **`monitoredFolders` seeding**: the global list is seeded with every account's Inbox on first run after upgrade.
- **Eager full-message prefetch**: when any active filter needs body/cc/bcc, `runFiltersOnFolder` fetches full content for all messages up front in parallel batches of 10 before evaluating any conditions. The trade-off is documented in `docs/decisions/ADR-002-eager-full-message-prefetch.md`.
- **Eager address-book prefetch**: same pattern as full-message prefetch — when any active filter uses `in-address-book`, `fetchAddressBookEmails` is called once before the evaluation loop and kicked off in parallel with full-message prefetching. Documented in `docs/decisions/ADR-003-eager-address-book-prefetch.md`.
- **`conditionNeedsProp(node, predicate)`**: the generic tree-walk helper for detecting whether a condition tree touches any field matching a predicate. Both `conditionNeedsFullMessage` and `conditionNeedsAddressBook` delegate to it. Add new external-data condition checks the same way.
- **`BOOLEAN_FIELDS` Set in `options.js`**: controls which fields render as a yes/no select (no operator, no text input). Add new boolean-style fields here in addition to `getField`.
- **`NO_VALUE_OPS` Set in `options.js`**: controls which operators hide the value input and case-sensitivity toggle in the condition editor. Add operators that take no value here (e.g., `has-confusable`).
- **Body normalization** (`extractBodyText`): HTML parts drop comments and `<head>`/`<style>`/`<script>` blocks before tag stripping; plain-text parts strip only a known list of HTML tag names (a generic `<[^>]*>` would eat `<user@host>` and `a < b`); both reduce URLs to scheme + host. Every one of these closed a real false positive — CSS class names, SendGrid's `-2F` URL encoding (every link contains `w-2F`), tracking slugs.
- **Backups as mail messages** (ADR-009, `backup.js`): opt-in; stored in a folder always named `Polimath Filters Backups` (found by name after a reinstall, since MailFolderIds are session-scoped and every setting is gone) in the account in `backupSettings.accountId`. Messages come from `backups@polimath-filters.invalid`; rotation deletes only messages from that address in that folder. Each Message-ID is unique (`messages.import` rejects duplicates) and each message carries `X-Polimath-Filters-Backup-Hash`, the fingerprint of the content it holds. The envelope is an export envelope plus `monitoredFolders`; restore goes through `startImport` in `options.js`, which also merges those monitored folders. The background never writes a backup of an empty filter list — it would become the day's newest and rotate the real ones out.
- **Backup scheduling** (`background.js`): a 3-minute debounce after filter/monitored-folder changes (0 when backups are first turned on), an hourly staleness check when no backup is under 24 h old, and a repeating `alarms` alarm for the same check so it runs when Thunderbird wakes after sleep (timers pause while the machine sleeps). A failed attempt never updates `lastHash`/`lastBackupAt`, only `lastError`: recording it as the latest would make every later attempt "unchanged" and rotate out the good backup. Rotation only considers messages that read as valid backups, so one that cannot be read yet (still indexing, not downloaded on IMAP) is kept rather than deleted. The options page nudges the background with `runtime.sendMessage({type: "polimath-filters/backup-now"})`; `alarms` is a hard ATN permission requirement (the linter checks API use), so it must stay in `manifest.json`. "Unchanged" is confirmed against the chosen folder only: the newest backup message there, by identity or by being newer than `lastBackupAt`, else by reading it and matching its `X-Polimath-Filters-Backup-Hash` header; runs are serialized so simultaneous requests write one backup.
- **Regex caching**: compiled regexes are cached by `pattern\x00caseSensitive` key for the lifetime of the page. The null-byte separator is intentional — it cannot appear in a user-supplied pattern or boolean.
- **`CONFUSABLES_MAP` global**: set by `confusables-data.js` before `filter-engine.js` loads. `filter-engine.js` guards all accesses with `typeof CONFUSABLES_MAP !== "undefined"` so the engine degrades gracefully when the data file is absent. See `docs/decisions/ADR-004-unicode-confusables-operators.md` for the full design rationale.
- **`skeletonize` order**: skeletonize before case-folding (`toLowerCase`). Some skeleton targets are uppercase ASCII (e.g., digit `0` → `"O"`); case-folding first would produce wrong codepoints before the map lookup. See ADR-004.
- **`collectFolders` returns a value**: the helper returns an array (not an output-parameter accumulator) to match modern JS conventions.

## Conventions

- No comments that restate the code. Comments only for non-obvious invariants or workarounds.
- Section dividers use `// ── Name ──────────` style.
- `messenger` is the global Thunderbird WebExtensions API — treat it like `browser` in Firefox extensions.
- Async/await throughout. No callbacks, no `.then()` chains.
- `JSON.parse(JSON.stringify(x))` is the intentional deep-clone idiom for filter objects. Do not replace with `structuredClone` without testing that Thunderbird's JS environment supports it.
- Squash-style commits: put one logical change in one commit (before bumping, stage everything and commit once), then let `bump-version.sh` add the version commit. Docs-only changes (README, STATUS, CLAUDE.md, `docs/`) still need a version bump only if a packaged file changes; see `scripts/check-release-bump.sh` for what counts.
- Before a git commit suggest a new version number. First digit is a breaking change, second is a standard feature, third is a bug fix. `package.json` is the single source of truth for the version; `npm version <semver>` bumps it and keeps `manifest.json` in sync via the `version` lifecycle hook. Never hand-edit `manifest.json`'s `version` — the pre-commit hook repairs it from `package.json`, or run `npm run sync-version` yourself.
- Releasing is one command: `scripts/bump-version.sh patch` (or minor/major) bumps `package.json` and `manifest.json` and commits them, then `git push origin main` lets CI tag and publish. `npm version` deliberately does not create a tag (`.npmrc` sets `git-tag-version=false`, which also skips npm's commit — hence the wrapper): CI is the only tagger, and it creates `v<version>` plus the GitHub release when a push to `main` changes the version. A packaged-file change without a bump fails CI via `scripts/check-release-bump.sh`, so nothing shipped can sit unreleased.
- No need to build the xpi manually - it's part of a git action
- Adding a new file that the extension loads at runtime? Add it to `scripts/xpi-files.txt`. That allowlist is the single source of truth: the CI zip step builds from it (`zip -r … -@ < scripts/xpi-files.txt`) and `scripts/check-webext.sh` reviews it. `scripts/verify-xpi.sh` runs in CI right after the zip and fails the release if a referenced file was left out — v1.10.0 shipped to AMO without `confusables-data.js` for exactly this reason.
- The hooks come in two stages: commit hooks (version sync, shellcheck, tests, webext-linter) and a `pre-push` guard (`scripts/check-release-bump.sh`, the same packaged-file/version check CI runs). `scripts/setup-dev.sh` installs both.
- Shell scripts must pass `shellcheck` on its **default** profile — that is the CI gate. House style is `[[ ]]` tests, bare `"$var"` (no `${braces}` except for `:-` defaults), 4-space indent. Do not adopt `-o all` wholesale: SC2250 would require braces everywhere and conflicts with the existing scripts.
- AMO's validator flags the Thunderbird-only permissions (`messagesRead`, `messagesMove`, `messagesDelete`, `messagesUpdate`, `messagesTagsList`, `messagesImport`, `accountsRead`, `accountsFolders`, `addressBooks`) as invalid. These are warnings from the Firefox schema and are expected — do not remove them.
- ATN's automated review is Thunderbird's webext-linter, and its `missing-permission` finding is a hard rejection, not a warning: whenever code starts calling a new API, add the permission it needs to `manifest.json` and re-run `scripts/check-webext.sh` (the pre-commit hook does it for you, and CI runs the same review on every push). v3.2.0 was rejected because `options.js` called `messenger.messages.tags.list()` without declaring `messagesTagsList`.
