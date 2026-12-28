// `workspace.cost-update`: what a workspace's chat costs, as an automation event on the workspace
// source (dev-api/workspace-cost-events.mjs, recorded by server.mjs's workspaceCostTick), and the
// Strata row an automation keeps from it (dev-api/strata-table-row.mjs, PUT /strata/notes/{id}/table-row).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  WORKSPACE_COST_EVENT, WORKSPACE_COST_EVERY_MS, workspaceCostsByCli, workspaceCostOf, workspaceCostEvents,
} from '../dev-api/workspace-cost-events.mjs';
import { strataTableRow } from '../dev-api/strata-table-row.mjs';
import { strataHtmlToMarkdown } from '../dev-api/strata-markdown.mjs';
import { AUTOMATION_BURST } from '../dev-api/automation-rules.mjs';

const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (file) => fs.readFileSync(path.join(PKG, file), 'utf8');
const server = read('dev-api/server.mjs');

const fix = workspaceCostOf({ name: 'lte-issue-1' }, {
  links: [{ label: 'Issue #1', url: 'https://github.com/o/r/issues/1' }, { label: 'PR #2', url: 'https://github.com/o/r/pull/2' }],
}, 31.214);
const review = workspaceCostOf({ name: 'lte-pr-9' }, { links: [{ label: 'PR #9', url: 'https://github.com/o/r/pull/9' }] }, 4.5);

test('a workspace\'s cost is its conversations\' that have not gone, with a figure, summed', () => {
  assert.deepEqual([...workspaceCostsByCli([
    { workspace: 'w', state: 'idle', cost: 10.25 },
    { workspace: 'w', state: 'working', cost: 1 },
    { workspace: 'w', state: 'gone', cost: 100 },
    { workspace: 'w', state: 'idle', cost: null },
    { workspace: '', kind: 'drawer', state: 'idle', cost: 5 },
    { workspace: 'v', state: 'none', cost: 0 },
  ])], [['w', { total: 11.25, claude: 11.25, agy: 0 }], ['v', { total: 0, claude: 0, agy: 0 }]]);
  assert.deepEqual([...workspaceCostsByCli([
    { workspace: 'w', cli: 'claude', state: 'idle', cost: 10.25 },
    { workspace: 'w', cli: 'agy', state: 'working', cost: 2.5 },
    { workspace: 'w', cli: 'agy', state: 'gone', cost: 50 },
  ])], [['w', { total: 12.75, claude: 10.25, agy: 2.5 }]]);
});

test('what the event says of a workspace: its page, its role\'s name, its issue and pull request, its cost', () => {
  assert.deepEqual(fix, {
    workspace: 'lte-issue-1',
    page:      '/dashboard/dev/c/_/workspaces/lte-issue-1',
    role:      'Developer',
    issue:     { label: 'Issue #1', url: 'https://github.com/o/r/issues/1' },
    pr:        { label: 'PR #2', url: 'https://github.com/o/r/pull/2' },
    usd:       31.21,
    cost:      '$31.21',
    claudeUsd: 31.21,
    claude:    '$31.21',
    agyUsd:    0,
    agy:       '$0.00',
  });
  const split = workspaceCostOf({ name: 'lte-pr-9' }, null, { total: 12.75, claude: 10.25, agy: 2.5 });

  assert.equal(split.cost, '$12.75');
  assert.equal(split.claude, '$10.25');
  assert.equal(split.agy, '$2.50');
  assert.equal(review.role, 'Reviewer');
  assert.equal(review.issue, null);
  // The role label wins over the name; a Jira ticket is the issue; no status, no links.
  assert.equal(workspaceCostOf({ name: 'lte-pr-1', role: 'developer' }, null, 0).role, 'Developer');
  assert.deepEqual(workspaceCostOf({ name: 'lte-sure-1' }, { links: [{ label: 'SURE-1', url: 'https://jira.example/browse/SURE-1' }] }, 0).issue, { label: 'SURE-1', url: 'https://jira.example/browse/SURE-1' });
  assert.equal(workspaceCostOf({ name: 'lte-live' }, undefined, undefined).cost, '$0.00');
});

