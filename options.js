/**
 * options.js
 * Filter list management, condition tree editor, actions editor, run-now.
 */

// ── State ─────────────────────────────────────────────────────────────────

let allFilters = [];   // persisted filters
let editingFilter = null;  // deep copy being edited
let editingIndex = -1;     // index in allFilters (-1 = new)
let folderList = [];       // [{id, label, accountId, type}] populated on load
let monitoredFolderIds = []; // persisted "monitoredFolders" — global watch list
let monitoredSnapshot = [];  // snapshot at monitored-modal open, for cancel
let tagList = [];          // [{key, label, color}] populated on load
let dragSrcIdx = null;     // index of filter being dragged
let importCandidates = []; // filters parsed from an import file, pending selection
let importWarnings = [];   // per-candidate migration warnings, parallel to importCandidates
let importMonitoredFolders = []; // monitored folders carried by a backup, merged on import
let compareIdx = null;     // index into importCandidates currently open in compare modal
let compareExistingFilter = null; // reference into allFilters for current compare
let savedSnapshot = null;     // JSON of editingFilter at last open/save, for dirty tracking

// ── Storage helpers ───────────────────────────────────────────────────────

async function loadFilters() {
  const data = await messenger.storage.local.get(["filters", "schemaVersion"]);
  const { filters, changed } = await migrateStoredFilters(data.filters || [], data.schemaVersion);
  allFilters = filters;
  if (changed || data.schemaVersion !== CURRENT_SCHEMA) {
    await saveMigratedFilters(allFilters);
  }
}

async function saveFilters() {
  await messenger.storage.local.set({ filters: allFilters });
}

async function loadMonitoredFolders() {
  const data = await messenger.storage.local.get("monitoredFolders");
  if (Array.isArray(data.monitoredFolders)) {
    monitoredFolderIds = data.monitoredFolders;
    return;
  }
  try {
    const inboxes = await fetchAccountInboxes();
    monitoredFolderIds = [...inboxes.values()];
  } catch (err) {
    console.error("Polimath Filters: inbox enumeration failed", err);
    monitoredFolderIds = [];
  }
  await saveMonitoredFolders();
}

async function saveMonitoredFolders() {
  await messenger.storage.local.set({ monitoredFolders: monitoredFolderIds });
}

// ── Folder enumeration ────────────────────────────────────────────────────

async function buildFolderList() {
  folderList = [];
  const accounts = await messenger.accounts.list(true);
  for (const account of accounts) {
    folderList.push(...collectFolders(account.folders || [], account.name, account.id));
  }
}

async function loadTagList() {
  try {
    const tags = await messenger.messages.tags.list();
    tagList = tags.map(t => ({ key: t.key, label: t.tag, color: t.color }));
  } catch {
    tagList = [];
  }
}

function collectFolders(folders, prefix, accountId) {
  const result = [];
  for (const folder of folders) {
    const label = prefix ? `${prefix} / ${folder.name}` : folder.name;
    result.push({ id: folder.id, label, accountId, type: folder.type || null });
    if (folder.subFolders?.length) {
      result.push(...collectFolders(folder.subFolders, label, accountId));
    }
  }
  return result;
}

function populateFolderSelect(selectEl, selectedId) {
  selectEl.innerHTML = "";
  for (const f of folderList) {
    const opt = document.createElement("option");
    opt.value = f.id;
    opt.textContent = f.label;
    if (f.id === selectedId) opt.selected = true;
    selectEl.appendChild(opt);
  }
}

// ── Filter list rendering ─────────────────────────────────────────────────

function renderFilterList() {
  const list = document.getElementById("filter-list");
  const empty = document.getElementById("filter-list-empty");
  list.innerHTML = "";
  empty.classList.toggle("hidden", allFilters.length > 0);

  allFilters.forEach((filter, idx) => {
    const li = document.createElement("li");
    li.className = "filter-item" + (editingIndex === idx ? " active" : "");
    li.dataset.idx = idx;

    li.addEventListener("dragover", e => {
      if (dragSrcIdx === null || dragSrcIdx === idx) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = "move";
      document.querySelectorAll(".filter-item.drag-over").forEach(el => el.classList.remove("drag-over"));
      li.classList.add("drag-over");
    });

    li.addEventListener("dragleave", e => {
      if (!li.contains(e.relatedTarget)) li.classList.remove("drag-over");
    });

    li.addEventListener("drop", e => {
      e.preventDefault();
      li.classList.remove("drag-over");
      if (dragSrcIdx === null || dragSrcIdx === idx) return;

      const from = dragSrcIdx;
      const [moved] = allFilters.splice(from, 1);
      const to = from < idx ? idx - 1 : idx;
      allFilters.splice(to, 0, moved);

      if (editingIndex === from) {
        editingIndex = to;
      } else if (from < to && editingIndex > from && editingIndex <= to) {
        editingIndex--;
      } else if (from > to && editingIndex >= to && editingIndex < from) {
        editingIndex++;
      }

      dragSrcIdx = null;
      saveFilters();
      renderFilterList();
    });

    // Drag handle — draggable is scoped here so clicks on the toggle/buttons aren't eaten by Gecko's drag handling
    const handle = document.createElement("span");
    handle.className = "drag-handle";
    handle.textContent = "⠿";
    handle.setAttribute("aria-hidden", "true");
    handle.draggable = true;
    handle.addEventListener("click", e => e.stopPropagation());
    handle.addEventListener("dragstart", e => {
      dragSrcIdx = idx;
      e.dataTransfer.effectAllowed = "move";
      li.classList.add("dragging");
    });
    handle.addEventListener("dragend", () => {
      dragSrcIdx = null;
      li.classList.remove("dragging");
      document.querySelectorAll(".filter-item.drag-over").forEach(el => el.classList.remove("drag-over"));
    });

    // Toggle
    const toggle = document.createElement("label");
    toggle.className = "toggle";
    toggle.title = filter.enabled ? "Enabled" : "Disabled";
    toggle.addEventListener("click", e => e.stopPropagation());
    const chk = document.createElement("input");
    chk.type = "checkbox";
    chk.checked = filter.enabled;
    chk.addEventListener("change", e => {
      e.stopPropagation();
      allFilters[idx].enabled = chk.checked;
      if (chk.checked && detectMoveCycle(allFilters, allFilters[idx].id)) {
        chk.checked = false;
        allFilters[idx].enabled = false;
        alert("Enabling this filter would create a move loop.");
        return;
      }
      saveFilters();
      nameSpan.className = "filter-item-name" + (chk.checked ? "" : " disabled");
      toggle.title = chk.checked ? "Enabled" : "Disabled";
    });
    const slider = document.createElement("span");
    slider.className = "toggle-slider";
    toggle.appendChild(chk);
    toggle.appendChild(slider);

    const nameSpan = document.createElement("span");
    nameSpan.className = "filter-item-name" + (filter.enabled ? "" : " disabled");
    nameSpan.textContent = filter.name || "(unnamed)";

    const actions = document.createElement("div");
    actions.className = "filter-item-actions";

    const runBtn = document.createElement("button");
    runBtn.className = "btn-icon btn-ghost";
    runBtn.title = "Run on folder…";
    runBtn.textContent = "▶";
    runBtn.addEventListener("click", e => {
      e.stopPropagation();
      openRunModal([filter]);
    });

    const delBtn = document.createElement("button");
    delBtn.className = "btn-icon btn-danger";
    delBtn.title = "Delete filter";
    delBtn.textContent = "×";
    delBtn.addEventListener("click", e => {
      e.stopPropagation();
      if (confirm(`Delete filter "${filter.name || "(unnamed)"}"?`)) {
        allFilters.splice(idx, 1);
        saveFilters();
        if (editingIndex === idx) closeEditor();
        else if (editingIndex > idx) editingIndex--;
        renderFilterList();
      }
    });

    actions.appendChild(runBtn);
    actions.appendChild(delBtn);

    li.appendChild(handle);
    li.appendChild(toggle);
    li.appendChild(nameSpan);
    li.appendChild(actions);

    li.addEventListener("click", () => openEditor(idx));
    list.appendChild(li);
  });
}

// ── Editor open/close ─────────────────────────────────────────────────────

function openEditor(idx) {
  editingIndex = idx;
  editingFilter = JSON.parse(JSON.stringify(allFilters[idx]));
  if (!editingFilter.ending || !editingFilter.ending.type) {
    editingFilter.ending = { type: "continue" };
  }
  document.getElementById("editor-title").textContent = "Edit Filter";
  document.getElementById("filter-name").value = editingFilter.name || "";
  document.getElementById("editor-panel").classList.remove("hidden");
  document.getElementById("editor-placeholder").classList.add("hidden");
  renderSourceFoldersSection();
  renderConditionTree();
  renderActionsList();
  renderEnding();
  renderFilterList();
  savedSnapshot = currentFilterState();
  updateSaveButton();
}

