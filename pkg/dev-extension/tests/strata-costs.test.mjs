// Every workspace's chat cost kept in a table in the person's notes labelled "workspace costs"
// (dev-api/strata-costs.mjs, and server.mjs's strataCostsTick on the Lease holder).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  STRATA_COSTS_LABEL, strataCostsHref, strataCostsNotes, strataCostsByWorkspace, strataCostsRow, strataCostsTable,
} from '../dev-api/strata-costs.mjs';
import { strataHtmlToMarkdown } from '../dev-api/strata-markdown.mjs';

const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const server = fs.readFileSync(path.join(PKG, 'dev-api/server.mjs'), 'utf8');

const cell = (tag, html) => `<${ tag }><p>${ html }</p></${ tag }>`;
const row = (...cells) => `<tr>${ cells.join('') }</tr>`;
const HEADER = row(cell('th', 'Role'), cell('th', 'Issue'), cell('th', 'PR'), cell('th', 'Cost'));
const BLANK = row(cell('td', ''), cell('td', ''), cell('td', ''), cell('td', ''));
const table = (...rows) => `<table><tbody>${ rows.join('') }</tbody></table>`;

const fix = strataCostsRow({ name: 'lte-issue-1' }, {
  links: [{ label: 'Issue #1', url: 'https://github.com/o/r/issues/1' }, { label: 'PR #2', url: 'https://github.com/o/r/pull/2' }],
}, 31.214);
const review = strataCostsRow({ name: 'lte-pr-9' }, { links: [{ label: 'PR #9', url: 'https://github.com/o/r/pull/9' }] }, 4.5);

test('the notes in the job are the live ones carrying the label, however it is spelled', () => {
  const labels = [{ id: 'a', name: 'Workspace-Costs' }, { id: 'b', name: 'costs' }];
  const notes = [
    { id: 'n1', label_ids: ['a'] }, { id: 'n2', label_ids: ['b'] }, { id: 'n3', label_ids: ['a'], deleted: 1 }, { id: 'n4' },
  ];

  assert.equal(STRATA_COSTS_LABEL, 'workspace costs');
  assert.deepEqual(strataCostsNotes(notes, labels).map((n) => n.id), ['n1']);
  assert.deepEqual(strataCostsNotes(notes, [{ id: 'b', name: 'costs' }]), [], 'no label, no notes');
});

test('a workspace\'s cost is its conversations\' that have not gone, with a figure, summed', () => {
  const costs = strataCostsByWorkspace([
    { workspace: 'w', state: 'idle', cost: 10.25 },
    { workspace: 'w', state: 'working', cost: 1 },
    { workspace: 'w', state: 'gone', cost: 100 },
    { workspace: 'w', state: 'idle', cost: null },
    { workspace: '', kind: 'drawer', state: 'idle', cost: 5 },
    { workspace: 'v', state: 'none', cost: 0 },
  ]);

  assert.deepEqual([...costs], [['w', 11.25], ['v', 0]]);
});

test('a row: the role\'s name, the issue and the pull request as links, the cost in dollars and cents', () => {
  assert.deepEqual(fix, {
    workspace: 'lte-issue-1', role: 'Developer', issue: { label: 'Issue #1', url: 'https://github.com/o/r/issues/1' }, pr: { label: 'PR #2', url: 'https://github.com/o/r/pull/2' }, cost: '$31.21',
  });
  assert.equal(review.role, 'Reviewer');
  assert.equal(review.issue, null);
  // The role label wins over what the name says; a Jira ticket is the issue; no status, no links.
  assert.equal(strataCostsRow({ name: 'lte-pr-1', role: 'developer' }, null, 0).role, 'Developer');
  assert.deepEqual(strataCostsRow({ name: 'lte-sure-1' }, { links: [{ label: 'SURE-1', url: 'https://jira.example/browse/SURE-1' }] }, 0).issue, { label: 'SURE-1', url: 'https://jira.example/browse/SURE-1' });
  assert.deepEqual(strataCostsRow({ name: 'lte-live' }, undefined, undefined), {
    workspace: 'lte-live', role: 'Other', issue: null, pr: null, cost: '$0.00',
  });
});

