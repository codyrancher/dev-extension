// Multi-user phase 3, P3.5's dev-api half and the aggregator's refusal (designs/multi-user/phase3-plan.md, S23, F25.1;
// phase3-checks.md N=41): an agent credential is only ever its own person's. dev-api's PUT /me/agent-credential writes
// the place agent-places names for the proven caller and nowhere else, and ui-aggregator-api's old writer refuses
// `dev-agents/agent-credential` to anyone dev-api does not place there. Before both, C's panel wrote C's token into the
// adopted pod's Secret, and A's drawer pane acted as C.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { agentPlaces, agentPlacesAdopted } from '../dev-api/agent-places.mjs';
import { uiAggKubeTarget } from '../ui-aggregator-api/kube-writes.mjs';
import { UI_AGG_GROUP, UI_AGG_VERSION } from '../ui-aggregator-api/names.mjs';
import { k8sUpsertSecret } from '../dev-api/k8s-upsert.mjs';

const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const server = fs.readFileSync(path.join(PKG, 'dev-api/server.mjs'), 'utf8');
const openapi = fs.readFileSync(path.join(PKG, 'dev-api/openapi.mjs'), 'utf8');

function slice(name) {
  const start = server.search(new RegExp(`^(async )?function ${ name }\\(`, 'm'));
  const end = server.indexOf('\n}\n', start);

  assert.ok(start >= 0 && end > start, `no ${ name }`);

  return server.slice(start, end + 2);
}

const A = { owner: 'local---u-a', userId: 'u-a', agentPod: 'dev-agents/agent' };
const C = { owner: 'local---u-c', userId: 'u-c', agentPod: '' };
const spec = (user, token = 'token-c1:s3cr3t') => ({ spec: { token, user, tokenId: 'token-c1' } });
const decode = (data) => Object.fromEntries(Object.entries(data).map(([k, v]) => [k, Buffer.from(v, 'base64').toString('utf8')]));
const failure = (status, message) => Object.assign(new Error(message), { status });

/** dev-api's route as server.mjs has it, over a recording apiserver. */
function route({ answer = () => ({}) } = {}) {
  const calls = [];
  const k8s = async(p, init = {}) => {
    calls.push({ method: init.method || 'GET', path: p, body: init.body ? JSON.parse(init.body) : null });
    const out = answer(calls.length, init.method || 'GET', p);

    if (out?.status >= 300) {
      throw failure(out.status, `apiserver ${ out.status }`);
    }

    return out;
  };
  const put = new Function(
    'routeGuard', 'personHere', 'agentPlaces', 'k8s', 'k8sUpsertSecret', 'failure', 'Buffer',
    `${ slice('personAgentCredentialPut') }\nreturn personAgentCredentialPut;`,
  )(
    { caller: async(req) => req.caller }, async(req) => req.person,
    agentPlaces, k8s, k8sUpsertSecret, failure, Buffer,
  );
  const ask = (person, body, caller = { class: 'person' }) => put({ person, caller }, body).then((ok) => ({ ok }), (e) => ({ status: e.status, error: e.message }));

  return { ask, calls };
}

test('N=41: C\'s PUT /me/agent-credential lands in C\'s own namespace, and its answer names the place, never the token', async() => {
  const r = route();
  const c = await r.ask(C, spec('u-c'));

  assert.deepEqual(c.ok, { place: 'dev-u-u-c/agent-credential', user: 'u-c', tokenId: 'token-c1' });
  assert.deepEqual(r.calls.map((x) => `${ x.method } ${ x.path }`), ['PATCH /api/v1/namespaces/dev-u-u-c/secrets/agent-credential']);
  // The data only: the rest of the Secret (the migration's record of what it copied) is kept.
  assert.deepEqual(Object.keys(r.calls[0].body), ['data']);
  assert.deepEqual(decode(r.calls[0].body.data), { token: 'token-c1:s3cr3t', user: 'u-c', tokenId: 'token-c1' });
  assert.doesNotMatch(JSON.stringify(c.ok), /s3cr3t/);
});