function openNewEditor() {
  editingIndex = -1;
  editingFilter = {
    id: crypto.randomUUID(),
    name: "",
    enabled: true,
    sourceFolderIds: [],
    condition: { type: "and", children: [] },
    actions: [],
    ending: { type: "continue" }
  };
  document.getElementById("editor-title").textContent = "New Filter";
  document.getElementById("filter-name").value = "";
  document.getElementById("editor-panel").classList.remove("hidden");
  document.getElementById("editor-placeholder").classList.add("hidden");
  renderSourceFoldersSection();
  renderConditionTree();
  renderActionsList();
  renderEnding();
  renderFilterList();
  savedSnapshot = currentFilterState();
  updateSaveButton();
}

function closeEditor() {
  editingIndex = -1;
  editingFilter = null;
  document.getElementById("editor-panel").classList.add("hidden");
  document.getElementById("editor-placeholder").classList.remove("hidden");
  renderFilterList();
}

function hasLeafCondition(node) {
  if (node.type === "condition") return true;
  if (node.type === "not") return hasLeafCondition(node.child);
  if (node.type === "and" || node.type === "or") return node.children.some(hasLeafCondition);
  return false;
}

function currentFilterState() {
  return JSON.stringify({
    ...editingFilter,
    name: document.getElementById("filter-name").value,
  });
}

function updateSaveButton() {
  const btn = document.getElementById("btn-save");
  if (!editingFilter) {
    btn.disabled = true;
    return;
  }
  btn.disabled = currentFilterState() === savedSnapshot;
}

function saveEditor() {
  editingFilter.name = document.getElementById("filter-name").value.trim() || "Unnamed";
  if (!hasLeafCondition(editingFilter.condition)) {
    alert("Add at least one condition before saving.");
    return;
  }

  const regexErrors = collectRegexErrors(editingFilter.condition);
  if (regexErrors.length > 0) {
    renderConditionTree();
    alert("One or more \"matches regex\" conditions have an invalid pattern:\n\n• " +
      regexErrors.join("\n• ") +
      "\n\nFix the highlighted conditions and save again.");
    return;
  }

  const candidate = editingIndex === -1
    ? [...allFilters, editingFilter]
    : allFilters.map((f, i) => (i === editingIndex ? editingFilter : f));
  const cycle = detectMoveCycle(candidate, editingFilter.id);
  if (cycle) {
    const labels = cycle.map(id => folderList.find(f => f.id === id)?.label || id);
    alert("Move-to-folder rules form a loop: " + labels.join(" → ") + ". Adjust the move destinations or folder scopes.");
    return;
  }

  if (editingIndex === -1) {
    allFilters.push(editingFilter);
    editingIndex = allFilters.length - 1;
  } else {
    allFilters[editingIndex] = editingFilter;
  }
  saveFilters();
  renderFilterList();
  document.getElementById("editor-title").textContent = "Edit Filter";
  savedSnapshot = currentFilterState();
  updateSaveButton();
}

// ── Source-folder scope rendering ──────────────────────────────────────────

function renderSourceFoldersSection() {
  const container = document.getElementById("source-folders-list");
  container.innerHTML = "";

  const monitored = folderList.filter(f => monitoredFolderIds.includes(f.id));
  if (monitored.length === 0) {
    const hint = document.createElement("p");
    hint.className = "hint";
    hint.textContent = "No monitored folders yet — add some under Monitored folders….";
    container.appendChild(hint);
    return;
  }

  for (const f of monitored) {
    const label = document.createElement("label");
    label.className = "folder-checkbox";
    const chk = document.createElement("input");
    chk.type = "checkbox";
    chk.checked = (editingFilter.sourceFolderIds || []).includes(f.id);
    chk.addEventListener("change", () => {
      if (!editingFilter.sourceFolderIds) editingFilter.sourceFolderIds = [];
      if (chk.checked) {
        if (!editingFilter.sourceFolderIds.includes(f.id)) {
          editingFilter.sourceFolderIds.push(f.id);
        }
      } else {
        editingFilter.sourceFolderIds = editingFilter.sourceFolderIds.filter(id => id !== f.id);
      }
    });
    label.appendChild(chk);
    label.appendChild(document.createTextNode("\u00a0" + f.label));
    container.appendChild(label);
  }
}

// ── Condition tree rendering ──────────────────────────────────────────────

const FIELDS = [
  { value: "subject",         label: "Subject" },
  { value: "from",            label: "From" },
  { value: "from-name",       label: "From name" },
  { value: "to",              label: "To" },
  { value: "cc",              label: "CC" },
  { value: "bcc",             label: "BCC" },
  { value: "body",            label: "Body" },
  { value: "attachment",      label: "Has attachment" },
  { value: "in-address-book", label: "Sender in address book" },
];

const BOOLEAN_FIELDS = new Set(["attachment", "in-address-book"]);

const OPERATORS = [
  { value: "contains",        label: "contains" },
  { value: "not-contains",    label: "does not contain" },
  { value: "is",              label: "is" },
  { value: "is-not",          label: "is not" },
  { value: "starts-with",     label: "starts with" },
  { value: "ends-with",       label: "ends with" },
  { value: "regex",           label: "matches regex" },
  { value: "has-confusable",  label: "has confusable character" },
  { value: "confusable-with", label: "confusable with" },
];

// Operators that take no value input (the value field is irrelevant).
const NO_VALUE_OPS = new Set(["has-confusable"]);

// ── Help system ─────────────────────────────────────────────────────────────

const FIELD_HELP = {
  subject:          "The Subject line of the message.",
  from:             "The sender's full author string — display name and address, e.g. \"Stephen Haptonstahl <stephen@example.com>\". To test only the name, use \"From name\".",
  "from-name":      "Just the sender's display name — the text before the <address>. Empty if the sender has no display name.",
  to:               "The To recipients, joined into one string. Multiple addresses are separated by \", \".",
  cc:               "The Cc recipients, joined into one string.",
  bcc:              "The Bcc recipients, joined into one string — only populated on messages you sent.",
  body:             "The full message body text (plain text, and HTML converted to text).",
  attachment:       "Whether the message has an attachment.",
  "in-address-book":"Whether the sender's address appears in one of your address books.",
};

// Field value + realistic substring/prefix/suffix, for concrete examples in operator help.
const FIELD_EXAMPLE = {
  subject:     { text: "Your Amazon receipt",        needle: "receipt",     prefix: "Your",      suffix: "receipt" },
  from:        { text: "Deals <deals@amazon.com>",   needle: "amazon",      prefix: "Deals",     suffix: "@amazon.com>" },
  "from-name": { text: "Stephen Haptonstahl",        needle: "stephen",     prefix: "Stephen",   suffix: "Haptonstahl" },
  to:          { text: "stephen@example.com",        needle: "example",     prefix: "stephen",   suffix: ".com" },
  cc:          { text: "stephen@example.com",        needle: "example",     prefix: "stephen",   suffix: ".com" },
  bcc:         { text: "stephen@example.com",        needle: "example",     prefix: "stephen",   suffix: ".com" },
  body:        { text: "click here to unsubscribe",  needle: "unsubscribe", prefix: "click",     suffix: "unsubscribe" },
};

function fieldValuePhrase(field) {
  switch (field) {
    case "subject":  return "the Subject line";
    case "from":     return "the sender string (name + address)";
    case "from-name":return "the sender's display name";
    case "to":       return "the To list";
    case "cc":       return "the Cc list";
    case "bcc":      return "the Bcc list";
    case "body":     return "the body text";
    default:         return "the field";
  }
}

