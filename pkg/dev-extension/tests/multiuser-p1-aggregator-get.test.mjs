// Multi-user P1.3, the aggregator's half: the page's reads of dev-api go through ui-aggregator-api
// (designs/multi-user/phase1-plan.md, "P1.3"). A GET on `devapis/<area>/proxy<rest>` in dev-system is
// passed to dev-api's `GET /<area><rest>` with this process's token and the caller, as the event stream
// was since C5, and its answer comes back as it arrives.
//
// What is checked here, over real TLS against the aggregator and a fake dev-api on plain HTTP:
//   - status and type, and bytes untouched;
//   - a range asked for and answered 206, with its headers;
//   - an etag, and a 304 for `if-none-match` passed back as it came, with nothing added to it;
//   - an event stream's first chunk heard while dev-api still holds the stream open, and dev-api let
//     go when the caller goes;
//   - dev-api's 401 and 403 passed through and marked as its own, a 401 that says `unproven` among them
//     (only `callerRefused`, the gate refusing this process's token, is a 503); its 404 marked too, and
//     the aggregator's own 404 and 503 not marked, since the page falls back on those alone;
//   - nothing of the request but `accept`, `range` and `if-none-match` reaching dev-api, the caller the
//     front proxy's;
//   - the RBAC and discovery saying `get`.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import http from 'node:http';
import https from 'node:https';

import {
  UI_AGG_GROUP, UI_AGG_VERSION, UI_AGG_NAME, UI_AGG_WRITERS, UI_AGG_ANSWERED_BY, UI_AGG_ANSWERED_HEADER,
} from '../ui-aggregator-api/names.mjs';
import { uiAggKeyPair, uiAggCertificate, uiAggKeyPem } from '../ui-aggregator-api/x509.mjs';
import { uiAggResourceList } from '../ui-aggregator-api/documents.mjs';
import { uiAggregator } from '../ui-aggregator-api/aggregator.mjs';
import { uiAggDevApiClient, UI_AGG_CALLER_REFUSED } from '../ui-aggregator-api/dev-api.mjs';
import { uiAggDevApiRefusal, uiAggDevApiTarget } from '../ui-aggregator-api/dev-api-writes.mjs';
import { uiAggregatorObjects } from '../ui-aggregator-install.mjs';

const DAY = 86_400_000;
const NS = 'dev-system';
const SVC_NAME = `${ UI_AGG_NAME }.${ NS }.svc`;
const BASE = `/apis/${ UI_AGG_GROUP }/${ UI_AGG_VERSION }`;
const DEVAPIS = `${ BASE }/namespaces/${ NS }/devapis`;
const AUTH_PATH = '/api/v1/namespaces/kube-system/configmaps/extension-apiserver-authentication';
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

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

// ── dev-api ─────────────────────────────────────────────────────────────────────────────────────

/** A recording's bytes, not text, so that anything decoded or re-encoded on the way shows. */
const VIDEO = crypto.randomBytes(70_000);
const PICTURE = crypto.randomBytes(3_000);

/**
 * dev-api's port, as the aggregator meets it: each route one of the answers P1.3 must pass on. A call
 * without this process's token for dev-api is refused as its gate refuses it (`callerRefused`).
 */