test('every workspace is said once at first, then only a cost that moved, no more than once a window', () => {
  const t0 = '2026-11-18T18:00:00.000Z';
  const first = workspaceCostEvents({}, [fix, review], t0);

  assert.equal(WORKSPACE_COST_EVENT, 'workspace.cost-update');
  assert.deepEqual(first.events.map((e) => [e.source, e.name, e.subject, e.title, e.workspace, e.url]), [
    ['workspace', 'workspace.cost-update', 'lte-issue-1', '$31.21', 'lte-issue-1', '/dashboard/dev/c/_/workspaces/lte-issue-1'],
    ['workspace', 'workspace.cost-update', 'lte-pr-9', '$4.50', 'lte-pr-9', '/dashboard/dev/c/_/workspaces/lte-pr-9'],
  ]);
  assert.deepEqual(first.events[0].payload, { ...fix, previous: '' });
  assert.deepEqual(first.held, { 'lte-issue-1': { cost: '$31.21', at: t0 }, 'lte-pr-9': { cost: '$4.50', at: t0 } });

  // Nothing moved: nothing said. A cost that moved inside the window waits; after it, it is said, with what it was.
  assert.deepEqual(workspaceCostEvents(first.held, [fix, review], '2026-11-18T18:10:00.000Z').events, []);
  const moved = { ...fix, usd: 40, cost: '$40.00' };
  const early = workspaceCostEvents(first.held, [moved, review], '2026-11-18T18:01:00.000Z');

  assert.deepEqual(early.events, []);
  assert.deepEqual(early.held, first.held, 'still due: what was said stands');
  const later = workspaceCostEvents(early.held, [moved, review], new Date(Date.parse(t0) + WORKSPACE_COST_EVERY_MS).toISOString());

  assert.deepEqual(later.events.map((e) => [e.title, e.payload.previous]), [['$31.21 → $40.00', '$31.21']]);

  // A workspace that is gone is held no more, and said again if it comes back.
  assert.deepEqual(Object.keys(workspaceCostEvents(first.held, [review], t0).held), ['lte-pr-9']);
});

test('no more at a time than one batch may start runs for, the longest waiting first; the rest stay due', () => {
  const rows = Array.from({ length: 7 }, (_, i) => workspaceCostOf({ name: `lte-pr-${ i }` }, null, i));
  const one = workspaceCostEvents({}, rows, '2026-11-18T18:00:00.000Z', { limit: AUTOMATION_BURST });

  assert.equal(AUTOMATION_BURST, 3);
  assert.equal(one.events.length, 3);
  const two = workspaceCostEvents(one.held, rows, '2026-11-18T18:00:20.000Z', { limit: AUTOMATION_BURST });
  const three = workspaceCostEvents(two.held, rows, '2026-11-18T18:00:40.000Z', { limit: AUTOMATION_BURST });

  assert.deepEqual([...one.events, ...two.events, ...three.events].map((e) => e.subject).sort(), rows.map((r) => r.workspace).sort(), 'all seven, over three passes');
  // A workspace never said goes before one whose cost moved long ago.
  const due = workspaceCostEvents({ 'lte-pr-0': { cost: '$9.00', at: '2026-11-01T00:00:00.000Z' } }, rows.slice(0, 2), '2026-11-18T18:00:00.000Z', { limit: 1 });

  assert.deepEqual(due.events.map((e) => e.subject), ['lte-pr-1']);
});

