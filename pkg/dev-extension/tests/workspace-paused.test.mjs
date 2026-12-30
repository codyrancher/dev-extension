// An administrator pauses somebody's workspace with a reason, and the owner's page started it again as it opened, with
// no word of it (V97). The reason is kept on the workspace while that pause lasts: its page has it beside Start it and
// waits for the press, and dev-api starts nothing for a page that only opens it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { accessPeopleFilterRegistrar } from '../dev-api/access-people.mjs';
import { collabExecScale } from '../dev-api/collab-exec.mjs';
import { runStateOf, runStateWhat } from '../workspace-inventory.mjs';
import { workspacePausedBy, workspacePausedMark, workspacePausedWords } from '../workspace-paused.mjs';
import { startView } from '../workspace-start-view.mjs';
import { pageRigOpener } from './page-rig-wait.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const server = fs.readFileSync(path.join(here, '../dev-api/server.mjs'), 'utf8');
const DANA = { by: 'Dana Shah', reason: 'the disk is full' };
const SAID = 'Dana Shah paused it: “the disk is full”';
const deployment = (who, replicas = 0) => ({ metadata: workspacePausedMark(who), spec: { replicas } });

test('who paused it and why is read back while it stays paused, and of nobody else\'s pause', () => {
  assert.deepEqual(workspacePausedBy(deployment(DANA)), DANA);
  assert.equal(workspacePausedBy(deployment(DANA, 1)), null, 'it runs');
  assert.equal(workspacePausedBy(deployment(null)), null, 'its owner paused it');
  assert.equal(workspacePausedBy(deployment({ by: 'Dana Shah', reason: '' })), null);
  assert.equal(workspacePausedBy({ metadata: { annotations: { 'dev.rancher.io/paused-by': '{' } }, spec: { replicas: 0 } }), null, 'not ours');
  assert.equal(workspacePausedBy(null), null);
  assert.equal(workspacePausedWords({ by: '', reason: 'the disk is full' }), 'An administrator paused it: “the disk is full”');
});

/** dev-api's own start and stop over one Deployment, with every write made to it. */
function devApi() {
  const at = { metadata: { annotations: {} }, spec: { replicas: 1 } };
  const writes = [];
  const theirs = [];
  const slice = (name) => {
    const start = server.search(new RegExp(`^(async )?function ${ name }\\(`, 'm'));

    assert.ok(start >= 0, `no ${ name }`);

    return server.slice(start, server.indexOf('\n}\n', start) + 2);
  };
  const scope = {
    workspacePausedBy,
    workspacePausedMark,
    collabExecScale,
    k8s: async(url, { method = 'GET', body } = {}) => {
      if (url.includes('?labelSelector=')) {
        return { items: [{ metadata: { name: 'lte-one-u-0a1b2c3d' } }] };
      }
      if (url.endsWith('-u-0a1b2c3d')) {
        return void theirs.push(JSON.parse(body).spec.replicas);
      }
      if (method === 'PATCH') {
        const { metadata, spec } = JSON.parse(body);

        writes.push(spec.replicas);
        Object.assign(at.metadata.annotations, metadata?.annotations);
        Object.assign(at.spec, spec);
      }

      return url.includes('/deployments/') ? structuredClone(at) : null;
    },
    capacity: {
      leave: async() => {}, start: async() => null, pause: async(name, who) => scope.api.wsStartAsked(name, false, false, who),
    },
    installationNamed:   async() => ({}),
    wsFinishNamespace:   async() => {},
    workspaceMoved:      () => {},
    kickStatusTick:      () => {},
    wsStartUnfinished:   new Map(),
    wsStarts:            new Map(),
    LABEL_WORKSPACE:     'w',
    failure:             (status, text) => Object.assign(new Error(text), { status }),
  };

  // eslint-disable-next-line no-new-func
  scope.api = new Function(...Object.keys(scope), `${ ['workspaceRunning', 'wsStartAsked', 'wsRunningAsked'].map(slice).join('\n') }
    return { wsStartAsked, wsRunningAsked };`)(...Object.values(scope));

  return { ask: (body, who) => scope.api.wsRunningAsked('lte-one', body, who), said: () => workspacePausedBy(at), writes, theirs };
}

