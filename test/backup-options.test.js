'use strict';
const { readFileSync } = require('node:fs');
const { createContext, runInContext } = require('node:vm');
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { File } = require('node:buffer');
const path = require('node:path');

// ── Handing the options page's choices to the background ─────────────────────
//
// options.js runs against a live page, so only its backup functions are loaded
// here, next to the real backup.js. The point under test is what the page sends
// to the background and what it does when the background does not answer.

// The backup helpers and the Back up now handler as written in options.js.
function optionsSource() {
  const source = readFileSync(path.join(__dirname, '..', 'options.js'), 'utf8');
  const between = (start, end) => {
    const from = source.indexOf(start);
    const to = source.indexOf(end, from);
    if (from < 0 || to < 0) throw new Error(`options.js: ${start} … ${end} not found`);
    return source.slice(from, to);
  };
  // The backup helpers, the request to the background, and the dialog handlers.
  // The banner is not under test and reaches for page elements, so it is stubbed.
  return between('async function getBackupSettings()', 'async function refreshBackupStatus()')
    + between('async function refreshBackupStatus()', 'async function openRestoreModal(')
    + '\nfunction showBackupBanner() { return this.backupBannerShown; }';
}

function makeOptionsContext({ allFilters = [], monitoredFolderIds = [], accountId = 'acct1', store = {}, reply, backupAccounts = false } = {}) {
  const calls = [];
  const sent = [];
  // Messages of the backup folder, so a second backup sees the first one (as
  // rotation and the "unchanged" check do in a real mail store).
  const folderMessages = [];
  const backupFolders = [];
  const elements = {
    'backup-account': { value: accountId },
    'backup-enabled': { checked: true },
    'backup-status': { textContent: '', children: [], replaceChildren(...nodes) { this.children = nodes; } },
    // The account name, in its own element beside the sentence.
    'backup-account-name': { textContent: '', className: 'backup-account-name' },
    'modal-backup-overlay': { classList: { add() {}, remove() {} } },
  };
  const messenger = {
    storage: {
      local: {
        get: async (keys) => {
          const out = {};
          // The background's clock, as it really is: storage plus a clock reading.
          if (keys == null) {
            Object.assign(out, structuredClone(store));
            out.Date = Date.now();
            return out;
          }
          for (const k of Array.isArray(keys) ? keys : [keys]) {
            if (k === 'Date') out.Date = Date.now();
            else if (k in store) out[k] = structuredClone(store[k]);
          }
          return out;
        },
        set: async (obj) => { Object.assign(store, structuredClone(obj)); },
      },
    },
    messages: {
      list: async () => ({ messages: folderMessages.slice(), id: null }),
      continueList: async () => ({ messages: [], id: null }),
      listAttachments: async () => [],
      getAttachmentFile: async () => { throw new Error('unreadable'); },
      import: async (file, folderId) => {
        calls.push({ type: 'import', folderId });
        if (store.importError) throw new Error(store.importError);
        const id = folderMessages.length + 1;
        folderMessages.push({ id, date: new Date(), author: 'Polimath Filters <backups@polimath-filters.invalid>', subject: 'backup' });
        return { id };
      },
      delete: async (ids) => { calls.push({ type: 'delete', ids: [...ids] }); },
    },
    folders: {
      // The backup folder exists once the first backup creates it, as it does in
      // a real account.
      query: async (q) => (q?.name === 'Polimath Filters Backups' ? backupFolders.slice() : []),
      create: async (parent) => {
        const created = { id: `${parent.accountId}://Polimath Filters Backups`, name: 'Polimath Filters Backups', accountId: parent.accountId };
        backupFolders.push(created);
        return created;
      },
    },
    accounts: {
      get: async (id) => ({ id, rootFolder: { id: `${id}://`, accountId: id } }),
      list: async () => [{ id: 'acct1', name: 'Personal', type: 'none' }, { id: 'acct2', name: 'Work mail', type: 'imap' }],
    },
    runtime: {
      getManifest: () => ({ version: '3.6.0' }),
      sendMessage: async (message) => {
        sent.push(message);
        if (reply instanceof Error) throw reply;
        return reply;
      },
    },
  };
  // openBackupModal sets backupAccounts from messenger.accounts.list; the
  // status reads it, so a test that wants names asks for them loaded.
  const ctx = {
    messenger, console, File,
    allFilters, monitoredFolderIds, folderList: [],
    backupAccounts: backupAccounts ? [{ id: 'acct1', name: 'Personal', type: 'none' }, { id: 'acct2', name: 'Work mail', type: 'imap' }] : [],
    calls, sent, store,
    document: {
      getElementById: (id) => elements[id],
      querySelector: () => null,
      createElement: (tag) => {
        const el = { tag, textContent: '', className: '', id: '', children: [], appendChild(child) { el.children.push(child); } };
        return el;
      },
    },
    backupBannerShown: 0,
  };
  ctx.self = ctx;
  createContext(ctx);
  for (const f of ['filter-engine.js', 'backup.js']) {
    runInContext(readFileSync(path.join(__dirname, '..', f), 'utf8'), ctx);
  }
  runInContext(`${optionsSource()}\nthis.backupNow = backupNow; this.saveBackupModal = saveBackupModal;`, ctx);
  // The account's backup folder, as if created earlier.
  const backupFolder = () => {
    backupFolders.push({ id: 'acct1://Polimath Filters Backups', name: 'Polimath Filters Backups', accountId: 'acct1' });
  };
  return {
    ctx, calls, sent, store, folderMessages, backupFolder,
    status: elements['backup-status'], accountName: elements['backup-account-name'], elements,
  };
}

