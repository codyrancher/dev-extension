// The notifications work (/tmp/notify-spec/spec.md, with its addenda): the inbox's items and marks, announcements, the
// release item, prompts for asks, "Dev Live" in place of the floating pill, the bell at the right of the Dev bar, and
// interrupt duty in the Dev menu. Pure rules are run; the page files are read for the wiring nothing else can hold.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  inboxItems, inboxView, inboxRelative, INBOX_GROUPS, INBOX_GROUP_LABEL,
} from '../inbox-items.mjs';
import { inboxStateMerge, inboxStateMark, inboxStateCarryOver, inboxSeen } from '../inbox-state.mjs';
import { announcementParse, announcementProblems, announcementSetProblems } from '../announcement-files.mjs';
import { setupStatusOf } from '../setup-status.mjs';
import { PREFS_PATCH_FIELDS, prefsPatchCheck } from '../prefs-patch.mjs';

const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const ROOT = path.join(PKG, '..', '..');
const read = (file) => fs.readFileSync(path.join(PKG, file), 'utf8');
const readFile = read;
const NOW = Date.parse('2026-11-27T12:00:00Z');

const install = (phase = 'ready', extra = {}) => ({
  checked: true, phase, devApiReachable: true, admin: true, steps: [], ...extra,
});
const setup = (over = {}) => setupStatusOf({
  install: install(), keys: ['GH_TOKEN'], github: { fatal: false, login: 'octo', detail: '' }, prefs: { cli: 'claude' }, health: null, workspaces: [], owner: 'me', read: true, ...over,
});
const items = (over = {}) => inboxItems({
  install: install(), setup: setup(), health: null, update: { ours: '0.3.900', installed: '0.3.900', release: null }, credential: null, asks: [], vpn: null, signin: null, pin: '', announcements: [], now: NOW, ...over,
});

/** Every state the items can be in, at once: what the copy rules are checked over. */
const everything = () => items({
  install:       install('upgrading', { devApiReachable: false, devApiStatus: 503, steps: [{ id: 'extApi', label: 'External services API', status: 'failed', reason: 'ImagePullBackOff: node:24' }] }),
  health:        { services: [{ id: 'aggregator-apiservice', label: 'UI aggregator APIService', state: 'down', reason: 'FailedDiscoveryCheck' }, { id: 'agent', label: 'Agent pod', state: 'missing', reason: 'not created' }] },
  setup:         setup({ github: { fatal: true, detail: 'GitHub refused this token (401: Bad credentials).' }, health: { github: { conflict: true }, cli: { claude: { state: 'signed-out', detail: 'Claude is signed out.' } } } }),
  update:        { ours: '0.3.899', installed: '0.3.900', release: { state: 'ready', version: '0.3.901' } },
  credential:    { userName: 'mona', expiresAt: '2026-11-27T11:00:00Z', expired: true },
  asks:          [{ service: 'confluence', reason: 'A conversation tried to search Confluence, and no Confluence token is set.', at: '2026-11-27T11:50:00Z' }],
  vpn:           { at: '2026-11-27T11:55:00Z', reason: 'lte-pr-1 needs the lab' },
  signin:        { at: '2026-11-27T11:56:00Z', reason: '' },
  pin:           'Pinned to 0.3.898: 0.3.899 failed its checks.',
  releaseNews:   [
    { key: 'failed release 0.3.901', kind: 'error', title: '0.3.901 was not installed', message: 'upgrade refused: 409. This Rancher stays on 0.3.900', at: '2026-11-27T11:58:00Z' },
    { key: 'rolled-back 0.3.901 0.3.900', kind: 'warning', title: 'Rolled back to 0.3.900', message: '', at: '2026-11-27T11:59:00Z' },
  ],
  announcements: [{
    id: 'inbox', title: 'Dev\'s notifications are in one place now.', body: 'The bell lists what needs you.', since: '0.3.900', until: '', action: { label: 'Open My Work', route: 'dev-c-cluster-my-work' },
  }],
  // Onboarding P5: the one item about Dev's version (release-updates.mjs), here a failed install that needs a press.
  version:       {
    id: 'dev-version', group: 'needs', title: 'Dev 0.3.901 couldn\'t be installed, so this Rancher stays on 0.3.900. Nothing changed. Press Try again.', action: { id: 'update', label: 'Try again', version: '0.3.901' }, menu: [{ id: 'dismiss', label: 'Dismiss' }], fp: 'install-timeout:0.3.901:', declineInCaret: true,
  },
});

// ── The inbox: groups, badge, buttons (criteria 8 to 10) ─────────────────────────────────────

test('items come Blocking, then Needs you, then For your information, each with its severity icon and no group headers', () => {
  const all = everything();
  const order = all.map((i) => INBOX_GROUPS.indexOf(i.group));

  assert.deepEqual(order, [...order].sort((a, b) => a - b));
  assert.deepEqual(INBOX_GROUP_LABEL, { blocking: 'Blocking', needs: 'Needs you', fyi: 'For your information' });
  assert.ok(all.some((i) => i.group === 'blocking') && all.some((i) => i.group === 'needs') && all.some((i) => i.group === 'fyi'));
  const panel = read('components/InboxPanel.vue');

  // notifications-v2.md rule 4: severity is a 16px leading icon, said to a screen reader; no group headers or summary.
  assert.match(panel, /blocking: \{ icon: 'icon-error', tone: 'error', label: INBOX_GROUP_LABEL\.blocking \}/);
  assert.match(panel, /needs: {4}\{ icon: 'icon-warning', tone: 'attention', label: INBOX_GROUP_LABEL\.needs \}/);
  assert.match(panel, /fyi: {6}\{ icon: 'icon-info', tone: 'muted', label: INBOX_GROUP_LABEL\.fyi \}/);
  assert.match(panel, /<template\n\s+v-for="item in shownItems"/, 'one list, in the view\'s order');
  assert.match(panel, /INBOX_GROUPS\.indexOf\(a\.group\) - INBOX_GROUPS\.indexOf\(b\.group\)/, 'extra items keep Blocking -> Needs you -> FYI order');
  // The version item (onboarding P5) is the same row with its split button in place of the action and Dismiss words.
  assert.match(panel, /<UiNoticeRow\n\s+v-if="item\.id === 'dev-version'"/);
  assert.match(panel, /<UiNoticeRow\n\s+v-else\n\s+:icon="severity\[item\.group\]\.icon"/);
  // Empty: one line, "Nothing new.", with a check (v2 check 10); the bell has no badge then (criterion 8).
  assert.match(panel, /<UiNoticeRow\n\s+v-if="!shownItems\.length"\n\s+as="div"\n\s+icon="icon-checkmark"\n\s+tone="done"\n\s+message="Nothing new\."/);
  assert.doesNotMatch(panel, /group\.label|view\.heading|dev-inbox-summary|<UiBadge/);
  assert.match(read('ui/base/UiNoticeRow.vue'), /class="ui-notice-row__unseen"\n\s+>\{\{ \[unread \? 'New' : '', label\]\.filter\(Boolean\)\.join\(', '\) \}\}: <\/span>/, 'the severity is said, not drawn');
});

