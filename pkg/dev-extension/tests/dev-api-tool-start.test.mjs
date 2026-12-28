// Starting a tool just after stopping it, or while the apiserver is slow. Its namespace takes a while to go, and a start
// in that time came back as the apiserver's own 403 about a namespace being terminated; and a read that failed for any
// reason said the workspace, or its App, was not there.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { toolLimit, toolLimitsFrom, toolSlotCheck } from '../tool-limits.mjs';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const server = fs.readFileSync(path.join(root, 'dev-api/server.mjs'), 'utf8');
const slice = (name) => {
  const at = server.indexOf(`\nasync function ${ name }(`);

  return at < 0 ? '' : server.slice(at + 1, server.indexOf('\n}\n', at) + 2);
};
const failure = (status, message) => Object.assign(new Error(message), { status });
const rendered = [];

/** startTool and startUserTool over an apiserver that answers `reads[path]`: an object, or a status that refuses. */
function starts(reads, copies = () => ({ items: [] })) {
  const free = {
    failure,
    toolLimit,
    toolLimitsFrom,
    toolSlotCheck,
    TOOL_KINDS:             ['firefox'],
    TOOL_APPS:              { firefox: 'lte-firefox' },
    INSTANCES:              '/instances',
    APPS:                   '/apps',
    LIVE_SLOT_KIND:         'extension-live',
    LABEL_TOOL:             'tool',
    devSettings:            () => ({}),
    devSettingsRefresh:     async() => ({}),
    userToolIsKind:         (kind) => kind.startsWith('u-'),
    userToolRequireOwner:   async() => ({ inst: reads['/instances/lte-one'], caller: { userId: 'u-a', owner: 'a' } }),
    userToolAllowedForCaller: () => ({ allowed: true }),
    userToolLimitCheck:     () => ({ refused: false }),
    userToolApply:          async() => rendered.push('user'),
    hooksStore:             { listToolHooks: async() => [{ id: 'notes', meta: {}, source: '' }] },
    hooksValidateToolYaml:  () => ({ ok: true, spec: { label: 'Notes', lease: 90 } }),
    projectMembersPlaceNew: async(workspace, namespace) => rendered.push(`placed ${ namespace }`),
    leaseUntil:             () => ({ minutes: 90, expires: '' }),
    kubeList:               copies,
    podTool:                async(workspace, kind) => ({ kind, workspace }),
    personOf:               async() => null,
    toolHolders:            async() => [],
    toolNs:                 (workspace, kind) => `dev-${ workspace }-${ kind }`,
    inToolTurn:             (key, fn) => fn(),
    toolsMoved:             () => {},
    renderTool:             async(workspace, kind) => {
      rendered.push(kind);

      return { kind, workspace };
    },
    k8s: async(at) => {
      const got = reads[at] ?? 404;

      if (typeof got === 'number') {
        throw failure(got, `apiserver ${ got }`);
      }

      return got;
    },
  };

  rendered.length = 0;

  return new Function(...Object.keys(free), `${ ['toolNamespaceHere', 'toolNamespacesNow', 'userToolWithinLimit', 'userToolToStart', 'startUserTool', 'startTool'].map(slice).join('\n') }\nreturn startTool;`)(...Object.values(free)); // eslint-disable-line no-new-func
}

const READS = { '/instances/lte-one': { metadata: { name: 'lte-one', uid: 'uid-1' } }, '/apps/lte-firefox': { spec: {} } };
const going = { metadata: { deletionTimestamp: '2026-12-20T12:00:00Z' } };

test('a tool whose namespace is still going is refused as still stopping, before anything is made in it', async() => {
  const start = starts({
    ...READS, '/api/v1/namespaces/dev-lte-one-firefox': going, '/api/v1/namespaces/dev-lte-one-u-notes': going,
  });

  for (const [kind, name] of [['firefox', 'The firefox tool'], ['u-notes', 'Notes']]) {
    await assert.rejects(start('lte-one', kind), (e) => e.status === 409 && e.message === `${ name } is still stopping. Start it again in a moment.`);
  }
  assert.deepEqual(rendered, []);
});

test('no namespace, or one that is there, starts as before', async() => {
  const start = starts({ ...READS, '/api/v1/namespaces/dev-lte-one-firefox': { metadata: {} } });

  await start('lte-one', 'firefox');
  await start('lte-one', 'u-notes');
  assert.deepEqual(rendered, ['firefox', 'user', 'placed dev-lte-one-u-notes']);
});

test('only a 404 says the workspace or the App is not there; any other failure is said as it is', async() => {
  await assert.rejects(starts({ ...READS, '/instances/lte-one': 404 })('lte-one', 'firefox'), (e) => e.status === 404 && /There is no workspace called lte-one/.test(e.message));
  await assert.rejects(starts({ ...READS, '/instances/lte-one': 500 })('lte-one', 'firefox'), (e) => e.status === 500 && e.message === 'apiserver 500');
  await assert.rejects(starts({ ...READS, '/apps/lte-firefox': 404 })('lte-one', 'firefox'), (e) => e.status === 503);
  await assert.rejects(starts({ ...READS, '/apps/lte-firefox': 500 })('lte-one', 'firefox'), (e) => e.message === 'apiserver 500');
});

test('a person\'s own tool does not start when what they already run cannot be counted: no answer is not none', async() => {
  const listed = `/api/v1/namespaces?labelSelector=${ encodeURIComponent('tool') }`;

  await assert.rejects(starts({ ...READS, [listed]: 500 }, () => null)('lte-one', 'u-notes'), (e) => e.status === 500);
  assert.deepEqual(rendered, []);
  await starts({ ...READS, [listed]: { items: [] } }, () => null)('lte-one', 'u-notes');
  assert.deepEqual(rendered, ['user', 'placed dev-lte-one-u-notes']);
});

test('a tool\'s log says why it cannot be read, and that the tool is not attached only when it is not', async() => {
  const logs = (pods) => new Function('userToolIsKind', 'toolNs', 'LIVE_SLOT_KIND', 'k8s', 'k8sText', `${ slice('toolLogTail') }\n${ slice('toolLogs') }\nreturn toolLogs;`)( // eslint-disable-line no-new-func
    () => false, (workspace, kind) => `dev-${ workspace }-${ kind }`, 'extension-live', pods, async(at) => at,
  )('lte-one', 'firefox', 5);

  assert.equal((await logs(async() => {
    throw failure(500, 'the apiserver is restarting');
  })).log, 'could not read the log: the apiserver is restarting');
  assert.equal((await logs(async() => ({ items: [] }))).log, 'The firefox tool is not attached to lte-one.');
  assert.deepEqual(await logs(async() => ({ items: [{ metadata: { name: 'p-1' } }] })), {
    kind: 'firefox', workspace: 'lte-one', pod: 'p-1', log: '/api/v1/namespaces/dev-lte-one-firefox/pods/p-1/log?tailLines=5',
  });
});