// ── The background's account choice ─────────────────────────────────────────

describe('the account the background backs up into', () => {
  // backup.js plus the background's backupIfEnabled, without its alarm, timer
  // and listener wiring: the request path is all that is under test here.
  function backgroundContext(store) {
    const made = [];
    const messenger = {
      storage: {
        local: {
          // Known keys with their values, as the real storage returns them. The
          // clock is not one of the keys, so the date comparison is skipped and
          // only the account under test matters.
          get: async () => structuredClone(store),
          set: async (obj) => { Object.assign(store, structuredClone(obj)); },
        },
      },
      messages: {
        list: async () => ({ messages: [], id: null }),
        continueList: async () => ({ messages: [], id: null }),
        listAttachments: async () => [],
        getAttachmentFile: async () => { throw new Error('unreadable'); },
        import: async (file, folderId) => { made.push(folderId); return { id: 1 }; },
        delete: async () => {},
      },
      folders: {
        query: async () => [],
        create: async (parent) => ({ id: `${parent.accountId}://Polimath Filters Backups`, accountId: parent.accountId }),
      },
      accounts: { get: async (id) => ({ id, rootFolder: { id: `${id}://`, accountId: id } }) },
      runtime: { getManifest: () => ({ version: '3.6.0' }) },
    };
    const ctx = { messenger, console, File };
    ctx.self = ctx;
    createContext(ctx);
    for (const f of ['filter-engine.js', 'backup.js']) {
      runInContext(readFileSync(path.join(__dirname, '..', f), 'utf8'), ctx);
    }
    const background = readFileSync(path.join(__dirname, '..', 'background.js'), 'utf8');
    // The function alone (its body starts after the opening brace), so the
    // section's listener wiring above it is not registered here.
    const start = background.indexOf('function backupIfEnabled(');
    const to = background.indexOf('\n}\n', start);
    if (start < 0 || to < 0) throw new Error('background.js backupIfEnabled not found');
    runInContext(`this.backupIfEnabled = async ${background.slice(start, to + 2)}`, ctx);
    return { ctx, made };
  }

  it('backs up into the account named in the request, not the stored one', async () => {
    const store = {
      backupSettings: { enabled: true, accountId: 'acct1', promptDismissed: true },
      backupState: { lastHash: 'h', lastBackupAt: -60 * 1000 },
      filters: [{ id: 'f1', name: 'F', enabled: true, condition: { type: 'and', children: [] }, actions: [], ending: { type: 'continue' } }],
      monitoredFolders: [],
    };
    const B = backgroundContext(store);
    await B.ctx.backupIfEnabled({ accountId: 'acct2' });
    assert.deepEqual(B.made, ['acct2://Polimath Filters Backups']);
    assert.equal(store.backupSettings.accountId, 'acct1', 'a one-off choice is not saved behind the user’s back');
  });

  it('falls back to the stored account when the request names none', async () => {
    const store = {
      backupSettings: { enabled: true, accountId: 'acct1', promptDismissed: true },
      backupState: { lastHash: 'h', lastBackupAt: -60 * 1000 },
      filters: [{ id: 'f1', name: 'F', enabled: true, condition: { type: 'and', children: [] }, actions: [], ending: { type: 'continue' } }],
      monitoredFolders: [],
    };
    const B = backgroundContext(store);
    await B.ctx.backupIfEnabled();
    assert.deepEqual(B.made, ['acct1://Polimath Filters Backups']);
  });
});

// ── The background's request handler ────────────────────────────────────────