function operatorHelp(field, operator) {
  const what = fieldValuePhrase(field);
  const ex = FIELD_EXAMPLE[field];
  const isList = field === "to" || field === "cc" || field === "bcc";
  const isNameAddr = field === "from";
  const isBody = field === "body";
  switch (operator) {
    case "contains":
      return `True if ${what} contains the value as a substring — e.g. value "${ex.needle}" matches "${ex.text}". Case-insensitive unless Aa is on.`;
    case "not-contains":
      return `True if ${what} does not contain the value as a substring. Case-insensitive unless Aa is on.`;
    case "is":
      if (isList) return `Compares the whole ${what}, not a single recipient. True only if the entire joined list equals the value exactly — use "contains" to match one address.`;
      if (isNameAddr) return `True only if ${what} equals the value exactly. From includes name and address, so match the full string, e.g. "${ex.text}".`;
      if (isBody) return `True only if the entire body equals the value exactly — rarely useful; prefer "contains".`;
      return `True only if ${what} equals the value exactly, with no extra characters — e.g. value "${ex.text}" matches only when ${what} is exactly "${ex.text}".`;
    case "is-not":
      if (isList) return `True if the whole ${what} does not equal the value exactly. Rarely what you want for a list — consider "does not contain".`;
      if (isNameAddr) return `True if ${what} does not equal the value exactly. From includes name and address, so compare against the full string.`;
      if (isBody) return `True if the body does not equal the value exactly — usually too broad; prefer "does not contain".`;
      return `True if ${what} does not equal the value exactly — very broad (true for nearly every message); consider "does not contain".`;
    case "starts-with":
      if (isNameAddr) return `True if ${what} begins with the value — e.g. "${ex.prefix}" matches "${ex.text}" (From begins with the display name).`;
      if (isBody) return `True if the body begins with the value — e.g. "${ex.prefix}" matches "${ex.text}". Matches only at the very start of the body.`;
      if (isList) return `True if ${what} begins with the value (i.e. the first recipient starts with it) — e.g. "${ex.prefix}" matches "${ex.text}".`;
      return `True if ${what} begins with the value — e.g. value "${ex.prefix}" matches "${ex.text}".`;
    case "ends-with":
      if (isNameAddr) return `True if ${what} ends with the value — e.g. "${ex.suffix}" matches "${ex.text}" (the address is at the end).`;
      if (isBody) return `True if the body ends with the value — e.g. "${ex.suffix}" matches "${ex.text}". Matches only at the very end of the body.`;
      if (isList) return `True if ${what} ends with the value (i.e. the last recipient ends with it) — e.g. "${ex.suffix}" matches "${ex.text}".`;
      return `True if ${what} ends with the value — e.g. value "${ex.suffix}" matches "${ex.text}".`;
    case "regex":
      return `Treats the value as a JavaScript regular expression, tested against ${what}. Case-insensitive unless Aa is on — e.g. "\\b(amazon|ebay)\\b". An invalid pattern simply never matches.`;
    case "has-confusable":
      return `True if ${what} contains a non-ASCII character that looks like an ASCII letter or digit (a "confusable"). Detects spoofing — e.g. Cyrillic "а" (U+0430) looks like Latin "a".`;
    case "confusable-with":
      return `True if ${what} contains a lookalike spelling of the value. Field and value are collapsed to a common "skeleton" (lookalikes mapped together) before comparing — e.g. value "amazon" also matches "аmazon" with a Cyrillic "а". Case-insensitive unless Aa is on.`;
    default:
      return "";
  }
}

const CASE_HELP = "Case-sensitive matching. When Aa is on (highlighted), \"Hello\" and \"hello\" differ; when off, case is ignored.";

let helpPopover = null;

function helpButton(text) {
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = "help-icon";
  btn.textContent = "?";
  btn.setAttribute("aria-label", "Help");
  btn.dataset.help = text;
  return btn;
}

function showHelpPopover(text, anchor) {
  hideHelpPopover();
  const pop = document.createElement("div");
  pop.className = "help-popover";
  pop.textContent = text;
  document.body.appendChild(pop);

  const r = anchor.getBoundingClientRect();
  const maxWidth = 280;
  const left = Math.max(8, Math.min(r.left, window.innerWidth - maxWidth - 12));
  pop.style.left = left + "px";

  // Place below the anchor, flipping above when near the bottom edge.
  if (r.bottom + 96 > window.innerHeight) {
    pop.style.bottom = (window.innerHeight - r.top + 6) + "px";
  } else {
    pop.style.top = (r.bottom + 6) + "px";
  }
  helpPopover = pop;
}

function hideHelpPopover() {
  if (helpPopover) {
    helpPopover.remove();
    helpPopover = null;
  }
}

document.addEventListener("click", e => {
  const icon = e.target.closest(".help-icon");
  if (icon && icon.dataset.help) {
    showHelpPopover(icon.dataset.help, icon);
  } else {
    hideHelpPopover();
  }
});

document.addEventListener("keydown", e => {
  if (e.key === "Escape") hideHelpPopover();
});

window.addEventListener("scroll", hideHelpPopover, true);

function renderConditionTree() {
  const container = document.getElementById("condition-tree");
  container.innerHTML = "";
  container.appendChild(buildNodeEl(editingFilter.condition, null, null));
}

function makeCaseToggle(node) {
  const label = document.createElement("label");
  label.className = "case-toggle";
  label.title = "Case sensitive";

  const chk = document.createElement("input");
  chk.type = "checkbox";
  chk.checked = node.caseSensitive === true;
  chk.addEventListener("change", () => { node.caseSensitive = chk.checked; });

  const text = document.createElement("span");
  text.textContent = "Aa";

  label.appendChild(chk);
  label.appendChild(text);
  return label;
}

// Returns the error message for an invalid regex value, or null if valid/empty.
function regexError(value) {
  if (!value) return null;
  try { new RegExp(value); }
  catch (err) { return err.message; }
  return null;
}

// Walk a condition tree, returning every regex condition whose pattern fails to compile.
function collectRegexErrors(node, out = []) {
  if (node.type === "condition" && node.operator === "regex") {
    const msg = regexError(node.value);
    if (msg) out.push(msg);
  } else if (node.type === "not") {
    collectRegexErrors(node.child, out);
  } else if (node.type === "and" || node.type === "or") {
    for (const child of node.children) collectRegexErrors(child, out);
  }
  return out;
}

/**
 * Build a DOM element for a ConditionNode.
 * @param {object} node - the node to render
 * @param {function|null} onDelete - called when this node should be removed (null = root)
 * @param {function|null} onReplace - called with a new node to replace this one in parent
 * @param {function|null} onDuplicate - called to insert a copy of this node after itself (null = root or NOT child)
 */
