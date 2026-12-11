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
import { agentBorrowedFor } from '../dev-api/agent-borrowed.mjs';
import { uiAggKeyPair, uiAggCertificate } from '../ui-aggregator-api/x509.mjs';
import { uiAggFrontProxyConfig, uiAggIdentity } from '../ui-aggregator-api/front-proxy.mjs';
import { uiAggKubeTarget, uiAggKubeWrite } from '../ui-aggregator-api/kube-writes.mjs';
import { UI_AGG_GROUP, UI_AGG_VERSION } from '../ui-aggregator-api/names.mjs';

const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const server = fs.readFileSync(path.join(PKG, 'dev-api/server.mjs'), 'utf8');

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

/** dev-api's route as server.mjs has it, over a recording apiserver; `applied` the registry's migrations. */
function route({ applied = [], answer = () => ({}) } = {}) {
  const calls = [];
  const borrowed = agentBorrowedFor();
  const k8s = async(p, init = {}) => {
    calls.push({ method: init.method || 'GET', path: p, body: init.body ? JSON.parse(init.body) : null });
    const out = answer(calls.length, init.method || 'GET', p);

    if (out?.status >= 300) {
      throw failure(out.status, `apiserver ${ out.status }`);
    }

    return out;
  };
  const put = new Function(
    'routeGuard', 'personHere', 'personFinishRegistry', 'agentPlaces', 'agentPlacesAdopted', 'agentBorrowed', 'k8s', 'failure', 'AGENT_NAMESPACE', 'Buffer',
    `${ slice('personAgentPlaces') }\n${ slice('personAgentCredentialPut') }\nreturn personAgentCredentialPut;`,
  )(
    { caller: async(req) => req.caller }, async(req) => req.person, { get: async() => applied.map((name) => ({ name, applied: true })) },
    agentPlaces, agentPlacesAdopted, borrowed, k8s, failure, 'dev-agents', Buffer,
  );
  const ask = (person, body, caller = { class: 'person' }) => put({ person, caller }, body).then((ok) => ({ ok }), (e) => ({ status: e.status, error: e.message }));

  return { ask, calls, borrowed };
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
  assert.equal(r.borrowed.report().credentialOldPlace, 0, 'C\'s own place is no old road');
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

test('N=41: A\'s still works: the old place until the agent-credential migration is applied, counted as the old road, then their own', async() => {
  const before = route();
  const a = await before.ask(A, spec('u-a'));

  assert.equal(a.ok.place, 'dev-agents/agent-credential');
  assert.deepEqual(before.calls.map((x) => x.path), ['/api/v1/namespaces/dev-agents/secrets/agent-credential']);
  assert.deepEqual(before.borrowed.report().credentialOldPlace, 1, 'credentialOldPlace, which R2 waits for at 0');
  // The login's migration alone moves nothing of the credential's.
  assert.equal((await route({ applied: ['agent-login'] }).ask(A, spec('u-a'))).ok.place, 'dev-agents/agent-credential');
  const after = route({ applied: ['agent-credential'] });

  assert.equal((await after.ask(A, spec('u-a'))).ok.place, 'dev-u-u-a/agent-credential');
  assert.equal(after.borrowed.report().credentialOldPlace, 0);
});

test('a missing Secret is made with its place\'s label, one another tab made meanwhile is patched, and no failure is a 404 or 405', async() => {
  const missing = route({ answer: (n) => (n === 1 ? { status: 404 } : n === 2 ? { status: 409 } : {}) });

  assert.ok((await missing.ask(C, spec('u-c'))).ok);
  assert.deepEqual(missing.calls.map((x) => `${ x.method } ${ x.path }`), [
    'PATCH /api/v1/namespaces/dev-u-u-c/secrets/agent-credential', 'POST /api/v1/namespaces/dev-u-u-c/secrets', 'PATCH /api/v1/namespaces/dev-u-u-c/secrets/agent-credential',
  ]);
  assert.deepEqual(missing.calls[1].body.metadata, { namespace: 'dev-u-u-c', name: 'agent-credential', labels: { 'dev.rancher.io/owner': 'local---u-c' } });
  const old = route({ answer: (n) => (n === 1 ? { status: 404 } : {}) });

  await old.ask(A, spec('u-a'));
  assert.deepEqual(old.calls[1].body.metadata.labels, { app: 'agent' }, 'phase 2\'s label on the old place');
  // The page takes a 404 or 405 for a dev-api without this route, and for the adopted person that is the old road.
  for (const status of [404, 405, 403, 500]) {
    const out = await route({ answer: () => ({ status }) }).ask(C, spec('u-c'));

    assert.equal(out.status, 503, String(status));
    assert.doesNotMatch(out.error, /s3cr3t/);
  }
});

test('the route is served, as a person\'s, for the page; and the aggregator forwards it', async() => {
  assert.match(server, /\n {2}\['PUT', \/\^\\\/me\\\/agent-credential\$\/, async\(m, url, body, req\) => personAgentCredentialPut\(req, body\), 'p:me'\],\n/);
  assert.match(server, /'\/me\/agent-credential': \{\n {6}put: \{\n {8}operationId: 'writeMyAgentCredential',/);
  const { uiAggDevApiAllowed } = await import('../ui-aggregator-api/dev-api-writes.mjs');

  assert.ok(uiAggDevApiAllowed('PUT', '/me/agent-credential'));
  // Mutation: delete the route's line - the first assertion fails (and the page takes the old road).
});

// -- ui-aggregator-api's old writer, for a tab from before R1 ----------------------------------------------------------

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
const as = (user) => uiAggIdentity({ hasCertificate: true, authorized: true, commonName: 'system:auth-proxy' }, {
  'x-remote-user': [user], 'x-remote-group': ['system:authenticated'], 'x-remote-extra-principalid': [`local://${ user }`],
}, config);
const AGENT = `/apis/${ UI_AGG_GROUP }/${ UI_AGG_VERSION }/namespaces/dev-agents/agentcredentials/agent-credential`;

/** dev-api's GET /me/agent as each caller would get it, the adopted A's credential at `aAt`. */
function devApiFor({ aAt = 'dev-agents/agent-credential', fails = '' } = {}) {
  const asked = [];
  const places = { 'u-a': aAt, 'u-c': 'dev-u-u-c/agent-credential' };

  return {
    asked,
    get: async(identity, p) => {
      asked.push([identity.user.username, p]);
      if (fails) {
        throw new Error(fails);
      }
      const [namespace, name] = places[identity.user.username].split('/');

      return { pod: identity.user.username === 'u-a' ? 'dev-agents/agent' : 'dev-u-u-c/agent', adopted: identity.user.username === 'u-a', places: { credential: { namespace, name } } };
    },
  };
}

async function aggPut(user, devApi, body = spec(user)) {
  const calls = [];
  const answer = await uiAggKubeWrite({
    method: 'PUT', target: uiAggKubeTarget(AGENT), query: new URLSearchParams(), contentType: 'application/json', text: JSON.stringify(body), identity: as(user), devApi, asCaller: async(identity, request) => {
      calls.push(request);

      return { status: 200, body: {} };
    },
  });

  return { answer, calls };
}

test('N=41: C\'s write of the adopted Secret through the aggregator is refused before anything is sent; A\'s still works', async() => {
  const devApi = devApiFor();
  const c = await aggPut('u-c', devApi);

  assert.equal(c.answer.status, 403);
  assert.deepEqual(c.calls, [], 'nothing reaches the apiserver');
  assert.match(c.answer.body.message, /dev-agents\/agent-credential is the adopted person's agent credential, and u-c's is dev-u-u-c\/agent-credential: it is written through dev-api's PUT \/me\/agent-credential/);
  assert.doesNotMatch(JSON.stringify(c.answer.body), /s3cr3t/);
  const a = await aggPut('u-a', devApi);

  assert.equal(a.answer.status, 200);
  assert.deepEqual(a.calls.map((x) => `${ x.method } ${ x.path.split('?')[0] }`), ['PUT /api/v1/namespaces/dev-agents/secrets/agent-credential']);
  assert.deepEqual(devApi.asked, [['u-c', '/me/agent'], ['u-a', '/me/agent']], 'dev-api asked as each caller');
  // Mutation: drop the refusal (`if (place !== here)`) - C's write is sent, and the first assertions fail.
});

test('the adopted person is refused too once their credential has moved, and anyone is when dev-api cannot say: never a 404 or 503', async() => {
  const moved = await aggPut('u-a', devApiFor({ aAt: 'dev-u-u-a/agent-credential' }));

  assert.equal(moved.answer.status, 403);
  assert.match(moved.answer.body.message, /u-a's is dev-u-u-a\/agent-credential/);
  assert.deepEqual(moved.calls, []);
  for (const devApi of [devApiFor({ fails: 'dev-api answered /me/agent with 503' }), null]) {
    const out = await aggPut('u-a', devApi);

    assert.equal(out.answer.status, 403, 'the page reads 404 and 503 as no aggregator, and would write through Steve instead');
    assert.match(out.answer.body.message, /whose dev-agents\/agent-credential is could not be asked of dev-api/);
    assert.deepEqual(out.calls, []);
  }
  // Not the adopted person, whatever place dev-api names.
  const notAdopted = { get: async() => ({ adopted: false, places: { credential: { namespace: 'dev-agents', name: 'agent-credential' } } }) };

  assert.equal((await aggPut('u-c', notAdopted)).answer.status, 403);
  // The user check still comes first, and asks dev-api nothing.
  const devApi = devApiFor();

  assert.equal((await aggPut('u-c', devApi, spec('u-a'))).answer.status, 403);
  assert.deepEqual(devApi.asked, []);
});