test('the event is offered beside the pinned list without touching it, in dev-api\'s answer and the editor', () => {
  // Re-pinned 2026-12-03 (our fork): a comment's author says whether it is a Bot (COMMENT), for snooze's bot check.
  assert.equal(crypto.createHash('sha256').update(read('dev-api/automation-events.mjs')).digest('hex'), '659f55c43c462224935346f71c64037b769ec3c19ff30004863856d465108b0a', 'step B4c\'s pin holds');
  // Through automationEventNames since, which adds the names recorded beside these (automation-event-names.test.mjs).
  assert.match(server, /names: {3}automationEventNames\(\{ \.\.\.EVENT_NAMES, workspace: \[\.\.\.EVENT_NAMES\.workspace, WORKSPACE_COST_EVENT\] \}, auto\.events\),/);
  assert.match(read('pages/AutomationEdit.vue'), /const EVENT_NAMES = \{ \.\.\.PINNED_EVENT_NAMES, workspace: \[\.\.\.PINNED_EVENT_NAMES\.workspace, WORKSPACE_COST_EVENT\] \};/);
});

test('dev-api records them on the Lease holder, from a document it has folded a listing into, with the statuses in', () => {
  const tick = server.slice(server.indexOf('async function workspaceCostTick() {'), server.indexOf('/** Schedules, in the zone each was written in'));

  assert.match(tick, /if \(!auto\.holder \|\| !auto\.state \|\| !listingDocHeld \|\| !memo\.doc\?\.items \|\| !wsStatus\.loadedAt\) \{\n\s+return;/);
  assert.match(tick, /workspaceCostEvents\(auto\.state\.costs \|\| \{\}, rows, new Date\(\)\.toISOString\(\), \{ limit: AUTOMATION_BURST \}\)/);
  // Each workspace's owner told of its own since multi-user P2.9 (tests/multiuser-p2-automations.test.mjs).
  assert.match(tick, /await autoRecordEach\(events\);/);
  assert.match(server, /setInterval\(\(\) => workspaceCostTick\(\)\.catch\(/);
  // The job dev-api did itself before the event is gone: what follows from a cost is an automation's.
  assert.doesNotMatch(server, /strataCostsTick|strata-costs\.mjs/);
});

// ── The row an automation writes ───────────────────────────────────────────────────────────────

const cell = (tag, html) => `<${ tag }><p>${ html }</p></${ tag }>`;
const row = (...cells) => `<tr>${ cells.join('') }</tr>`;
const table = (...rows) => `<table><tbody>${ rows.join('') }</tbody></table>`;
const HEADER = row(cell('th', 'Role'), cell('th', 'Issue'), cell('th', 'PR'), cell('th', 'Cost'));
const BLANK = row(cell('td', ''), cell('td', ''), cell('td', ''), cell('td', ''));
/** What the cost automation's script sends for a workspace. */
const costRow = (r) => ({
  key:   'Workspace',
  cells: {
    Workspace: `[${ r.workspace }](${ r.page })`, Role: r.role, Issue: r.issue ? `[${ r.issue.label }](${ r.issue.url })` : '', PR: r.pr ? `[${ r.pr.label }](${ r.pr.url })` : '', Cost: r.cost,
  },
});

test('a row: the key column put first when the table lacks it, the empty rows filled, then rows added, the rest of the note as it was', () => {
  const before = '<p>Mine &amp; yours</p>';
  const after = '<ul><li><p>keep</p></li></ul>';
  const one = strataTableRow(`${ before }${ table(HEADER, BLANK) }${ after }`, costRow(fix));
  const two = strataTableRow(one.html, costRow(review));
  const three = strataTableRow(two.html, costRow({ ...fix, workspace: 'lte-x', page: '/dashboard/dev/c/_/workspaces/lte-x' }));

  assert.deepEqual([one.row, two.row, three.row], ['filled', 'added', 'added']);
  assert.ok(three.html.startsWith(before) && three.html.endsWith(after), 'only the table\'s slice is written');
  assert.equal(strataHtmlToMarkdown(two.html), [
    'Mine & yours',
    '',
    '| Workspace | Role | Issue | PR | Cost |',
    '| --- | --- | --- | --- | --- |',
    '| [lte-issue-1](/dashboard/dev/c/_/workspaces/lte-issue-1) | Developer | [Issue #1](https://github.com/o/r/issues/1) | [PR #2](https://github.com/o/r/pull/2) | $31.21 |',
    '| [lte-pr-9](/dashboard/dev/c/_/workspaces/lte-pr-9) | Reviewer |  | [PR #9](https://github.com/o/r/pull/9) | $4.50 |',
    '',
    '- keep',
    '',
  ].join('\n'));
});

test('a row is found by what its key cell reads, and only the cells named are written', () => {
  const start = table(
    row(cell('th', 'Notes'), cell('th', 'cost'), cell('th', 'PR'), cell('th', 'ROLE'), cell('th', 'Issue'), cell('th', 'Workspace')),
    row(cell('td', 'my own row'), cell('td', '$1'), cell('td', ''), cell('td', ''), cell('td', ''), cell('td', 'someone-else')),
    row(cell('td', 'my note'), cell('td', 'old'), cell('td', ''), cell('td', ''), cell('td', ''), cell('td', ' lte-pr-9 ')),
    row(cell('td', '<img src="/api/images/x">'), cell('td', ''), cell('td', ''), cell('td', ''), cell('td', ''), cell('td', '')),
  );
  const out = strataTableRow(start, costRow(review));

  assert.equal(out.row, 'updated', 'a name typed by hand, no link, is that workspace\'s row');
  const rows = out.html.match(/<tr>[\s\S]*?<\/tr>/g);

  assert.equal(rows.length, 4, 'in place: nothing added, and a row with a picture in it is not empty');
  assert.match(rows[1], /my own row.*\$1.*someone-else/);
  assert.match(rows[2], /<td><p>my note<\/p><\/td><td><p>\$4\.50<\/p><\/td>/, 'the cost moved and the person\'s Notes beside it stayed');
  // Written again with nothing new: the same string back, and said so.
  const again = strataTableRow(out.html, costRow(review));

  assert.equal(again.html, out.html);
  assert.equal(again.row, 'updated');
});

test('no table with those headings, or no key among the cells: nothing written', () => {
  assert.equal(strataTableRow('<p>no table</p>', costRow(fix)), null);
  assert.equal(strataTableRow(table(row(cell('th', 'Role'), cell('th', 'Cost'))), costRow(fix)), null, 'Issue and PR are named too');
  assert.equal(strataTableRow(table(HEADER), { key: 'Workspace', cells: { Role: 'x' } }), null);
  // Markdown in, as an agent writes it: no markup gets through as markup.
  const html = strataTableRow(table(HEADER), { key: 'Role', cells: { Role: 'Dev', Issue: '<b>x</b>', PR: '', Cost: '' } }).html;

  assert.match(html, /&lt;b&gt;x&lt;\/b&gt;/);
});

test('dev-api serves the row as PUT /strata/notes/{id}/table-row, writing the note only when it changed', () => {
  assert.match(server, /\['PUT', \/\^\\\/strata\\\/notes\\\/\(\[\\w-\]\+\)\\\/table-row\$\/, withStrata\(\(db, m, url, body\) => strataPutTableRow\(db, m\[1\], body\)\), 'p'\],/);
  const put = server.slice(server.indexOf('function strataPutTableRow('), server.indexOf('/** A note\'s lines as a label sees them'));

  assert.match(put, /return \{ row: out\.row, changed, note: changed \? strataUpdateNote\(db, id, \{ content: out\.html \}\) : note \};/);
  assert.match(put, /throw failure\(409, /);
  assert.match(read('dev-api/openapi.mjs'), /'\/strata\/notes\/\{noteId\}\/table-row': \{\n\s+put: \{\n\s+operationId: 'strataPutTableRow',/);
});