function buildNodeEl(node, onDelete, onReplace, onDuplicate) {
  const wrapper = document.createElement("div");
  wrapper.className = "node";

  if (node.type === "and" || node.type === "or") {
    wrapper.classList.add(node.type === "and" ? "group-and" : "group-or");
    const header = document.createElement("div");
    header.className = "node-header";

    const label = document.createElement("span");
    label.className = "group-label";
    label.textContent = node.type.toUpperCase();

    const toggleTypeBtn = document.createElement("button");
    toggleTypeBtn.className = "btn-secondary";
    toggleTypeBtn.textContent = node.type === "and" ? "Switch to OR" : "Switch to AND";
    toggleTypeBtn.addEventListener("click", () => {
      node.type = node.type === "and" ? "or" : "and";
      renderConditionTree();
    });

    const addCondBtn = document.createElement("button");
    addCondBtn.className = "btn-secondary";
    addCondBtn.textContent = "+ Condition";
    addCondBtn.addEventListener("click", () => {
      node.children.push({ type: "condition", field: "subject", operator: "contains", value: "", caseSensitive: false });
      renderConditionTree();
    });

    const addGroupBtn = document.createElement("button");
    addGroupBtn.className = "btn-secondary";
    addGroupBtn.textContent = "+ Group";
    addGroupBtn.addEventListener("click", () => {
      node.children.push({ type: "and", children: [] });
      renderConditionTree();
    });

    header.appendChild(label);
    header.appendChild(helpButton(
      node.type === "and"
        ? "AND: match only when every child condition is true."
        : "OR: match when at least one child condition is true."
    ));
    header.appendChild(toggleTypeBtn);
    header.appendChild(addCondBtn);
    header.appendChild(addGroupBtn);

    if (onReplace) {
      const wrapBtn = document.createElement("button");
      wrapBtn.className = "btn-ghost";
      wrapBtn.textContent = "Wrap in NOT";
      wrapBtn.addEventListener("click", () => {
        onReplace({ type: "not", child: JSON.parse(JSON.stringify(node)) });
        renderConditionTree();
      });
      header.appendChild(wrapBtn);
    }

    if (onDuplicate) {
      const dupBtn = document.createElement("button");
      dupBtn.className = "btn-ghost";
      dupBtn.title = "Insert a copy of this group after it";
      dupBtn.textContent = "Duplicate";
      dupBtn.addEventListener("click", onDuplicate);
      header.appendChild(dupBtn);
    }

    if (onDelete) {
      const delBtn = document.createElement("button");
      delBtn.className = "btn-icon btn-danger";
      delBtn.title = "Remove this group";
      delBtn.textContent = "×";
      delBtn.addEventListener("click", onDelete);
      header.appendChild(delBtn);
    }

    wrapper.appendChild(header);

    const children = document.createElement("div");
    children.className = "node-children";
    node.children.forEach((child, idx) => {
      const childEl = buildNodeEl(
        child,
        () => {
          node.children.splice(idx, 1);
          renderConditionTree();
        },
        (replacement) => {
          node.children[idx] = replacement;
          renderConditionTree();
        },
        (child.type === "condition") ? null : () => {
          node.children.splice(idx + 1, 0, JSON.parse(JSON.stringify(child)));
          renderConditionTree();
        }
      );
      children.appendChild(childEl);
    });
    wrapper.appendChild(children);

  } else if (node.type === "not") {
    wrapper.classList.add("group-not");
    const header = document.createElement("div");
    header.className = "node-header";

    const label = document.createElement("span");
    label.className = "group-label";
    label.textContent = "NOT";

    header.appendChild(label);
    header.appendChild(helpButton("NOT: inverts its single child — matches when the child condition does not match."));

    const unwrapBtn = document.createElement("button");
    unwrapBtn.className = "btn-ghost";
    unwrapBtn.textContent = "Unwrap";
    unwrapBtn.addEventListener("click", () => {
      if (onReplace) {
        onReplace(JSON.parse(JSON.stringify(node.child)));
      }
      renderConditionTree();
    });
    header.appendChild(unwrapBtn);

    if (onDuplicate) {
      const dupBtn = document.createElement("button");
      dupBtn.className = "btn-ghost";
      dupBtn.title = "Insert a copy of this group after it";
      dupBtn.textContent = "Duplicate";
      dupBtn.addEventListener("click", onDuplicate);
      header.appendChild(dupBtn);
    }

    if (onDelete) {
      const delBtn = document.createElement("button");
      delBtn.className = "btn-icon btn-danger";
      delBtn.title = "Remove NOT";
      delBtn.textContent = "×";
      delBtn.addEventListener("click", onDelete);
      header.appendChild(delBtn);
    }

    wrapper.appendChild(header);

    const childContainer = document.createElement("div");
    childContainer.className = "node-children";
    const childEl = buildNodeEl(node.child, null, null);
    childContainer.appendChild(childEl);
    wrapper.appendChild(childContainer);

  } else {
    // Leaf condition
    const header = document.createElement("div");
    header.className = "node-header";

    const fieldSel = document.createElement("select");
    for (const f of FIELDS) {
      const opt = document.createElement("option");
      opt.value = f.value;
      opt.textContent = f.label;
      if (f.value === node.field) opt.selected = true;
      fieldSel.appendChild(opt);
    }
    fieldSel.addEventListener("change", () => {
      node.field = fieldSel.value;
      if (BOOLEAN_FIELDS.has(node.field)) {
        node.operator = "is";
        node.value = "true";
      }
      renderConditionTree();
    });

    if (BOOLEAN_FIELDS.has(node.field)) {
      const pairs = node.field === "attachment"
        ? [["true", "yes"], ["false", "no"]]
        : [["true", "in address book"], ["false", "not in address book"]];
      const valSel = document.createElement("select");
      pairs.forEach(([v, l]) => {
        const opt = document.createElement("option");
        opt.value = v; opt.textContent = l;
        if (v === node.value) opt.selected = true;
        valSel.appendChild(opt);
      });
      valSel.addEventListener("change", () => { node.value = valSel.value; });

      header.appendChild(fieldSel);
      header.appendChild(helpButton(FIELD_HELP[node.field] || ""));
      header.appendChild(valSel);
    } else {
      const opSel = document.createElement("select");
      for (const op of OPERATORS) {
        const opt = document.createElement("option");
        opt.value = op.value;
        opt.textContent = op.label;
        if (op.value === node.operator) opt.selected = true;
        opSel.appendChild(opt);
      }

      const fieldHelpBtn = helpButton(FIELD_HELP[node.field] || "");
      const opHelpBtn = helpButton(operatorHelp(node.field, node.operator));
      const caseHelpBtn = helpButton(CASE_HELP);

      const valInput = document.createElement("input");
      valInput.type = "text";
      valInput.value = node.value || "";

      const regexWarn = document.createElement("span");
      regexWarn.className = "regex-warning";
      regexWarn.textContent = "🚨";
      regexWarn.title = "";
      regexWarn.style.display = "none";

      const validateRegexInput = () => {
        const isRegex = opSel.value === "regex";
        const msg = isRegex ? regexError(valInput.value) : null;
        const invalid = isRegex && msg !== null;
        regexWarn.style.display = invalid ? "" : "none";
        regexWarn.title = invalid ? "Invalid regular expression: " + msg : "";
        valInput.classList.toggle("input-invalid", invalid);
      };

      valInput.addEventListener("input", () => {
        node.value = valInput.value;
        validateRegexInput();
      });
      valInput.addEventListener("blur", validateRegexInput);

      const caseToggle = makeCaseToggle(node);

      const updateOperatorState = () => {
        node.operator = opSel.value;
        opHelpBtn.dataset.help = operatorHelp(node.field, node.operator);
        const hide = NO_VALUE_OPS.has(opSel.value);
        valInput.style.display = hide ? "none" : "";
        caseToggle.style.display = hide ? "none" : "";
        caseHelpBtn.style.display = hide ? "none" : "";
        valInput.placeholder = opSel.value === "regex" ? "regular expression" : "value";
        validateRegexInput();
      };
      opSel.addEventListener("change", updateOperatorState);
      updateOperatorState();

      header.appendChild(fieldSel);
      header.appendChild(fieldHelpBtn);
      header.appendChild(opSel);
      header.appendChild(opHelpBtn);
      header.appendChild(regexWarn);
      header.appendChild(valInput);
      header.appendChild(caseToggle);
      header.appendChild(caseHelpBtn);
    }

    if (onReplace) {
      const wrapBtn = document.createElement("button");
      wrapBtn.className = "btn-ghost";
      wrapBtn.textContent = "Wrap in NOT";
      wrapBtn.addEventListener("click", () => {
        onReplace({ type: "not", child: JSON.parse(JSON.stringify(node)) });
        renderConditionTree();
      });
      header.appendChild(wrapBtn);
    }

    if (onDelete) {
      const delBtn = document.createElement("button");
      delBtn.className = "btn-icon btn-danger";
      delBtn.title = "Remove condition";
      delBtn.textContent = "×";
      delBtn.addEventListener("click", onDelete);
      header.appendChild(delBtn);
    }

    wrapper.appendChild(header);
  }

  return wrapper;
}

// ── Actions list rendering ────────────────────────────────────────────────

const ACTION_TYPES = [
  { value: "mark-read",   label: "✅ Mark as read", bold: true },
  { value: "mark-unread", label: "Mark as unread" },
  { value: "add-star",    label: "⭐ Add star" },
  { value: "remove-star", label: "Remove star" },
  { value: "add-tag",     label: "🏷️ Add tag" },
  { value: "remove-tag",  label: "Remove tag" },
  { value: "mark-junk",   label: "🔥 Mark as spam" },
];

function renderActionsList() {
  const container = document.getElementById("actions-list");
  container.innerHTML = "";
  editingFilter.actions.forEach((action, idx) => {
    container.appendChild(buildActionRow(action, idx));
  });
}

function renderEnding() {
  const sel = document.getElementById("ending-select");
  const ending = editingFilter.ending || { type: "continue" };
  sel.value = ending.type;
  renderEndingFolder();
}

function renderEndingFolder() {
  const wrap = document.getElementById("ending-folder-wrap");
  const sel = document.getElementById("ending-folder-select");
  const ending = editingFilter.ending || { type: "continue" };
  if (ending.type === "move") {
    wrap.classList.remove("hidden");
    populateFolderSelect(sel, ending.folderId);
    if (!ending.folderId && folderList.length) {
      ending.folderId = folderList[0].id;
      ending.folderName = folderList[0].label;
    }
  } else {
    wrap.classList.add("hidden");
  }
}

function buildActionRow(action, idx) {
  const row = document.createElement("div");
  row.className = "action-row";

  const typeSel = document.createElement("select");
  for (const at of ACTION_TYPES) {
    const opt = document.createElement("option");
    opt.value = at.value;
    opt.textContent = at.label;
    if (at.bold) opt.style.fontWeight = "bold";
    if (at.value === action.type) opt.selected = true;
    typeSel.appendChild(opt);
  }

  const detail = document.createElement("div");
  detail.className = "action-detail";
  renderActionDetail(action, detail);

  typeSel.addEventListener("change", () => {
    action.type = typeSel.value;
    delete action.tag;
    renderActionDetail(action, detail);
    updateSaveButton();
    if (action.type === "mark-junk") {
      alert("'Mark as spam' flags the message as junk but does not move it to the Spam folder. To move junk to the Spam folder automatically, enable it in Thunderbird's Junk settings (Account Settings or General).");
    }
  });

  const delBtn = document.createElement("button");
  delBtn.className = "btn-icon btn-danger";
  delBtn.title = "Remove action";
  delBtn.textContent = "×";
  delBtn.addEventListener("click", () => {
    editingFilter.actions.splice(idx, 1);
    renderActionsList();
    updateSaveButton();
  });

  row.appendChild(typeSel);
  row.appendChild(detail);
  row.appendChild(delBtn);
  return row;
}

