// Multi-user phase 3, P3.13 (R2) page and aggregator halves (designs/multi-user/phase3-plan.md, S23):
// the R1 fallbacks are gone. The page writes its agent credential solely through dev-api's PUT /me/agent-credential
// (no aggregator write, no Steve fallback), and ui-aggregator-api serves no `agentcredentials` resource, discovery
// entry, RBAC rule, or `borrowed` counter.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

import { meRecordAgentOwn } from '../me-record.mjs';
import * as uiAggNames from '../ui-aggregator-api/names.mjs';
import { uiAggResourceList, uiAggAnswer } from '../ui-aggregator-api/documents.mjs';
import { uiAggKubeTarget } from '../ui-aggregator-api/kube-writes.mjs';
import { UI_AGG_GROUP, UI_AGG_VERSION } from '../ui-aggregator-api/names.mjs';
import { uiAggregatorObjects } from '../ui-aggregator-install.mjs';
import { pageFiles } from './page-write-sites.mjs';

const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (file) => fs.readFileSync(path.join(PKG, file), 'utf8');
/** A file's code, without its comments, which may still say what was here. */
const code = (text) => text.split('\n').filter((line) => !/^\s*(\/\/|\*|\/\*)/.test(line)).join('\n');
const BASE = `/apis/${ UI_AGG_GROUP }/${ UI_AGG_VERSION }`;
const AGENT = `${ BASE }/namespaces/dev-agents/agentcredentials/agent-credential`;
const me = {
  user: { username: 'u-abc12', groups: ['system:authenticated'], extra: { principalid: ['local://u-abc12'] } }, frontProxy: 'system:auth-proxy',
};

test('P3.13 (R2): the aggregator makes no agentcredentials write: not a path, not in discovery, not a name, not in RBAC, no borrowed counter', () => {
  assert.equal(uiAggKubeTarget(AGENT), null);
  assert.equal(uiAggKubeTarget(`${ BASE }/namespaces/dev-agents/agentcredentials`), null);
  const list = uiAggResourceList();

  assert.deepEqual(list.resources.filter((r) => /agentcredential/i.test(`${ r.name } ${ r.singularName } ${ r.kind }`)), []);
  assert.ok(!('UI_AGG_AGENT_CREDENTIALS' in uiAggNames));
  assert.ok(!Object.values(uiAggNames).includes('agentcredentials'));

  const answer = uiAggAnswer({
    method: 'PUT', path: AGENT, query: new URLSearchParams(), identity: me,
  });

  assert.equal(answer.status, 404);
  assert.match(answer.body.message, /is not served by/);

  const agg = code(read('ui-aggregator-api/aggregator.mjs'));

  assert.doesNotMatch(agg, /aggCredentialWrite|UI_AGG_AGENT_CREDENTIALS|\bborrowed\b/);

  const generated = read('ui-aggregator-api.generated.ts');
  const shipped = JSON.parse(generated.slice(generated.indexOf('= "') + 2, generated.lastIndexOf('";') + 1));

  assert.doesNotMatch(shipped, /agentcredentials|AgentCredential|uiAggAgentCredential|aggCredentialWrite/);

  const objects = uiAggregatorObjects({ namespace: 'dev-system' });
  const granted = objects.kubeWritersRole.rules.flatMap((rule) => rule.resources);

  assert.deepEqual(granted.sort(), ['cloudcredentials/propagate', 'installations', 'installationvalues', 'ranchercredentials']);
  assert.doesNotMatch(JSON.stringify(objects), /agentcredentials/);
});