test('the badge counts unread Blocking and Needs you items, is red with anything blocking, and is absent at none', () => {
  const view = inboxView(everything(), {}, NOW);

  assert.equal(view.badge, view.shown.filter((i) => i.group !== 'fyi').length);
  assert.equal(view.blocking, true);
  assert.match(view.heading, /^\d+ need(s)? you · \d+ for your information$/, 'no "FYI" jargon');
  const quiet = inboxView(items(), {}, NOW);

  assert.equal(quiet.badge, 0);
  assert.equal(quiet.blocking, false);
  const bell = read('components/InboxBell.vue');

  assert.match(bell, /:badge="badge \|\| ''"\n\s+:badge-tone="badgeTone"/);
  assert.match(read('ui/base/UiIconButton.vue'), /v-if="badge !== '' && badge !== 0"/, 'no badge at 0');
});

test('with nothing to do but news unread, the bell shows a neutral count of it, and its name says every count in words', () => {
  const news = items({ setup: setup({ health: { github: { conflict: false } } }), announcements: [{ id: 'a', title: 'T.', body: 'B.', since: '0.3.900' }, { id: 'b', title: 'U.', body: 'C.', since: '0.3.899' }] });
  const view = inboxView(news, {}, NOW);

  assert.equal(view.badge, 0, 'nothing needs you');
  assert.ok(view.fyi >= 2);
  assert.equal(view.fyiUnread, view.fyi);
  const read = Object.fromEntries(news.map((i) => [i.id, { fp: String(i.fp), read: NOW, seen: NOW }]));

  assert.equal(inboxView(news, read, NOW).fyiUnread, 0, 'opening the panel reads the news, and the count goes');
  assert.equal(inboxView(news, read, NOW).unseen, 0, 'and sees it, and the pulse goes');
  const bell = readFile('components/InboxBell.vue');
  const badge = bell.slice(bell.indexOf('    badge() {'), bell.indexOf('    label() {'));
  const label = bell.slice(bell.indexOf('    label() {'), bell.indexOf('\n  },\n', bell.indexOf('    label() {')));
  const run = (body, name, ctx) => new Function('ctx', `return (function () {${ body.slice(body.indexOf('{') + 1, body.lastIndexOf('}')) }}).call(ctx);`)(ctx);
  const ctx = (v, hooks = 0) => ({ inbox: { ready: true }, view: v, hookAdminFyiCount: hooks });
  const badgeBody = badge.slice(0, badge.indexOf('    /** Red'));
  const toneBody = badge.slice(badge.indexOf('    badgeTone() {'));

  assert.equal(run(badgeBody, 'badge', ctx(view)), view.fyiUnread, 'a neutral count of the unread news');
  assert.equal(run(toneBody, 'badgeTone', ctx(view)), 'neutral');
  assert.equal(run(label, 'label', ctx(view)), `Notifications, ${ view.unseen } new, ${ view.fyi } for your information`);
  const busy = inboxView(everything(), {}, NOW);

  assert.equal(run(badgeBody, 'badge', ctx(busy)), busy.badge, 'what needs you is counted over the news');
  assert.equal(run(toneBody, 'badgeTone', ctx(busy)), 'error');
  assert.equal(run(label, 'label', ctx(busy)), `Notifications, ${ busy.unseen } new, something is blocking, ${ busy.badge } need${ busy.badge === 1 ? 's' : '' } you, ${ busy.fyi } for your information`);
  assert.equal(run(badgeBody, 'badge', { inbox: { ready: false }, view: busy }), 0, 'nothing before the marks are read');
  assert.equal(run(badgeBody, 'badge', ctx({ ...busy, badge: 120 })), '99+', 'counts over 99 (criterion 61)');
  assert.equal(run(label, 'label', ctx(inboxView(news, read, NOW))), 'Notifications, nothing new', 'criterion 64');
  assert.equal(run(label, 'label', ctx(inboxView(news, read, NOW), 1)), 'Notifications, 1 for your information', 'a notice about hooks is in the number, and so in the words');
  assert.match(readFile('ui/base/UiIconButton.vue'), /&--neutral   \{ background: var\(--dev-badge-neutral-bg\); color: var\(--dev-badge-neutral-text\); \}/);
  assert.equal((readFile('design/tokens.css').match(/--dev-badge-neutral-bg:/g) || []).length, 2, 'both themes');
});