function renderActionDetail(action, container) {
  container.innerHTML = "";
  if (action.type === "add-tag" || action.type === "remove-tag") {
    if (tagList.length > 0) {
      const sel = document.createElement("select");
      sel.className = "tag-select";
      for (const t of tagList) {
        const opt = document.createElement("option");
        opt.value = t.key;
        opt.textContent = t.label;
        if (t.color) opt.style.color = t.color;
        if (t.key === action.tag) opt.selected = true;
        sel.appendChild(opt);
      }
      if (!action.tag) action.tag = tagList[0].key;
      const syncColor = () => {
        const t = tagList.find(x => x.key === sel.value);
        sel.style.color = t && t.color ? t.color : "";
      };
      syncColor();
      sel.addEventListener("change", () => {
        action.tag = sel.value;
        syncColor();
      });
      container.appendChild(sel);
    } else {
      const inp = document.createElement("input");
      inp.type = "text";
      inp.value = action.tag || "";
      inp.placeholder = "tag key (e.g. $label1)";
      inp.addEventListener("input", () => { action.tag = inp.value; });
      container.appendChild(inp);
    }
  }
}

// ── Run-now modal ─────────────────────────────────────────────────────────

let runModalFilters = [];
let runModalIsSingle = false;

const RUN_COLUMNS = ["Subject", "From", "To", "Rules Applied"];
const DEFAULT_RUN_COL_WIDTHS = [420, 220, 220, 260];
let runColWidths = [...DEFAULT_RUN_COL_WIDTHS];

async function loadRunColWidths() {
  try {
    const data = await messenger.storage.local.get("runColWidths");
    if (Array.isArray(data.runColWidths) && data.runColWidths.length === RUN_COLUMNS.length) {
      runColWidths = data.runColWidths.map(Number);
    }
  } catch {}
}

async function saveRunColWidths() {
  await messenger.storage.local.set({ runColWidths });
}

function initRunColumnResizers() {
  document.querySelectorAll(".run-col-resizer").forEach(handle => {
    handle.addEventListener("mousedown", e => {
      e.preventDefault();
      const colIdx = Number(handle.dataset.col);
      const table = document.getElementById("run-table");
      const cols = table.querySelectorAll("col");
      if (colIdx < 0 || colIdx >= cols.length) return;
      const startX = e.clientX;
      const startWidth = runColWidths[colIdx];

      const onMove = ev => {
        const width = Math.max(60, startWidth + (ev.clientX - startX));
        runColWidths[colIdx] = width;
        cols[colIdx].style.width = width + "px";
        table.style.width = runColWidths.reduce((a, b) => a + b, 0) + "px";
      };
      const onUp = () => {
        document.removeEventListener("mousemove", onMove);
        document.removeEventListener("mouseup", onUp);
        saveRunColWidths();
      };
      document.addEventListener("mousemove", onMove);
      document.addEventListener("mouseup", onUp);
    });
  });
}

function closeRunModal() {
  document.getElementById("modal-overlay").classList.add("hidden");
}

function openRunModal(filters) {
  runModalFilters = filters;
  runModalIsSingle = filters.length === 1;

  const title = document.getElementById("modal-title");
  const folderSel = document.getElementById("modal-folder-select");
  const progress = document.getElementById("modal-progress");
  const runResult = document.getElementById("run-result");
  const folderLabel = document.getElementById("run-folder-label");
  const confirmBtn = document.getElementById("modal-confirm");

  title.textContent = runModalIsSingle
    ? `Run "${filters[0].name}" on folder…`
    : "Run all filters on folder…";

  populateFolderSelect(folderSel);
  folderSel.classList.remove("hidden");
  folderLabel.classList.add("hidden");
  progress.classList.add("hidden");
  runResult.classList.add("hidden");
  confirmBtn.disabled = false;
  confirmBtn.textContent = "Run";
  confirmBtn.onclick = () => executeModalRun(false);
  document.getElementById("modal-dry-run").disabled = false;

  document.getElementById("modal-overlay").classList.remove("hidden");
}

document.getElementById("modal-cancel").addEventListener("click", closeRunModal);

document.getElementById("modal-overlay").addEventListener("click", e => {
  if (e.target === document.getElementById("modal-overlay")) {
    closeRunModal();
  }
});

function renderRunResults(outcome, dryRun) {
  const summary = document.getElementById("run-result-summary");
  const table = document.getElementById("run-table");
  const colgroup = document.getElementById("run-table-cols");
  const tbody = document.getElementById("run-table-body");

  summary.textContent = dryRun
    ? `Dry run: ${outcome.matched} of ${outcome.total} messages match.`
    : `Applied ${outcome.matched} of ${outcome.total} messages.`;

  colgroup.innerHTML = "";
  runColWidths.forEach(w => {
    const col = document.createElement("col");
    col.style.width = w + "px";
    colgroup.appendChild(col);
  });
  table.style.width = runColWidths.reduce((a, b) => a + b, 0) + "px";

  tbody.innerHTML = "";
  const hits = outcome.hits || [];
  if (hits.length === 0) {
    const tr = document.createElement("tr");
    const td = document.createElement("td");
    td.colSpan = RUN_COLUMNS.length;
    td.textContent = "No messages matched.";
    td.style.color = "var(--text-muted)";
    tr.appendChild(td);
    tbody.appendChild(tr);
    return;
  }

  for (const h of hits) {
    const tr = document.createElement("tr");
    const values = [
      h.subject || "(no subject)",
      h.from || "(no sender)",
      h.to || "",
      (h.rules || []).join(", "),
    ];
    values.forEach(v => {
      const td = document.createElement("td");
      td.textContent = v;
      tr.appendChild(td);
    });
    tbody.appendChild(tr);
  }
}

async function executeModalRun(dryRun) {
  const folderSel = document.getElementById("modal-folder-select");
  const folderId = folderSel.value;
  if (!folderId) return;

  const selectedFolder = folderList.find(f => f.id === folderId);
  const accountId = selectedFolder?.accountId || null;
  const folderLabel = selectedFolder?.label || "";

  const confirmBtn = document.getElementById("modal-confirm");
  const dryRunBtn = document.getElementById("modal-dry-run");
  const progress = document.getElementById("modal-progress");
  const progressFill = document.getElementById("modal-progress-fill");
  const progressText = document.getElementById("modal-progress-text");
  const runResult = document.getElementById("run-result");
  const runFolderLabel = document.getElementById("run-folder-label");

  confirmBtn.disabled = true;
  dryRunBtn.disabled = true;
  folderSel.classList.add("hidden");
  runFolderLabel.textContent = `Folder: ${folderLabel}`;
  runFolderLabel.classList.remove("hidden");
  progress.classList.remove("hidden");
  runResult.classList.add("hidden");
  progressFill.style.width = "0%";
  progressText.textContent = "Loading messages…";

  try {
    const outcome = await runFiltersOnFolder(
      runModalFilters,
      folderId,
      ({ stage, done, total }) => {
        if (stage === "fetching") {
          const pct = total > 0 ? Math.round((done / total) * 100) : 0;
          progressFill.style.width = pct + "%";
          progressText.textContent = `Fetching message content… ${done}/${total}`;
        }
      },
      dryRun,
      accountId,
      true
    );

    renderRunResults(outcome, dryRun);
    progress.classList.add("hidden");
    runResult.classList.remove("hidden");

    confirmBtn.textContent = "Close";
    confirmBtn.disabled = false;
    confirmBtn.onclick = closeRunModal;
    dryRunBtn.disabled = false;
  } catch (err) {
    progressText.textContent = "Error: " + err.message;
    confirmBtn.disabled = false;
    dryRunBtn.disabled = false;
  }
}

document.getElementById("modal-dry-run").addEventListener("click", () => executeModalRun(true));

// ── Monitored folders modal ────────────────────────────────────────────────

function openMonitoredModal() {
  monitoredSnapshot = [...monitoredFolderIds];
  renderMonitoredFolderList();
  document.getElementById("modal-monitored-overlay").classList.remove("hidden");
}

function renderMonitoredFolderList() {
  const container = document.getElementById("monitored-folder-list");
  container.innerHTML = "";
  for (const f of folderList) {
    const label = document.createElement("label");
    label.className = "folder-checkbox";
    const chk = document.createElement("input");
    chk.type = "checkbox";
    chk.checked = monitoredFolderIds.includes(f.id);
    chk.addEventListener("change", () => {
      if (chk.checked) {
        if (!monitoredFolderIds.includes(f.id)) monitoredFolderIds.push(f.id);
      } else {
        monitoredFolderIds = monitoredFolderIds.filter(id => id !== f.id);
      }
    });
    label.appendChild(chk);
    label.appendChild(document.createTextNode("\u00a0" + f.label));
    container.appendChild(label);
  }
}

function closeMonitoredModal(save) {
  if (!save) monitoredFolderIds = [...monitoredSnapshot];
  document.getElementById("modal-monitored-overlay").classList.add("hidden");
}

document.getElementById("btn-monitored-folders").addEventListener("click", openMonitoredModal);
document.getElementById("monitored-select-all").addEventListener("click", () => {
  monitoredFolderIds = folderList.filter(f => f.type === "inbox").map(f => f.id);
  renderMonitoredFolderList();
});
document.getElementById("monitored-deselect-all").addEventListener("click", () => {
  monitoredFolderIds = [];
  renderMonitoredFolderList();
});
document.getElementById("monitored-confirm").addEventListener("click", async () => {
  await saveMonitoredFolders();
  closeMonitoredModal(true);
  if (editingFilter) renderSourceFoldersSection();
});
document.getElementById("monitored-cancel").addEventListener("click", () => closeMonitoredModal(false));
document.getElementById("modal-monitored-overlay").addEventListener("click", e => {
  if (e.target === document.getElementById("modal-monitored-overlay")) closeMonitoredModal(false);
});

