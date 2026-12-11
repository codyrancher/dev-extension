// Multi-user phase 3, P3.5's page and aggregator halves (designs/multi-user/phase3-plan.md, S23): an agent credential is
// only ever its own person's. The page writes it through dev-api's PUT /me/agent-credential, which finds the place from
// the proven caller; the aggregator's writer stays in R1 for a tab from before R1, refuses a `user` that is not the
// caller it acts as, and counts each write it still serves (`borrowed`, which R2 waits for at 0). dev-api's half is A's.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { uiAggKeyPair, uiAggCertificate } from '../ui-aggregator-api/x509.mjs';
import { uiAggFrontProxyConfig, uiAggIdentity } from '../ui-aggregator-api/front-proxy.mjs';
import { uiAggKubeTarget, uiAggKubeWrite } from '../ui-aggregator-api/kube-writes.mjs';
import { UI_AGG_GROUP, UI_AGG_VERSION } from '../ui-aggregator-api/names.mjs';
import { pageFiles } from './page-write-sites.mjs';

const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (file) => fs.readFileSync(path.join(PKG, file), 'utf8');
/** A file's code, without its comments, which may still say what was here. */
const code = (text) => text.split('\n').filter((line) => !/^\s*(\/\/|\*|\/\*)/.test(line)).join('\n');
const AGENT = `/apis/${ UI_AGG_GROUP }/${ UI_AGG_VERSION }/namespaces/dev-agents/agentcredentials/agent-credential`;

// The caller as the apiserver's front proxy names them, as refactor-stepC4b.test.mjs makes one.
const pair = uiAggKeyPair();
const ca = uiAggCertificate({
  commonName: 'k3s-request-header-ca', publicKey: pair.publicKey, signingKey: pair.privateKey, usage: 'ca', notBefore: Date.now() - 86_400_000, notAfter: Date.now() + 86_400_000,
});
const config = uiAggFrontProxyConfig({
  'requestheader-allowed-names':        '["system:auth-proxy"]',
  'requestheader-client-ca-file':       ca,
  'requestheader-extra-headers-prefix': '["X-Remote-Extra-"]',
  'requestheader-group-headers':        '["X-Remote-Group"]',
  'requestheader-username-headers':     '["X-Remote-User"]',
});
const me = uiAggIdentity({ hasCertificate: true, authorized: true, commonName: 'system:auth-proxy' }, {
  'x-remote-user': ['u-abc12'], 'x-remote-group': ['system:authenticated'], 'x-remote-extra-principalid': ['local://u-abc12'],
}, config);

function put(spec) {
  const calls = [];

  return uiAggKubeWrite({
    method: 'PUT', target: uiAggKubeTarget(AGENT), query: new URLSearchParams(), contentType: 'application/json', text: JSON.stringify({ spec }), identity: me, asCaller: async(identity, request) => {
      calls.push(request);

      return { status: 200, body: {} };
    },
  }).then((answer) => ({ answer, calls }));
}

test('S23: the aggregator writes an agent credential only as its own user, and a refused one reaches nothing', async() => {
  assert.ok(me && me.user.username === 'u-abc12', 'the caller is vouched for');
  const own = await put({ token: 'token-abcde:s3cr3t', user: 'u-abc12', tokenId: 'token-abcde' });

  assert.equal(own.answer.status, 200);
  assert.equal(own.calls.length, 1, 'the caller\'s own is written');
  for (const user of ['u-other', '', 'U-ABC12', 'u-abc12 ']) {
    const other = await put({ token: 'token-abcde:s3cr3t', user, tokenId: 'token-abcde' });

    assert.equal(other.answer.status, user === 'u-abc12 ' ? 422 : 403, JSON.stringify(user));
    assert.equal(other.calls.length, 0, `nothing is written for ${ JSON.stringify(user) }`);
  }
  const refused = await put({ token: 't', user: 'u-other' });

  assert.match(refused.answer.body.message, /an agent credential is written only as its own user: u-other is not u-abc12/);
  assert.doesNotMatch(JSON.stringify(refused.answer.body), /s3cr3t/);
});

test('each agent-credential write the aggregator still serves is counted in /status\'s `borrowed`, which R2 waits for at 0', () => {
  const agg = code(read('ui-aggregator-api/aggregator.mjs'));

  assert.match(agg, /borrowed: +\{ aggCredentialWrite: 0 \}/);
  assert.match(agg, /state\.borrowed\.aggCredentialWrite \+= target\.resource === UI_AGG_AGENT_CREDENTIALS \? 1 : 0;/);
  assert.match(agg, /borrowed: +state\.borrowed,/);
});

test('the page writes its agent credential through dev-api, and the aggregator only for a dev-api without the route', () => {
  const credential = read('credential.ts');
  const body = credential.slice(credential.indexOf('async function writeSecret('), credential.indexOf('\n}\n', credential.indexOf('async function writeSecret(')));

  // dev-api first, with the caller's own token; any failure but 404 and 405 is the page's to show.
  assert.match(body, /^async function writeSecret\(minted: MintedToken\): Promise<void> \{\n {2}try \{\n {4}await devFetch\(`\$\{ DEV_API \}\/me\/agent-credential`, \{\n {6}method: 'PUT', body: JSON\.stringify\(\{ spec: \{ token: minted\.token, user: minted\.userId, tokenId: minted\.id \} \}\),\n {4}\}\);\n\n {4}return;\n {2}\} catch \(e: any\) \{\n {4}if \(e\?\.status !== 404 && e\?\.status !== 405\) \{\n {6}throw e;\n {4}\}\n {2}\}\n {2}await uiAggKubeWriteOr\(\{/);
  assert.equal((body.match(/uiAggKubeWriteOr\(/g) || []).length, 1, 'the aggregator road once, after dev-api\'s');
  // No other page code names the aggregator's agentcredentials but its installer, in the role it grants.
  const naming = pageFiles().filter((file) => /agentcredentials|UI_AGG_AGENT_CREDENTIALS/.test(code(read(file))));

  assert.deepEqual(naming, ['credential.ts', 'ui-aggregator-install.mjs']);
  assert.doesNotMatch(code(read('ui-aggregator-install.mjs')), /devFetch|method: 'PUT'/);
  assert.equal((code(credential).match(/UI_AGG_AGENT_CREDENTIALS/g) || []).length, 3, 'its import and the one fallback write');
});

test('dev-api\'s PUT /me/agent-credential is a write the aggregator forwards for the caller, with start and restart', async() => {
  const { uiAggDevApiAllowed } = await import('../ui-aggregator-api/dev-api-writes.mjs');

  for (const [method, at] of [['PUT', '/me/agent-credential'], ['POST', '/me/agent/start'], ['POST', '/me/agent/restart']]) {
    assert.ok(uiAggDevApiAllowed(method, at), `${ method } ${ at }`);
  }
  assert.ok(!uiAggDevApiAllowed('PUT', '/me/agent-credential/x'));
  assert.ok(!uiAggDevApiAllowed('POST', '/me/agent/stop'));
});
