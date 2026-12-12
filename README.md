![Polimath hero image](assets/polimath_hero_POLIMATH.jpeg)

# Polimath Filters

A Thunderbird Mail Extension that replaces the built-in filter editor with a more powerful one. Conditions can be any boolean combination of AND, OR, and NOT groups, and any condition can match against a regular expression.

> [!NOTE]
> Originally, I built this for me, so I could use regular expressions to filter out spam that uses Unicode to evade other filters. It's evolved, and I depend on it to help manage my inboxes. If you find it useful, I'm glad! If you have suggestions, or just appreciate it, please let me know. polimath-software@haptonstahl.org

## Features

- **Arbitrary boolean logic** — nest AND, OR, and NOT groups to any depth
- **Regular expression matching** — full ECMAScript (JavaScript) regex syntax
- **Case-sensitivity toggle** — per-condition, defaults to case-insensitive
- **Nine condition fields** — Subject, From, From name, To, CC, BCC, Body, Has attachment, Sender in address book
- **Unicode confusable detection** — detect homoglyph/lookalike characters or match strings that are visually similar (e.g. Cyrillic "а" vs Latin "a")
- **Seven actions** — Mark read/unread, Add/Remove star, Add/remove tag, Mark as spam — plus a per-rule ending (continue, stop, move to a folder, or delete)
- **Automatic backups** — opt-in; saved as messages in a mail folder you choose, kept daily for 30 days then monthly forever, and offered back automatically after a reinstall
- **Import / Export** — share filters between Thunderbird profiles or back them up as JSON files
- **Offline export** — extract filters directly from a profile, even a restored copy or while Thunderbird is running (`scripts/export-stored-filters.sh`)
- **Automatic filtering** — runs on new mail in any folder you choose to monitor
- **Folder scoping** — each filter applies to a subset of the monitored folders
- **Manual run** — apply any filter (or all filters) to an existing folder
- **Dry run** — preview how many messages a filter would affect without changing anything
- **Smart folder scan** — messages moved or deleted by an earlier filter are skipped by later ones; full message content is fetched in parallel batches only when needed

## Privacy

Polimath Filters collects nothing: no accounts, no analytics, no telemetry, and
no network requests. Email is read only inside Thunderbird, on your computer,
and filters are stored in Thunderbird's local extension storage. Optional
backups are saved as messages in a mail account you choose; on a server-based
account, Thunderbird syncs them to that server. See
[PRIVACY.md](PRIVACY.md) for the full policy.

## Installation

### Compatibility

Requires **Thunderbird 121 or later** (desktop). Most recently tested on Thunderbird 159.0. There is no upper version limit; the extension uses Manifest V2, which current Thunderbird still supports.

### From addons.thunderbird.net