// ── Export ────────────────────────────────────────────────────────────────

function openExportModal() {
  const list = document.getElementById("export-filter-list");
  list.innerHTML = "";
  allFilters.forEach((filter, idx) => {
    const li = document.createElement("li");
    const chk = document.createElement("input");
    chk.type = "checkbox";
    chk.checked = true;
    chk.id = `export-chk-${idx}`;
    const label = document.createElement("label");
    label.htmlFor = `export-chk-${idx}`;
    label.className = "import-item-name";
    label.textContent = filter.name || "(unnamed)";
    li.appendChild(chk);
    li.appendChild(label);
    list.appendChild(li);
  });
  document.getElementById("modal-export-overlay").classList.remove("hidden");
}

function doExport() {
  const selected = allFilters.filter((_, idx) => {
    const chk = document.getElementById(`export-chk-${idx}`);
    return chk && chk.checked;
  });
  if (selected.length === 0) { alert("Select at least one filter to export."); return; }

  const mf = messenger.runtime.getManifest();
  const envelope = {
    exportedBy: "Polimath Filters",
    extensionVersion: mf.version,
    schemaVersion: CURRENT_SCHEMA,
    exportedAt: new Date().toISOString(),
    platform: navigator.userAgentData?.platform || "unknown",
    filterCount: selected.length,
    filters: selected,
  };
  const blob = new Blob([JSON.stringify(envelope, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `polimath-filters-${new Date().toISOString().slice(0, 10)}.json`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
  document.getElementById("modal-export-overlay").classList.add("hidden");
}

// ── Import ────────────────────────────────────────────────────────────────

function handleImportFile(file) {
  const reader = new FileReader();
  reader.onload = async e => {
    let parsed;
    try { parsed = JSON.parse(e.target.result); } catch {
      alert("Could not parse file — make sure it is a valid Polimath Filters export.");
      return;
    }
    if (!Array.isArray(parsed.filters)) {
      alert("This file does not appear to be a Polimath Filters export.");
      return;
    }
    await startImport(parsed);
  };
  reader.readAsText(file);
}

/** Migrate an export or backup envelope and open the import dialog for it. */
async function startImport(parsed) {
  const { schema, known } = importSchema(parsed);
  if (schema > CURRENT_SCHEMA) {
    alert(`This file was made by Polimath Filters ${parsed.extensionVersion ?? "(a newer version)"}, which uses data format ${schema}. This version reads formats up to ${CURRENT_SCHEMA}. Update the add-on, then import again.`);
    return;
  }
  const valid = parsed.filters.filter(f => f && f.name && f.condition && Array.isArray(f.actions));
  if (valid.length === 0) { alert("No valid filters found in this file."); return; }

  const notes = [];
  const skipped = parsed.filters.length - valid.length;
  if (skipped > 0) notes.push(`${skipped} entr${skipped === 1 ? "y was" : "ies were"} skipped: not a complete filter.`);

  let env = {};
  try {
    env = await buildMigrationEnv();
  } catch (err) {
    console.error("Polimath Filters: could not read accounts for import", err);
    notes.push("Could not read your accounts, so folder and tag references were not checked.");
  }
  if (!known && valid.some(f => Array.isArray(f.accountIds) && f.accountIds.length === 0)) {
    notes.push("This file does not say which version made it. Filters with no account limit are treated as running on no accounts (the 2.0.0+ meaning).");
  }

  const migrated = valid.map(f => migrateFilters([JSON.parse(JSON.stringify(f))], schema, env));
  importCandidates = migrated.map(r => r.filters[0]);
  importWarnings = migrated.map(r => r.warnings.map(w => w.message));
  importMonitoredFolders = Array.isArray(parsed.monitoredFolders) ? parsed.monitoredFolders : [];
  openImportModal(parsed, notes);
}

function openImportModal(meta, notes = []) {
  const metaDiv = document.getElementById("import-file-meta");
  metaDiv.innerHTML = "";
  if (meta.exportedAt) {
    const p = document.createElement("p");
    p.className = "hint";
    const date = new Date(meta.exportedAt).toLocaleString();
    p.textContent = `Exported: ${date} · v${meta.extensionVersion ?? "?"} · ${meta.platform ?? "?"}`;
    metaDiv.appendChild(p);
  }
  for (const note of notes) {
    const p = document.createElement("p");
    p.className = "hint import-note";
    p.textContent = `⚠ ${note}`;
    metaDiv.appendChild(p);
  }
  renderImportList();
  document.getElementById("modal-import-overlay").classList.remove("hidden");
}

function renderImportList() {
  const list = document.getElementById("import-filter-list");
  list.innerHTML = "";
  const existingNames = new Set(allFilters.map(f => f.name));
  importCandidates.forEach((candidate, idx) => {
    const isConflict = existingNames.has(candidate.name);
    const li = document.createElement("li");
    li.className = "import-item" + (isConflict ? " import-conflict" : "");
    li.id = `import-item-${idx}`;

    const chk = document.createElement("input");
    chk.type = "checkbox";
    chk.checked = true;
    chk.id = `import-chk-${idx}`;
    chk.addEventListener("change", updateImportConfirmBtn);

    const label = document.createElement("label");
    label.htmlFor = `import-chk-${idx}`;
    label.className = "import-item-name";
    label.textContent = candidate.name;

    li.appendChild(chk);
    li.appendChild(label);

    if (isConflict) {
      const badge = document.createElement("span");
      badge.className = "conflict-badge";
      badge.textContent = "⚠ Name conflict";
      const cmpBtn = document.createElement("button");
      cmpBtn.className = "btn-ghost compare-btn";
      cmpBtn.textContent = "Compare…";
      cmpBtn.addEventListener("click", () => openCompareModal(idx));
      li.appendChild(badge);
      li.appendChild(cmpBtn);
    }

    const warnings = importWarnings[idx] || [];
    if (warnings.length) {
      const box = document.createElement("div");
      box.className = "import-warnings";
      for (const message of warnings) {
        const line = document.createElement("div");
        line.textContent = `⚠ ${message}`;
        box.appendChild(line);
      }
      li.appendChild(box);
    }

    list.appendChild(li);
  });
  updateImportConfirmBtn();
}

function updateImportConfirmBtn() {
  const anyChecked = importCandidates.some((_, idx) => {
    const chk = document.getElementById(`import-chk-${idx}`);
    return chk?.checked;
  });
  document.getElementById("import-confirm").disabled = !anyChecked;
}

function refreshImportConflictRow(idx) {
  const li = document.getElementById(`import-item-${idx}`);
  if (!li) return;
  const existingNames = new Set(allFilters.map(f => f.name));
  const candidate = importCandidates[idx];
  const isConflict = existingNames.has(candidate.name);

  li.classList.toggle("import-conflict", isConflict);
  const label = li.querySelector(".import-item-name");
  if (label) label.textContent = candidate.name;

  const existingBadge = li.querySelector(".conflict-badge");
  const existingCmpBtn = li.querySelector(".compare-btn");
  if (isConflict && !existingBadge) {
    const badge = document.createElement("span");
    badge.className = "conflict-badge";
    badge.textContent = "⚠ Name conflict";
    const cmpBtn = document.createElement("button");
    cmpBtn.className = "btn-ghost compare-btn";
    cmpBtn.textContent = "Compare…";
    cmpBtn.addEventListener("click", () => openCompareModal(idx));
    li.appendChild(badge);
    li.appendChild(cmpBtn);
  } else if (!isConflict) {
    existingBadge?.remove();
    existingCmpBtn?.remove();
  }
}

async function doImportSelected() {
  importCandidates.forEach((candidate, idx) => {
    const chk = document.getElementById(`import-chk-${idx}`);
    if (!chk?.checked) return;
    const imported = JSON.parse(JSON.stringify(candidate));
    imported.id = crypto.randomUUID();
    allFilters.push(imported);
  });
  await saveFilters();
  const known = new Set(folderList.map(f => f.id));
  const added = importMonitoredFolders.filter(id => known.has(id) && !monitoredFolderIds.includes(id));
  if (added.length) {
    monitoredFolderIds = [...monitoredFolderIds, ...added];
    await saveMonitoredFolders();
  }
  renderFilterList();
  document.getElementById("modal-import-overlay").classList.add("hidden");
  importCandidates = [];
  importWarnings = [];
  importMonitoredFolders = [];
  showBackupBanner();
}

// ── Compare ───────────────────────────────────────────────────────────────

function openCompareModal(idx) {
  compareIdx = idx;
  const candidate = importCandidates[idx];
  compareExistingFilter = allFilters.find(f => f.name === candidate.name) ?? null;

  const existingNameInput = document.getElementById("compare-existing-name");
  existingNameInput.value = compareExistingFilter?.name ?? "(not found)";
  existingNameInput.disabled = !compareExistingFilter;

  const existingDefEl = document.getElementById("compare-existing-def");
  if (compareExistingFilter) {
    const { id: _id, ...rest } = compareExistingFilter;
    existingDefEl.textContent = JSON.stringify(rest, null, 2);
  } else {
    existingDefEl.textContent = "(filter not found)";
  }

  const importingNameInput = document.getElementById("compare-importing-name");
  importingNameInput.value = candidate.name;

  const { id: _id, ...candidateRest } = candidate;
  document.getElementById("compare-importing-def").textContent = JSON.stringify(candidateRest, null, 2);

  document.getElementById("modal-compare-overlay").classList.remove("hidden");
}

// ── Wire up top-level buttons ─────────────────────────────────────────────

document.getElementById("btn-new-filter").addEventListener("click", openNewEditor);

document.getElementById("btn-help").addEventListener("click", () => {
  document.getElementById("modal-help-overlay").classList.remove("hidden");
});
document.getElementById("help-close").addEventListener("click", () => {
  document.getElementById("modal-help-overlay").classList.add("hidden");
});
document.getElementById("modal-help-overlay").addEventListener("click", e => {
  if (e.target === document.getElementById("modal-help-overlay")) {
    document.getElementById("modal-help-overlay").classList.add("hidden");
  }
});

document.getElementById("btn-run-all").addEventListener("click", () => {
  openRunModal(allFilters.filter(f => f.enabled));
});

document.getElementById("btn-save").addEventListener("click", () => {
  saveEditor();
});

document.getElementById("btn-cancel").addEventListener("click", () => {
  closeEditor();
});

document.getElementById("editor-panel").addEventListener("input", updateSaveButton);
document.getElementById("editor-panel").addEventListener("change", updateSaveButton);
document.getElementById("editor-panel").addEventListener("click", updateSaveButton);

document.getElementById("btn-add-action").addEventListener("click", () => {
  editingFilter.actions.push({ type: "mark-read" });
  renderActionsList();
});

document.getElementById("ending-select").addEventListener("change", () => {
  const type = document.getElementById("ending-select").value;
  if (type === "move") {
    editingFilter.ending = { type: "move" };
  } else if (type === "delete") {
    editingFilter.ending = { type: "delete" };
  } else if (type === "stop") {
    editingFilter.ending = { type: "stop" };
  } else {
    editingFilter.ending = { type: "continue" };
  }
  renderEndingFolder();
  updateSaveButton();
});

document.getElementById("ending-folder-select").addEventListener("change", () => {
  const sel = document.getElementById("ending-folder-select");
  if (editingFilter.ending && editingFilter.ending.type === "move") {
    editingFilter.ending.folderId = sel.value;
    const opt = sel.options[sel.selectedIndex];
    editingFilter.ending.folderName = opt ? opt.textContent : "";
  }
  updateSaveButton();
});

document.getElementById("btn-source-folders-all").addEventListener("click", () => {
  editingFilter.sourceFolderIds = monitoredFolderIds.slice();
  renderSourceFoldersSection();
});

document.getElementById("btn-export").addEventListener("click", openExportModal);

document.getElementById("export-select-all").addEventListener("click", () => {
  allFilters.forEach((_, idx) => {
    const chk = document.getElementById(`export-chk-${idx}`);
    if (chk) chk.checked = true;
  });
});
document.getElementById("export-deselect-all").addEventListener("click", () => {
  allFilters.forEach((_, idx) => {
    const chk = document.getElementById(`export-chk-${idx}`);
    if (chk) chk.checked = false;
  });
});
document.getElementById("export-confirm").addEventListener("click", doExport);
document.getElementById("export-cancel").addEventListener("click", () => {
  document.getElementById("modal-export-overlay").classList.add("hidden");
});
document.getElementById("modal-export-overlay").addEventListener("click", e => {
  if (e.target === document.getElementById("modal-export-overlay"))
    document.getElementById("modal-export-overlay").classList.add("hidden");
});

document.getElementById("btn-import").addEventListener("click", () => {
  document.getElementById("import-file-input").click();
});
document.getElementById("import-file-input").addEventListener("change", e => {
  const file = e.target.files?.[0];
  e.target.value = "";
  if (file) handleImportFile(file);
});
document.getElementById("import-select-all").addEventListener("click", () => {
  importCandidates.forEach((_, idx) => {
    const chk = document.getElementById(`import-chk-${idx}`);
    if (chk) chk.checked = true;
  });
  updateImportConfirmBtn();
});
document.getElementById("import-deselect-all").addEventListener("click", () => {
  importCandidates.forEach((_, idx) => {
    const chk = document.getElementById(`import-chk-${idx}`);
    if (chk) chk.checked = false;
  });
  updateImportConfirmBtn();
});
document.getElementById("import-confirm").addEventListener("click", doImportSelected);
document.getElementById("import-cancel").addEventListener("click", () => {
  document.getElementById("modal-import-overlay").classList.add("hidden");
  importCandidates = [];
  importWarnings = [];
});
document.getElementById("modal-import-overlay").addEventListener("click", e => {
  if (e.target === document.getElementById("modal-import-overlay")) {
    if (!document.getElementById("modal-compare-overlay").classList.contains("hidden")) return;
    document.getElementById("modal-import-overlay").classList.add("hidden");
    importCandidates = [];
    importWarnings = [];
  }
});

document.getElementById("compare-existing-name").addEventListener("input", async e => {
  if (!compareExistingFilter) return;
  compareExistingFilter.name = e.target.value;
  await saveFilters();
  renderFilterList();
  if (compareIdx !== null) refreshImportConflictRow(compareIdx);
});
document.getElementById("compare-importing-name").addEventListener("input", e => {
  if (compareIdx === null) return;
  importCandidates[compareIdx].name = e.target.value;
  refreshImportConflictRow(compareIdx);
});
document.getElementById("compare-done").addEventListener("click", () => {
  document.getElementById("modal-compare-overlay").classList.add("hidden");
});

// ── Backups ───────────────────────────────────────────────────────────────

const SERVER_ACCOUNT_TYPES = new Set(["imap", "ews", "owl", "graph"]);
let backupAccounts = [];   // [{id, name, type}] for the backup account selector
let restoreRows = [];      // classified messages of the folder open in the restore dialog

async function getBackupSettings() {
  const { backupSettings = {} } = await messenger.storage.local.get("backupSettings");
  return backupSettings;
}

async function setBackupSettings(patch) {
  const current = await getBackupSettings();
  await messenger.storage.local.set({ backupSettings: { ...current, ...patch } });
}

function bannerButton(label, cls, onClick) {
  const btn = document.createElement("button");
  btn.className = cls;
  btn.textContent = label;
  btn.addEventListener("click", onClick);
  return btn;
}

async function showBackupBanner() {
  const banner = document.getElementById("backup-banner");
  banner.innerHTML = "";
  banner.classList.add("hidden");
  const text = document.createElement("span");

  if (allFilters.length === 0) {
    try {
      for (const folder of await findBackupFolders()) {
        const backups = await listOwnBackups(folder.id);
        if (!backups.length) continue;
        const where = folderList.find(f => f.id === folder.id)?.label || BACKUP_FOLDER_NAME;
        text.textContent = `You have no filters, but ${backups.length} backup${backups.length === 1 ? "" : "s"} were found in “${where}”.`;
        banner.append(text, bannerButton("Restore…", "btn-primary", () => openRestoreModal(folder.id)));
        banner.classList.remove("hidden");
        return;
      }
    } catch (err) {
      console.error("Polimath Filters: backup search failed", err);
    }
  }

  const settings = await getBackupSettings();
  if (!settings.enabled && !settings.promptDismissed) {
    text.textContent = "Removing this add-on deletes your filters. Turn on automatic backups so you can always get them back.";
    banner.append(
      text,
      bannerButton("Set up backups…", "btn-primary", openBackupModal),
      bannerButton("Not now", "btn-ghost", async () => {
        await setBackupSettings({ promptDismissed: true });
        banner.classList.add("hidden");
      }),
    );
    banner.classList.remove("hidden");
  }
}

function updateServerNote() {
  const account = backupAccounts.find(a => a.id === document.getElementById("backup-account").value);
  document.getElementById("backup-server-note").classList.toggle("hidden", !SERVER_ACCOUNT_TYPES.has(account?.type));
}

// Ask the background to back up now, e.g. right after backups are turned on or a
// failure is being retried. Resolves { replied, ok, status } when a background
// answered (ok false when its backup failed; status "unchanged" when there was
// nothing new to write); replied false when there is none to ask (or no
// messaging in this context).
async function requestBackgroundBackup(accountId) {
  if (typeof messenger.runtime.sendMessage !== "function") return { replied: false, ok: false, status: null };
  try {
    const reply = await messenger.runtime.sendMessage({ type: "polimath-filters/backup-now", accountId });
    if (reply === undefined) return { replied: false, ok: false, status: null };
    return { replied: true, ok: reply?.ok !== false, status: reply?.status ?? null };
  } catch {
    return { replied: false, ok: false, status: null };
  }
}

async function refreshBackupStatus() {
  const backupState = (await messenger.storage.local.get("backupState")).backupState || {};
  const backupSettings = await getBackupSettings();
  const status = document.getElementById("backup-status");
  status.textContent = "";
  const parts = [];
  parts.push((backupState.lastBackupAt
    ? ` Last backup: ${new Date(backupState.lastBackupAt).toLocaleString()};`
    : " No backup made yet;"));
  if (backupState.lastError) parts.push(` last attempt failed: ${backupState.lastError};`);
  // The time alone does not say where the backup went. The account name is its
  // own element, styled as a name, so it does not read as part of the sentence.
  const shown = document.getElementById("backup-account")?.value || backupSettings.accountId;
  const account = backupAccounts.find(a => a.id === shown);
  const name = document.createElement("span");
  name.id = "backup-account-name";
  name.className = "backup-account-name";
  name.textContent = account ? account.name : "";
  const line = document.createElement("span");
  line.textContent = `${parts.join("")} in`;
  // The name goes on its own line below the sentence, styled as a name.
  const nameLine = document.createElement("div");
  nameLine.appendChild(name);
  status.replaceChildren(line, nameLine);
}

async function openBackupModal() {
  const settings = await getBackupSettings();
  backupAccounts = (await messenger.accounts.list(false)).map(a => ({ id: a.id, name: a.name, type: a.type }));
  const select = document.getElementById("backup-account");
  select.innerHTML = "";
  for (const a of backupAccounts) {
    const opt = document.createElement("option");
    opt.value = a.id;
    opt.textContent = a.type === "none" ? `${a.name} (on this computer only)` : a.name;
    select.appendChild(opt);
  }
  const firstSource = folderList.find(f => allFilters.some(flt => (flt.sourceFolderIds || []).includes(f.id)));
  select.value = settings.accountId || firstSource?.accountId || backupAccounts[0]?.id || "";
  document.getElementById("backup-enabled").checked = !!settings.enabled;
  updateServerNote();
  await refreshBackupStatus();
  document.getElementById("modal-backup-overlay").classList.remove("hidden");
}

async function saveBackupModal() {
  const enabled = document.getElementById("backup-enabled").checked;
  const accountId = document.getElementById("backup-account").value;
  const before = await getBackupSettings();
  await setBackupSettings({ enabled, accountId, promptDismissed: true });
  // The change listener schedules the backup as soon as the option is saved,
  // without waiting for the next hourly check; asking as well makes it
  // immediate. The request names the account, so it stands even if the
  // background reads storage a moment before the save lands.
  if (enabled && (!before.enabled || before.accountId !== accountId)) requestBackgroundBackup(accountId);
  document.getElementById("modal-backup-overlay").classList.add("hidden");
  showBackupBanner();
}

async function backupNow() {
  const accountId = document.getElementById("backup-account").value;
  const status = document.getElementById("backup-status");
  status.textContent = "Backing up…";
  // The background is the scheduler, so it gets the same request and writes
  // through its own path (which also records why it failed). This page only
  // writes itself when no background answers, so the button still works with
  // the background asleep. Either way the dialog's account is the one used,
  // even if it was never saved.
  const background = await requestBackgroundBackup(accountId);
  if (background.replied) {
    // The dialog's account is now the backup account, so the banner and the
    // status line agree with where the backup just went.
    await setBackupSettings({ accountId, enabled: true, promptDismissed: true });
    await refreshBackupStatus();
    if (!background.ok) status.textContent = `Backup failed. ${status.textContent}`;
    else if (background.status === "unchanged") status.textContent = unchangedNote();
    return;
  }
  try {
    const result = await runBackup(allFilters, monitoredFolderIds, {
      accountId,
      extensionVersion: messenger.runtime.getManifest().version,
    });
    await refreshBackupStatus();
    if (result.status === "unchanged") status.textContent = unchangedNote();
    else if (result.removed) status.textContent += ` ${result.removed} older backup${result.removed === 1 ? "" : "s"} rotated out.`;
  } catch (err) {
    status.textContent = `Backup failed: ${err.message || err}`;
  }
}

// The button never writes a copy that repeats the last backup, so say so rather
// than leaving the old time looking as if the click did nothing. "Unchanged" is
// only reported after the backup folder was checked, so the copy it stands for
// is really there.
function unchangedNote() {
  return "Nothing to back up: your filters are unchanged since the last backup, and that backup is still in the folder.";
}

async function openRestoreModal(folderId = null) {
  const select = document.getElementById("restore-folder");
  select.innerHTML = "";
  for (const f of folderList) {
    const opt = document.createElement("option");
    opt.value = f.id;
    opt.textContent = f.label;
    select.appendChild(opt);
  }
  let initial = folderId;
  if (!initial) {
    try { initial = (await findBackupFolders())[0]?.id ?? null; } catch { initial = null; }
  }
  select.value = initial || folderList[0]?.id || "";
  document.getElementById("modal-backup-overlay").classList.add("hidden");
  document.getElementById("modal-restore-overlay").classList.remove("hidden");
  await loadRestoreList();
}

async function loadRestoreList() {
  const list = document.getElementById("restore-list");
  const folderId = document.getElementById("restore-folder").value;
  list.innerHTML = "";
  const loading = document.createElement("li");
  loading.textContent = "Reading messages…";
  list.appendChild(loading);
  document.getElementById("restore-confirm").disabled = true;
  try {
    restoreRows = await classifyFolderMessages(folderId);
  } catch (err) {
    restoreRows = [];
    list.innerHTML = "";
    const li = document.createElement("li");
    li.textContent = `Could not read this folder: ${err.message || err}`;
    list.appendChild(li);
    return;
  }
  list.innerHTML = "";
  if (!restoreRows.length) {
    const li = document.createElement("li");
    li.textContent = "This folder has no messages.";
    list.appendChild(li);
    return;
  }
  let firstValid = true;
  restoreRows.forEach((row, idx) => {
    const li = document.createElement("li");
    li.className = "restore-item" + (row.ok ? "" : " restore-invalid");
    const radio = document.createElement("input");
    radio.type = "radio";
    radio.name = "restore-pick";
    radio.id = `restore-${idx}`;
    radio.value = String(idx);
    radio.disabled = !row.ok;
    if (row.ok && firstValid) { radio.checked = true; firstValid = false; }
    radio.addEventListener("change", updateRestoreConfirm);
    const label = document.createElement("label");
    label.htmlFor = radio.id;
    label.className = "import-item-name";
    const count = row.ok ? ` · ${row.envelope.filters.length} filter${row.envelope.filters.length === 1 ? "" : "s"}` : "";
    label.textContent = `${new Date(row.date).toLocaleString()} · ${row.subject || "(no subject)"}${count}`;
    li.append(radio, label);
    if (!row.ok) {
      const reason = document.createElement("div");
      reason.className = "restore-reason";
      reason.textContent = row.reason;
      li.appendChild(reason);
    }
    list.appendChild(li);
  });
  updateRestoreConfirm();
}

function updateRestoreConfirm() {
  document.getElementById("restore-confirm").disabled = !document.querySelector('input[name="restore-pick"]:checked');
}

async function confirmRestore() {
  const picked = document.querySelector('input[name="restore-pick"]:checked');
  const row = picked && restoreRows[Number(picked.value)];
  if (!row?.ok) return;
  document.getElementById("modal-restore-overlay").classList.add("hidden");
  await startImport(row.envelope);
}

document.getElementById("btn-backups").addEventListener("click", openBackupModal);
document.getElementById("backup-account").addEventListener("change", updateServerNote);
document.getElementById("backup-save").addEventListener("click", saveBackupModal);
document.getElementById("backup-now").addEventListener("click", backupNow);
document.getElementById("backup-restore").addEventListener("click", () => openRestoreModal());
document.getElementById("backup-close").addEventListener("click", () => {
  document.getElementById("modal-backup-overlay").classList.add("hidden");
});
document.getElementById("restore-folder").addEventListener("change", loadRestoreList);
document.getElementById("restore-confirm").addEventListener("click", confirmRestore);
document.getElementById("restore-cancel").addEventListener("click", () => {
  document.getElementById("modal-restore-overlay").classList.add("hidden");
});

// ── Init ──────────────────────────────────────────────────────────────────

(async () => {
  initRunColumnResizers();
  await Promise.all([loadFilters(), buildFolderList(), loadMonitoredFolders(), loadTagList(), loadRunColWidths()]);
  renderFilterList();
  await showBackupBanner();
})();