test('P3.13 (R2): the page writes its agent credential solely through dev-api PUT /me/agent-credential, with no aggregator or Steve fallback', () => {
  const credential = read('credential.ts');
  const body = credential.slice(credential.indexOf('async function writeSecret('), credential.indexOf('\n}\n', credential.indexOf('async function writeSecret(')));

  assert.match(body, /^async function writeSecret\(minted: MintedToken\): Promise<void> \{\n {2}await devFetch\(`\$\{ DEV_API \}\/me\/agent-credential`, \{\n {4}method: 'PUT', body: JSON\.stringify\(\{ spec: \{ token: minted\.token, user: minted\.userId, tokenId: minted\.id \} \}\),\n {2}\}\);$/);
  assert.doesNotMatch(code(credential), /uiAggKubeWriteOr|uiAggKubePath|writeSecretViaSteve|replaceSecret|secretBody|AGENT_CREDENTIAL_NOWHERE/);

  const naming = pageFiles().filter((file) => /agentcredentials|UI_AGG_AGENT_CREDENTIALS/.test(code(read(file))));

  assert.deepEqual(naming, []);
});

test('dev-api\'s PUT /me/agent-credential is a write the aggregator forwards for the caller, with start and restart', async() => {
  const { uiAggDevApiAllowed } = await import('../ui-aggregator-api/dev-api-writes.mjs');

  for (const [method, at] of [['PUT', '/me/agent-credential'], ['POST', '/me/agent/start'], ['POST', '/me/agent/restart']]) {
    assert.ok(uiAggDevApiAllowed(method, at), `${ method } ${ at }`);
  }
  assert.ok(!uiAggDevApiAllowed('PUT', '/me/agent-credential/x'));
  assert.ok(!uiAggDevApiAllowed('POST', '/me/agent/stop'));
});

/* ── Runtime check: PUT /me/agent-credential is the sole writer; reads follow GET /me/agent's places.credential ── */

const ts = createRequire(import.meta.url)('typescript');
let loads = 0;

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

const ADOPTED = { adopted: true, pod: 'dev-agents/agent', state: 'running', places: { credential: { namespace: 'dev-u-u-c', name: 'agent-credential' } } };
const OWN = { adopted: false, pod: 'dev-u-u-c/agent', state: 'running', places: { credential: { namespace: 'dev-u-u-c', name: 'agent-credential' } } };

async function panel({ put, agent, secret = null }) {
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
    if (url.startsWith('/k8s/clusters/local/v1/secret/')) {
      if (secret instanceof Error) {
        throw secret;
      }
      if (secret) {
        return secret;
      }
      throw fail(404);
    }
    if (url.startsWith('/v3/tokens/')) {
      return { expiresAt: '2026-12-12T00:00:00Z', expired: false };
    }
    if (url.startsWith('/v3/users/')) {
      return { username: 'carol' };
    }
    throw fail(404);
  };
  const mod = await pageModule('credential.ts', {
    './pod':             { AGENT_BASE: '/k8s/clusters/local' },
    './api':             {
      DEV_API: '/dev-api', devFetch, meNow: { known: true, record: { owner: 'local---u-c', userId: 'u-c', agentPod: agent?.pod || 'dev-u-u-c/agent' } }, readMe: async() => {},
    },
    './me-record.mjs':   { meRecordAgentOwn },
    './page-memory.mjs': { readKept: (key) => kept[key] || '', writeKept: (key, value) => { kept[key] = value; } },
    './visit-gate.mjs':  { pageVisit: () => ({ visited: () => true, onVisit: () => () => {} }) },
  });

  return { mod, calls };
}

const wroteFallback = (calls) => calls.filter((c) => /^(PUT|POST) /.test(c) && /agentcredentials|\/v1\/secret/.test(c));

test('P3.13 (R2): PUT /me/agent-credential is the sole writer; any error (including 404/405) is final with no fallback', async() => {
  for (const agent of [OWN, ADOPTED]) {
    const { mod, calls } = await panel({ put: 200, agent });

    assert.equal(await mod.ensureAgentCredential({ force: true }), 'u-c');
    assert.deepEqual(wroteFallback(calls), []);
    assert.ok(!calls.includes('GET /dev-api/me/agent'));
  }
  for (const put of [403, 404, 405, 409, 500, 503]) {
    for (const agent of [OWN, ADOPTED]) {
      const { mod, calls } = await panel({ put, agent });

      await assert.rejects(mod.ensureAgentCredential({ force: true }), (e) => e.status === put, `${ put }`);
      assert.deepEqual(wroteFallback(calls), [], `${ put } never falls back`);
    }
  }
});

test('P3.13 (R2): readAgentCredential and agentCredentialGone read GET /me/agent places.credential, never dev-agents/agent-credential', async() => {
  const secret = { data: { tokenId: btoa('token-new01'), user: btoa('u-c') } };
  const { mod, calls } = await panel({ put: 200, agent: OWN, secret });
  const info = await mod.readAgentCredential();

  assert.equal(info?.user, 'u-c');
  assert.equal(info?.userName, 'carol');
  assert.equal(info?.missing, false);
  assert.ok(calls.includes('GET /k8s/clusters/local/v1/secret/dev-u-u-c/agent-credential'));
  assert.ok(!calls.some((c) => c.includes('dev-agents/agent-credential')));

  const missing = await panel({ put: 200, agent: OWN, secret: null });

  assert.equal(await missing.mod.agentCredentialGone(), true);
  assert.ok(missing.calls.includes('GET /k8s/clusters/local/v1/secret/dev-u-u-c/agent-credential'));
  assert.ok(!missing.calls.some((c) => c.includes('dev-agents/agent-credential')));
});
