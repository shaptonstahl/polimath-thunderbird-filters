'use strict';
const { readFileSync } = require('node:fs');
const { createContext, runInContext } = require('node:vm');
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { File } = require('node:buffer');
const path = require('node:path');

// ── Test context factory ──────────────────────────────────────────────────────
//
// background.js is the scheduled half of backups: the hourly check, the wake-up
// alarm, the options page asking for a retry, and turning backups on. It loads
// after backup.js, as in the manifest, so the mock covers the mail-store calls
// runBackup makes. Timers are recorded, never run, until a test fires them.

function makeBackgroundContext({ store = {}, accounts = [], folders = [], stubDate = false } = {}) {
  const calls = [];
  const timers = new Map();
  const listeners = {};
  const messages = [];
  let nextTimer = 1;
  let nextId = 1000;
  let lastInterval = null;

  const on = (name) => (fn) => { (listeners[name] ||= []).push(fn); };
  const fire = async (name, ...args) => {
    for (const fn of listeners[name] || []) await fn(...args);
  };

  const messenger = {};
  Object.assign(messenger, {
    // Migration after the load calls the engine's global saveMigratedFilters().
    storage: {
      local: {
        get: async (keys) => {
          if (keys == null) return structuredClone(store);
          const out = {};
          for (const k of Array.isArray(keys) ? keys : [keys]) if (k in store) out[k] = structuredClone(store[k]);
          return out;
        },
        // Storage is updated first and each change is announced to listeners
        // afterwards, as Thunderbird does: a change listener can await the
        // storage mid-write and still sees the new value. Listeners are not
        // awaited, so a failing one cannot fail the save.
        set: async (obj) => {
          const events = [];
          for (const [key, value] of Object.entries(obj)) {
            if (JSON.stringify(store[key]) === JSON.stringify(value)) continue;
            events.push({ [key]: { oldValue: store[key], newValue: structuredClone(value) } });
            store[key] = structuredClone(value);
          }
          for (const change of events) fire('storageChanged', change, 'local');
        },
      },
      onChanged: { addListener: on('storageChanged') },
    },
    messages: {
      onNewMailReceived: { addListener: on('newMail') },
      list: async () => ({ messages: messages.slice(), id: null }),
      continueList: async () => ({ messages: [], id: null }),
      listAttachments: async () => [],
      getAttachmentFile: async () => { throw new Error('unreadable'); },
      import: async (file, folderId) => {
        calls.push({ type: 'import', folderId });
        if (store.importError) throw new Error(store.importError);
        const id = nextId++;
        messages.push({ id, date: new Date(), author: 'Polimath Filters <backups@polimath-filters.invalid>', subject: 'backup' });
        return { id };
      },
      delete: async (ids) => { calls.push({ type: 'delete', ids: Array.from(ids) }); },
    },
    folders: {
      query: async (q) => folders.filter(f => (!q.accountId || f.accountId === q.accountId) && (!q.name || f.name === q.name)),
      create: async (parent, name) => {
        const created = { id: `${parent.accountId}://${name}`, name, accountId: parent.accountId };
        folders.push(created);
        return created;
      },
    },
    accounts: { get: async (id) => accounts.find(a => a.id === id) || null, list: async () => accounts },
    alarms: {
      create: async (name, info) => { calls.push({ type: 'alarmCreate', name, info }); },
      onAlarm: { addListener: on('alarm') },
    },
    runtime: {
      getManifest: () => ({ version: '3.6.0' }),
      onInstalled: { addListener: on('installed') },
      onStartup: { addListener: on('startup') },
      onMessage: { addListener: () => {} },
      openOptionsPage: async () => {},
      setUninstallURL: () => {},
    },
  });

  // What the options page sends to the background: the reply is the first value
  // a listener returned (undefined when none handled the message).
  const dispatchMessage = (msg) => {
    const running = (listeners.message || []).map((fn) => fn(msg));
    return Promise.all(running).then((replies) => replies.find((r) => r !== undefined));
  };
  messenger.runtime.onMessage.addListener = (fn) => {
    (listeners.message ||= []).push((msg) => fn(msg));
  };

  // Created outside the context: the global setTimeout would otherwise resolve to
  // the one declared on ctx below.
  const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

  const ctx = {
    messenger, console, File, calls, store, messages, folders,
    setTimeout: (fn, delay = 0) => {
      const id = nextTimer++;
      timers.set(id, { fn, delay, cleared: false });
      return id;
    },
    clearTimeout: (id) => { const t = timers.get(id); if (t) t.cleared = true; },
    setInterval: (fn, delay) => { lastInterval = { fn, delay }; return -1; },
  };
  ctx.self = ctx;
  createContext(ctx);
  for (const f of ['confusables-data.js', 'filter-engine.js', 'backup.js', 'background.js']) {
    let source = readFileSync(path.join(__dirname, '..', f), 'utf8');
    // The startup check reads the clock; with this it is always stale, and only
    // the timer firing decides whether a backup happens. (The real clock makes
    // the test depend on a Date built inside the context.)
    if (stubDate) source = source.replace(/Date\.now\(\)/g, '0');
    runInContext(source, ctx);
  }

  // setImmediate does not wait for a chain of promise callbacks; this does.
  const flush = () => delay(25);

  // With nothing stored, the initial load enumerates Inboxes and stores them,
  // which legitimately schedules a backup (monitored folders changed).
  const settled = (B) => { for (const t of [...timers.values()]) t.cleared = true; return B; };

  return {
    ctx, store, calls, messages, folders,
    interval: () => lastInterval,
    settled,
    flush,
    due: () => [...timers.values()].filter(t => !t.cleared),
    fire, ask: dispatchMessage,
    hasListener: (name) => (listeners[name] || []).length > 0,
    alarmFired: () => fire('alarm', { name: 'polimath-filters-backup-check' }),
  };
}