async function fakeDevApi(t) {
  const dev = { seen: [], streams: [], closed: 0 };
  const json = (res, status, body) => {
    res.writeHead(status, { 'content-type': 'application/json' });
    res.end(JSON.stringify(body));
  };
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://dev-api');

    dev.seen.push({ url: req.url, method: req.method, headers: req.headers });
    if (!/^Bearer token:dev-api:\d+$/.test(req.headers.authorization || '')) {
      return json(res, 401, { error: 'not the aggregator\'s token', [UI_AGG_CALLER_REFUSED]: true });
    }
    switch (url.pathname) {
    case '/strata/images/p1':
      res.writeHead(200, {
        'content-type':            'image/png',
        'content-length':          PICTURE.length,
        'cache-control':           'private, max-age=31536000, immutable',
        'content-security-policy': "default-src 'none'; sandbox",
        'x-content-type-options':  'nosniff',
        'x-dev-api-pod':           'dev-api-0',
      });

      return res.end(PICTURE);
    case '/workspace/lte-x/media/file': {
      const range = /^bytes=(\d+)-(\d+)$/.exec(req.headers.range || '');

      if (!range) {
        res.writeHead(200, { 'content-type': 'video/webm', 'content-length': VIDEO.length, 'accept-ranges': 'bytes' });

        return res.end(VIDEO);
      }
      const [start, end] = [Number(range[1]), Number(range[2])];

      res.writeHead(206, {
        'content-type': 'video/webm', 'content-length': end - start + 1, 'accept-ranges': 'bytes', 'content-range': `bytes ${ start }-${ end }/${ VIDEO.length }`,
      });

      return res.end(VIDEO.subarray(start, end + 1));
    }
    case '/my-work/queue':
      if (req.headers['if-none-match'] === '"q7"') {
        res.writeHead(304, { etag: '"q7"' });

        return res.end();
      }
      res.writeHead(200, { 'content-type': 'application/json', etag: '"q7"' });

      return res.end(JSON.stringify({ items: [], seen: url.search }));
    case '/events/stream':
      res.writeHead(200, {
        'content-type': 'text/event-stream', 'cache-control': 'no-cache, no-transform', connection: 'keep-alive', 'x-accel-buffering': 'no',
      });
      res.write('data: {"path":"/conversations"}\n\n');
      dev.streams.push(res);
      res.on('close', () => {
        dev.closed += 1;
      });

      return;
    case '/workspaces/lte-other/registrar':
      return json(res, 403, { error: 'no such ws here, or not yours' });
    case '/conversations':
      return json(res, 401, { error: 'this caller is not proven', unproven: true });
    case '/system/refused':
      return json(res, 401, { error: 'the caller header did not parse', [UI_AGG_CALLER_REFUSED]: true });
    default:
      return json(res, 404, { error: 'No such path.' });
    }
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => {
    for (const res of dev.streams) {
      res.destroy();
    }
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

const jsonOf = (answer) => JSON.parse(answer.bytes.toString('utf8'));
const callerOf = (seen) => JSON.parse(Buffer.from(String(seen.headers['x-dev-caller']), 'base64url').toString('utf8'));

// ── End to end ──────────────────────────────────────────────────────────────────────────────────

test('a read: dev-api\'s status, type and bytes as it sent them, its query kept, and the headers a picture is served with', async(t) => {
  const dev = await fakeDevApi(t);
  const served = await serving(t, { devApiUrl: dev.url });
  const picture = await get(served, `${ DEVAPIS }/strata/proxy/images/p1`);

  assert.equal(picture.status, 200);
  assert.ok(picture.bytes.equals(PICTURE), 'the bytes untouched');
  assert.equal(picture.headers['content-type'], 'image/png');
  assert.equal(picture.headers['content-length'], String(PICTURE.length));
  assert.equal(picture.headers['cache-control'], 'private, max-age=31536000, immutable');
  // A person's picture answers on the dashboard's own origin: the sandbox has to come with it.
  assert.equal(picture.headers['content-security-policy'], "default-src 'none'; sandbox");
  assert.equal(picture.headers['x-content-type-options'], 'nosniff');
  assert.equal(picture.headers['x-dev-api-pod'], undefined, 'only the headers a reader needs');
  assert.equal(picture.headers[UI_AGG_ANSWERED_HEADER], undefined, 'a success is not marked');

  const queue = await get(served, `${ DEVAPIS }/my-work/proxy/queue?repo=rancher%2Fdashboard&rows=5`);

  assert.deepEqual([queue.status, queue.headers['content-type'], jsonOf(queue)], [200, 'application/json', { items: [], seen: '?repo=rancher%2Fdashboard&rows=5' }]);
  assert.deepEqual(dev.seen.map((s) => [s.method, s.url]), [['GET', '/strata/images/p1'], ['GET', '/my-work/queue?repo=rancher%2Fdashboard&rows=5']]);
  assert.deepEqual(served.agg.status().devApi.reads, { 200: 2 }, 'counted by status');
  assert.deepEqual(served.lines.filter((line) => /read of/.test(line)), [], 'and not logged one by one');
});

test('a range: 206 with its content-range, length and accept-ranges, and the bytes of that range', async(t) => {
  const dev = await fakeDevApi(t);
  const served = await serving(t, { devApiUrl: dev.url });
  const whole = await get(served, `${ DEVAPIS }/workspace/proxy/lte-x/media/file?path=demo.webm`);

  assert.equal(whole.status, 200);
  assert.equal(whole.headers['accept-ranges'], 'bytes', 'what a player looks for before it will seek');
  assert.ok(whole.bytes.equals(VIDEO));
  const part = await get(served, `${ DEVAPIS }/workspace/proxy/lte-x/media/file?path=demo.webm`, { headers: { range: 'bytes=1000-1999' } });

  assert.equal(part.status, 206);
  assert.equal(part.headers['content-range'], `bytes 1000-1999/${ VIDEO.length }`);
  assert.equal(part.headers['content-length'], '1000');
  assert.equal(part.headers['accept-ranges'], 'bytes');
  assert.equal(part.headers['content-type'], 'video/webm');
  assert.ok(part.bytes.equals(VIDEO.subarray(1000, 2000)));
  assert.equal(dev.seen[1].headers.range, 'bytes=1000-1999', 'the range reached dev-api');
});

test('an etag: passed back, and a 304 for if-none-match passed back as it came, with nothing added that would change the browser\'s copy', async(t) => {
  const dev = await fakeDevApi(t);
  const served = await serving(t, { devApiUrl: dev.url });
  const first = await get(served, `${ DEVAPIS }/my-work/proxy/queue`);

  assert.deepEqual([first.status, first.headers.etag], [200, '"q7"']);
  const again = await get(served, `${ DEVAPIS }/my-work/proxy/queue`, { headers: { 'if-none-match': '"q7"' } });

  assert.equal(again.status, 304);
  assert.equal(again.headers.etag, '"q7"');
  assert.equal(again.bytes.length, 0);
  // A 304's headers update what the browser kept, so a default type or cache-control here would replace dev-api's.
  assert.equal(again.headers['content-type'], undefined);
  assert.equal(again.headers['cache-control'], undefined);
  assert.equal(dev.seen[1].headers['if-none-match'], '"q7"');
  assert.deepEqual(served.agg.status().devApi.reads, { 200: 1, 304: 1 });
});

test('an event stream: the first chunk heard while dev-api holds the stream open, the next as it is written, and dev-api let go when the caller goes', async(t) => {
  const dev = await fakeDevApi(t);
  const served = await serving(t, { devApiUrl: dev.url });
  const res = await open(served, `${ DEVAPIS }/events/proxy/stream?paths=%2Fconversations`, { headers: { accept: 'text/event-stream' } });

  assert.equal(res.statusCode, 200);
  assert.equal(res.headers['content-type'], 'text/event-stream');
  assert.equal(res.headers['x-accel-buffering'], 'no', 'nginx in front of Rancher is told not to hold it back');
  assert.equal(res.headers['content-length'], undefined, 'an open-ended answer');
  const heard = [];

  res.on('data', (chunk) => heard.push(chunk.toString('utf8')));
  for (let i = 0; i < 200 && !heard.length; i++) {
    await sleep(10);
  }
  assert.deepEqual(heard, ['data: {"path":"/conversations"}\n\n'], 'flushed as it was written, the stream still open');
  assert.equal(dev.seen[0].headers.accept, 'text/event-stream');
  dev.streams[0].write('data: {"path":"/workspaces"}\n\n');
  for (let i = 0; i < 200 && heard.length < 2; i++) {
    await sleep(10);
  }
  assert.equal(heard[1], 'data: {"path":"/workspaces"}\n\n');
  res.destroy();
  for (let i = 0; i < 200 && !dev.closed; i++) {
    await sleep(10);
  }
  assert.equal(dev.closed, 1, 'dev-api let go');
});

test('dev-api\'s refusals: 401 and 403 passed through and marked as its own, `unproven` not taken for a refusal of this process; only `callerRefused` is a 503', async(t) => {
  const dev = await fakeDevApi(t);
  const served = await serving(t, { devApiUrl: dev.url });
  const notYours = await get(served, `${ DEVAPIS }/workspaces/proxy/lte-other/registrar`);

  assert.equal(notYours.status, 403);
  assert.equal(notYours.headers[UI_AGG_ANSWERED_HEADER], 'dev-api');
  assert.deepEqual(jsonOf(notYours), { error: 'no such ws here, or not yours', [UI_AGG_ANSWERED_BY]: 'dev-api' });

  // The plan's 401 for an unproven caller carries no `callerRefused`, so it is dev-api's answer, not a 503.
  const unproven = await get(served, `${ DEVAPIS }/conversations/proxy`);

  assert.equal(unproven.status, 401);
  assert.equal(unproven.headers[UI_AGG_ANSWERED_HEADER], 'dev-api');
  assert.deepEqual(jsonOf(unproven), { error: 'this caller is not proven', unproven: true, [UI_AGG_ANSWERED_BY]: 'dev-api' });

  const missing = await get(served, `${ DEVAPIS }/nothing/proxy/here`);

  assert.equal(missing.status, 404);
  assert.equal(missing.headers[UI_AGG_ANSWERED_HEADER], 'dev-api', 'dev-api\'s own 404 is shown, never sent again by the other road');

  // dev-api's gate refusing this process's caller: nothing ran, so the page may read it by the other road.
  const refused = await get(served, `${ DEVAPIS }/system/proxy/refused`);

  assert.equal(refused.status, 503);
  assert.equal(refused.headers[UI_AGG_ANSWERED_HEADER], undefined);
  assert.match(jsonOf(refused).message, /dev-api would not take the caller from ui-aggregator-api/);
  assert.deepEqual(served.agg.status().devApi.reads, {
    401: 1, 403: 1, 404: 1, 503: 1,
  });
});

test('the aggregator\'s own answers are not marked: another namespace, no client for dev-api, dev-api not there, a method it does not pass, and no front proxy', async(t) => {
  const dev = await fakeDevApi(t);
  const served = await serving(t, { devApiUrl: dev.url });
  const elsewhere = await get(served, `${ BASE }/namespaces/default/devapis/conversations/proxy`);

  assert.equal(elsewhere.status, 404);
  assert.equal(elsewhere.headers[UI_AGG_ANSWERED_HEADER], undefined);
  assert.equal((await get(served, `${ DEVAPIS }/conversations/proxy`, { method: 'HEAD' })).status, 405);
  const nobody = await get(served, `${ DEVAPIS }/conversations/proxy`, { client: null });

  assert.equal(nobody.status, 401, 'no front proxy, no one to read as');
  assert.deepEqual(dev.seen, [], 'dev-api asked for none of them');

  const noClient = await serving(t, { devApi: null });
  const without = await get(noClient, `${ DEVAPIS }/conversations/proxy`);

  assert.deepEqual([without.status, without.headers[UI_AGG_ANSWERED_HEADER]], [503, undefined]);
  const gone = await serving(t, { devApiUrl: 'http://127.0.0.1:1' });
  const unreachable = await get(gone, `${ DEVAPIS }/conversations/proxy`);

  assert.deepEqual([unreachable.status, unreachable.headers[UI_AGG_ANSWERED_HEADER]], [503, undefined]);
  assert.match(jsonOf(unreachable).message, /dev-api could not be reached/);
});

test('the caller: the front proxy\'s person and this process\'s token reach dev-api, and nothing of the request but accept, range and if-none-match', async(t) => {
  const dev = await fakeDevApi(t);
  const served = await serving(t, { devApiUrl: dev.url });
  const forged = Buffer.from(JSON.stringify({ username: 'mallory', groups: ['system:masters'], extra: {} })).toString('base64url');

  await get(served, `${ DEVAPIS }/my-work/proxy/queue`, {
    headers: {
      'x-dev-caller': forged, authorization: 'Bearer forged', cookie: 'R_SESS=token-x', 'x-forwarded-for': '10.0.0.9', accept: 'application/json', range: 'bytes=0-1', 'if-none-match': '"q6"',
    },
  });
  const [seen] = dev.seen;

  assert.match(seen.headers.authorization, /^Bearer token:dev-api:\d+$/);
  assert.deepEqual(callerOf(seen), {
    username: 'user-abc12', groups: ['system:authenticated', 'system:cattle:authenticated'], extra: { principalid: ['local://user-abc12'], username: ['admin'] },
  });
  assert.equal(seen.headers.cookie, undefined);
  assert.equal(seen.headers['x-forwarded-for'], undefined);
  assert.deepEqual([seen.headers.accept, seen.headers.range, seen.headers['if-none-match']], ['application/json', 'bytes=0-1', '"q6"']);
});

// ── Before dev-api, the RBAC and discovery ──────────────────────────────────────────────────────

test('a GET is no longer refused: a read of any route goes on to dev-api, a write still has to be listed', () => {
  const target = uiAggDevApiTarget(`${ DEVAPIS }/system/proxy/calls`);
  const devApi = {};

  assert.equal(uiAggDevApiRefusal({ method: 'GET', target, devApi }), null);
  assert.equal(uiAggDevApiRefusal({ method: 'POST', target, devApi }).status, 404);
  assert.equal(uiAggDevApiRefusal({ method: 'HEAD', target, devApi }).status, 405);
  assert.equal(uiAggDevApiRefusal({ method: 'GET', target, devApi: null }).status, 503);
  assert.equal(uiAggDevApiRefusal({ method: 'GET', target: uiAggDevApiTarget(`${ BASE }/namespaces/dev-x/devapis/system/proxy/calls`), devApi }).status, 404);
});

test('the RBAC and discovery: `get` on devapis/proxy, in the role that already grants its writes, as `services/proxy` lists it', () => {
  const { writersRole } = uiAggregatorObjects({ namespace: NS });

  assert.equal(writersRole.metadata.name, UI_AGG_WRITERS);
  assert.deepEqual(writersRole.rules, [{ apiGroups: [UI_AGG_GROUP], resources: ['devapis/proxy'], verbs: ['get', 'create', 'update', 'patch', 'delete'] }]);
  // Into no stock role since P1.5 (multiuser-p1-no-aggregation.test.mjs).
  assert.deepEqual(writersRole.metadata.labels, { app: UI_AGG_NAME });
  const proxyResource = uiAggResourceList().resources.find((r) => r.name === 'devapis/proxy');

  assert.deepEqual(proxyResource.verbs, ['create', 'delete', 'get', 'patch', 'update']);
});