test('N=41: a body naming another person is refused, and nothing is written; the person is the caller, never the body', async() => {
  const r = route();

  for (const [person, body] of [[C, spec('u-a')], [C, spec('')], [C, { spec: { token: 't' } }], [A, spec('u-c')], [C, spec('U-C')]]) {
    const out = await r.ask(person, body);

    assert.equal(out.status, 403, JSON.stringify([person.userId, body]));
    assert.match(out.error, /written only as its own person's/);
  }
  assert.deepEqual(r.calls, [], 'not one write');
  // Mutation: take the person from the body (`{ ...person, userId: user }` and the adopted record for u-a) - C's
  // `u-a` writes dev-agents/agent-credential, and the first assertion fails.
});

test('N=41: only the person\'s own page writes it: their agent pod, a workspace and dev-api itself are refused', async() => {
  const r = route();

  for (const caller of [{ class: 'agent' }, { class: 'workspace', proof: true }, { class: 'service' }, null]) {
    const out = await r.ask(A, spec('u-a'), caller);

    assert.equal(out.status, 403, JSON.stringify(caller));
  }
  assert.deepEqual(r.calls, []);
  // A bad spec is a 422 before anything is asked.
  for (const body of [spec('u-c', ''), spec('u-c', 'a b'), spec('u-c', 'x'.repeat(513)), { spec: { token: 't', user: 'u/c' } }, null]) {
    assert.equal((await r.ask(C, body)).status, 422, JSON.stringify(body)?.slice(0, 60));
  }
  assert.deepEqual(r.calls, []);
});

test('R2: A\'s PUT /me/agent-credential always writes A\'s own namespace, never dev-agents/agent-credential', async() => {
  const r = route();
  const a = await r.ask(A, spec('u-a'));

  assert.equal(a.ok.place, 'dev-u-u-a/agent-credential');
  assert.deepEqual(r.calls.map((x) => x.path), ['/api/v1/namespaces/dev-u-u-a/secrets/agent-credential']);
});

test('a missing Secret is made with its owner label, one another tab made meanwhile is patched, and no failure is a 404 or 405', async() => {
  const missing = route({ answer: (n) => (n === 1 ? { status: 404 } : n === 2 ? { status: 409 } : {}) });

  assert.ok((await missing.ask(C, spec('u-c'))).ok);
  assert.deepEqual(missing.calls.map((x) => `${ x.method } ${ x.path }`), [
    'PATCH /api/v1/namespaces/dev-u-u-c/secrets/agent-credential', 'POST /api/v1/namespaces/dev-u-u-c/secrets', 'PATCH /api/v1/namespaces/dev-u-u-c/secrets/agent-credential',
  ]);
  assert.deepEqual(missing.calls[1].body.metadata, { namespace: 'dev-u-u-c', name: 'agent-credential', labels: { 'dev.rancher.io/owner': 'local---u-c' } });
  const adoptedMissing = route({ answer: (n) => (n === 1 ? { status: 404 } : {}) });

  await adoptedMissing.ask(A, spec('u-a'));
  assert.deepEqual(adoptedMissing.calls[1].body.metadata, { namespace: 'dev-u-u-a', name: 'agent-credential', labels: { 'dev.rancher.io/owner': 'local---u-a' } });
  for (const status of [404, 405, 403, 500]) {
    const out = await route({ answer: () => ({ status }) }).ask(C, spec('u-c'));

    assert.equal(out.status, 503, String(status));
    assert.doesNotMatch(out.error, /s3cr3t/);
  }
});

test('the route is served, as a person\'s, for the page; and the aggregator forwards it while dropping agentcredentials', async() => {
  assert.match(server, /\n {2}\['PUT', \/\^\\\/me\\\/agent-credential\$\/, async\(m, url, body, req\) => personAgentCredentialPut\(req, body\), 'p:me'\],\n/);
  assert.match(openapi, /'\/me\/agent-credential': \{\n {6}put: \{\n {8}operationId: 'writeMyAgentCredential',/);
  const { uiAggDevApiAllowed } = await import('../ui-aggregator-api/dev-api-writes.mjs');

  assert.ok(uiAggDevApiAllowed('PUT', '/me/agent-credential'));
  assert.equal(uiAggKubeTarget(`/apis/${ UI_AGG_GROUP }/${ UI_AGG_VERSION }/namespaces/dev-agents/agentcredentials/agent-credential`), null, 'R2: aggregator agentcredentials route is gone');
});
