// A workspace somebody shared is marked as new until the person opens it: `seen` in GET /workspaces?scope=shared, said back at
// POST /workspaces/<name>/seen. The page of the workspace says it, whichever way it was opened, since a press on a title
// in a list, a link in a message and the Open button all end there (own-workspace-rig.mjs runs that page for real).
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';

import { click, flush } from './sfc-mount-rig.mjs';
import { mounted, page } from './workspaces-page-rig.mjs';

const RIG = path.join(path.dirname(fileURLToPath(import.meta.url)), 'own-workspace-rig.mjs');

async function opened(scenario) {
  const { stdout } = await promisify(execFile)(process.execPath, ['--no-warnings', RIG, JSON.stringify({ runMs: 4000, ...scenario })], { maxBuffer: 1 << 28 });
  const run = JSON.parse(stdout.split('\n').find((l) => l.startsWith('PAGE-RIG ')).slice('PAGE-RIG '.length));
  // dev-api's own path: the page reaches it through the aggregator, at `…/devapis/workspaces/proxy/<the rest>`.
  const calls = run.calls.filter((c) => c.kind === 'dev-api').map((c) => ({ ...c, asked: `${ c.method } ${ c.where.replace(/^.*\/devapis\/(\w+)\/proxy/, '/$1') }` }));

  assert.ok(calls.some((c) => c.asked.startsWith('GET /workspaces')), `it asks dev-api of workspaces: ${ calls.map((c) => c.asked).join(', ') }`);
  assert.match(run.looks.at(-1).text, /How it works|is paused/, 'its page is drawn');
  assert.deepEqual(run.errors, []);

  return {
    said:  calls.filter((c) => c.asked === 'POST /workspaces/lte-issue-101/seen').map((c) => c.status),
    lists: calls.filter((c) => c.asked === 'GET /workspaces?scope=shared').length,
  };
}

for (const [who, scenario] of Object.entries({
  'a viewer':                         { as: 'viewer' },
  'a viewer, while it is paused':     { as: 'viewer', is: 'paused' },
  'a collaborator':                   { as: 'collaborator' },
  'an administrator it is shared with': { as: 'collaborator', admin: true },
})) {
  test(`${ who } opens one that is new: said once`, async() => {
    assert.deepEqual((await opened({ ...scenario, seen: false })).said, [200]);
  });

  test(`${ who } opens one they have opened before: not said`, async() => {
    assert.deepEqual((await opened({ ...scenario, seen: true })).said, []);
  });
}

test('a page nobody has touched, as a screenshot opens it, does not say that the person saw it', async() => {
  assert.deepEqual((await opened({ as: 'viewer', seen: false, hand: false })).said, []);
});

test('their own is not asked about', async() => {
  assert.deepEqual(await opened({ as: 'owner' }), { said: [], lists: 0 });
});

// ── The Workspaces page ──

const theirs = (name, seen) => ({
  name, title: `Work on ${ name }`, state: 'running', replicas: 1, ready: 1, owner: 'u-bo', ownerDisplayName: 'Bo Park', shareRole: 'viewer', ...(seen === undefined ? {} : { seen }),
});

async function listed(t, shared) {
  const { Page } = page({ list: [{ name: 'lte-own', title: 'Mine', state: 'running', replicas: 1, ready: 1, owner: 'u-alex' }], shared, me: { owner: 'u-alex', adopted: true } });
  const it = mounted(Page);

  t.after(() => it.unmount());
  await flush(12);

  return it;
}
const tab = (it) => it.view.scopeTabs.find((one) => one.id === 'shared');
const NEW = /Something new you have not seen\./;

test('one that is new is marked in the list, and its tab pulses until it is looked at', async(t) => {
  const it = await listed(t, [theirs('lte-new', false), theirs('lte-known', true)]);

  assert.equal(tab(it).pulse, true);
  it.view.scope = 'shared';
  await flush(12);
  const row = (name) => it.host.querySelector(`[data-row="${ name }"]`);

  assert.equal(tab(it).pulse, false, 'not while its list is on show');
  assert.match(row('lte-new').textContent, NEW);
  assert.doesNotMatch(row('lte-known').textContent, NEW);
  click(row('lte-new'));
  assert.deepEqual(it.pushed.map((to) => to.params.workspace), ['lte-new'], 'opening it is its page\'s to say');
});

test('nothing is marked once all were opened, nor by a dev-api that does not say', async(t) => {
  for (const seen of [true, undefined]) {
    const it = await listed(t, [theirs('lte-known', seen)]);

    assert.equal(tab(it).pulse, false);
    it.view.scope = 'shared';
    await flush(12);
    assert.doesNotMatch(it.host.textContent, NEW);
  }
});
