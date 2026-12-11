// Multi-user phase 3, P3.5's page and aggregator halves (designs/multi-user/phase3-plan.md, S23): an agent credential is
// only ever its own person's. The page writes it through dev-api's PUT /me/agent-credential, which finds the place from
// the proven caller; the aggregator's writer stays in R1 for a tab from before R1, refuses a `user` that is not the
// caller it acts as, and counts each write it still serves (`borrowed`, which R2 waits for at 0). dev-api's half is A's.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

import { meRecordAgentOwn } from '../me-record.mjs';
import { uiAggKubePath, uiAggKubeWriteOr } from '../ui-aggregator-write.mjs';
import * as uiAggNames from '../ui-aggregator-api/names.mjs';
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

// The caller is the adopted person, whose credential dev-api still places in dev-agents (N=41, A's refusal).
const ADOPTED_DEV_API = { get: async() => ({ adopted: true, places: { credential: { namespace: 'dev-agents', name: 'agent-credential' } } }) };

function put(spec) {
  const calls = [];

  return uiAggKubeWrite({
    method: 'PUT', target: uiAggKubeTarget(AGENT), query: new URLSearchParams(), contentType: 'application/json', text: JSON.stringify({ spec }), identity: me, devApi: ADOPTED_DEV_API, asCaller: async(identity, request) => {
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

  // dev-api first, with the caller's own token; any failure but 404 and 405 is the page's to show; the road before only
  // for the adopted person (D's N=41, run below).
  assert.match(body, /^async function writeSecret\(minted: MintedToken\): Promise<void> \{\n {2}try \{\n {4}await devFetch\(`\$\{ DEV_API \}\/me\/agent-credential`, \{\n {6}method: 'PUT', body: JSON\.stringify\(\{ spec: \{ token: minted\.token, user: minted\.userId, tokenId: minted\.id \} \}\),\n {4}\}\);\n\n {4}return;\n {2}\} catch \(e: any\) \{\n {4}if \(e\?\.status !== 404 && e\?\.status !== 405\) \{\n {6}throw e;\n {4}\}\n {2}\}\n {2}if \(!await agentAdoptedHere\(\)\) \{\n {4}await revokeMinted\(minted\);\n {4}throw new Error\(AGENT_CREDENTIAL_NOWHERE\);\n {2}\}\n {2}await uiAggKubeWriteOr\(\{/);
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

/* ── D's N=41 (F25.1, S23): the road before is the adopted pod's only ─────────────────────────────────────────────── */

const ts = createRequire(import.meta.url)('typescript');
let loads = 0;

/** credential.ts as Chrome runs it, in node: transpiled, each import taken from `stubs` by the path it names. */
async function pageModule(file, stubs) {
  const js = ts.transpileModule(read(file), { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText
    .replace(/^import\s*\{([^}]*)\}\s*from\s*'([^']+)';[^\n]*$/gm, (whole, names, from) => {
      assert.ok(from in stubs, `${ file } imports ${ from }, which the test does not give it`);

      return `const {${ names.replace(/\s+as\s+/g, ': ') }} = globalThis.__credentialStubs[${ JSON.stringify(from) }];`;
    });

  assert.doesNotMatch(js, /^import\b/m, `${ file }: every import is given`);
  globalThis.__credentialStubs = stubs;
  loads++;

  return import(`data:text/javascript;base64,${ Buffer.from(`${ js }\n// load ${ loads }\n`).toString('base64') }`);
}

const ADOPTED = { adopted: true, pod: 'dev-agents/agent', state: 'running' };
const OWN = { adopted: false, pod: 'dev-u-u-c/agent', state: 'running' };

/**
 * A panel opened by u-c: `put` is how dev-api answers PUT /me/agent-credential (200, or a status it throws), `agent`
 * GET /me/agent's answer (an Error is thrown). Answers the module and every call the page made, as `<METHOD> <url>`.
 */
async function panel({ put, agent }) {
  const calls = [];
  const kept = {};
  const fail = (status) => Object.assign(new Error(`answered ${ status }`), { status });
  const devFetch = async(url, opts = {}) => {
    const method = opts.method || 'GET';

    calls.push(`${ method } ${ url }`);
    if (url === '/v3/token' && method === 'POST') {
      return {
        token: 'token-new01:s3cr3t', id: 'token-new01', userId: 'u-c', createdTS: 2000,
      };
    }
    if (url === '/v3/tokens') {
      return { data: [] };
    }
    if (url.startsWith('/v3/tokens/') && method === 'DELETE') {
      return {};
    }
    if (url === '/dev-api/me/agent-credential') {
      if (put === 200) {
        return {};
      }
      throw fail(put);
    }
    if (url === '/dev-api/me/agent') {
      if (agent instanceof Error) {
        throw agent;
      }

      return agent;
    }
    if (url.includes('/agentcredentials/') && method === 'PUT') {
      return {};
    }
    throw fail(404);
  };
  const mod = await pageModule('credential.ts', {
    './pod':                       { AGENT_NS: 'dev-agents', AGENT_BASE: '/k8s/clusters/local', AGENT_OBJECT: 'agent' },
    './api':                       {
      DEV_API: '/dev-api', devFetch, meNow: { known: true, record: { owner: 'local---u-c', userId: 'u-c', agentPod: agent?.pod || 'dev-u-u-c/agent' } }, readMe: async() => {},
    },
    './me-record.mjs':             { meRecordAgentOwn },
    './page-calls':                { notePageWrite: () => {} },
    './ui-aggregator-write.mjs':   { uiAggKubePath, uiAggKubeWriteOr },
    './ui-aggregator-api/names.mjs': uiAggNames,
    './page-memory.mjs':           { readKept: (key) => kept[key] || '', writeKept: (key, value) => { kept[key] = value; } },
    './visit-gate.mjs':            { pageVisit: () => ({ visited: () => true, onVisit: () => () => {} }) },
  });

  return { mod, calls };
}

/** Whether any call wrote the one Secret in dev-agents: the aggregator's agentcredentials or Steve's secret. */
const wroteAdopted = (calls) => calls.filter((c) => /^(PUT|POST) /.test(c) && /agentcredentials|\/v1\/secret/.test(c));

test('N=41: a person with their own pod never writes the adopted pod\'s agent-credential; a dev-api without the route is an error the panel shows', async() => {
  for (const [put, agent] of [
    [404, OWN], [405, OWN],
    // Unread, or not both "adopted" and "dev-agents/agent", is not the adopted person.
    [404, Object.assign(new Error('unreadable'), { status: 503 })], [404, null],
    [404, { ...OWN, adopted: true }], [404, { ...ADOPTED, adopted: false }], [404, { ...ADOPTED, adopted: 'true' }],
  ]) {
    const { mod, calls } = await panel({ put, agent });
    const why = JSON.stringify({ put, agent });

    await assert.rejects(mod.ensureAgentCredential({ force: true }), (e) => e.message === mod.AGENT_CREDENTIAL_NOWHERE, why);
    assert.deepEqual(wroteAdopted(calls), [], why);
    assert.ok(calls.includes('GET /dev-api/me/agent'), why);
    assert.ok(calls.includes('DELETE /v3/tokens/token-new01'), `${ why }: the token written nowhere is revoked`);
  }
  const { mod } = await panel({ put: 404, agent: OWN });

  assert.equal(mod.AGENT_CREDENTIAL_NOWHERE, 'Workbench can\'t store it for your own agent yet, so it was not written anywhere.');
  // The panel shows it after its own words.
  assert.match(read('components/AgentPanel.vue'), /this\.error = `The agent has no Rancher identity: \$\{ e\?\.message \|\| e \}`;/);
});

test('N=41: the adopted person\'s panel still takes the road before on a dev-api without the route, and dev-api\'s answer is final', async() => {
  for (const put of [404, 405]) {
    const { mod, calls } = await panel({ put, agent: ADOPTED });

    assert.equal(await mod.ensureAgentCredential({ force: true }), 'u-c', String(put));
    assert.deepEqual(wroteAdopted(calls), [`PUT /k8s/clusters/local${ uiAggKubePath(uiAggNames.UI_AGG_AGENT_CREDENTIALS, { namespace: 'dev-agents', name: 'agent-credential' }) }`]);
    assert.ok(!calls.includes('DELETE /v3/tokens/token-new01'), 'the written token is kept');
  }
  // The route there: written by dev-api, and GET /me/agent is not asked.
  for (const agent of [OWN, ADOPTED]) {
    const { mod, calls } = await panel({ put: 200, agent });

    assert.equal(await mod.ensureAgentCredential({ force: true }), 'u-c');
    assert.deepEqual(wroteAdopted(calls), []);
    assert.ok(!calls.includes('GET /dev-api/me/agent'));
  }
  // Any other refusal is dev-api's, shown as it is: no road before, whoever asks.
  for (const put of [403, 409, 500, 503]) {
    for (const agent of [OWN, ADOPTED]) {
      const { mod, calls } = await panel({ put, agent });

      await assert.rejects(mod.ensureAgentCredential({ force: true }), (e) => e.status === put);
      assert.deepEqual(wroteAdopted(calls), [], String(put));
    }
  }
});