for (const [how, body] of [['paused', { running: false, pause: true }], ['stopped by an older page', { running: false }]]) {
  test(`${ how } by an administrator, a page that opens it starts nothing; the person's press does, and that is the end of it`, async() => {
    const it = devApi();

    await it.ask(body, DANA);
    assert.deepEqual([it.writes, it.theirs, it.said()], [[0], [0], DANA], 'and the pod of a collaborator with it');
    assert.deepEqual(await it.ask({ running: true, room: 'open' }), { name: 'lte-one', running: false, pausedBy: DANA });
    assert.deepEqual(it.writes, [0]);
    await it.ask({ running: true, room: 'wait' });
    assert.deepEqual(it.writes, [0, 1]);
    await it.ask(body, null);
    assert.equal(it.said(), null, 'paused by its owner after that, nobody else is named');
    await it.ask({ running: true, room: 'open' });
    assert.deepEqual(it.writes, [0, 1, 0, 1], 'and opening it starts it');
  });
}

test('the route tells the pause who asks and why, and an opening that started nothing is told to nobody', () => {
  const route = server.slice(server.indexOf('POST /workspaces/${ m[1] }/running`'), server.indexOf('POST /workspaces/${ m[1] }/running`') + 700);

  assert.match(route, /wsRunningAsked\(m\[1\], body, body\?\.running === false \? await tellOwner\.pausedBy\(\) : null\)/);
  assert.match(route, /if \(!answer\.held && !answer\.pausedBy\) \{/);
});

test('those who may start it are told: its owner and a collaborator, and not a viewer', () => {
  const row = { name: 'lte-one', owner: 'local---u-lee', state: 'stopped', pausedBy: DANA };
  const rows = (who) => accessPeopleFilterRegistrar({ workspaces: [row] }, {
    caller:      { names: [`local---${ who }`], userId: who, username: who },
    memberships: { byOwner: new Map([['local---u-lee', { owner: 'local---u-lee', members: [{ userId: 'u-bo', role: 'collaborator' }, { userId: 'u-kai', role: 'viewer' }] }]]) },
  }).workspaces.map(({ shareRole, pausedBy }) => [shareRole, pausedBy]);

  assert.deepEqual(rows('u-lee'), [[undefined, DANA]]);
  assert.deepEqual(rows('u-bo'), [['collaborator', DANA]]);
  assert.deepEqual(rows('u-kai'), [['viewer', undefined]]);
});

test('its card and its row on the Workspaces page say it', () => {
  const card = (more) => startView({ kind: 'stopped', name: 'lte-one', pausedBy: DANA, ...more });

  assert.deepEqual([card().line, card().action.face.label], [SAID, 'Start it']);
  assert.equal(card({ pausedBy: null }).line, 'Start it to work in it.');
  assert.equal(card({ viewOnly: true, owner: 'Lee' }).line, 'Lee or a collaborator can start it.');
  const row = { name: 'lte-one', state: 'stopped', pausedBy: DANA };

  assert.equal(runStateWhat(runStateOf(row, []), row), SAID);
  assert.match(runStateWhat(runStateOf({ ...row, pausedBy: null }, []), { ...row, pausedBy: null }), /opening it starts it again/);
});

const run = pageRigOpener(path.join(here, 'own-workspace-rig.mjs'));
const PAUSED = { is: 'paused', runMs: 0, pausedBy: DANA };
const asks = (page) => page.calls.filter((c) => /\/running/.test(c.route || '') && c.method === 'POST').length;

for (const [who, scenario] of [['their owner', {}], ['an owner who is an administrator too', { admin: true }], ['a collaborator', { as: 'collaborator' }]]) {
  test(`opened by ${ who }, the page has the reason and waits for the press`, async() => {
    const page = await run({ ...PAUSED, ...scenario, until: { says: /Dana Shah paused it/ } });

    assert.deepEqual(page.errors, []);
    assert.match(page.looks.at(-1).text, /is paused ?Dana Shah paused it: “the disk is full” ?Start it/);
    assert.equal(asks(page), 0);
  });
}

test('Start it starts it', async() => {
  const page = await run({ ...PAUSED, press: ['dev-workspace-start-action'], until: { asked: 'POST /workspaces/lte-issue-101/running', not: /is paused/ } });

  assert.deepEqual(page.errors, []);
  assert.equal(asks(page), 1);
});
