// Chats P1, W4 (the verifier's W3 to W5 on 10008): a held restart's 503 carries `Retry-After` from dev-api, and the
// person's road to dev-api is ui-aggregator-api, which kept only a non-2xx's status and body. So the page was never told
// when to ask again. Now every answer the aggregator forwards from dev-api keeps the headers a caller needs
// (UI_AGG_DEV_API_SAYS, `Retry-After` at least): a write's, a read's, an event stream's and a WebSocket upgrade's
// refusal alike.
//
// Checked over real TLS against the aggregator and a fake dev-api on plain HTTP that answers everything 503 (429 for
// one write and one read) with its own Retry-After: every write UI_AGG_DEV_API_WRITES forwards, each by every method
// its entry names (an entry with no example here fails the test, so a new one is pinned too), a read, the agents
// event stream, and the hub's, a chat's and a terminal's upgrade.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import https from 'node:https';

import { UI_AGG_GROUP, UI_AGG_VERSION, UI_AGG_NAME } from '../ui-aggregator-api/names.mjs';
import { uiAggKeyPair, uiAggCertificate, uiAggKeyPem } from '../ui-aggregator-api/x509.mjs';
import { uiAggregator } from '../ui-aggregator-api/aggregator.mjs';
import { uiAggDevApiClient, uiAggDevApiSaid, UI_AGG_DEV_API_SAYS } from '../ui-aggregator-api/dev-api.mjs';
import { UI_AGG_DEV_API_WRITES, uiAggDevApiAllowed } from '../ui-aggregator-api/dev-api-writes.mjs';
import { UI_AGG_STREAM_ROUTES } from '../ui-aggregator-api/streams.mjs';

const DAY = 86_400_000;
const NS = 'dev-system';
const SVC_NAME = `${ UI_AGG_NAME }.${ NS }.svc`;
const BASE = `/apis/${ UI_AGG_GROUP }/${ UI_AGG_VERSION }`;
const DEVAPIS = `${ BASE }/namespaces/${ NS }/devapis`;
const STREAMS = `${ BASE }/namespaces/${ NS }/streams`;
const AUTH_PATH = '/api/v1/namespaces/kube-system/configmaps/extension-apiserver-authentication';

// ── The front proxy and the person, as in refactor-stepC5.test.mjs ──────────────────────────────

function makeCa(commonName) {
  const pair = uiAggKeyPair();
  const now = Date.now();

  return {
    commonName,
    ...pair,
    pem: uiAggCertificate({
      commonName, publicKey: pair.publicKey, signingKey: pair.privateKey, usage: 'ca', notBefore: now - DAY, notAfter: now + 3650 * DAY,
    }),
  };
}

function makeClient(ca, commonName) {
  const pair = uiAggKeyPair();
  const now = Date.now();

  return {
    cert: uiAggCertificate({
      commonName, publicKey: pair.publicKey, signingKey: ca.privateKey, issuer: { commonName: ca.commonName, publicKey: ca.publicKey }, usage: 'client', notBefore: now - DAY, notAfter: now + 365 * DAY,
    }),
    key: uiAggKeyPem(pair.privateKey),
  };
}

const frontCa = makeCa('k3s-request-header-ca');
const proxy = makeClient(frontCa, 'system:auth-proxy');
const authData = {
  'requestheader-allowed-names':        '["system:auth-proxy"]',
  'requestheader-client-ca-file':       frontCa.pem,
  'requestheader-extra-headers-prefix': '["X-Remote-Extra-"]',
  'requestheader-group-headers':        '["X-Remote-Group"]',
  'requestheader-username-headers':     '["X-Remote-User"]',
};
const person = {
  'X-Remote-User':              'user-abc12',
  'X-Remote-Group':             ['system:authenticated', 'system:cattle:authenticated'],
  'X-Remote-Extra-Principalid': ['local://user-abc12'],
  'X-Remote-Extra-Username':    'admin',
};