The extension is [submitted to addons.thunderbird.net](https://addons.thunderbird.net/en-US/thunderbird/addon/polimath-filters/) and **awaiting review**. Once it is approved this will be the recommended route, since it brings automatic updates. Until then, use a release XPI.

### From a release XPI

1. Download the latest `.xpi` from the [Releases page](https://github.com/shaptonstahl/polimath-thunderbird-filters/releases).
2. Open Thunderbird.
3. Open **Tools → Add-ons and Themes** (or press `Ctrl+Shift+A`).
4. Click the gear icon and choose **Install Add-on From File…**.
5. Select the downloaded `.xpi`.

This survives a restart. It will not auto-update until the add-on is approved on addons.thunderbird.net, so check the Releases page for new versions.

### As a temporary add-on

For development, or to try a change without packaging it:

1. Clone this repository.
2. Open **Tools → Add-ons and Themes** (`Ctrl+Shift+A`).
3. Click the gear icon and choose **Debug Add-ons**.
4. Click **Load Temporary Add-on…** and select `manifest.json` from the repository root.

The extension unloads when Thunderbird restarts.

> [!CAUTION]
> Don't hand-roll an XPI with `zip -r polimath-filters.xpi .` — that sweeps in `test/`, `docs/`, and `.github/`, and it is easy to omit a file the manifest needs. Releases are built and verified by CI; see [Releases and packaging](#releases-and-packaging).

## Usage

Open **Tools → Add-ons and Themes** (`Ctrl+Shift+A`) and click the 🔧 **Add-on Options** (wrench) button on the Polimath Filters card. The editor opens in a new tab.

![The Polimath Filters card in Add-ons and Themes, with the wrench (Add-on Options) button](assets/screenshots/00-entry-point.png)

### Creating a filter

1. Click **+ New Filter**.
2. Give the filter a name.
3. Optionally restrict the filter to one or more monitored folders (see [Folder scoping](#folder-scoping)).
4. Build a condition tree (see below).
5. Add one or more actions.
6. Click **Save**.

Filters are evaluated in list order. Every matching filter applies in order; a filter that moves or deletes the message, or whose **Do not process subsequent rules** selector is set, ends that message's processing so later filters skip it.

### Building a condition tree

The root node is always an AND or OR group. Inside any group you can:

| Button | What it does |
|---|---|
| **Switch to OR / AND** | Toggle the group type |
| **+ Condition** | Add a leaf condition to this group |
| **+ Group** | Add a nested AND group inside this group |
| **Wrap in NOT** | Surround this node with a NOT |
| **Unwrap** | Remove the NOT wrapper, keeping its child |
| **Duplicate** | Insert an identical copy of this group immediately after it |
| **×** | Delete this node (not available on the root) |

A **NOT** node inverts exactly one child, which can itself be any group or condition.

**Example** — match invoices not from your own domain:

```
AND
├── Subject  contains  "invoice"
└── NOT
    └── From  ends with  "@mycompany.com"
```

### Condition fields and operators

**Fields**

| Field | What is matched |
|---|---|
| Subject | The email subject line |
| From | The full sender field (name and address) |
| From name | The display name only, extracted from `Name <addr>` format; empty if sender is address-only |
| To | All To: recipients joined with `, ` |
| CC | All CC: recipients (requires reading full message) |
| BCC | All BCC: recipients (requires reading full message) |
| Body | Full message text (requires reading full message). HTML tags, `<style>`/`<script>`/`<head>` blocks and comments are removed; HTML tags that leak into plain-text parts are removed; URLs are shortened to scheme and host (`https://www.paypal.com/signin?…` → `https://www.paypal.com`) so tracking tokens can't match |
| Has attachment | `yes` or `no` |
| Sender in address book | `in address book` or `not in address book` — checks the sender's email against all of your Thunderbird address books, including remote/CardDAV sources like Google Contacts |

> [!TIP]
> CC, BCC, and Body conditions trigger a full message download. For large folders, place these conditions inside an AND group after cheaper header conditions so short-circuit evaluation can skip the download for non-matching messages.

**Operators** (not available for Has attachment or Sender in address book)

| Operator | Behaviour |
|---|---|
| contains | Substring match |
| does not contain | Substring absent |
| is | Exact equality |
| is not | Exact inequality |
| starts with | Prefix match |
| ends with | Suffix match |
| matches regex | ECMAScript regular expression — see [Regex](#regex) |
| has confusable character | True if the field contains any non-ASCII Unicode character that looks like an ASCII character (e.g. Cyrillic "а" → Latin "a"). No value input needed. |
| confusable with | True if the field, after replacing lookalike characters with their ASCII equivalents (skeletonization), contains the given value. Useful for catching homoglyph-based phishing (e.g. "pаypal" with Cyrillic "а" matches "paypal"). |

**Aa toggle** — Each condition has a small **Aa** button. When grey (default) the match is case-insensitive. When blue it is case-sensitive.

### Actions

| Action | Details |
|---|---|
| ✅ Mark as read | Sets the read flag |
| Mark as unread | Clears the read flag |
| ⭐ Add star | Flags the message with a star |
| Remove star | Clears the star flag |
| 🏷️ Add tag | Select a tag from your Thunderbird tag list |
| Remove tag | Select a tag to remove |
| 🔥 Mark as spam | Flags the message as junk (does not move it to the Spam folder — see note below) |

Multiple actions can be stacked on a single filter and execute in order. Below the actions, an **After this rule matches** selector picks exactly one ending:

- **➡️ Continue processing with subsequent rules** (the default)
- **🛑 Do not process these messages with subsequent rules**
- **📁 Move to a folder**, or 
- **🗑️ Delete**. 

The last three end the message's processing.

> [!IMPORTANT]
> **Mark as spam** only sets the junk flag; it does not move the message to the Spam folder. To have junk moved to the Spam folder automatically, enable it in Thunderbird's Junk settings (Account Settings or General).

### Folder scoping and monitored folders

Automatic filtering is no longer limited to the Inbox. There are two levels:

- **Monitored folders** — the global list of folders the extension watches for automatic filtering. Open **Monitored folders…** from the filter-list toolbar to pick them. On first run after upgrading, this is seeded with every account's Inbox, so existing behavior is unchanged.
- **Source folders** — in each filter's editor, the **Folders** section lists the monitored folders and lets you check the subset that filter applies to. Use **Apply to all monitored folders** to check every one.

A filter only runs on mail that appears in one of its checked folders. This is what keeps a "Move to a folder" ending idempotent: once a message is moved out of a folder, it no longer matches filters scoped to that folder, so it cannot be moved back and forth.

> [!IMPORTANT]
> Filters whose move endings would form a loop (e.g. one filter moves Inbox → Bills and another moves Bills → Inbox) are rejected when you save, so a message can never bounce between two folders forever.

### Backups

**Backups…** in the toolbar turns on automatic backups. Each backup is an email
message, with your filters attached as JSON, in a folder named
**Polimath Filters Backups** inside the account you choose. The status line under
the account picker names that account, so it is always clear where a backup
went:

- **Local Folders** keeps backups on this computer.
- A server-based account (IMAP, Exchange) also keeps them on the server, so they
  survive a lost profile or a new computer. Your filter definitions are then
  stored on that server.

A backup is made a few minutes after you change filters or monitored folders,
and at least daily while Thunderbird runs; nothing is written when nothing
changed. The newest backup of each day is kept for 30 days, then the newest of
each month, forever. Rotation only ever deletes the add-on's own backup
messages, and follows the account's deletion setting, so a rotated backup
usually goes to Trash first (on Gmail it does).

Each backup is also marked with its content's fingerprint, in an
`X-Polimath-Filters-Backup-Hash` header, so **Back up now** can tell whether the
backup of your current filters is still there: if you deleted the last backup,
the next one is written rather than skipped.

The daily check also runs when Thunderbird wakes after the computer was asleep,
and a failed attempt is never recorded as a backup: the next check tries again
and **Backups…** shows what went wrong. **Back up now** writes a backup only
when something changed; when nothing has, it says so instead of adding a
duplicate, and the date of the last backup stays as it was. It still writes one
if the backup of that content has gone from the folder (deleted, or the folder
cleaned out), since the "nothing changed" record lives with the add-on, not with
the backups.

**Restore from mail…** opens any folder and lists its messages: backups can be
selected, and anything else is shown with the reason it can't be used. A
restore goes through Import, so filters from older versions are upgraded and
anything that didn't carry over is listed. If the add-on starts with no filters
and finds a Polimath Filters Backups folder, it offers to restore from it.

Removing the add-on deletes its filters. To upgrade, install the new version
over the old one instead of removing it first.

### Restoring after removal

Removing the add-on makes Thunderbird delete its stored filters immediately, and
nothing inside Thunderbird can bring them back. What you can recover depends on
what was saved before the removal:

1. **Automatic backups were on.** Reinstall the add-on. With no filters stored,
   it looks for a **Polimath Filters Backups** folder in every account and
   offers to restore the newest backup. You can also use **Backups… → Restore
   from mail…** and pick any folder.
2. **You have an export file.** Reinstall, then use **Import…**. Files from any
   earlier version are upgraded as they are imported.
3. **You have a filesystem backup of your Thunderbird profile** from before the
   removal. Restore the profile to a separate folder and run
   `scripts/export-stored-filters.sh -p <that folder>` to get an export file
   (no need to start Thunderbird on it), then Import that file.
4. **None of these.** The filters cannot be recovered.

To upgrade, install the new version over the old one (**Add-ons and Themes →
gear menu → Install Add-on From File…**) instead of removing it first; that
keeps your filters.

**Advanced safety net.** Thunderbird has two settings, in **Settings → General
→ Config Editor**, that keep an add-on's storage through a removal:
`extensions.webextensions.keepStorageOnUninstall` and
`extensions.webextensions.keepUuidOnUninstall`. Both must be `true` *before*
the removal; the second keeps the add-on's internal ID, without which a
reinstall cannot find the kept data. They apply to every add-on, and are meant
for development, so prefer backups.

### Import and export

The filter list toolbar has **Export…** and **Import…** buttons for sharing filters between Thunderbird profiles or creating backups.

- **Export** opens a modal where you select which filters to include. The selected filters are saved as a `.json` file.
- **Import** reads a previously exported `.json` file and shows each filter with a checkbox. Files from any earlier version are upgraded to the current format as they are imported; anything that did not carry over cleanly (a move target or tag that does not exist in this profile, a filter left with no source folders, an invalid regex, conflicting endings) is listed under that filter. Files from a newer version of the add-on are refused with the version needed. If an imported filter has the same name as an existing one, a **Compare** button lets you view both side-by-side and rename either before importing.

**Offline export** — the bundled shell script extracts filters straight from a profile folder: your live profile (it reads a copy, so Thunderbird can stay open), or a profile restored from a filesystem backup. Without `-p` it looks for the default profile in `~/.thunderbird`, the snap and flatpak locations, `~/Library/Thunderbird` (macOS) and `%APPDATA%\Thunderbird` (Windows). It reads the add-on's IndexedDB storage directly, so it needs nothing but Python 3:

```sh
scripts/export-stored-filters.sh -l                # list saved filters
scripts/export-stored-filters.sh -p ~/.thunderbird/abc123.default  # export from a specific profile
scripts/export-stored-filters.sh -o my-filters.json # export to a named file
```

The output file can be imported back via the UI's Import button. It records the installed add-on version and data format, so Import upgrades it correctly. Requires only Python 3 (standard library; no extra packages needed).

### Running filters manually

Every filter row has a **▶** (run) button. The top of the filter list also has **▶ Run all on folder…**. Both open a folder picker.

- **Run** — evaluates conditions and executes the actions of every matching rule per message, in order.
- **Dry Run** — evaluates conditions without executing anything, so you can preview what would match.

After running, the window shows the folder you scanned and a table of every message that matched any rule, with columns **Subject**, **From**, **To**, and **Rules Applied**. Drag the column borders to resize them; the widths are remembered between sessions. The table scrolls both vertically and horizontally.

**All-match behaviour** — a message can match more than one rule, and the **Rules Applied** column lists every rule whose actions ran, in order. A rule whose ending moves or deletes the message ends that message's filtering so later rules skip it (incoming-mail processing behaves the same way).

## Regex

Conditions that use **matches regex** accept ECMAScript regular expressions — the same engine as JavaScript's `new RegExp()`. This means:

- Standard character classes: `\d`, `\w`, `\s`, `\b`
- Quantifiers: `*`, `+`, `?`, `{n,m}`
- Groups and alternation: `(a|b)`, `(?:...)`, `(?=...)`, `(?!...)`
- Named capture groups: `(?<name>...)` (ES2018+, works in modern Thunderbird)
- Lookbehind: `(?<=...)`, `(?<!...)` (ES2018+)

The `i` (case-insensitive) flag is added automatically unless the **Aa** toggle is active. Other flags (`g`, `m`, etc.) cannot be set from the UI; use `(?m)` inline mode if you need multiline anchors.

An invalid regex (e.g. an unclosed `[`) evaluates silently to `false` rather than throwing an error.

**Examples**

| Pattern | Matches |
|---|---|
| `\[JIRA-\d+\]` | Subjects like `[JIRA-1234] Fix login` |
| `.*@(gmail\|yahoo)\.com` | Senders on Gmail or Yahoo |
| `(?i)urgent` | The word "urgent" in any case (redundant if Aa is off) |
| `^\s*$` | Empty or whitespace-only body |
| `^Re:` | Reply subjects (the "Re:" prefix) |
| `no-?reply@` | Automated "no-reply" senders |
| `\b(unsubscribe\|opt-?out)\b` | Marketing emails mentioning opt-out |
| `\b(urgent\|asap)\b` | Subjects flagged as urgent |
| `^\d{4}-\d{2}-\d{2}` | Subjects that start with a date like `2026-10-22` |

### Resources

- [MDN Regular Expressions Guide](https://developer.mozilla.org/en-US/docs/Web/JavaScript/Guide/Regular_expressions) — the definitive guide to the JavaScript regex syntax this extension evaluates.
- [regex101.com](https://regex101.com/?regex=no-%3Freply%40&testString=noreply%40example.com%0Ano-reply%40anotherexample.com%0Aseriouslydontreply%40rude.com&flags=gm&flavor=javascript&delimiter=%2F) — an interactive tester with live explanation and reference. This link preselects the JavaScript flavor, but verify the **Flavor** (top-left) reads **JavaScript** — it must not be PCRE2.

## Data format

Filters are stored in `browser.storage.local` under the key `filters` as a JSON array. The global
monitored-folder list is stored under the key `monitoredFolders` as an array of folder ids. Each
filter object:

```jsonc
{
  "id": "550e8400-e29b-41d4-a716-446655440000",   // UUID
  "name": "Archive invoices",
  "enabled": true,
  "sourceFolderIds": [],                           // monitored folder IDs the filter applies to; empty = no folders
  "condition": { /* ConditionNode — see below */ },
  "actions": [ /* Action[] — see below */ ],
  "ending": { "type": "continue" }                 // how the rule ends — see Ending below
}
```

**ConditionNode**

```jsonc
// Group
{ "type": "and" | "or", "children": [ /* ConditionNode[] */ ] }

// Negation
{ "type": "not", "child": /* ConditionNode */ }

// Leaf
{
  "type": "condition",
  "field": "subject" | "from" | "from-name" | "to" | "cc" | "bcc" | "body" | "attachment" | "in-address-book",
  "operator": "contains" | "not-contains" | "is" | "is-not" |
               "starts-with" | "ends-with" | "regex" |
               "has-confusable" | "confusable-with",
  "value": "string",
  "caseSensitive": false   // omit or false = case-insensitive
}
```

**Action**

```jsonc
{ "type": "mark-read"   }
{ "type": "mark-unread" }
{ "type": "add-star"    }
{ "type": "remove-star" }
{ "type": "add-tag",    "tag": "$label1" }
{ "type": "remove-tag", "tag": "$label1" }
{ "type": "mark-junk"   }
```

**Ending**

```jsonc
{ "type": "continue" }                                   // continue to later rules (default)
{ "type": "stop" }                                       // don't process with later rules
{ "type": "move",    "folderId": "...", "folderName": "..." }
{ "type": "delete" }
```

Use the **Export** and **Import** buttons in the options page to transfer filters between profiles. Filters are exported as a JSON array in the same format shown above.

## Development

### Prerequisites

- [Node.js](https://nodejs.org/) 18 or later (for running the test suite only — the extension itself has no runtime dependencies). The webext-linter hook below needs 20 or later.

### Running the tests

The test suite covers the filter engine's pure logic (field extraction, operator matching, condition tree evaluation, action dispatch, folder-scan algorithm) using Node.js's built-in test runner and no third-party packages.

```sh
npm test
# or directly:
node --test test/filter-engine.test.js
```

### Automated ATN review (webext-linter)

ATN's automated review is [Thunderbird's `webext-linter`](https://github.com/thunderbird/webext-linter). It is the tool that reports findings like *"The following permissions are required at the locations listed, but are not declared in manifest.json"* — so running it locally turns a rejected submission into a failed commit.

It runs as a [pre-commit](https://pre-commit.com/) hook alongside the version-sync check, `shellcheck` and the test suite. Set up a clone once with:

```sh
./scripts/setup-dev.sh      # installs the hooks and the linter clone
```

That needs [pre-commit](https://pre-commit.com/#install) and `shellcheck` already installed (the script names the install command if either is missing), Node.js 20+, and network access the first time. It clones the linter to `~/GitHub/webext-linter`; point `WEBEXT_LINTER_DIR` elsewhere to use a different clone. Afterwards:

```sh
pre-commit run --all-files  # run every hook now
```

Run the review on its own with:

```sh
./scripts/check-webext.sh                        # the packaged file set
scripts/check-webext.sh polimath-filters-3.2.1.xpi   # a built archive, as built
```

The script stages the packaged file set (see [Releases and packaging](#releases-and-packaging)) into a temp folder and reviews that, so the report is about what actually ships. Its cache lives in `~/.cache/webext-linter/`, and the last full report is kept at `~/.cache/webext-linter/last-report.txt`. The linter re-fetches its schemas once a day, so it needs network access on the first run of a day and fails loudly when it can't reach them — `git commit --no-verify` skips the hook when you're offline.

A `pre-push` hook also runs `scripts/check-release-bump.sh`, which fails the push if a packaged file changed without a version bump. CI repeats both checks on every push and pull request, so the gates hold even in a clone where the hooks were never installed — and the release job reviews the built `.xpi` itself, not just the staged files.

### Project structure

```
manifest.json            Extension manifest (Manifest V2)
confusables-data.js      Generated — Unicode TR39 confusable character mappings
filter-engine.js         Pure evaluation and action logic; loaded in both contexts
backup.js                Mail-folder backups: message building, rotation, restore reading
background.js            New-mail event listener; scheduled backups (timers, alarms, retries)
options.html             Options page markup
options.js               Options page: filter list, condition tree editor, run-now
options.css              Styles
icons/icon-{16,32,48,64,128}.png   Extension icons (Polimath brand assets)
scripts/
  build-confusables.js       Fetches confusables.txt and regenerates confusables-data.js
  export-stored-filters.sh   Offline export: extracts filters from a TB profile without Thunderbird running
  verify-xpi.sh              Checks a built .xpi against every file the manifest and options page reference
  check-release-bump.sh      Fails when packaged files changed without a version bump
  bump-version.sh            Bumps package.json + manifest.json and commits, ready to push
  setup-dev.sh               One-time clone setup: installs the pre-commit hooks and the linter clone
  check-webext.sh            Runs Thunderbird's webext-linter (the ATN automated review) on the shipped files
  xpi-files.txt              The packaged file set — the allowlist CI builds the .xpi from
test/
  filter-engine.test.js  Node.js unit tests for filter-engine.js
  backup.test.js         Node.js unit tests for backup.js
  background.test.js     Node.js unit tests for the backup scheduling in background.js
  backup-options.test.js Node.js unit tests for the backup wiring in options.js
docs/
  architecture.md        Runtime architecture + new-mail main loop
  data-model.md          Storage model and move-graph cycle detection
  diagrams.md            Diagram legend and inventory
  decisions/             Architecture Decision Records (ADRs)
```

### Releases and packaging

Releases are built by GitHub Actions, not by hand. Pushing to `main` with a changed `version` in `manifest.json` builds the XPI, verifies it, and publishes a GitHub release tagged `v<version>`.

`package.json` is the single source of truth for the version, and `manifest.json` is kept in step automatically: the `npm version` lifecycle hook copies the version across, and the pre-commit hook repairs `manifest.json` from `package.json` if the two are ever edited apart (the repair makes pre-commit report the file as modified, so stage it and commit again). `scripts/check-version.sh` is the CI gate on the same invariant.

`scripts/bump-version.sh patch|minor|major` bumps both files and commits them. It calls `npm version`, which does **not** create a tag — `.npmrc` sets `git-tag-version=false`, and npm then skips its own commit too, so the script does the commit. CI is the only tagger: push to `main` and the release job builds the XPI, verifies it, and creates the `v<version>` tag and the GitHub release.

The release job only acts when the version changed, so CI also runs `scripts/check-release-bump.sh`: if a file listed in `scripts/xpi-files.txt` changed since the last release tag while the version stayed the same, the build fails and tells you to run `npm version`. A packaged change cannot sit on `main` unreleased.

The packaged file set is an explicit allowlist in [`scripts/xpi-files.txt`](scripts/xpi-files.txt), not a glob — **a new runtime file must be added to that list**, or it will be missing from the XPI. CI builds the archive from that one list (`zip -r … -@ < scripts/xpi-files.txt`), and `scripts/check-webext.sh` reviews exactly the same files. `scripts/verify-xpi.sh` is the guard: it collects every path referenced by `manifest.json` and by the HTML pages the manifest points at, then fails the build if any of them is absent from the archive.

```sh
scripts/verify-xpi.sh polimath-filters-1.10.1.xpi
```

CI also runs `shellcheck scripts/*.sh scripts/*/*.sh` on every push and pull request.

## Credits

Reviewed, edited, or generated with deterministic and AI tools.
