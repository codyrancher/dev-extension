// Review TL-1 (designs/chat-one-interface/review-multiuser-hooks.md): the shared browser's NetworkPolicy admits only
// dev-api (dev-api/network-policies.mjs), and everything else reaches it through dev-api's proof-checked relay,
// `/browser/cdp` (dev-api/browser-relay.mjs). A default that still names the browser itself waits on an address that
// never answers. The e2e driver (the UI gate's visual-parity runs) defaulted to it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  cdpDriverEndpoint, cdpDriverSocketUrl, openCdpBrowser, CDP_DRIVER_RELAY,
} from '../../../e2e/lib/cdp-driver.mjs';
import { BROWSER_RELAY_PREFIX } from '../dev-api/browser-relay.mjs';

const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const REPO = path.join(PKG, '..', '..');
const PROOF = 'http://127.0.0.1:41234';
const RELAY = 'http://dev-api.dev-system.svc:8080/browser/cdp';
const DIRECT = /github-browser(\.dev-system(\.svc(\.cluster\.local)?)?)?:9222/;

test('the e2e driver\'s endpoint: what is named, the relay through the command\'s proof by default, and words when there is neither', () => {
  assert.equal(CDP_DRIVER_RELAY, BROWSER_RELAY_PREFIX);
  assert.equal(cdpDriverEndpoint('', { DEV_PROOF_API: `${ PROOF }/` }), `${ PROOF }/browser/cdp`, 'a command dev-shell ran');
  // A leased workspace's .env names the relay on dev-api, which refuses a workspace pod without the proof.
  assert.equal(cdpDriverEndpoint('', { DEV_PROOF_API: PROOF, CLAUDE_BROWSER_CDP: RELAY }), `${ PROOF }/browser/cdp`);
  assert.equal(cdpDriverEndpoint('', { CLAUDE_BROWSER_CDP: `${ RELAY }/` }), RELAY, 'the agent pod, which the relay admits as it is');
  assert.equal(cdpDriverEndpoint('', { DEV_PROOF_API: PROOF, CLAUDE_BROWSER_CDP: 'http://localhost:9222' }), 'http://localhost:9222', 'an all-in-one workspace\'s own browser');
  assert.equal(cdpDriverEndpoint('', { DEV_PROOF_API: PROOF, E2E_CDP: 'http://10.0.0.9:9222', CLAUDE_BROWSER_CDP: RELAY }), 'http://10.0.0.9:9222', 'E2E_CDP first');
  assert.equal(cdpDriverEndpoint('http://10.0.0.8:9222', { E2E_CDP: 'http://10.0.0.9:9222' }), 'http://10.0.0.8:9222', '--cdp first of all');
  assert.throws(() => cdpDriverEndpoint('', {}), /^Error: No browser to drive: run this through dev-shell, whose DEV_PROOF_API reaches dev-api's browser relay \(\/browser\/cdp\), or set E2E_CDP/);
});

test('the browser\'s websocket at the endpoint\'s address, with the relay\'s path once', () => {
  assert.equal(cdpDriverSocketUrl(`${ PROOF }/browser/cdp`, 'ws://127.0.0.1:9222/browser/cdp/devtools/browser/abc'), 'ws://127.0.0.1:41234/browser/cdp/devtools/browser/abc', 'the relay names its own path');
  assert.equal(cdpDriverSocketUrl(`${ PROOF }/browser/cdp`, 'ws://127.0.0.1:9222/devtools/browser/abc'), 'ws://127.0.0.1:41234/browser/cdp/devtools/browser/abc');
  assert.equal(cdpDriverSocketUrl('http://10.0.0.9:9222', 'ws://127.0.0.1:9222/devtools/browser/abc'), 'ws://10.0.0.9:9222/devtools/browser/abc', 'a Chromium named directly');
});

test('the driver asks for /json/version under the relay\'s path, and a refusal says the relay\'s words', async() => {
  const asked = [];
  const relay = http.createServer((req, res) => {
    asked.push(req.url);
    res.writeHead(403, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ error: 'Workspace pods must present a valid command proof (x-dev-proof) to reach the browser CDP relay.' }));
  });

  // Run under dev-shell, DEV_PROOF_API would swap this relay for the real one, and reach the real browser.
  const kept = Object.fromEntries(['DEV_PROOF_API', 'E2E_CDP', 'CLAUDE_BROWSER_CDP'].map((k) => [k, process.env[k]]));

  for (const k of Object.keys(kept)) {
    delete process.env[k];
  }
  await new Promise((resolve) => relay.listen(0, '127.0.0.1', resolve));
  try {
    const base = `http://127.0.0.1:${ relay.address().port }/browser/cdp`;

    await assert.rejects(openCdpBrowser({ cdpUrl: base }), (e) => e.message.startsWith(`${ base }/json/version answered 403: `) && /valid command proof/.test(e.message));
    assert.deepEqual(asked, ['/browser/cdp/json/version']);
  } finally {
    relay.close();
    for (const [k, v] of Object.entries(kept)) {
      if (v !== undefined) {
        process.env[k] = v;
      }
    }
  }
});

test('no e2e run or script names the shared browser\'s own address, which nothing but dev-api can reach', () => {
  const named = ['e2e', 'e2e/lib', 'e2e/specs', 'scripts'].map((dir) => path.join(REPO, dir)).filter((dir) => fs.existsSync(dir))
    .flatMap((dir) => fs.readdirSync(dir).filter((f) => /\.(mjs|js|sh)$/.test(f)).map((f) => path.join(dir, f)))
    .filter((f) => DIRECT.test(fs.readFileSync(f, 'utf8')));

  assert.deepEqual(named, []);
});