/** The process's apiserver client: the front proxy's settings, its TLS Secret, and its token for dev-api. */
function fakeKube() {
  const objects = new Map([[AUTH_PATH, { kind: 'ConfigMap', data: authData, metadata: { resourceVersion: '1' } }]]);
  let minted = 0;

  async function kube(at, init = {}) {
    const method = init.method || 'GET';
    const body = init.body ? JSON.parse(init.body) : null;

    if (method === 'POST' && at.endsWith('/token')) {
      minted += 1;

      return { status: { token: `token:${ body.spec.audiences[0] }:${ minted }`, expirationTimestamp: new Date(Date.now() + 3_600_000).toISOString() } };
    }
    if (method === 'GET') {
      if (!objects.has(at)) {
        throw Object.assign(new Error('404 not found'), { status: 404 });
      }

      return structuredClone(objects.get(at));
    }
    if (method === 'POST') {
      objects.set(`${ at }/${ body.metadata.name }`, { ...body, metadata: { ...body.metadata, resourceVersion: '2' } });

      return body;
    }
    throw Object.assign(new Error('405 not here'), { status: 405 });
  }

  return { kube };
}

// ── dev-api, refusing everything with its Retry-After ────────────────────────────────────────────

/** dev-api's port: every request 503 and `Retry-After: 17`, but a path with `busy` in it 429 and `Retry-After: 3`. */
async function refusingDevApi(t) {
  const dev = { seen: [] };
  const said = (path) => (/busy/.test(path) ? { status: 429, after: '3' } : { status: 503, after: '17' });
  const server = http.createServer((req, res) => {
    const { status, after } = said(req.url);

    dev.seen.push(`${ req.method } ${ req.url }`);
    res.writeHead(status, { 'content-type': 'application/json', 'retry-after': after, 'x-dev-api-pod': 'dev-api-0' });
    res.end(JSON.stringify({ error: 'Workbench is updating.', notYet: 'held' }));
  });

  server.on('upgrade', (req, socket) => {
    const text = JSON.stringify({ error: 'Workbench is updating.' });

    dev.seen.push(`UPGRADE ${ req.url }`);
    socket.end(`HTTP/1.1 503 Service Unavailable\r\ncontent-type: application/json\r\nretry-after: 17\r\ncontent-length: ${ Buffer.byteLength(text) }\r\nconnection: close\r\n\r\n${ text }`);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  dev.url = `http://127.0.0.1:${ server.address().port }`;

  return dev;
}

/** The service, serving, reading dev-api at `devApiUrl` (or with `devApi` as its client, null for none). */
async function serving(t, { devApiUrl, devApi } = {}) {
  const kube = fakeKube();
  const lines = [];
  const agg = uiAggregator({
    kube: kube.kube, log: (line) => lines.push(line), port: 0, host: '127.0.0.1', devApi: devApi === undefined ? uiAggDevApiClient({ kube: kube.kube, url: devApiUrl }) : devApi,
  });

  await agg.tick();
  const state = agg.status();

  assert.equal(state.serving, true, state.lastError);
  t.after(() => agg.stop());

  return {
    agg, port: state.port, ca: Buffer.from(state.caBundle, 'base64').toString('utf8'), lines,
  };
}

/** One request straight to the aggregator over TLS, as the apiserver forwards it: the response, unread. */
function open(served, at, { headers = {}, method = 'GET', client = proxy } = {}) {
  return new Promise((resolve, reject) => {
    const req = https.request({
      host: '127.0.0.1', port: served.port, path: at, method, ca: served.ca, servername: SVC_NAME, agent: false, headers: { ...person, ...headers }, ...(client || {}),
    }, resolve);

    req.on('error', reject);
    req.end();
  });
}

/** The same, read to its end: status, headers and the body's bytes. */
async function get(served, at, options) {
  const res = await open(served, at, options);
  const chunks = [];

  for await (const chunk of res) {
    chunks.push(chunk);
  }

  return { status: res.statusCode, headers: res.headers, bytes: Buffer.concat(chunks) };
}

/** One request to the aggregator over TLS, as the apiserver forwards it, read to its end. */
function ask(served, at, { method = 'GET', headers = {}, body = null } = {}) {
  return new Promise((resolve, reject) => {
    const req = https.request({
      host: '127.0.0.1', port: served.port, path: at, method, ca: served.ca, servername: SVC_NAME, agent: false, headers: { ...person, ...headers }, ...proxy,
    }, async(res) => {
      const chunks = [];

      for await (const chunk of res) {
        chunks.push(chunk);
      }
      resolve({ status: res.statusCode, headers: res.headers, text: Buffer.concat(chunks).toString('utf8') });
    });

    req.on('error', reject);
    req.end(body);
  });
}

/** The aggregator's URL for dev-api's `route`: its first segment is the area. */
const at = (route) => {
  const [, area, rest] = /^\/([^/]+)(.*)$/.exec(route);

  return `${ DEVAPIS }/${ area }/proxy${ rest }`;
};

/** One route for each method of each forwarded write: UI_AGG_DEV_API_WRITES's entries, in order. */
const WRITES = [
  ['POST', '/conversations'], ['POST', '/conversations/refresh'], ['PATCH', '/conversations/agent-3'], ['DELETE', '/conversations/agent-3'],
  ['POST', '/conversations/agent-3/start'], ['DELETE', '/conversations/agent-3/queue'],
  ['POST', '/workspaces'], ['DELETE', '/workspaces/lte-x'], ['PUT', '/workspaces/lte-x/stage'], ['POST', '/workspaces/lte-x/prepare'],
  ['POST', '/members/notify'], ['POST', '/browser/contexts/lte-x'],
  ['POST', '/my-work/pr/9/comments'], ['PUT', '/my-work/pr/9/comments/1'], ['DELETE', '/my-work/pr/9/reply-drafts/1'], ['POST', '/my-work/queue/refresh'],
  ['PUT', '/my-work/dependabot/reviews/1'], ['DELETE', '/my-work/dependabot/reviews/1'],
  ['POST', '/my-work/jira/SURE-1/apply'], ['PUT', '/my-work/jira/SURE-1/recommendation'],
  ['POST', '/github/write'],
  ['POST', '/automations/events/poll'], ['PUT', '/automations/team'], ['PUT', '/comment-style'], ['POST', '/automations/runs/r0123456789ab/stop'],
  ['POST', '/automations/nightly/run'], ['DELETE', '/automations/nightly/runs'], ['PUT', '/automations/nightly'], ['DELETE', '/automations/nightly'],
  ['POST', '/tools/lte-x/notes'], ['DELETE', '/tools/lte-x/notes'], ['POST', '/tools/lte-x/notes/renew'], ['POST', '/vpn/login'], ['POST', '/github/signin/dismiss'],
  ['POST', '/connections/check'], ['DELETE', '/browser/tabs/t1'], ['PUT', '/rancher-master'], ['DELETE', '/defaults/layout'],
  ['PUT', '/tours/start'], ['POST', '/skills/fix/reset'], ['PUT', '/me/actions'], ['DELETE', '/prompts/p1'], ['PATCH', '/settings'],
  ['POST', '/me/agent/start'], ['DELETE', '/me/session-asks/s1'], ['PUT', '/me/agent-credential'], ['POST', '/me/machines/k3x9q2m7ab/scan'],
  ['POST', '/me/hooks/workspace'], ['PUT', '/me/hooks/h1'], ['DELETE', '/me/hooks/h1'], ['POST', '/me/hooks/h1/enable'],
  ['POST', '/access/users'], ['DELETE', '/access/groups/g1'],
  ['POST', '/system/adopt'],
  ['POST', '/people'], ['DELETE', '/people/u1'], ['POST', '/people/u1/restore'], ['POST', '/people/u1/hooks/disable'], ['DELETE', '/people/u1/data'],
  ['PUT', '/people/group'], ['DELETE', '/people/group'],
  ['POST', '/strata/notes'], ['PUT', '/strata/labels/l1'], ['DELETE', '/strata/notes/n1'], ['POST', '/strata/notes/n1/restore'], ['DELETE', '/strata/notes/n1/labels/l1'],
  ['DELETE', '/strata/images/i1'],
  // A refusal that is not a 503 keeps its own.
  ['POST', '/workspaces/busy/prepare'],
];

test('the headers passed back are named once, and only those dev-api said', () => {
  assert.ok(UI_AGG_DEV_API_SAYS.includes('retry-after'));
  assert.deepEqual(uiAggDevApiSaid({ 'retry-after': 5, 'set-cookie': 'x', 'x-dev-api-pod': 'p' }), { 'retry-after': '5' });
  assert.deepEqual(uiAggDevApiSaid(undefined), {});
  // Every forwarded write, each by every method it is forwarded by, has a route here.
  for (const entry of UI_AGG_DEV_API_WRITES) {
    for (const method of entry.methods) {
      assert.ok(WRITES.some(([m, route]) => m === method && entry.pattern.test(route)), `${ method } ${ entry.pattern.source } has no route in this test`);
    }
  }
  for (const [method, route] of WRITES) {
    assert.ok(uiAggDevApiAllowed(method, route), `${ method } ${ route } is forwarded`);
  }
});

test('every forwarded write: dev-api\'s refusal comes back with its Retry-After', async(t) => {
  const dev = await refusingDevApi(t);
  const served = await serving(t, { devApiUrl: dev.url });

  for (const [method, route] of WRITES) {
    const answer = await ask(served, at(route), {
      method, headers: method === 'DELETE' ? {} : { 'content-type': 'application/json' }, body: method === 'DELETE' ? null : '{}',
    });
    const want = /busy/.test(route) ? [429, '3'] : [503, '17'];

    assert.deepEqual([answer.status, answer.headers['retry-after']], want, `${ method } ${ route }`);
    assert.equal(answer.headers['x-dev-api-pod'], undefined, 'dev-api\'s own headers stay its own');
    assert.equal(JSON.parse(answer.text).error, 'Workbench is updating.');
  }
  assert.equal(dev.seen.length, WRITES.length, 'each reached dev-api');
});

test('a read, the agents event stream, and every WebSocket\'s upgrade: refused with dev-api\'s Retry-After', async(t) => {
  const dev = await refusingDevApi(t);
  const served = await serving(t, { devApiUrl: dev.url });

  for (const [route, want] of [['/conversations', [503, '17']], ['/workspaces/busy/registrar', [429, '3']]]) {
    const read = await ask(served, at(route));

    assert.deepEqual([read.status, read.headers['retry-after']], want, `GET ${ route }`);
  }
  const events = await ask(served, `${ STREAMS }/agents/proxy/agents-api/stream?watch=sessions`, { headers: { accept: 'text/event-stream' } });

  assert.deepEqual([events.status, events.headers['retry-after']], [503, '17'], 'the agents stream');

  const sockets = {
    hub: '/events', chat: '/conversations/agent-3/chat', terminal: '/conversations/agent-3/terminal', 'machine-terminal': '/me/machine-workspaces/home-server/terminals/t1/terminal',
  };

  assert.deepEqual(Object.keys(sockets), Object.entries(UI_AGG_STREAM_ROUTES).filter(([, kind]) => kind.socket).map(([name]) => name), 'every socket kind');
  for (const [kind, route] of Object.entries(sockets)) {
    const refused = await ask(served, `${ STREAMS }/${ kind }/proxy${ route }`, {
      headers: {
        connection: 'Upgrade', upgrade: 'websocket', 'sec-websocket-key': 'dGhlIHNhbXBsZSBub25jZQ==', 'sec-websocket-version': '13',
      },
    });

    assert.deepEqual([refused.status, refused.headers['retry-after']], [503, '17'], kind);
  }
  assert.deepEqual(dev.seen.filter((s) => s.startsWith('UPGRADE')).length, Object.keys(sockets).length);
});
