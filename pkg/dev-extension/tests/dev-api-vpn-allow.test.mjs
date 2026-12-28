// The list of pods the shared VPN lets through (admins' alone) is pushed only when it changes, so a push or a read
// that failed used to stick: a push the VPN pod refused was taken for made, and a list of workspaces or administrators
// that could not be read was pushed as an empty one, which cut every administrator's workspace off the lab.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { sharedVpnFor } from '../dev-api/shared-vpn.mjs';
import { vpnAllowLoopFor } from '../dev-api/vpn-allow.mjs';

const server = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '../dev-api/server.mjs'), 'utf8');

/** server.mjs's loop, with reads and a VPN pod that answer what `now` says. */
function rig() {
  const now = {
    instances: { items: [{ metadata: { name: 'lte-a', labels: { 'dev.rancher.io/owner': 'local---u-a' } } }] }, records: [{ userId: 'u-a', owner: 'local---u-a' }], admin: true, takes: true, absent: false,
  };
  const pushed = [];
  const start = server.indexOf('const vpnAllowLoop = vpnAllowLoopFor({');
  const body = server.slice(start, server.indexOf('\n});\n', start) + 5);

  assert.ok(start > 0);
  const loop = new Function('vpnAllowLoopFor', 'k8s', 'installations', 'toolNamespacesNow', 'kube', 'peopleRecordsNow', 'personScopeActive', 'userIsAdmin', 'NAMESPACE', 'AGENT_NAMESPACE', 'AGENT_APP', 'vpnControl', 'auto', 'console',
    `${ body } return vpnAllowLoop;`)(
    vpnAllowLoopFor, async() => ({ items: [{ metadata: { namespace: 'dev-lte-a', name: 'p' }, status: { phase: 'Running', podIP: '10.0.0.9' } }] }), async() => now.instances, async() => [], { absent: () => now.absent },
    async() => now.records, () => true, async() => now.admin, 'dev-system', 'dev-agents', 'agent',
    async(method, route, { ips }) => (now.takes ? void pushed.push(ips) : Promise.reject(new Error('not up yet'))), { holder: true }, { error() {} });

  return { loop, now, pushed };
}

test('a push the VPN pod did not take is made again at the next look', async() => {
  const { loop, now, pushed } = rig();

  now.takes = false;
  await loop.tick();
  now.takes = true;
  await loop.tick();
  await loop.tick();
  assert.deepEqual(pushed, [['10.0.0.9']]);
});

test('what could not be read leaves the last list standing', async() => {
  const { loop, now, pushed } = rig();

  await loop.tick();
  for (const over of [{ instances: null }, { records: null }, { admin: null }]) {
    const before = { ...now };

    assert.notEqual((await loop.tick(Object.assign(now, over) && false)).error, '');
    Object.assign(now, before);
  }
  assert.deepEqual(pushed, [['10.0.0.9']]);
  // A cluster with no Installations type has no workspaces, which is an answer.
  Object.assign(now, { instances: null, absent: true });
  await loop.tick();
  assert.deepEqual(pushed, [['10.0.0.9'], []]);
});

test('the VPN pod\'s token is made only when there is none: one that could not be read is not written over', async() => {
  let answers = false;
  let bearer = '';
  const vpn = sharedVpnFor({
    k8s:       async() => (answers ? { data: { token: Buffer.from('kept').toString('base64') } } : Promise.reject(Object.assign(new Error('timed out'), { status: 504 }))),
    namespace: 'dev-system',
    heldFor:   () => ({}),
    failure:   (status, message) => Object.assign(new Error(message), { status }),
    fetch:     async(url, init) => {
      bearer = init.headers.authorization;

      return { ok: true, json: async() => ({}) };
    },
  });

  await assert.rejects(vpn.vpnControl('GET', '/status'), /timed out/);
  answers = true;
  await vpn.vpnControl('GET', '/status');
  assert.equal(bearer, 'Bearer kept');
});
