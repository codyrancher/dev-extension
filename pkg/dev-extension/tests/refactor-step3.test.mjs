// Step 3 of the data-model refactor: the workspace list is written and pushed only when it changes,
// and pages take the pushed rows instead of reading the list back (docs/data-model/refactor-plan.md).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { newsOf } from '../dev-api/news.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const source = (file) => fs.readFileSync(path.join(here, '..', file), 'utf8');
const server = source('dev-api/server.mjs');

/** dev-api's keepRegistrar and registrarAnswer, against a fake ConfigMap and hub. */
function registrar(stored = null) {
  const writes = [];
  const pushes = [];
  let cm = stored;
  const start = server.indexOf('let registrarDoc = null;');
  const end = server.indexOf('async function reconcileRegistrar(instances) {');
  const code = server.slice(start, end);
  const make = new Function('REGISTRAR', 'readDoc', 'writeDoc', 'hubPublish', `${ code }\nreturn { keepRegistrar, registrarAnswer, doc: () => registrarDoc };`);

  return {
    writes,
    pushes,
    ...make(
      'dev-workspaces',
      async() => cm,
      async(name, key, doc) => {
        cm = doc;
        writes.push(doc);
      },
      (test) => pushes.push(test('/registrar') ? '/registrar' : 'other'),
    ),
  };
}

test('the same list again is not a write and not a push; a changed one is both, with a new rev', async() => {
  const r = registrar();
  const a = [{ name: 'lte-pr-1', state: 'running' }];

  await r.keepRegistrar(a);
  assert.equal(r.writes.length, 1, 'the first list is written');
  assert.deepEqual(r.pushes, ['/registrar']);
  const first = await r.registrarAnswer();

  await r.keepRegistrar(JSON.parse(JSON.stringify(a)));
  await r.keepRegistrar(JSON.parse(JSON.stringify(a)));
  assert.equal(r.writes.length, 1, 'unchanged: no write');
  assert.equal(r.pushes.length, 1, 'and no push');
  const checked = await r.registrarAnswer();

  assert.equal(checked.rev, first.rev);
  assert.equal(checked.changedAt, first.changedAt);
  assert.ok(checked.checkedAt >= first.checkedAt, 'checkedAt still moves');

  await r.keepRegistrar([...a, { name: 'lte-pr-2', state: 'starting' }]);
  assert.equal(r.writes.length, 2);
  assert.equal(r.pushes.length, 2);
  assert.equal((await r.registrarAnswer()).rev, first.rev + 1);
  assert.ok(r.writes[1].at && r.writes[1].changedAt, 'the ConfigMap keeps `at` for pages of an older version');
});

test('after a restart, a ConfigMap that already says the same list is adopted, not rewritten', async() => {
  const list = [{ name: 'lte-pr-1', state: 'running' }];
  const r = registrar({ at: '2026-11-14T10:00:00.000Z', changedAt: '2026-11-14T09:00:00.000Z', workspaces: list });

  await r.keepRegistrar(JSON.parse(JSON.stringify(list)));
  assert.equal(r.writes.length, 0);
  assert.equal(r.pushes.length, 0);
  assert.equal((await r.registrarAnswer()).changedAt, '2026-11-14T09:00:00.000Z', 'when it really last changed');
});

test('checkedAt moving is not news, so the hub does not push a list that only got looked at again', () => {
  const a = { rev: 3, changedAt: 'x', checkedAt: '2026-11-14T10:00:00Z', workspaces: [{ name: 'a' }] };
  const b = { ...a, checkedAt: '2026-11-14T10:00:15Z' };

  assert.equal(newsOf(a), newsOf(b));
  assert.notEqual(newsOf(a), newsOf({ ...a, rev: 4, workspaces: [] }));
});

test('dev-api serves /registrar from memory and pushes it on change; the read is only a floor', () => {
  assert.match(server, /\['GET', \/\^\\\/registrar\$\/, async\(\) => registrarAnswer\(\)\],/);
  assert.match(server, /\[\/\^\\\/registrar\$\/, 60_000\],/);
  assert.match(server, /await keepRegistrar\(workspaces\);\n\}/);
  assert.doesNotMatch(server, /writeDoc\(REGISTRAR, 'workspaces\.json', \{ at: new Date\(\)\.toISOString\(\), workspaces \}/, 'no unconditional rewrite');
});

test('pages take the pushed rows instead of reading the list back, and nothing derives it live', () => {
  const api = source('api.ts');
  const sidebar = source('components/DevSidebar.vue');
  const detail = source('pages/WorkspaceDetail.vue');

  assert.doesNotMatch(api, /listAllWorkspacesLive|workspacesByCluster/, 'the live derivation is gone');
  assert.match(api, /export function takeRegistrar\(doc: Json\): DevWorkspace\[\] \| null \{/);
  assert.match(sidebar, /watch\('\/registrar', \(doc\) => this\.takeList\(doc\)/, 'a frame is not a sweep');
  assert.match(sidebar, /data-testid="dev-sidebar-as-of"/, 'and a list that is not current says so');
  assert.match(detail, /if \(row !== this\.listedAs\) \{\n\s*this\.listedAs = row;\n\s*this\.refresh\(\);/, 'the page re-reads only for its own row');
  assert.match(source('pages/Workspaces.vue'), /const rows = takeRegistrar\(doc\);/);
});
