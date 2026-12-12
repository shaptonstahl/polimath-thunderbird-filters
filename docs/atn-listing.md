# addons.thunderbird.net listing

Source text for the ATN listing. Paste each section into the matching field of the
Developer Hub "Edit Listing" page. ATN's description field accepts a limited HTML subset
(`<b>`, `<i>`, `<a>`, `<ul>`, `<ol>`, `<li>`, `<code>`, `<blockquote>`), not Markdown, so
the description is given below in that form.

Screenshots live in `assets/screenshots/`. `01`-`06` are regenerated with
`scripts/screenshot-harness/take-screenshots.sh`; `00-entry-point.png` is a real
Thunderbird window and must be recaptured by hand if the Add-ons Manager changes.

## Summary (250 characters max)

Replaces Thunderbird's filter editor with one that supports regular expressions, nested AND / OR / NOT logic, and Unicode lookalike (homoglyph) detection. Runs on new mail in folders you choose, with optional automatic backups. Collects nothing.

## Description

```html
<b>Polimath Filters</b> is a more powerful filter editor for Thunderbird. Conditions can be any combination of AND, OR, and NOT groups, any condition can match a regular expression, and two operators catch phishing that uses lookalike Unicode characters (for example a Cyrillic "а" in "pаypal").

<b>Where to find it</b>
Polimath Filters has no toolbar button. Open its editor from <b>Tools → Add-ons and Themes</b> (Ctrl+Shift+A), then click the wrench icon (<b>Add-on Options</b>) on the Polimath Filters card. The editor opens in a new tab. Everything happens in that tab. Click <b>? Instructions</b> at any time for in-app help, and hover any <b>?</b> icon for help on that control.

<b>Version 3.5.2 asks for a new permission (alarms)</b>
Updates ask for one new permission, <b>alarms</b>. It is a local timer that wakes the add-on to check whether a backup is due: Thunderbird's ordinary timers pause while the computer sleeps, so without it a laptop that has been asleep could go a long time without a backup. The alarm needs no network access and does not collect anything.

<b>Getting started</b>
<ol>
<li><b>Choose folders to watch.</b> Click <b>Monitored folders…</b> and check the folders whose new mail should be filtered (usually each account's Inbox). Watch only the folders you need; every monitored folder adds work on new mail.</li>
<li><b>Create a filter.</b> Click <b>+ New Filter</b> and give it a name.</li>
<li><b>Pick its folders.</b> Under <b>Folders</b>, check which monitored folders this filter applies to.</li>
<li><b>Build the conditions.</b> The top group is AND or OR (click <b>Switch to OR/AND</b>). Use <b>+ Condition</b> to add a test and <b>+ Group</b> to nest another group. <b>Wrap in NOT</b> inverts a condition or group. Each condition is a field (Subject, From, From name, To, CC, BCC, Body, Has attachment, Sender in address book), an operator (contains, starts/ends with, matches regex, has confusable character, confusable with, …), and a value. The <b>Aa</b> button toggles case sensitivity.</li>
<li><b>Add actions.</b> Click <b>+ Add action</b>: mark read/unread, add/remove star, add/remove tag, or mark as spam.</li>
<li><b>Choose how the rule ends.</b> In <b>After this rule matches</b>, pick <i>Continue processing</i> (later filters still run), <i>Do not process with subsequent rules</i>, <i>Move to a folder</i>, or <i>Delete</i>.</li>
<li>Click <b>Save</b>.</li>
</ol>

<b>Managing filters</b>
<ul>
<li>Filters run top to bottom, and every matching filter applies. Drag the <b>⠿</b> handle to reorder.</li>
<li>The switch next to each filter enables or disables it. <b>×</b> deletes it.</li>
<li><b>▶</b> next to a filter runs just that filter on a folder you pick. <b>▶ Run all on folder…</b> runs every enabled filter. Both offer <b>Dry Run</b>, which lists the messages that would match without changing anything. Try a dry run before running a new filter for real.</li>
<li><b>Backups…</b> turns on automatic backups, saved as messages in a "Polimath Filters Backups" folder in the account you choose: the newest of each day for 30 days, then the newest of each month. <b>Back up now</b> writes one straight away, and says so when your filters are unchanged since the last backup (and that backup is still in the folder). The status line names the account backups go to. <b>Restore from mail…</b> brings any backup back, and after a reinstall the editor offers to restore the newest one.</li>
<li><b>Export…</b> and <b>Import…</b> save and load filters as JSON, for backup or to move them to another profile. Files from older versions are upgraded as they are imported, and anything that did not carry over (a missing move target, folder, or tag, an invalid regex) is listed under that filter.</li>
<li><b>Removing the add-on deletes your filters.</b> To upgrade, install the new version over the old one instead of removing it first.</li>
</ul>

<b>Tips</b>
<ul>
<li>Regular expressions use JavaScript syntax. An invalid pattern is flagged before you can save.</li>
<li><b>has confusable character</b> (no value needed) matches text that mixes in lookalike characters. <b>confusable with</b> matches text that looks like your value, e.g. <code>paypal</code> also matches "pаypal" spelled with a Cyrillic "а".</li>
<li>Body, CC, and BCC conditions need the full message, so they are slower on large folders.</li>
</ul>

<b>Compatibility</b>
Requires Thunderbird 121 or later. Most recently tested on Thunderbird 159.0.

<b>Privacy</b>
Polimath Filters collects nothing: no accounts, no analytics, no network requests. Mail is read only inside Thunderbird on your computer, and filters are stored in Thunderbird's local extension storage. Optional automatic backups are saved as messages in a mail account you choose; on a server-based account, Thunderbird syncs them to that server.

Source code, issue tracker, and full documentation: <a href="https://github.com/shaptonstahl/polimath-thunderbird-filters">github.com/shaptonstahl/polimath-thunderbird-filters</a>
```

## Screenshots and captions

Upload in this order. The first one is the listing's lead image.

| File | Caption |
|---|---|
| `00-entry-point.png` | Where to find it: in Tools → Add-ons and Themes, click the wrench (Add-on Options) on the Polimath Filters card. |
| `01-filter-list.png` | The filter list. Toggle, reorder, run, or delete filters; the buttons at the top open folder monitoring, import/export, backups, and instructions. |
| `02-editor-regex-and-not.png` | A filter combining a regular expression with a NOT group, two actions, and a move-to-folder ending. |
| `03-editor-confusables.png` | Catching lookalike-character phishing: an OR group of "has confusable character" and "confusable with paypal". |
| `04-monitored-folders.png` | Choose which folders are watched for new mail. |
| `05-dry-run.png` | Dry run: preview which messages your filters would match before changing anything. |
| `06-instructions.png` | Built-in instructions, opened with the "? Instructions" button. |