const accounts = [{ id: 'acct1', name: 'Mail', rootFolder: { id: 'acct1://', accountId: 'acct1', path: '/' }, folders: [] }];
const backupFolder = { id: 'acct1://PFB', name: 'Polimath Filters Backups', accountId: 'acct1' };
const filter = { id: 'f1', name: 'F', enabled: true, condition: { type: 'and', children: [] }, actions: [], ending: { type: 'continue' } };
const enabled = { backupSettings: { enabled: true, accountId: 'acct1', promptDismissed: true } };
const DAY = 24 * 60 * 60 * 1000;
const HOUR = 60 * 60 * 1000;

// A recent backup of different content: fresh enough not to be due, different
// enough that a requested backup has something to write.
const fresh = () => ({ ...enabled, filters: [filter], monitoredFolders: [], backupState: { lastHash: 'changed-since', lastBackupAt: Date.now() - 1000 } });
const stale = () => ({ ...fresh(), backupState: { lastHash: 'changed-since', lastBackupAt: Date.now() - 2 * DAY } });
const imports = (B) => B.calls.filter(c => c.type === 'import').length;

// ── The hourly check ─────────────────────────────────────────────────────────

describe('the hourly check', () => {
  it('runs every hour', async () => {
    const B = makeBackgroundContext({});
    await B.flush();
    assert.equal(B.interval().delay, HOUR);
  });

  it('backs up every check while the newest backup is over a day old', async () => {
    const B = makeBackgroundContext({ store: stale(), accounts, folders: [backupFolder] });
    await B.flush();
    await B.interval().fn();
    assert.equal(imports(B), 1);
  });
});

// ── Waking from sleep ────────────────────────────────────────────────────────

describe('waking from sleep', () => {
  it('stands up a repeating alarm for the hourly check', async () => {
    const B = makeBackgroundContext({});
    await B.flush();
    const created = B.calls.filter(c => c.type === 'alarmCreate');
    assert.equal(created.length, 1);
    assert.equal(created[0].info.periodInMinutes, 60);
  });

  it('listens for its own alarm and re-arms it', async () => {
    const B = makeBackgroundContext({});
    await B.flush();
    B.settled();
    assert.ok(B.hasListener('alarm'));
    await B.alarmFired();
    assert.equal(B.calls.filter(c => c.type === 'alarmCreate').length, 2);
  });

  it('re-arms the alarm at every startup, without a second hourly timer', async () => {
    const B = makeBackgroundContext({});
    await B.flush();
    B.settled();
    const interval = B.interval();
    await B.fire('startup');
    assert.equal(B.calls.filter(c => c.type === 'alarmCreate').length, 2);
    assert.equal(B.interval().delay, interval.delay);
  });

  it('backs up when it wakes and the newest backup is stale, since timers pause while asleep', async () => {
    const B = makeBackgroundContext({ store: stale(), accounts, folders: [backupFolder] });
    await B.flush();
    await B.alarmFired();
    assert.equal(imports(B), 1);
  });

  it('writes nothing on waking when the newest backup is fresh', async () => {
    const B = makeBackgroundContext({ store: fresh(), accounts, folders: [backupFolder] });
    await B.flush();
    await B.alarmFired();
    assert.equal(imports(B), 0);
  });
});

// ── The options page asking for a retry ─────────────────────────────────────

