/**
 * background.js
 * Loads filters and monitored folders from storage, migrates legacy scoping,
 * listens for new mail, runs the filter engine.
 */

let cachedFilters = [];
let cachedMonitoredFolders = [];

async function loadState() {
  const data = await messenger.storage.local.get(["filters", "monitoredFolders", "schemaVersion"]);
  const { filters, changed } = await migrateStoredFilters(data.filters || [], data.schemaVersion);
  if (changed || data.schemaVersion !== CURRENT_SCHEMA) {
    await saveMigratedFilters(filters);
  }

  let monitored = Array.isArray(data.monitoredFolders) ? data.monitoredFolders : null;
  if (monitored === null) {
    try {
      const inboxes = await fetchAccountInboxes();
      monitored = [...inboxes.values()];
    } catch (err) {
      console.error("Polimath Filters: inbox enumeration failed", err);
      monitored = [];
    }
    await messenger.storage.local.set({ monitoredFolders: monitored });
  }

  cachedFilters = filters;
  cachedMonitoredFolders = monitored;
}

messenger.storage.onChanged.addListener((changes, area) => {
  if (area !== "local") return;
  if (changes.filters) cachedFilters = changes.filters.newValue || [];
  if (changes.monitoredFolders) cachedMonitoredFolders = changes.monitoredFolders.newValue || [];
  if (changes.filters || changes.monitoredFolders) scheduleBackup();
  if (changes.backupSettings) {
    const before = changes.backupSettings.oldValue || {};
    const after = changes.backupSettings.newValue || {};
    // Turning backups on backs up now; a different account is debounced so the
    // old account is not backed up again for nothing.
    if (after.enabled && !before.enabled) scheduleBackup(0);
    else if (after.enabled && after.accountId !== before.accountId) scheduleBackup();
  }
});

messenger.messages.onNewMailReceived.addListener(async (folder, messageList) => {
  if (!cachedMonitoredFolders.includes(folder.id)) return;

  const activeFilters = cachedFilters.filter(f =>
    f.enabled && (f.sourceFolderIds || []).includes(folder.id)
  );

  const needsFull = activeFilters.some(f => conditionNeedsFullMessage(f.condition));
  const needsAddressBook = activeFilters.some(f => conditionNeedsAddressBook(f.condition));

  let addressBookEmails = null;
  if (needsAddressBook) {
    try {
      addressBookEmails = await fetchAddressBookEmails();
    } catch (err) {
      console.error("Polimath Filters: address book fetch failed", err);
    }
  }

  for (const message of messageList.messages) {
    let fullMessage = null;
    if (needsFull) {
      try {
        fullMessage = await messenger.messages.getFull(message.id);
      } catch (err) {
        console.error("Polimath Filters: getFull failed", err);
      }
    }

    for (const filter of activeFilters) {
      try {
        const matched = await runFilter(filter, message, fullMessage, false, addressBookEmails);
        if (matched && filterEndsProcessing(filter)) break;
      } catch (err) {
        console.error("Polimath Filters: filter error", filter.name, err);
      }
    }
  }
});

// ── Backups ───────────────────────────────────────────────────────────────

const BACKUP_DEBOUNCE_MS = 3 * 60 * 1000;
const BACKUP_STALE_MS = 24 * 60 * 60 * 1000;
const BACKUP_CHECK_MIN = 60;
const BACKUP_ALARM = "polimath-filters-backup-check";
let backupTimer = null;

function scheduleBackup(delay = BACKUP_DEBOUNCE_MS) {
  clearTimeout(backupTimer);
  // A failure has already been recorded (and logged) by backupIfEnabled.
  backupTimer = setTimeout(() => backupIfEnabled().catch(() => {}), delay);
}

async function backupIfEnabled({ onlyIfStale = false, accountId } = {}) {
  const data = await messenger.storage.local.get(["backupSettings", "backupState", "filters", "monitoredFolders"]);
  const settings = data.backupSettings || {};
  const state = data.backupState || {};
  if (!settings.enabled || !settings.accountId) return;
  if (onlyIfStale && Date.now() - (state.lastBackupAt || 0) < BACKUP_STALE_MS) return;
  // An empty list would become the day's newest backup and rotate out the real ones.
  if (!(data.filters || []).length) return;
  try {
    return await runBackup(data.filters, data.monitoredFolders || [], {
      // A request names the account its own dialog showed, so the page can pick
      // one before it has been saved; otherwise use the saved one.
      accountId: accountId || settings.accountId,
      extensionVersion: messenger.runtime.getManifest().version,
    });
  } catch (err) {
    // runBackup records the error beside the last good backup; rethrowing lets
    // the options page report the same failure instead of claiming success.
    console.error("Polimath Filters: backup failed", err);
    throw err;
  }
}

/**
 * The hourly staleness check. Timers do not advance while the machine sleeps, so
 * after a laptop lid closes this can run long past due. An alarm wakes the
 * extension and fires the check then (see the alarm listener below); this also
 * re-arms the alarm at every startup and with each new version.
 */
function startBackupChecks() {
  // Failures are recorded and logged; these checks have no page to tell.
  const check = () => backupIfEnabled({ onlyIfStale: true }).catch(() => {});
  setInterval(check, BACKUP_CHECK_MIN * 60 * 1000);
  try {
    messenger.alarms.create(BACKUP_ALARM, { delayInMinutes: BACKUP_CHECK_MIN, periodInMinutes: BACKUP_CHECK_MIN });
  } catch (err) {
    console.error("Polimath Filters: could not schedule the backup check", err);
  }
}

try {
  messenger.alarms.onAlarm.addListener(alarm => {
    if (alarm.name !== BACKUP_ALARM) return;
    startBackupChecks();
    backupIfEnabled({ onlyIfStale: true }).catch(() => {});
  });
  messenger.runtime.onStartup.addListener(startBackupChecks);
} catch (err) {
  console.error("Polimath Filters: backup alarms unavailable", err);
}

// The options page may ask for a backup right away (after saving the settings,
// or to try again after a failure). The reply says how it went, so the page can
// say the same thing: "written", "unchanged" (nothing new since the last backup,
// so nothing was written) or, when the write failed, { ok: false, error } — the
// error is also recorded in backupState.lastError.
messenger.runtime.onMessage.addListener(message => {
  if (message?.type !== "polimath-filters/backup-now") return undefined;
  return backupIfEnabled(message).then(
    (result) => ({ ok: true, accountId: message.accountId, status: result?.status }),
    (err) => ({ ok: false, accountId: message.accountId, error: err }),
  );
});

function versionBefore(version, target) {
  const a = String(version || "0").split(".").map(Number);
  const b = target.split(".").map(Number);
  for (let i = 0; i < 3; i++) {
    if ((a[i] || 0) !== b[i]) return (a[i] || 0) < b[i];
  }
  return false;
}

// Opening the options page shows the backup offer, or the restore offer when a
// reinstall left no filters but backups exist.
messenger.runtime.onInstalled.addListener(({ reason, previousVersion }) => {
  if (reason === "install" || (reason === "update" && versionBefore(previousVersion, "3.4.0"))) {
    messenger.runtime.openOptionsPage();
  }
});

// Opens after removal, when storage.local is already gone: the page explains
// what can still be recovered. No query string, so nothing is tracked.
messenger.runtime.setUninstallURL("https://github.com/shaptonstahl/polimath-thunderbird-filters#restoring-after-removal");

loadState()
  .catch(err => console.error("Polimath Filters: loading state failed", err))
  .then(() => backupIfEnabled({ onlyIfStale: true }).catch(() => {}));
startBackupChecks();