describe('the background handles a backup request', () => {
  // The onMessage handler as background.js registers it, with only what it
  // needs: the reply for a backup request says whether a backup was written.
  function handler({ written = true, status = 'written' } = {}) {
    const source = readFileSync(path.join(__dirname, '..', 'background.js'), 'utf8');
    const from = source.indexOf('messenger.runtime.onMessage.addListener(');
    const to = source.indexOf('\n});', from) + 4;
    if (from < 0 || to < 4) throw new Error('background.js onMessage listener not found');
    let listener;
    const ctx = {
      console,
      messenger: { getManifest: () => ({ version: '3.6.0' }), runtime: { onMessage: { addListener: (fn) => { listener = fn; } } } },
      backupIfEnabled: async () => {
        if (!written) throw new Error('The mail server did not respond');
        return { status };
      },
    };
    ctx.self = ctx;
    createContext(ctx);
    runInContext(source.slice(from, to), ctx);
    return (message) => listener(message);
  }

  it('answers ok when the backup was written, naming the account', async () => {
    // Fields, not a deepEqual: the reply object is built inside the VM context.
    const reply = await handler()({ type: 'polimath-filters/backup-now', accountId: 'acct1' });
    assert.equal(reply.ok, true);
    assert.equal(reply.accountId, 'acct1');
    assert.equal(reply.status, 'written');
  });

  it('says the content was unchanged, so the page can tell the user nothing was written', async () => {
    const reply = await handler({ status: 'unchanged' })({ type: 'polimath-filters/backup-now', accountId: 'acct1' });
    assert.equal(reply.ok, true);
    assert.equal(reply.status, 'unchanged');
  });

  it('answers not ok, with the reason, when the backup failed', async () => {
    const reply = await handler({ written: false })({ type: 'polimath-filters/backup-now', accountId: 'acct1' });
    assert.equal(reply.ok, false);
    assert.match(reply.error.message, /did not respond/);
  });
});

// ── Back up now ─────────────────────────────────────────────────────────────

describe('Back up now', () => {
  // The time alone doesn't say where backups go; the account name is shown in
  // its own element so it can be styled as a name rather than as prose.
  it('names the account the status refers to, in its own element', async () => {
    const P = makeOptionsContext({
      backupAccounts: true,
      accountId: 'acct2',
      reply: { ok: true, status: 'written' },
      store: { backupSettings: { enabled: true, accountId: 'acct2' }, backupState: { lastBackupAt: Date.UTC(2026, 11, 12, 21, 0) } },
    });
    await P.ctx.backupNow();
    // Read the element the status holds: showBackupBanner's initial call also
    // refreshes the status, so the stub named object may be from that pass.
    const nameEl = P.status.children[1].children[0];
    assert.match(P.status.children[0].textContent, /^ +Last backup: .+; in$/);
    assert.equal(nameEl.textContent, 'Work mail');
    const sentence = P.status.children[0].textContent;
    assert.doesNotMatch(sentence, /Work mail/, 'the name is not part of the sentence');
    assert.match(sentence, /Last backup: .+; in$/);
    assert.equal(P.status.children[1].children[0].textContent, 'Work mail', 'and sits on its own line, styled as a name');
    assert.equal(P.status.children[1].children[0].className, 'backup-account-name');
    assert.match(sentence, /; in$/);
  });

  it('shows the account name in its own element with its own class', async () => {
    const P = makeOptionsContext({
      backupAccounts: true,
      accountId: 'acct2',
      reply: { ok: true, status: 'written' },
      store: { backupSettings: { enabled: true, accountId: 'acct2' }, backupState: {} },
    });
    await P.ctx.backupNow();
    const nameEl = P.status.children[1].children[0];
    assert.equal(nameEl.textContent, 'Work mail');
    assert.equal(nameEl.className, 'backup-account-name');
  });

  it('asks the background and then shows the current backup state', async () => {
    const P = makeOptionsContext({
      reply: { ok: true, status: 'written' },
      store: { backupState: { lastHash: 'h', lastBackupAt: Date.UTC(2026, 11, 12, 21, 0) } },
    });
    await P.ctx.backupNow();
    assert.equal(P.sent.length, 1);
    assert.equal(P.sent[0].type, 'polimath-filters/backup-now');
    assert.match(P.status.children[0].textContent, /Last backup: .+; in$/);
  });

  it('says so when there is nothing new to back up, with the current status and state', async () => {
    const P = makeOptionsContext({
      allFilters: [{ id: 'f1', name: 'F', enabled: true, condition: { type: 'and', children: [] }, actions: [], ending: { type: 'continue' } }],
      reply: { ok: true, status: 'unchanged' },
      store: {
        backupSettings: { enabled: true, accountId: 'acct1', promptDismissed: true },
        backupState: { lastHash: 'h', lastBackupAt: Date.now() - 60 * 1000 },
      },
    });
    await P.ctx.backupNow();
    assert.match(P.status.textContent, /nothing new|no changes?|unchanged/i);
    assert.equal(P.calls.filter(c => c.type === 'import').length, 0, 'and nothing is written');
  });

  it('says so from the page\'s own write too, when no background answered', async () => {
    // The page hashes the content it backs up; the stored hash is that content.
    const P = makeOptionsContext({
      allFilters: [{ id: 'f1', name: 'F', enabled: true, condition: { type: 'and', children: [] }, actions: [], ending: { type: 'continue' } }],
      reply: undefined,
      store: {
        backupSettings: { enabled: true, accountId: 'acct1', promptDismissed: true },
        backupState: { lastHash: 'h', lastBackupAt: Date.now() - 60 * 1000 },
      },
    });
    // The fingerprint matches and the backup of that content is in the folder,
    // so there is nothing to write; the note is the page's answer too.
    P.backupFolder();
    P.store.backupState.lastHash = P.ctx.filtersHash({ filters: P.ctx.allFilters, monitoredFolders: P.ctx.monitoredFolderIds });
    P.folderMessages.push({ id: 1, date: new Date(Date.now() - 30 * 1000), author: 'Polimath Filters <backups@polimath-filters.invalid>', subject: 'backup' });
    P.store.backupState.lastMessageId = 1;
    await P.ctx.backupNow();
    assert.equal(P.calls.filter(c => c.type === 'import').length, 0);
    assert.match(P.status.textContent, /nothing new|no changes?|unchanged/i);
  });

  // The hypothesis for the bug: a manual backup already made today must not
  // stop today's "Back up now" from writing another, so the account chosen in
  // the dialog has to be the one that is asked, and it must be written.
  it('writes a new backup even when one was made today, into the account shown', async () => {
    const P = makeOptionsContext({
      // Real clock, unlike the scheduling tests: freshness is what matters here.
      allFilters: [{ id: 'f1', name: 'F', enabled: true, condition: { type: 'and', children: [] }, actions: [], ending: { type: 'continue' } }],
      accountId: 'acct2',
      reply: undefined,                   // no background answered: this page writes
      store: {
        backupSettings: { enabled: true, accountId: 'acct2', promptDismissed: true },
        backupState: { lastHash: 'h', lastBackupAt: Date.now() - 60 * 1000 },
      },
    });
    await P.ctx.backupNow();
    assert.equal(P.calls.filter(c => c.type === 'import').length, 1);
    assert.equal(P.calls.find(c => c.type === 'import').folderId, 'acct2://Polimath Filters Backups');
    assert.equal(P.sent[0].accountId, 'acct2', 'the background is told the account the dialog showed');
  });
  it('says so, and does not claim a backup, when the background could not write one', async () => {
    const P = makeOptionsContext({
      accountId: 'acct2',
      reply: { ok: false, error: new Error('The mail server did not respond') },   // the background answered: it failed
      store: { backupSettings: { enabled: true, accountId: 'acct2', promptDismissed: true } },
    });
    await P.ctx.backupNow();
    assert.equal(P.calls.filter(c => c.type === 'import').length, 0, 'the background already tried');
    assert.match(P.status.textContent, /could not|failed/i);
  });

});