describe('the options page can ask the background to try again', () => {
  it('retries a backup when asked, even though the last one is recent', async () => {
    const B = makeBackgroundContext({ store: fresh(), accounts, folders: [backupFolder], stubDate: true });
    await B.flush();
    B.settled();
    await B.ask({ type: 'polimath-filters/backup-now' });
    assert.equal(imports(B), 1);
  });

  it('answers ok when the backup was made', async () => {
    const B = makeBackgroundContext({ store: fresh(), accounts, folders: [backupFolder] });
    await B.flush(); B.settled();
    assert.equal((await B.ask({ type: 'polimath-filters/backup-now' }))?.ok, true);
    assert.equal(imports(B), 1);
  });

  it('answers not ok, with the reason, when the backup could not be written', async () => {
    const B = makeBackgroundContext({ store: { ...fresh(), importError: 'The mail server did not respond' }, accounts, folders: [backupFolder] });
    await B.flush(); B.settled();
    const reply = await B.ask({ type: 'polimath-filters/backup-now' });
    assert.equal(reply.ok, false);
    assert.match(reply.error.message, /did not respond/);
    assert.match(B.store.backupState.lastError, /did not respond/, 'and it is recorded for the status line');
  });

  it('answers ok when backups are off, since nothing was attempted', async () => {
    const B = makeBackgroundContext({ store: { ...fresh(), backupSettings: { enabled: false }, importError: 'offline' }, accounts, folders: [backupFolder] });
    await B.flush(); B.settled();
    assert.equal((await B.ask({ type: 'polimath-filters/backup-now' }))?.ok, true);
    assert.equal(imports(B), 0);
    assert.equal(B.store.backupState.lastError, undefined);
  });

  it('ignores messages it does not know', async () => {
    const B = makeBackgroundContext({});
    await B.flush();
    assert.equal(await B.ask({ type: 'something/else' }), undefined);
  });
});

// ── Saving backup settings takes effect now ─────────────────────────────────

describe('turning backups on or changing the account', () => {
  // The options page saves the setting through storage, so in these tests that
  // is what changes: a full store, then the write the dialog makes.
  async function saving(patch) {
    const B = makeBackgroundContext({
      store: { backupSettings: { enabled: false }, filters: [filter], monitoredFolders: [], backupState: { lastHash: 'changed-since', lastBackupAt: -1 } },
      accounts,
      folders: [backupFolder],
      stubDate: true,
    });
    await B.flush();
    B.settled();
    await B.ctx.messenger.storage.local.set(patch);
    return B;
  }

  it('back up at once when backups are turned on', async () => {
    const B = await saving({ backupSettings: { enabled: true, accountId: 'acct1', promptDismissed: true } });
    // The change listener schedules the backup as soon as the option is saved,
    // without waiting for the next hourly check.
    const due = B.due().filter(t => t.delay === 0);
    assert.equal(due.length, 1);
    await due[0].fn();
    assert.equal(imports(B), 1);
  });

  it('back up shortly after a different account is chosen, without backing up the old one now', async () => {
    const B = makeBackgroundContext({ store: fresh(), accounts, folders: [backupFolder] });
    await B.flush();
    await B.fire('storageChanged', { backupSettings: { newValue: { enabled: true, accountId: 'acct9' }, oldValue: { enabled: true, accountId: 'acct1' } } }, 'local');
    const due = B.due().filter(t => t.delay > 0);
    assert.equal(due.length, 1, 'the backup is debounced, so the old account is not backed up again');
    assert.equal(due[0].delay, 3 * 60 * 1000);
  });

  it('does nothing when an unrelated backup setting changes', async () => {
    const B = makeBackgroundContext({ store: fresh(), accounts, folders: [backupFolder] });
    await B.flush();
    const before = B.due().length;
    await B.fire('storageChanged', { backupSettings: { newValue: { ...enabled.backupSettings, promptDismissed: false }, oldValue: enabled.backupSettings } }, 'local');
    assert.equal(B.due().length, before);
  });
});

// ── Failing while Thunderbird was closed ────────────────────────────────────

describe('a backup that failed on an earlier day', () => {
  it('is retried at startup rather than skipped, and the failure stays visible until it succeeds', async () => {
    const B = makeBackgroundContext({
      store: {
        ...enabled,
        filters: [filter],
        monitoredFolders: [],
        backupState: { lastHash: 'the backup that failed never replaced this', lastBackupAt: -2 * DAY, lastError: 'The mail server did not respond' },
        importError: 'The mail server did not respond',
      },
      accounts,
      folders: [backupFolder],
      stubDate: true,
    });
    // The startup check runs on load because the newest backup is over a day old,
    // so the retry must reach the mail store even though the content is unchanged.
    await B.flush();
    assert.equal(imports(B), 1);
    // The failure is reported for the options page, and never counts as a
    // backup: the last good date stays, so the next check tries again.
    assert.match(B.store.backupState.lastError, /did not respond/);
    assert.equal(B.store.backupState.lastBackupAt, -2 * DAY, 'a failed attempt must not count as a backup');
  });
});

// ── Loading ─────────────────────────────────────────────────────────────────

describe('loading', () => {
  it('runs the startup staleness check and keeps the hourly one', async () => {
    const B = makeBackgroundContext({ stubDate: true });
    await B.flush();
    // Nothing is stored yet, so the load stores the monitored folders and that
    // change schedules a debounced backup. The startup check ran before that,
    // and with backups off it schedules nothing.
    assert.deepEqual(B.due().map(t => t.delay), [3 * 60 * 1000]);
    assert.equal(B.interval().delay, HOUR);
  });
});