/** Every `@event="name"` in an Options API template names one of the component's methods, not a module import. */
function handlersMissing(file) {
  const text = readFile(file);
  const script = text.slice(0, text.indexOf('<template>'));
  const template = text.slice(text.indexOf('<template>'));
  const methods = script.slice(script.indexOf('  methods: {'));
  const defined = new Set([...methods.matchAll(/^ {4}(?:async )?(\w+)\(/gm)].map((m) => m[1]));

  return [...template.matchAll(/@[\w.:-]+="([A-Za-z_$][\w$]*)"/g)].map((m) => m[1]).filter((name) => !defined.has(name));
}

test('the panel closes by Escape, a press outside, the bell, the sheet\'s close, Back on a phone and a route change, and focus comes back to the bell', () => {
  // The bug the person found: `@close="closeInbox"` named a module import, which an Options API template cannot see,
  // so Escape and a press outside reached no handler and only the bell closed it.
  for (const file of ['components/InboxBell.vue', 'components/InboxPanel.vue', 'pages/DevShell.vue', 'components/LiveMenu.vue']) {
    assert.deepEqual(handlersMissing(file), [], `${ file }: every handler is a method`);
  }
  const bell = readFile('components/InboxBell.vue');

  assert.equal((bell.match(/@close="close"/g) || []).length, 4, 'both popovers (Escape, outside) and both panels (the sheet\'s ✕)');
  assert.match(bell, /toggle\(\) \{\n\s+if \(this\.inbox\.open\) \{\n\s+this\.close\(\);/, 'the bell again');
  assert.match(bell, /'\$route\.fullPath'\(\) \{\n\s+if \(this\.inbox\.open\) \{\n\s+this\.close\(\);/, 'a route change');
  assert.match(bell, /<UiPopover\n\s+v-if="narrow"\n\s+sheet\n/, 'a phone: a sheet along the bottom');
  assert.match(bell, /<InboxPanel\n\s+v-if="inbox\.open"\n\s+sheet\n/);
  const panel = readFile('components/InboxPanel.vue');

  // The one ✕ is the sheet's, 44px on a phone; a desktop popover has no visible header or close (notifications-v2.md).
  assert.equal((panel.match(/icon="icon-close"/g) || []).length, 1);
  assert.match(panel, /<(?:Box|Row)\n\s+v-if="sheet"[\s\S]*?<UiIconButton\n\s+icon="icon-close"\n\s+size="bar"\n\s+aria-label="Close notifications"/);
  assert.match(panel, /<UiText\n\s+v-else\n\s+sr-only\n\s+as="div"\n\s+>\n\s+<UiHeading\n\s+ref="heading"\n\s+:level="2"\n\s+focus-target/, 'a hidden heading as the focus target');
  assert.match(panel, /requestAnimationFrame\(\(\) => this\.focusHeading\(tries - 1\)\);/, 'focus in, once the popover has shown its panel');
  const store = readFile('inbox.ts');

  assert.doesNotMatch(store, /writeKept\([^)]*open|inboxState\.open[^;]*localStorage/, 'open is not kept, so a reload is closed');
  for (const id of ['setup', 'github', 'signin', 'connect', 'vpn', 'route']) {
    const at = store.indexOf(`case '${ id }':`);

    assert.match(store.slice(at, store.indexOf('return', at)), /await closeInbox\(\);/, `${ id } goes elsewhere, and closes the panel first`);
  }
  // The phone's Back closes the sheet and stays on the page (criterion 57): one same-URL entry while it is up, taken
  // away again by any other close before a fix navigates.
  // Its entry is marked with an id of its own, counted as a layer's, and pushed once no Back is on its way
  // (history-entry.mjs; tests/history-entry-guard.test.mjs).
  assert.match(store, /const SHEET_KEY = 'devInboxSheet';/);
  assert.match(store, /historyEntryWhenStill\(\(\) => \{\n\s+sheetPending = false;\n\s+if \(sheetMark \|\| !inboxState\.open\) \{\n\s+return;\n\s+\}\n\s+try \{\n\s+const mark = historyEntryMark\('inbox'\);\n\n\s+window\.history\.pushState\(historyEntryState\(window\.history\.state, SHEET_KEY, mark\), ''\);\n\s+sheetMark = mark;/);
  assert.match(store, /if \(sheetMark && !historyEntryIs\(window\.history\.state, SHEET_KEY, sheetMark\)\) \{\n\s+sheetMark = '';\n\s+window\.removeEventListener\('popstate', onSheetPop\);\n\s+inboxState\.open = false;/);
  assert.match(store, /if \(!historyEntryIs\(window\.history\.state, SHEET_KEY, mark\)\) \{\n\s+return Promise\.resolve\(\);\n\s+\}/);
  assert.match(store, /window\.addEventListener\('popstate', done\);\n\s+if \(!historyEntryBack\(\)\) \{\n\s+done\(\);/, 'a Back the guard refuses closes it at once');
  assert.doesNotMatch(store, /history\.back\(\)/, 'every Back through the guard');
  assert.match(store, /export function closeInbox\(\): Promise<void> \{\n\s+inboxState\.open = false;\n\s+inboxState\.focusId = '';\n\n\s+return dropSheetEntry\(\);/);
  assert.match(bell, /if \(this\.narrow\) \{\n\s+inboxSheetShown\(\);/);
  // A reload with the sheet up, or Forward after Back closed it, lands on its entry with no sheet: stepped off at
  // once, so the next Back leaves the page instead of doing nothing.
  // Its own entry only, never one pushed over it that copied its mark.
  assert.match(store, /if \(!sheetMark && !sheetPending && !inboxState\.open && historyEntryTop\(window\.history\.state\) === SHEET_KEY\) \{\n\s+historyEntryBack\(\);/);
  assert.match(store, /window\.addEventListener\('popstate', onStaleSheetEntry\);/);
  assert.match(store, /Promise\.resolve\(router\(\)\?\.isReady\?\.\(\)\)\.catch\(\(\) => undefined\)\.then\(\(\) => setTimeout\(onStaleSheetEntry, 0\)\);/);
});

test('each item has at most one action and the word "Dismiss", never an icon, and Blocking items have no Dismiss', () => {
  for (const item of everything()) {
    assert.ok(!item.action || typeof item.action.label === 'string', item.id);
    assert.equal(item.dismissible, item.group !== 'blocking' && item.id !== 'upgrading', item.id);
  }
  const panel = read('components/InboxPanel.vue');

  assert.match(panel, /:action="item\.action \? item\.action\.label : ''"/, 'one action');
  assert.match(panel, /:dismiss="item\.dismissible \? 'Dismiss' : ''"/, 'Dismiss as a word');
  assert.match(panel, /:busy="busy === item\.id"\n\s+:done="!!done\[item\.id\]"/, 'a fix that works says so on its action before the item goes');
  const row = read('ui/base/UiNoticeRow.vue');

  assert.equal((row.match(/<button\n/g) || []).length, 2, 'the action and Dismiss, both words');
  assert.doesNotMatch(row, /icon-close/);
  // Three type steps: the sentence 14/400 body, the action 13/600 accent, Dismiss 13/400 muted.
  assert.match(row, /color: {14}var\(--body-text\);\n\s+font-size: {10}var\(--dev-font-base\);\n\s+line-height: {8}var\(--dev-font-base-lh\);\n\s+font-weight: {8}400;/);
  assert.match(row, /\.ui-notice-row__action \{\n\s+color: {7}var\(--dev-accent\);\n\s+font-weight: 600;/);
  assert.match(row, /\.ui-notice-row__dismiss \{\n\s+color: {7}var\(--muted\);\n\s+font-weight: 400;/);
});

// ── Read, dismissed, persisted (criteria 12 to 16, 13a to 13c) ───────────────────────────────

test('opening reads FYI items; Needs you stays unread until fixed or dismissed; a dismissal holds until the item changes', () => {
  const all = everything();
  const fyi = all.find((i) => i.group === 'fyi' && i.dismissible);
  // The VPN's ask (onboarding P3 moved the drawer's token out of the inbox, sign-off F).
  const needs = all.find((i) => i.id === 'vpn');
  let state = {};

  state = { ...state, [fyi.id]: inboxStateMark(state[fyi.id], fyi, 'read', NOW), [needs.id]: inboxStateMark(state[needs.id], needs, 'read', NOW) };
  const view = inboxView(all, state, NOW);

  assert.equal(view.shown.find((i) => i.id === fyi.id).unread, false);
  assert.equal(view.shown.find((i) => i.id === needs.id).unread, true, 'Needs you is not read by opening');
  state = { ...state, [needs.id]: inboxStateMark(state[needs.id], needs, 'dismissed', NOW) };
  assert.equal(inboxView(all, state, NOW).shown.some((i) => i.id === needs.id), false);
  // A new expiry is a new item: the old dismissal does not hide it (criterion 14).
  const renewed = items({ vpn: { at: '2026-11-27T12:30:00Z', reason: 'lte-pr-2 needs the lab' } });

  assert.ok(inboxView(renewed, state, NOW).shown.some((i) => i.id === 'vpn'));
  // Show dismissed lists the last 30 days, and Restore brings an item back (criterion 15).
  assert.deepEqual(inboxView(all, state, NOW).dismissed.map((i) => i.id), ['vpn']);
  assert.deepEqual(inboxView(all, state, NOW + 31 * 24 * 3600_000).dismissed, []);
  state = { ...state, [needs.id]: inboxStateMark(state[needs.id], needs, 'restored', NOW + 1) };
  assert.ok(inboxView(all, state, NOW).shown.some((i) => i.id === 'vpn'));
});

test('marks from the person\'s preferences and from this browser are read together, the newer winning, and carried over once', () => {
  const local = { github: { fp: 'none', dismissed: 5 }, cli: { fp: 'x', read: 3 } };
  const prefs = { cli: { fp: 'x', read: 9 }, release: { fp: '0.3.900:current', read: 1 } };
  const merged = inboxStateMerge(prefs, local);

  assert.deepEqual(merged, { cli: { fp: 'x', read: 9 }, release: { fp: '0.3.900:current', read: 1 }, github: { fp: 'none', dismissed: 5 } });
  assert.deepEqual(inboxStateCarryOver(prefs, local).map((o) => o.path), ['inbox.github'], 'what preferences lack goes in once (13c)');
  assert.deepEqual(inboxStateCarryOver(merged, local), []);
  // A restore in one copy is newer than a dismissal in the other.
  assert.equal(inboxStateMerge({ a: { fp: '1', dismissed: 5 } }, { a: { fp: '1', at: 9 } }).a.dismissed, undefined);
  assert.equal(PREFS_PATCH_FIELDS.inbox, 'map', 'a field of the person\'s preferences after the release (13b)');
  assert.equal(prefsPatchCheck([{ op: 'set', path: 'inbox.github', value: { fp: 'none', dismissed: 1 } }]), '');
  const store = read('inbox.ts');

  assert.match(store, /if \(!inboxState\.ready\) \{\n\s+inboxState\.view = viewOf\(\[\], \{\}\);/, 'nothing is listed before the marks are read (criterion 16)');
  // Both copies: the preferences (or their failure, within 4 s) and this browser's, before anything is listed.
  assert.match(store, /Promise\.all\(\[prefsRead, ownerRead\]\)\.then\(\(\) => \{\n\s+inboxState\.ready = true;/);
  assert.match(store, /\}\)\.catch\(\(\) => undefined\),\n\s+new Promise\(\(resolve\) => setTimeout\(resolve, 4000\)\),/);
  assert.match(store, /patchPrefs\(\[\{ op: 'set', path: `inbox\.\$\{ item\.id \}`, value: next \}\]\)\.catch\(\(\) => undefined\);/, 'each mark goes to the person\'s preferences');
  assert.match(store, /writeKept\(localKey\(\), JSON\.stringify\(src\.local\)\);/, 'and to this browser at once (13a)');
});

// ── Prompts and asks (18a, 19a, 20) ──────────────────────────────────────────────────────────

test('every ask is a Needs you item with a Connect, as are the VPN and the shared browser\'s sign-in', () => {
  const all = everything();

  assert.equal(all.find((i) => i.id === 'ask-confluence').action.id, 'connect');
  assert.equal(all.find((i) => i.id === 'vpn').group, 'needs');
  assert.equal(all.find((i) => i.id === 'github-signin').group, 'needs');
  // Since onboarding P5 the release hand-off's news is the one version item: a failed install needs you.
  assert.equal(all.find((i) => i.id === 'dev-version').group, 'needs');
  assert.ok(!all.some((i) => ['release', 'release-next', 'release-failed', 'release-rollback', 'pin', 'upgrading'].includes(i.id)), 'the five ids and upgrading fold into dev-version (A1)');
  assert.doesNotMatch(read('release-install.ts'), /growl\//);
  assert.match(read('inbox.ts'), /function rememberAsk\(kind: 'vpn' \| 'signin', asks: Json\[\], done: boolean\): void \{/, 'remembered after Not now, until it is done or dismissed');
});

// ── Announcements and releases (21a, 22, 23) ─────────────────────────────────────────────────

test('announcement files: checked, one per release, past their until nowhere, audience ignored, never a banner or a modal', () => {
  const good = announcementParse('---\nid: inbox\ntitle: One place now.\nsince: 0.3.863\naudience: admins\naction: Open My Work -> dev-c-cluster-my-work\n---\nThe bell lists it.\n', '2026-11-27-inbox.md');

  assert.deepEqual(announcementProblems(good, '2026-11-27-inbox.md'), []);
  assert.deepEqual(good.action, { label: 'Open My Work', route: 'dev-c-cluster-my-work' });
  assert.ok(announcementProblems({ ...good, title: 'Wow!' }, 'x.md').length >= 2);
  assert.deepEqual(announcementSetProblems([good, { ...good, id: 'two' }]), ['0.3.863: ships 2 announcements; a release ships at most one']);
  const shown = items({ announcements: [good, { ...good, id: 'old', until: '2026-01-01' }] });

  assert.ok(shown.some((i) => i.id === 'announcement-inbox'), 'admins-only shows too: Dev has one person, an administrator');
  assert.ok(!shown.some((i) => i.id === 'announcement-old'), 'until in the past: nowhere');
  execFileSync(process.execPath, [path.join(ROOT, 'scripts', 'gen-announcements.mjs'), '--check'], { cwd: ROOT, stdio: 'pipe' });
  // Only the inbox reads them.
  const readers = ['pages', 'components'].flatMap((dir) => fs.readdirSync(path.join(PKG, dir), { recursive: true }).filter((f) => /\.(vue|ts)$/.test(f)).map((f) => `${ dir }/${ f }`))
    .filter((f) => /announcements\.generated/.test(read(f)));

  assert.deepEqual(readers, []);
  assert.match(read('CLAUDE.md'), /\*\*Announcements\*\* are how a release tells people something/);
});

test('one version item (onboarding P5): passed through whole, and a release\'s plain announcement is read under its What changed', () => {
  const version = {
    id: 'dev-version', group: 'fyi', title: 'Dev 0.3.900 is installed. Reload this page to use it.', action: { id: 'reload', label: 'Reload page' }, menu: [{ id: 'changed', label: 'What changed' }, { divider: true }, { id: 'dismiss', label: 'Dismiss' }], fp: 'reload:0.3.900',
  };
  const older = items({ update: { ours: '0.3.899', installed: '0.3.900' }, version, announcements: [{ id: 'a', title: 'T.', body: 'B.', since: '0.3.900' }] });

  assert.equal(older.filter((i) => i.id === 'dev-version').length, 1);
  assert.equal(older.find((i) => i.id === 'dev-version').action.label, 'Reload page');
  assert.ok(!older.some((i) => i.id === 'announcement-a'), 'a plain announcement is under What changed (U22)');
  const notes = [{ id: 'a', title: 'T.', body: 'B.', since: '0.3.900' }, { id: 'b', title: 'Go.', body: 'B.', since: '0.3.900', action: { label: 'Open My Work', route: 'dev-c-cluster-my-work' } }];

  assert.ok(items({ version: null, announcements: notes }).some((i) => i.id === 'announcement-b'), 'one with an action keeps its own item');
  assert.equal(items().find((i) => i.id === 'dev-version'), undefined, 'nothing about versions to say: no item');
  // The version item does not add to the bell's neutral count (U38): only a failure that needs a press counts.
  const quiet = inboxView(items({ version: { ...version, quiet: true } }), {}, NOW);

  assert.equal(quiet.fyiUnread, 0);
  assert.equal(quiet.unseen, 1, 'the bell still pulses for it');
  assert.match(read('components/InboxPanel.vue'), /if \(item\.action\?\.id === 'notes'\) \{\n\s+this\.expanded = \{ \.\.\.this\.expanded, \[item\.id\]: !this\.expanded\[item\.id\] \};/);
});

test('every item has a time: its own, or when this browser first saw it at its current fingerprint (criteria 68, 81)', () => {
  const all = everything();
  const first = inboxSeen(all, {}, NOW);

  assert.ok(first.items.every((i) => i.at), 'all timed');
  assert.equal(first.changed, true);
  const later = inboxSeen(all, first.seen, NOW + 60_000);

  assert.equal(later.changed, false);
  assert.deepEqual(later.items.map((i) => i.at), first.items.map((i) => i.at), 'the same item keeps its time');
  const moved = all.map((i) => (i.id === 'dev-version' ? { ...i, fp: 'changed' } : i));
  const after = inboxSeen(moved, first.seen, NOW + 60_000);

  assert.equal(after.items.find((i) => i.id === 'dev-version').at, new Date(NOW + 60_000).toISOString(), 'a changed item is dated again');
  assert.equal(after.items.find((i) => i.id === 'vpn').at, all.find((i) => i.id === 'vpn').at, 'an item with its own time keeps it');
  assert.match(read('inbox.ts'), /const timed = inboxSeen\(items, seen, Date\.now\(\)\);/);
});

test('the panel scrolls inside its box: no Box in a page or component has a bare `scroll` (criterion 77)', () => {
  // `scroll` is 'none' | 'y' | 'x' | 'both'; bare, it was '' and drew no overflow rule, so six items ran out of the panel.
  const bare = ['components', 'pages'].flatMap((dir) => fs.readdirSync(path.join(PKG, dir), { recursive: true }).filter((f) => f.endsWith('.vue')).map((f) => `${ dir }/${ f }`))
    .filter((f) => /<Box\b[^>]*\n\s+scroll\n/.test(read(f)));

  assert.deepEqual(bare, []);
  assert.match(read('components/InboxBell.vue'), /width="360px"[\s\S]*max-height="min\(70vh, 480px\)"\n\s+scroll="y"/);
});

// ── Copy (27, 28) ────────────────────────────────────────────────────────────────────────────

test('each item is one sentence of at most 120 characters, saying what is wrong and its effect, with no time, code or internal name (v2 check 11)', () => {
  const states = [everything(), items({ credential: { userName: 'c', expiresAt: '2026-11-27T13:00:00Z' } }), items({ announcements: [{ id: 'a', title: 'Dev\'s notifications are in one place now.', body: 'B.', since: '0.3.900' }] }),
    items({ update: { ours: '0.3.899', installed: '0.3.900' } }), items({ install: install('ready', { devApiReachable: false }) }), items({ setup: setup({ github: { fatal: false, label: 'GitHub: @octo', detail: 'Missing the `project` scope.' } }) })];

  for (const item of states.flat()) {
    const text = item.title;

    // The version item (onboarding P5, the design's 1.1 and 1.2) says the fact, then the release's summary or the fix:
    // its own words are held by tests/p5-updates.test.mjs.
    if (item.id === 'dev-version') {
      continue;
    }
    assert.ok(text.length <= 120, `${ item.id }: ${ text.length } characters`);
    assert.equal(item.why, '', `${ item.id }: no subtitle`);
    assert.match(text, /^[A-Z][^]*\.$/, `${ item.id }: one sentence`);
    assert.equal((text.match(/[.?!](\s|$)/g) || []).length, 1, `${ item.id }: one sentence: ${ text }`);
    assert.doesNotMatch(text, /\b[45]\d\d\b|ui-aggregator-api|APIService|dev-api|status chip|\b(ago|just now)\b|\d{1,2}:\d{2}/i, `${ item.id }: ${ text }`);
    assert.doesNotMatch(text, /!|successfully/);
    // A credential that stopped working is said in onboarding P3's words (its section 8.3): what stopped, and why in
    // brackets; its one action says what to do.
    if (!/^(release|announcement-|connection-)/.test(item.id) && item.id !== 'cli') {
      assert.match(text, /, so |, and | and | before | because /, `${ item.id } says its effect: ${ text }`);
    }
  }
  assert.equal(inboxRelative('2026-11-27T11:40:00Z', NOW), '20 minutes ago');
  assert.equal(inboxRelative('2026-11-27T14:00:00Z', NOW), 'in 2 hours');
});

// ── Accessibility and mobile (29, 30, 32) ────────────────────────────────────────────────────

test('new items are said once, Blocking assertively and Needs you politely; focus moves in on open and back on close', () => {
  const bell = read('components/InboxBell.vue');
  const panel = read('components/InboxPanel.vue');

  assert.match(bell, /sr-only\n\s+aria-live="polite"/);
  assert.match(bell, /sr-only\n\s+aria-live="assertive"/);
  assert.match(bell, /this\.said\.add\(`\$\{ item\.id \}:\$\{ item\.fp \}`\);/, 'each once');
  assert.match(panel, /ref="heading"\n\s+:level="2"\n\s+focus-target/);
  // A ring only when the bell was pressed from the keyboard, never on the browser's guess after a mouse press.
  assert.match(panel, /if \(!heading\.focus\(\{ ring: this\.ring \}\) && tries > 0\) \{/);
  assert.match(bell, /:ring="byKeyboard"/);
  assert.match(bell, /if \(event\.key === 'Enter' \|\| event\.key === ' '\) \{\n\s+this\.byKeyboard = true;/);
  const heading = read('ui/base/UiHeading.vue');

  assert.match(heading, /&--target:focus,\n\s+&--target:focus-visible \{ outline: none; \}/);
  assert.match(heading, /&--ring:focus,\n\s+&--ring:focus-visible \{\n\s+outline: {8}var\(--dev-focus-ring\);/);
  // Back to the bell, unless the press that closed it landed on another control (criterion 54).
  assert.match(bell, /if \(!now \|\| now === document\.body \|\| now === document\.documentElement \|\| !now\.isConnected\) \{\n\s+this\.\$refs\.bell\?\.\$el\?\.focus\?\.\(\{ preventScroll: true \}\);/, 'back to the bell');
  assert.match(bell, /role="dialog"\n\s+aria-label="Notifications"/);
  assert.match(bell, /<UiPopover\n\s+v-if="narrow"\n\s+sheet\n\s+role="dialog"\n\s+aria-label="Notifications"/, 'a sheet on a phone, a dialog');
  assert.match(read('ui/base/UiNoticeRow.vue'), /@media \(max-width: 760px\)[\s\S]*min-height: 44px;/, 'both words are 44px targets on a phone');
  assert.match(read('ui/base/UiIconButton.vue'), /@media \(max-width: 760px\) \{\n\s+&--bar \{ width: 44px; height: 44px; \}/, 'a 44px target on a phone');
});

// ── The Dev bar: Dev Live, the pill, the bell, interrupt duty (24 to 26, 35 to 52) ───────────

test('a live tab reads "workbench" over "rancher dev · live" in its own colour, never pulses for Live, and is named "Workbench menu, Live build"; a stable tab pulses for Live only while live differs', () => {
  const shell = read('pages/DevShell.vue');

  assert.match(shell, /label="workbench"\n\s+:parts="\['work', 'bench'\]"\n\s+sub="rancher dev"\n\s+brand\n\s+:live="liveTab"/);
  assert.match(shell, /pulse\(\) \{\n\s+return this\.install\.admin === true && this\.switcherSeen !== null && switcherPulses\(this\.liveDiff, \{ liveTab: this\.liveTab, seenFp: this\.switcherSeen, menuOpen: this\.menu \}\);/);
  assert.match(shell, /switcherLabel\(\) \{\n\s+const label = workbenchMenuLabel\(\{ liveTab: this\.liveTab,/);
  assert.match(read('whats-new.mjs'), /const name = liveTab \? 'Workbench menu, Live build' : 'Workbench menu';/);
  const brand = read('ui/base/UiBrandButton.vue');

  assert.match(brand, /'ui-brand-button--pulse': pulse,/, 'Dev Live breathes only when its host asks, never for Live (switcherPulses)');
  assert.match(brand, /&--live:not\(\.ui-brand-button--worded\) &__label \{\n\s+color: var\(--dev-live\);/);
  const tokens = read('design/tokens.css');

  assert.match(tokens, /--dev-live: #f0abfc;/);
  assert.match(tokens, /body\.theme-light \{[\s\S]*?--dev-live: #a21caf;/);
  assert.match(read('components/LiveMenu.vue'), /data-testid="dev-menu-live-switch"/, 'the menu exposes the compact Live toggle');
});

test('the pill is never drawn on a Dev page, from the first draw and on every route change, and is drawn elsewhere left of Rancher\'s controls', async() => {
  const channel = read('channel.ts');

  assert.match(channel, /if \(!pillWanted\(pill, path \|\| currentPath\(\)\)\) \{\n\s+el\?\.remove\(\);/);
  assert.match(channel, /router\.afterEach\(\(to: Any\) => \{/);
  assert.match(channel, /followRoutesForPill\(internal\);/);
  // The rule itself, as the gate runs it.
  const rule = channel.slice(channel.indexOf('const DEV_PAGE = '), channel.indexOf('\n}\n', channel.indexOf('export function pillWanted(')) + 3);
  const fn = new Function(`const LIVE_STATES = ['live', 'waiting', 'signin', 'stuck'];\n${ rule.replace(/export /g, '').replace(/ as string\[\]/g, '').replace(/: (string|boolean)/g, '') }\nreturn pillWanted;`)();

  assert.equal(fn('live', '/dashboard/dev/c/_/my-work'), false);
  assert.equal(fn('waiting', '/dashboard/dev/c/_/workspaces/lte-1'), false);
  assert.equal(fn('live', '/dashboard/home'), true);
  assert.equal(fn('live', '/dashboard/c/local/explorer'), true);
  assert.equal(fn('off', '/dashboard/home'), false);
  assert.match(channel, /el\.setAttribute\('aria-label', 'Live build: this tab runs the live build\. Press to go back to stable\.'\);/);
  assert.match(read('main.ts'), /if \(CHANNEL === 'live'\) \{\n\s+hideLivePillEarly\(\);/, 'an earlier release\'s gate: taken out at the live bundle\'s start');
});

test('the bell is the last control on the right of the Dev bar', () => {
  const shell = read('pages/DevShell.vue');

  // Ask Dev (onboarding P4, R15; the Assistant since 2026-12-02) sits immediately before it; the bell stays last. The usage meters (UsageMeters, from the
  // sidebar's foot since 2026-11-30) come between the spacer and Ask Dev.
  assert.match(shell, /<Spacer \/>\n[\s\S]{0,700}<UiIconButton\n\s+(?:v-if="!narrow"\n\s+)?size="bar"\n\s+(?:label="(?:Ask Workbench|Assistant)"\n\s+)?:?aria-label="[^"]*(?:Ask Workbench|Assistant|Conversations)[^"]*"[\s\S]{0,900}<\/UiIconButton>\n\s+<!-- The inbox, the last control on the right \(the notifications spec, B2\)\. -->\n\s+<InboxBell \/>\n\s+<\/Row>/);
  assert.equal(fs.existsSync(path.join(PKG, 'components', 'StatusChip.vue')), false, 'the chip it replaces is gone');
});

test('interrupt duty: a switch in the Dev menu, an indicator between the switcher and the bell while on, and nobody else sets it', () => {
  const shell = read('pages/DevShell.vue');
  const navSurface = read('hooks/nav-surface.mjs');
  const sw = read('ui/base/UiSwitch.vue');

  assert.match(sw, /role="switch"/);
  assert.match(sw, /:aria-checked="modelValue \? 'true' : 'false'"/);
  assert.match(sw, /\{\{ busy \? 'Saving…' : \(modelValue \? 'On' : 'Off'\) \}\}/, 'On or Off in words');
  assert.match(navSurface, /id:\s+'interrupt-duty',\n\s+label:\s+'Interrupt duty',\n\s+kind:\s+'interrupt-duty',/);
  assert.match(shell, /<template v-else-if="entry\.kind === 'interrupt-duty'">\n\s+<UiSwitch\n\s+ref="dutySwitch"\n\s+:label="entry\.label"\n\s+:model-value="duty\.on"/);
  // One pill at every width, user-check (the designer's section 9); on a phone the icon alone, 44px, named exactly
  // "On interrupt duty" (criterion 49).
  assert.match(shell, /<UiBarPill\n\s+v-if="duty\.on && labShown"\n\s+icon="icon-user-check"\n\s+label="On interrupt duty"\n\s+hint="Interrupt duty is on\. Opens the Workbench menu to turn it off\."\n\s+data-testid="dev-duty-indicator"\n\s+@click="openDutyMenu"\n\s+\/>[\s\S]{0,600}<Spacer \/>/, 'between the switcher and the bell');
  assert.doesNotMatch(shell, /icon-alert/);
  const pill = read('ui/base/UiBarPill.vue');

  assert.match(pill, /height:\s+28px;/);
  assert.match(pill, /height:\s+44px;/, 'a 44px target');
  assert.match(pill, /@media \(max-width: 760px\) \{\n\s+width: +44px;[\s\S]*?&__label \{\n\s+position: +absolute;/, 'on a phone the icon alone, its label kept unseen');
  const tokens = read('design/tokens.css');

  for (const [name, light, dark] of [['bg', '#ebeef6', '#363d4c'], ['border', '#aebcdc', '#5a6c8c'], ['ink', '#3458a8', '#9bbffd']]) {
    assert.match(tokens, new RegExp(`body\\.theme-light \\{[\\s\\S]*?--dev-pill-on-${ name }: +${ light };`));
    assert.match(tokens, new RegExp(`\\nbody \\{[\\s\\S]*?--dev-pill-on-${ name }: +${ dark };`));
  }
  assert.match(shell, /openDutyMenu\(\) \{\n\s+this\.menu = true;\n\s+setTimeout\(\(\) => \{\n\s+const sw = Array\.isArray\(this\.\$refs\.dutySwitch\) \? this\.\$refs\.dutySwitch\[0\] : this\.\$refs\.dutySwitch;\n\n\s+sw\?\.focus\?\.\(\);\n\s+\}, 60\);/);
  const writers = ['components', 'pages'].flatMap((dir) => fs.readdirSync(path.join(PKG, dir), { recursive: true }).filter((f) => /\.(vue|ts)$/.test(f)).map((f) => `${ dir }/${ f }`))
    .filter((f) => /setInterruptDuty\(|setDuty\(/.test(read(f)));

  assert.deepEqual(writers, ['pages/DevShell.vue'], 'only the Dev menu sets it (criterion 46)');
});

// ── pm-onboard's v2 grade (criteria 88, 96, 97, 17) ──────────────────────────────────────────

test('a phone sheet has a scrim that closes it on a tap, a grabber that closes it on a swipe down, and 18px top corners', () => {
  const pop = read('components/DevPopover.vue');

  assert.match(pop, /<div\n\s+v-if="isOpen && sheet"\n\s+ref="scrim"\n\s+class="dev-popover-scrim"[\s\S]*?@click="shut\('scrim'\)"/);
  assert.match(pop, /this\.\$refs\.scrim\?\.contains\(node\)/, 'a press on the scrim is not "outside": the click closes it, and nothing underneath gets the click');
  assert.match(pop, /class="dev-popover__grabber"\n\s+aria-hidden="true"\n\s+@pointerdown="dragStart"/);
  assert.match(pop, /if \(this\.dragY > 64\) \{\n\s+this\.shut\('swipe'\);/);
  assert.match(pop, /border-radius: var\(--r-lg\) var\(--r-lg\) 0 0;/);
  assert.match(read('design/tokens.css'), /--r-lg: {3}18px;/);
  // The sheet's title at 15/20 semibold: UiHeading level 3 on the type tokens.
  assert.match(read('ui/base/UiHeading.vue'), /&--h3 \{ font-size: var\(--dev-h3\); line-height: var\(--dev-h3-lh\); \}/);
  assert.match(read('components/InboxPanel.vue'), /<(?:Box|Row)\n\s+v-if="sheet"[\s\S]*?<UiHeading\n\s+ref="heading"\n\s+:level="3"/);
});

test('the desktop panel hangs 8px under the bar the bell sits in, not into it', () => {
  const bell = read('components/InboxBell.vue');

  assert.match(bell, /:gap="gapBelowBar"/);
  assert.match(bell, /this\.gapBelowBar = bell && bar \? Math\.max\(8, Math\.round\(bar\.bottom - bell\.bottom \+ 8\)\) : 8;/);
  assert.match(read('components/DevPopover.vue'), /\.\.\.\(this\.gap !== null \? \{ gap: this\.gap \} : \{\}\)/);
});

// Onboarding P3 (the design's 2.1, 4.2): Get set up is one card with one button, Connect GitHub, or Replace token when a
// saved token stopped working; the one item for that is the inbox's, and the card repeats no scope note.
test('Get set up is one card, Connect GitHub or Replace token, with nothing else offered on it', () => {
  const widget = read('components/home/widgets/SetupWidget.vue');

  assert.match(widget, /data-testid="home-setup-github-card"/);
  assert.match(widget, /v-if="githubStep\.state === 'failed'">\n\s+<UiHeading :level="3">\n\s+GitHub is disconnected/);
  assert.equal((widget.match(/<UiHeading/g) || []).length, 1, 'not connected yet, the card\'s title and its button say Connect GitHub: no third time');
  // What works before GitHub, and what GitHub adds (the coordinator's wording after P2's final cold reader).
  assert.match(widget, /Workbench works now: open <UiLink\s+:to="toolsLink"\s+data-testid="home-setup-tools"\s+>Tools<\/UiLink> and <UiLink\s+:to="notesLink"\s+data-testid="home-setup-notes"\s+>Notes<\/UiLink> \{\{ narrow \? 'from the ☰ menu' : 'from the bar at the top' \}\}\. Connect GitHub to see your pull requests and issues\./);
  // Where they are, which was "the side menu" Workbench does not have (the fresh-install test, C5).
  assert.doesNotMatch(widget, /side menu\. Connect/);
  assert.match(widget, /toolsLink\(\) \{\n\s+return \{ name: TOOLS_ROUTE, params: \{ product: DEV_PRODUCT, cluster: BLANK_CLUSTER \} \};/);
  assert.match(widget, /notesLink\(\) \{\n\s+return \{ name: STRATA_ROUTE, params: \{ product: DEV_PRODUCT, cluster: BLANK_CLUSTER \} \};/);
  assert.doesNotMatch(widget, /UiChip|Optional, when you need them|Choose your coding agent|What is wrong, in the bell|of \{\{ checklist/);
});
