// One table and one list of labelled facts. Every list this product draws goes through
// components/ui/DevTable.vue (Rancher's SortableTable, with the choices every page made the same
// way made once) and every label-and-value list through components/ui/Facts.vue - so a page that
// reaches for SortableTable, a hand-written <table> or a <dl> of its own is starting a second one.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const source = (file) => fs.readFileSync(path.join(root, file), 'utf8');

function vueFiles(dir) {
  return fs.readdirSync(path.join(root, dir), { withFileTypes: true }).flatMap((entry) => {
    const rel = path.join(dir, entry.name);

    if (entry.isDirectory()) {
      return entry.name === 'node_modules' ? [] : vueFiles(rel);
    }

    return entry.name.endsWith('.vue') ? [rel] : [];
  });
}

const ALL = ['components', 'pages', 'detail', 'list', 'edit'].filter((dir) => fs.existsSync(path.join(root, dir))).flatMap(vueFiles);

test('SortableTable is imported by DevTable alone, and ResourceTable only by the Apps list', () => {
  const sortable = ALL.filter((file) => /from '@shell\/components\/SortableTable'/.test(source(file)));
  const resource = ALL.filter((file) => /from '@shell\/components\/ResourceTable'/.test(source(file)));

  assert.deepEqual(sortable, [path.join('components', 'ui', 'DevTable.vue')]);
  assert.deepEqual(resource, [path.join('list', 'appsplus.io.app.vue')], 'the one list over real Steve models');
});

test('the pages that drew their own tables and fact lists use DevTable and Facts', () => {
  const tables = [
    'pages/MyWork.vue', 'pages/Tools.vue', 'pages/WorkspacesPage.vue', 'pages/AutomationEdit.vue',
    'components/automations/AutomationsTab.vue', 'components/automations/EventsTab.vue',
    'detail/appsplus.io.app.vue', 'detail/appsplus.io.appinstance.vue',
    // My Work's lists are UiList rows since the editable home, and none of them is a table either.
    'components/home/WorkList.vue', 'components/home/WorkRow.vue',
  ];
  const facts = [
    'components/WorkspaceShare.vue', 'components/WorkspacePreview.vue', 'components/WorkspaceTools.vue',
    'components/WorkspaceRail.vue', 'components/JiraTriage.vue', 'pages/Tools.vue',
    'components/automations/EventsTab.vue', 'components/automations/RunLog.vue', 'components/automations/SourcesTab.vue',
  ];

  for (const file of tables) {
    assert.doesNotMatch(source(file), /<table\b/, `${ file } draws a <table> of its own`);
    assert.doesNotMatch(source(file), /<tr>\s*<td :colspan/, `${ file } writes the empty row by hand`);
  }
  for (const file of facts) {
    assert.doesNotMatch(source(file), /<dl\b/, `${ file } draws a <dl> of its own`);
    assert.match(source(file), /<(?:Ui)?Facts\b/, file);
  }
});

test('a run, an attempt and a tried event are rows of a table, not a component of their own', () => {
  assert.equal(fs.existsSync(path.join(root, 'components', 'AgentRunRow.vue')), false);
  assert.ok(ALL.every((file) => !source(file).includes('AgentRunRow')));

  const autos = source('components/automations/AutomationsTab.vue');

  assert.match(autos, /data-testid="automation-run-row"/);
  assert.match(autos, /<EventOutcomes\b/, 'Did not run on');
  assert.match(source('pages/AutomationEdit.vue'), /<EventOutcomes\b/, 'Try it on recent events');
});

test('both detail pages draw their values through the one ValuesTable', () => {
  for (const file of ['detail/appsplus.io.app.vue', 'detail/appsplus.io.appinstance.vue']) {
    assert.match(source(file), /<ValuesTable\b/, file);
    assert.doesNotMatch(source(file), /values-table \{/, `${ file } still styles a table of its own`);
  }
});

test('the shared tables leave the decisions every page made the same way to DevTable', () => {
  for (const file of ALL.filter((f) => !f.endsWith(path.join('ui', 'DevTable.vue')))) {
    assert.doesNotMatch(source(file), /:table-actions="false"/, file);
    assert.doesNotMatch(source(file), /:row-actions="false"/, file);
  }
});

test('the unused horizontal-scroll wrapper is gone from the phone stylesheet', () => {
  assert.doesNotMatch(source('design/mobile.css'), /dev-table-scroll/);
});