// ── Saving the dialog ───────────────────────────────────────────────────────

describe('saving where backups go', () => {
  it('backs up now into an account chosen for the first time, instead of waiting for the hourly check', async () => {
    const P = makeOptionsContext({
      accountId: 'acct2',
      reply: { ok: true },
      store: { backupSettings: { enabled: false } },
    });
    await P.ctx.saveBackupModal();
    assert.equal(P.sent.length, 1, 'the background is asked at once');
    assert.equal(P.sent[0].type, 'polimath-filters/backup-now');
    assert.equal(P.sent[0].accountId, 'acct2');
  });

  it('does not race a background that reads storage before the save', async () => {
    const P = makeOptionsContext({
      accountId: 'acct2',
      reply: { ok: true },
      store: { backupSettings: { enabled: false, accountId: 'acct1' } },
    });
    await P.ctx.saveBackupModal();
    assert.equal(P.store.backupSettings.accountId, 'acct2', 'saved');
    assert.equal(P.sent.length, 1);
  });

  it('asks again after moving to a different account, even with backups already on', async () => {
    const P = makeOptionsContext({
      accountId: 'acct2',
      reply: { ok: true },
      store: { backupSettings: { enabled: true, accountId: 'acct1', promptDismissed: true }, backupState: { lastBackupAt: Date.now() } },
    });
    await P.ctx.saveBackupModal();
    assert.equal(P.sent.length, 1);
    assert.equal(P.sent[0].accountId, 'acct2');
  });

  it('says nothing to the background when only the on/off box was touched', async () => {
    const P = makeOptionsContext({
      reply: { ok: true },
      store: { backupSettings: { enabled: true, accountId: 'acct1', promptDismissed: true } },
    });
    await P.ctx.saveBackupModal();
    assert.equal(P.sent.length, 0);
  });
});