test('the table: a Workspace column first, the empty rows filled, then rows added, the rest of the note untouched', () => {
  const before = '<p>Mine &amp; yours</p>';
  const after = '<ul><li><p>keep</p></li></ul>';
  const html = strataCostsTable(`${ before }${ table(HEADER, BLANK) }${ after }`, [fix, review]);

  assert.ok(html.startsWith(before) && html.endsWith(after), 'only the table\'s slice is written');
  assert.equal(strataHtmlToMarkdown(html), [
    'Mine & yours',
    '',
    '| Workspace | Role | Issue | PR | Cost |',
    '| --- | --- | --- | --- | --- |',
    `| [lte-issue-1](${ strataCostsHref('lte-issue-1') }) | Developer | [Issue #1](https://github.com/o/r/issues/1) | [PR #2](https://github.com/o/r/pull/2) | $31.21 |`,
    `| [lte-pr-9](${ strataCostsHref('lte-pr-9') }) | Reviewer |  | [PR #9](https://github.com/o/r/pull/9) | $4.50 |`,
    '',
    '- keep',
    '',
  ].join('\n'));
  // A second pass with nothing new writes nothing: the same string back.
  assert.equal(strataCostsTable(html, [fix, review]), html);
});

test('a workspace\'s row is found by the name in its Workspace column and filled in place; the person\'s rows, cells and columns stay', () => {
  const first = strataCostsTable(table(
    row(cell('th', 'Notes'), cell('th', 'cost'), cell('th', 'PR'), cell('th', 'ROLE'), cell('th', 'Issue')),
    row(cell('td', 'my own row'), cell('td', '$1'), cell('td', ''), cell('td', ''), cell('td', '')),
    row(cell('td', '<img src="/api/images/x">'), cell('td', ''), cell('td', ''), cell('td', ''), cell('td', '')),
  ), [fix]);
  // The person wrote in the row, a picture is something, so a new row is added for the workspace.
  const rows = first.match(/<tr>[\s\S]*?<\/tr>/g);

  assert.equal(rows.length, 4);
  assert.match(rows[1], /my own row/);
  assert.match(rows[2], /\/api\/images\/x/);
  // Any order of columns, any case, and a column it does not fill (Notes) is left to the person.
  assert.match(rows[0], /<th><p>Workspace<\/p><\/th><th><p>Notes<\/p><\/th><th><p>cost<\/p><\/th><th><p>PR<\/p><\/th><th><p>ROLE<\/p><\/th>/);
  const noted = first.replace('<td><p></p></td><td><p>$31.21</p>', '<td><p>my note</p></td><td><p>$31.21</p>');
  const later = strataCostsTable(noted, [{ ...fix, cost: '$40.00' }]);

  assert.match(later, /my note<\/p><\/td><td><p>\$40\.00/, 'the cost moved and the person\'s cell beside it stayed');
  assert.equal(later.match(/<tr>/g).length, 4, 'in place, not added again');
  // The name read, not a link behind it: a name typed by hand is that workspace's row too.
  const typed = strataCostsTable(table(
    row(cell('th', 'Workspace'), cell('th', 'Role'), cell('th', 'Issue'), cell('th', 'PR'), cell('th', 'Cost')),
    row(cell('td', ' lte-pr-9 '), cell('td', ''), cell('td', ''), cell('td', ''), cell('td', 'old')),
  ), [review]);

  assert.equal(typed.match(/<tr>/g).length, 2);
  assert.match(typed, /lte-pr-9<\/a><\/p><\/td><td><p>Reviewer<\/p><\/td><td><p><\/p><\/td><td><p><a [^>]*>PR #9<\/a><\/p><\/td><td><p>\$4\.50<\/p>/);
});

test('a deleted workspace keeps its row as it last was; a note with no such table is not touched', () => {
  const html = strataCostsTable(table(HEADER), [fix, review]);
  const without = strataCostsTable(html, [review]);

  assert.equal(without, html, 'nothing takes a row away');
  assert.equal(strataCostsTable('<p>no table</p>', [fix]), null);
  assert.equal(strataCostsTable(table(row(cell('th', 'Role'), cell('th', 'Cost'))), [fix]), null, 'Issue and PR are needed too');
});

test('dev-api: the Lease holder\'s alone, the person\'s store, a write only when the table changed, once a minute', () => {
  const tick = server.slice(server.indexOf('async function strataCostsTick() {'), server.indexOf('/** A note\'s lines as a label sees them'));

  assert.match(tick, /if \(!auto\.holder \|\| !memo\.doc\?\.items\) \{\n\s+return;/);
  assert.match(tick, /const db = await strataDb\(''\);/);
  assert.match(tick, /if \(html !== null && html !== note\.content\) \{\n\s+strataUpdateNote\(db, note\.id, \{ content: html \}\);/);
  assert.match(server, /const STRATA_COSTS_EVERY_MS = 60_000;/);
  assert.match(server, /setInterval\(\(\) => strataCostsTick\(\)\.catch\(/);
});
