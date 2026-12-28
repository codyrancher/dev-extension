// Step 3 of the data-model refactor: the workspace list is written and pushed only when it changes,
// and pages take the pushed rows instead of reading the list back (agents/docs/data-model/refactor-plan.md).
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
function registrar(stored = null, fails = []) {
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
        if (fails.length) {
          throw fails.shift();
        }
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

test('a list whose write failed is pushed all the same, and written at the next look', async() => {
  const r = registrar(null, [new Error('timed out')]);
  const a = [{ name: 'lte-pr-1', state: 'running' }];

  await assert.rejects(r.keepRegistrar(a), /timed out/);
  assert.deepEqual(r.pushes, ['/registrar'], 'the pages have it');
  await r.keepRegistrar(a);
  await r.keepRegistrar(a);
  assert.deepEqual([r.writes.length, r.pushes.length], [1, 1], 'written once it can be, and said once');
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
  assert.match(server, /\['GET', \/\^\\\/registrar\$\/, async\(m, url, body, req\) => registrarAnswerFor\(req\), 'p'\],/);
  assert.match(server, /\[\/\^\\\/registrar\$\/, 60_000\],/);
  assert.match(server, /await keepRegistrar\(workspaces\);\n\}/);
  assert.doesNotMatch(server, /writeDoc\(REGISTRAR, 'workspaces\.json', \{ at: new Date\(\)\.toISOString\(\), workspaces \}/, 'no unconditional rewrite');
});

test('pages take the pushed rows instead of reading the list back, and nothing derives it live', () => {
  const api = source('api-workspaces.ts');
  const sidebar = source('components/DevSidebar.vue');
  const detail = source('pages/WorkspaceDetail.vue');

  assert.doesNotMatch(api, /listAllWorkspacesLive|workspacesByCluster/, 'the live derivation is gone');
  assert.match(api, /export function takeRegistrar\(doc: Json\): DevWorkspace\[\] \| null \{/);
  assert.match(sidebar, /watch\('\/registrar', \(doc\) => this\.takeList\(doc\)/, 'a frame is not a sweep');
  assert.match(detail, /if \(row !== this\.listedAs\) \{\n\s*this\.listedAs = row;\n\s*this\.refresh\(\);/, 'the page re-reads only for its own row');
});

// ── A refresh that lands in a roll is not "dev-api is not answering" (2026-11-14) ───────────

test('one failed read is asked again before it counts, and the warning waits for a silence longer than a roll', () => {
  const api = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'api-workspaces.ts'), 'utf8');
  const fn = (name) => {
    const at = api.indexOf(`function ${ name }(`);

    return api.slice(at, api.indexOf('\n}\n', at));
  };

  assert.match(api, /const REGISTRAR_QUIET_MS = 20_000;/);
  assert.match(api, /const REGISTRAR_RETRY_MS = \[1_000, 3_000\];/);
  // One read in flight, whoever asks; asked again on a failure; why it failed kept.
  assert.match(fn('readRegistrar'), /if \(!registrarReading\) \{/);
  assert.match(fn('readRegistrar'), /for \(const pause of \[0, \.\.\.REGISTRAR_RETRY_MS\]\)/);
  assert.match(fn('readRegistrar'), /registrarState\.why = why;/);
  assert.match(fn('listAllWorkspaces'), /takeRegistrar\(await readRegistrar\(\)\)/);
  assert.match(fn('listAllWorkspaces'), /registrarState\.failedSince = registrarState\.failedSince \|\| Date\.now\(\);/);
  // The warning: a silence past the quiet time, or a list dev-api has not looked at.
  assert.match(fn('registrarAsOf'), /const silent = registrarState\.failed && Date\.now\(\) - registrarState\.failedSince >= REGISTRAR_QUIET_MS;/);
  assert.match(fn('takeRegistrar'), /registrarState\.failedSince = 0;\s+registrarState\.why = '';/);
});
