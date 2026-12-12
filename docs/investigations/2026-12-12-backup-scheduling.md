# Backup scheduling: investigation notes

Working notes from the 2026-12-12 investigation into "backups run manually, but
not automatically". Kept so a later session does not repeat the digging.

## What was observed

- A manual **Back up now** wrote a backup (the profile's mail folder showed a new
  message); a second click produced no new message and, at the time, no message
  to the user either.
- The profile's `backupState.lastBackupAt` matched the message the user had made
  by hand, and `lastError` was empty. So the last click neither wrote nor failed.
- With unchanged filters, the button's answer was always "unchanged" and the
  dialog silently kept the old date.

## Causes found and fixed

- **A failed backup counted as the latest one.** `backupState.lastHash` was
  stored before the mail-store calls; a failure then made every later attempt
  look unchanged. Fixed: only a successful write updates the state; failures
  record `lastError` and keep the last good backup.
- **Timers pause during sleep.** The hourly check was a plain `setInterval`, so
  after a sleep the oldest backup could win the race with no checks in between.
  Fixed with a repeating `alarms` alarm (new `alarms` permission).
- **A page request lost the reply path.** Options-page requests were answered by
  swallowing failures; a failed background write then looked like success. The
  reply now carries `{ ok, status }` and the dialog reports failures.
- **"Unchanged" assumed the last backup still existed.** Fixed by checking the
  newest backup in the chosen folder (by message id, then by date, then by the
  message's own `X-Polimath-Filters-Backup-Hash` header).
- **Header casing.** `backupHeaderHash` matched the header name case-sensitively;
  a mail store that rewrites casing would have turned every confirmation into
  "not confirmed" (extra backups), never a false skip. Now case-insensitive on
  the name, exact on the value.
- **Duplicate simultaneous writes.** The page's fallback write and the debounced
  check could both run; runs are now serialized.

## Evidence gathered from the profile

- Storage lives in
  `~/.thunderbird/<profile>/storage/default/moz-extension+++<uuid>^userContextId=.../idb`
  (snap and flatpak profiles use different roots). `scripts/export-stored-filters.sh`
  decodes it without Thunderbird running and is the fastest way to read
  `backupSettings`/`backupState`.
- The backup folder is an mbox file named `Polimath Filters Backups` next to the
  account's other folders (`Mail/Local Folders/` or `ImapMail/<server>/`). Plain
  `grep` on it shows the headers and dates of every backup, including the
  `X-Polimath-Filters-Backup-Hash` value.
- Gmail kept both marker headers through its round trip, so the server copy can
  be trusted for the content check.

## Still unobserved

- The sleep/wake alarm has not been seen running for real. Expect a stale backup
  to be written within about a minute of Thunderbird waking after sleep.
- The options page never shows *where* a backup was skipped; it was fixed to name
  the account in the status line, but only the harness rendering was checked.
