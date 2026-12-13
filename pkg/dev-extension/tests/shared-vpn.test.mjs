// Unit tests for dev-api/shared-vpn.mjs (vpnMissing, vpnStatus, vpnControl, vpnLogin).

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  VPN_DOC, VPN_DOC_KEY, VPN_SECRETS, vpnMissing, sharedVpnFor,
} from '../dev-api/shared-vpn.mjs';

function makeFailure(status, message) {
  return Object.assign(new Error(message), { status });
}

function makeHeldFor() {
  return (_ttl, loader) => {
    let val = undefined;

    return {
      async get() {
        if (val === undefined) {
          val = await loader();
        }

        return val;
      },
      put(next) {
        val = next;
      },
    };
  };
}

test('vpnMissing: reports unset keys and invalid remote specs', () => {
  assert.deepEqual(vpnMissing({}), Object.values(VPN_SECRETS));
  assert.deepEqual(vpnMissing({
    remote: '   ', username: 'u', password: 'p', ca: 'c', ta: 't',
  }), ['VPN_REMOTE']);
  assert.deepEqual(vpnMissing({
    remote: 'vpn.example.com 1194', username: 'u', password: 'p', ca: 'c', ta: 't',
  }), []);
});

test('sharedVpnFor: vpnStatus reports off/starting/connected and vpnControl maps errors', async() => {
  let doc = null;
  let liveResponse = null;
  let deployment = null;
  let secretsMap = {
    VPN_REMOTE: 'vpn.example.com 1194', VPN_USERNAME: 'u', VPN_PASSWORD: 'p', VPN_CA: 'ca', VPN_TLS_AUTH: 'ta',
  };
  const vpn = sharedVpnFor({
    k8s: async(p) => {
      if (p.includes('/deployments/')) {
        if (!deployment) {
          throw Object.assign(new Error('404'), { status: 404 });
        }

        return deployment;
      }
      throw Object.assign(new Error('404'), { status: 404 });
    },
    namespace:          'dev-system',
    applyObject:        async() => {},
    readDoc:            async(name, key) => {
      assert.equal(name, VPN_DOC);
      assert.equal(key, VPN_DOC_KEY);

      return doc;
    },
    writeDoc:           async(_name, _key, next) => {
      doc = next;
    },
    heldFor:            makeHeldFor(),
    failure:            makeFailure,
    hubPublish:         () => {},
    secretFromStores:   async(key) => secretsMap[key] || '',
    forgetSecretStores: () => {},
    callerOf:           async() => ({ workspace: 'ws-1' }),
    personOf:           async() => ({ owner: 'alice' }),
    secretOwnerOf:      async() => 'alice',
    fetch:              async() => {
      if (!liveResponse) {
        throw new Error('ECONNREFUSED');
      }

      return liveResponse;
    },
  });

  // 1. off
  let status = await vpn.vpnStatus({ owner: 'alice' });

  assert.equal(status.phase, 'off');
  assert.equal(status.configured, true);
  assert.deepEqual(status.missing, []);

  // 2. starting (deployment exists, pod not answering)
  deployment = { metadata: { name: 'dev-vpn' } };
  status = await vpn.vpnStatus({ owner: 'alice' });
  assert.equal(status.phase, 'starting');

  // 3. connected
  liveResponse = {
    ok:     true,
    status: 200,
    json:   async() => ({ phase: 'connected', since: '2026-12-13T00:00:00Z', address: '10.0.0.2', log: ['up'] }),
  };
  status = await vpn.vpnStatus({ owner: 'alice' });
  assert.equal(status.phase, 'connected');
  assert.equal(status.address, '10.0.0.2');

  // 4. vpnControl error mapping (400 vs 502)
  liveResponse = { ok: false, status: 400, json: async() => ({ error: 'bad otp' }) };
  await assert.rejects(() => vpn.vpnControl('POST', '/login', {}), (e) => e.status === 400 && /bad otp/.test(e.message));
  liveResponse = { ok: false, status: 500, json: async() => ({ error: 'boom' }) };
  await assert.rejects(() => vpn.vpnControl('POST', '/login', {}), (e) => e.status === 502 && /boom/.test(e.message));

  // 5. vpnLogin validation (bad OTP & missing secrets)
  await assert.rejects(() => vpn.vpnLogin({}, { otp: '!' }), (e) => e.status === 400);
  secretsMap = {};
  await assert.rejects(() => vpn.vpnLogin({}, { otp: '123456' }), (e) => e.status === 409 && /VPN_REMOTE/.test(e.message));
});
