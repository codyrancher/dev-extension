// Step C5 of the data-model refactor: the page's streams go through ui-aggregator-api, which carries the
// person to dev-api's existing pass-throughs (agents/docs/data-model/refactor-plan.md, "Step C").
//
// What is checked here:
//   - discovery: `streams` as a verbless parent and `streams/proxy` saying `get` alone, nothing a
//     sweeping controller asks for, and dev-api never asked for it;
//   - the path form: `streams/<kind>/proxy<dev-api's route>`, each kind its one route, the ask in the
//     path and no query on a socket's; everything else refused before dev-api is asked;
//   - end to end over real TLS, with a real WebSocket client, a fake apiserver that forwards an upgrade
//     as kube-aggregator does (a direct dial with the front proxy's certificate and its headers, then the
//     bytes piped), and a dev-api running the real gate on its upgrades (as shipped): bytes both ways,
//     untouched; closes both ways; the caller carried, and nothing the request says about who; the
//     refusals mapped (the gate's to 503, dev-api's own marked, unreachable 503, a plain GET 426); the
//     agents' event stream passed on as it arrives;
//   - readiness, discovery and the clock never asking dev-api;
//   - dev-api: the gate on every upgrade, counted; a person the aggregator vouched for is never taken
//     for a workspace pod;
//   - the page: the two roads, the probe's verdicts, and the hub, a chat, a terminal and the agents'
//     stream each opening through the aggregator, falling back only on an absent one before a stream
//     opened, never mid-stream, and noting the road in window.__devCalls.streams();
//   - the URL shapes the live scripts pick sockets by;
//   - the RBAC, and the sizes.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import os from 'node:os';
import path from 'node:path';
import tls from 'node:tls';
import { fileURLToPath, pathToFileURL } from 'node:url';

import {
  UI_AGG_GROUP, UI_AGG_VERSION, UI_AGG_NAME, UI_AGG_STREAMERS, UI_AGG_ANSWERED_BY,
} from '../ui-aggregator-api/names.mjs';
import { uiAggKeyPair, uiAggCertificate, uiAggKeyPem } from '../ui-aggregator-api/x509.mjs';
import { uiAggIdentity, uiAggFrontProxyConfig } from '../ui-aggregator-api/front-proxy.mjs';
import { uiAggResourceList } from '../ui-aggregator-api/documents.mjs';
import { uiAggregator } from '../ui-aggregator-api/aggregator.mjs';
import { uiAggDevApiClient } from '../ui-aggregator-api/dev-api.mjs';
import {
  UI_AGG_STREAM_ROUTES, uiAggStreamTarget, uiAggStreamRefusal, uiAggStreamShown,
} from '../ui-aggregator-api/streams.mjs';
import { uiAggregatorObjects } from '../ui-aggregator-install.mjs';
import {
  uiAggStreamUrl, uiAggStreamAnswer, uiAggStreamProbe, UI_AGG_STREAMS_BASE, UI_AGG_STREAM_DEV_API, UI_AGG_STREAM_KINDS,
} from '../ui-aggregator-stream.mjs';
import { uiAggChooseGroup } from '../ui-aggregator-group.mjs';
import { callerIdentityGate } from '../dev-api/caller-identity.mjs';
import {
  encodeFrame, closeFrame, decodeFrames, handshakeResponse, OP_TEXT, OP_BINARY, OP_CLOSE,
} from '../dev-api/ws-frame.mjs';
import { socketAskSegment, socketAskOf } from '../socket-ask.mjs';
import { shapeOf } from '../call-counter.mjs';
import { chatSocketQuery } from '../chat-socket.mjs';
import { devApiSource, devApiAsSent } from './dev-api-shipped.mjs';
import { c5Share, C5_SCATTERED, C4B_DEV_API } from './c5-share.mjs';
import { step9Share, STEP9_SCATTERED } from './step9-share.mjs';
import { step10Share, STEP10_SCATTERED } from './step10-share.mjs';
import { step11Share, STEP11_SCATTERED } from './step11-share.mjs';
import { step12Share, STEP12_SCATTERED } from './step12-share.mjs';
import { step13Share, STEP13_SCATTERED } from './step13-share.mjs';
import { step14Share, STEP14_SCATTERED } from './step14-share.mjs';
import { step17Share, STEP17_SCATTERED } from './step17-share.mjs';
import { step21Share, STEP21_SCATTERED } from './step21-share.mjs';
import { livedevP0bShare, LIVEDEV_P0B_SCATTERED } from './livedev-p0b-share.mjs';
import { livedevP1Share, LIVEDEV_P1_SCATTERED } from './livedev-p1-share.mjs';
import { livedevP3Share, LIVEDEV_P3_SCATTERED } from './livedev-p3-share.mjs';
import { livedevP5aShare, LIVEDEV_P5A_SCATTERED } from './livedev-p5a-share.mjs';
import { livedevP5bShare, LIVEDEV_P5B_SCATTERED } from './livedev-p5b-share.mjs';
import { livedevP5cShare, LIVEDEV_P5C_SCATTERED } from './livedev-p5c-share.mjs';
import { afterP5bShare, AFTER_P5B_SCATTERED } from './after-p5b-share.mjs';
import { MU_P1 } from './multiuser-p1-share.mjs';
import { MU_P2 } from './multiuser-p2-share.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const PKG = path.join(here, '..');
const read = (file) => fs.readFileSync(path.join(PKG, file), 'utf8');
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const DAY = 86_400_000;
const NS = 'dev-system';
const SVC_NAME = `${ UI_AGG_NAME }.${ NS }.svc`;
const BASE = `/apis/${ UI_AGG_GROUP }/${ UI_AGG_VERSION }`;
const STREAMS = `${ BASE }/namespaces/${ NS }/streams`;
const AUTH_PATH = '/api/v1/namespaces/kube-system/configmaps/extension-apiserver-authentication';
const sha1 = (input) => crypto.createHash('sha1').update(input).digest('base64');
const generated = read('ui-aggregator-api.generated.ts');
const shipped = JSON.parse(generated.slice(generated.indexOf('= "') + 2, generated.lastIndexOf('";') + 1));

/** Wait for `check` to answer something truthy, or fail saying `what`. */
async function until(check, what, ms = 5_000) {
  const end = Date.now() + ms;

  for (;;) {
    const got = await check();

    if (got) {
      return got;
    }
    if (Date.now() > end) {
      assert.fail(`waited ${ ms } ms for ${ what }`);
    }
    await sleep(10);
  }
}

/** A function of a source, from its head to the brace that closes it at `indent`. */
function fnOf(text, head, indent = '') {
  const start = text.indexOf(head);

  assert.ok(start >= 0, `${ head } is there`);

  return text.slice(start, text.indexOf(`\n${ indent }}\n`, start) + indent.length + 3);
}

// ── Certificates and the front proxy, as in refactor-stepC4.test.mjs ────────────────────────────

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
const forgedProxy = makeClient(makeCa('k3s-request-header-ca'), 'system:auth-proxy');
const authData = {
  'requestheader-allowed-names':        '["system:auth-proxy"]',
  'requestheader-client-ca-file':       frontCa.pem,
  'requestheader-extra-headers-prefix': '["X-Remote-Extra-"]',
  'requestheader-group-headers':        '["X-Remote-Group"]',
  'requestheader-username-headers':     '["X-Remote-User"]',
};

/** The person, as kube-aggregator's SetAuthProxyHeaders forwards them (C1, read live): a line per group and extra value. */
const person = {
  'X-Remote-User':                 'user-abc12',
  'X-Remote-Group':                ['system:authenticated', 'system:cattle:authenticated'],
  'X-Remote-Extra-Principalid':    ['local://user-abc12', 'github_user://583231'],
  'X-Remote-Extra-Username':       'admin',
  'X-Remote-Extra-Requesthost':    'rancher.example.com',
  'X-Remote-Extra-Requesttokenid': 'token-abcde',
};
const personAsSent = {
  username: 'user-abc12',
  groups:   ['system:authenticated', 'system:cattle:authenticated'],
  extra:    {
    principalid: ['local://user-abc12', 'github_user://583231'], username: ['admin'], requesthost: ['rancher.example.com'], requesttokenid: ['token-abcde'],
  },
};
const forgedCaller = Buffer.from(JSON.stringify({ username: 'mallory', groups: ['system:masters'], extra: {} })).toString('base64url');

/** A review as the apiserver answers it, for tokens `token:<account>:<audience>:<n>` (refactor-stepC3.test.mjs). */
function reviewFake({ refuse = false } = {}) {
  return async(token, audience) => {
    const m = /^token:([^:]+:[^:]+:[^:]+:[^:]+):([^:]+):\d+$/.exec(token);

    if (refuse || !m || m[2] !== audience) {
      return { authenticated: false, error: 'invalid bearer token' };
    }

    return { authenticated: true, user: { username: m[1], groups: ['system:serviceaccounts'] }, audiences: [m[2]] };
  };
}

/** The process's apiserver client: the front proxy's settings, its TLS Secret, and minting its token. */
function fakeKube() {
  const objects = new Map([[AUTH_PATH, { kind: 'ConfigMap', data: authData, metadata: { resourceVersion: '1' } }]]);
  const minted = [];
  const fail = (status, message) => Object.assign(new Error(`${ status } ${ message }`), { status });

  async function kube(at, init = {}) {
    const method = init.method || 'GET';
    const body = init.body ? JSON.parse(init.body) : null;
    const token = /^\/api\/v1\/namespaces\/([^/]+)\/serviceaccounts\/([^/]+)\/token$/.exec(at);

    if (method === 'POST' && token) {
      minted.push(at);

      return { kind: 'TokenRequest', status: { token: `token:system:serviceaccount:${ token[1] }:${ token[2] }:${ body.spec.audiences[0] }:${ minted.length }`, expirationTimestamp: new Date(Date.now() + 3_600_000).toISOString() } };
    }
    if (method === 'GET') {
      if (!objects.has(at)) {
        throw fail(404, 'not found');
      }

      return structuredClone(objects.get(at));
    }
    if (method === 'POST') {
      objects.set(`${ at }/${ body.metadata.name }`, { ...body, metadata: { ...body.metadata, resourceVersion: '2' } });

      return body;
    }
    throw fail(405, 'not here');
  }

  return { kube, minted };
}

// ── dev-api: its upgrade gate as it ships, over the real caller-identity gate ────────────────────

/** dev-api's `upgradeCaller`, cut out of the shipped bundle and run over `gate`, counting into `counted`. */
function shippedUpgradeCaller(gate, counted) {
  const code = fnOf(devApiSource(), 'async function upgradeCaller(');

  // eslint-disable-next-line no-new-func
  return new Function('callerIdentity', 'inboundCalls', 'shapeOf', `${ code }\nreturn upgradeCaller;`)(gate, { count: (key) => counted.push(key) }, shapeOf);
}

/**
 * dev-api's port, as the aggregator meets it: every upgrade through the shipped gate, then a WebSocket
 * that answers each frame (a text frame `echo:<text>`, anything else as it came, unmasked as a server's
 * are); `/agents-api/stream` an event stream it writes to on demand. `dev.answer` makes the next upgrade
 * a plain answer instead (`{ status, body }`), as a dev-api without the route would give.
 */
async function fakeDevApi(t, { gate = callerIdentityGate({ review: reviewFake(), hash: (token) => `h:${ token }` }) } = {}) {
  const dev = {
    seen: [], counted: [], frames: [], sockets: [], streams: [], answer: null, closed: 0,
  };
  const upgradeCaller = shippedUpgradeCaller(gate, dev.counted);
  const server = http.createServer(async(req, res) => {
    const verdict = await gate.check(req.headers);

    dev.seen.push({
      url: req.url, headers: req.headers, caller: verdict.caller || null, upgrade: false,
    });
    if (!verdict.ok) {
      res.writeHead(verdict.status, { 'content-type': 'application/json' });

      return res.end(JSON.stringify({ error: verdict.reason, callerRefused: true }));
    }
    if (req.url.startsWith('/agents-api/stream?')) {
      res.writeHead(200, { 'content-type': 'text/event-stream', 'x-state-api': '3', 'cache-control': 'no-store' });
      res.write(': open\n\n');
      dev.streams.push(res);
      res.on('close', () => {
        dev.closed += 1;
      });

      return;
    }
    res.writeHead(404, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ error: 'No such path.' }));
  });

  server.on('upgrade', async(req, socket, head) => {
    const url = new URL(req.url, 'http://dev-api');

    socket.on('error', () => {});
    if (!(await upgradeCaller(req, socket, url))) {
      return;
    }
    dev.seen.push({
      url: req.url, headers: req.headers, caller: req.devCaller || null, upgrade: true,
    });
    if (dev.answer) {
      const text = JSON.stringify(dev.answer.body);

      socket.end(`HTTP/1.1 ${ dev.answer.status } X\r\ncontent-type: application/json\r\ncontent-length: ${ Buffer.byteLength(text) }\r\n\r\n${ text }`);

      return;
    }
    const protocol = String(req.headers['sec-websocket-protocol'] || '').split(',')[0].trim();
    let buffer = head?.length ? Buffer.from(head) : Buffer.alloc(0);

    dev.sockets.push(socket);
    socket.setNoDelay(true);
    socket.write(handshakeResponse(req.headers['sec-websocket-key'], sha1, protocol ? { 'Sec-WebSocket-Protocol': protocol } : {}));
    socket.on('data', (chunk) => {
      const { frames, rest } = decodeFrames(Buffer.concat([buffer, chunk]));

      buffer = Buffer.from(rest);
      for (const frame of frames) {
        dev.frames.push(frame);
        if (frame.opcode === OP_CLOSE) {
          socket.end(closeFrame(1000, 'bye'));
        } else {
          socket.write(encodeFrame(frame.opcode, frame.opcode === OP_TEXT ? Buffer.from(`echo:${ frame.payload }`) : frame.payload));
        }
      }
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => {
    for (const socket of dev.sockets) {
      socket.destroy();
    }
    for (const res of dev.streams) {
      res.destroy();
    }
    server.closeAllConnections();
    server.close();
  });
  dev.url = `http://127.0.0.1:${ server.address().port }`;

  return dev;
}

/** The service, serving, opening dev-api's streams at `devApiUrl`. */
async function serving(t, { devApiUrl, kube = fakeKube(), devApi } = {}) {
  const lines = [];
  const client = devApi === undefined ? uiAggDevApiClient({ kube: kube.kube, url: devApiUrl }) : devApi;
  const agg = uiAggregator({
    kube: kube.kube, log: (line) => lines.push(line), port: 0, host: '127.0.0.1', version: '0.3.792', devApi: client,
  });

  await agg.tick();
  const state = agg.status();

  assert.equal(state.serving, true, state.lastError);
  t.after(() => agg.stop());

  return {
    agg, port: state.port, ca: Buffer.from(state.caBundle, 'base64').toString('utf8'), lines, kube, devApi: client,
  };
}

/** Headers as the apiserver forwards them: its own front proxy's for the person, nothing the client said about who. */
function forwarded(headers, as) {
  const out = {};

  for (const [name, value] of Object.entries(headers)) {
    if (!/^(x-remote-|authorization$|impersonate-)/i.test(name)) {
      out[name] = value;
    }
  }

  return { ...out, ...as };
}

/** Header lines for a raw request: a list is one line per value, as Go's Header.Add writes them. */
const headerLines = (headers) => Object.entries(headers).flatMap(([name, value]) => [].concat(value).map((one) => `${ name }: ${ one }`));

/**
 * The apiserver in front of the aggregator, for a real WebSocket client: an upgrade is dialled directly
 * with the front proxy's certificate and the person's headers set ahead (kube-aggregator's
 * handler_proxy.go, 1.36: "the upgrade path ... does NOT use the proxyRoundTripper ... so we have to
 * attach the correct user headers to the request ahead of time"), and then the bytes are piped both
 * ways, the answer as it came (apimachinery's upgradeaware.go, tryUpgrade). A plain request goes as the
 * round tripper sends it, the answer streamed back.
 */
async function fakeApiserver(t, agg, { client = proxy, as = person } = {}) {
  const front = http.createServer((req, res) => {
    const up = https.request({
      host: '127.0.0.1', port: agg.port, path: req.url, method: req.method, ca: agg.ca, servername: SVC_NAME, agent: false, headers: forwarded(req.headers, as), ...(client || {}),
    }, (answer) => {
      res.writeHead(answer.statusCode, answer.headers);
      res.flushHeaders();
      answer.pipe(res);
    });

    up.on('error', () => res.destroy());
    res.on('close', () => up.destroy());
    req.pipe(up);
  });

  front.on('upgrade', (req, socket, head) => {
    socket.on('error', () => {});
    const up = tls.connect({
      host: '127.0.0.1', port: agg.port, ca: agg.ca, servername: SVC_NAME, ...(client || {}),
    }, () => {
      up.setNoDelay(true);
      up.write(`GET ${ req.url } HTTP/1.1\r\n${ headerLines(forwarded(req.headers, as)).join('\r\n') }\r\n\r\n`);
      if (head?.length) {
        up.write(head);
      }
      up.pipe(socket);
      socket.pipe(up);
    });

    up.on('error', () => socket.destroy());
    up.on('close', () => socket.destroy());
    socket.on('close', () => up.destroy());
  });
  await new Promise((resolve) => front.listen(0, '127.0.0.1', resolve));
  t.after(() => {
    front.closeAllConnections();
    front.close();
  });

  return { port: front.address().port, url: (at) => `ws://127.0.0.1:${ front.address().port }${ at }` };
}

/** A real WebSocket client (Node's), with what it heard and how it closed. */
function socketClient(url, { protocols = [], headers = {} } = {}) {
  const ws = new WebSocket(url, { protocols, headers });
  const it = {
    ws, heard: [], opened: false, closed: null, protocol: '',
  };

  ws.binaryType = 'arraybuffer';
  ws.onopen = () => {
    it.opened = true;
    it.protocol = ws.protocol;
  };
  ws.onmessage = (event) => it.heard.push(typeof event.data === 'string' ? event.data : Buffer.from(event.data));
  ws.onclose = (event) => {
    it.closed = { code: event.code, reason: event.reason };
  };
  ws.onerror = () => {};

  return it;
}

/**
 * One upgrade sent straight to the aggregator over TLS, as the apiserver would send it: its status, and
 * the body of a refusal. `client` is the certificate presented (none for null).
 */
function upgradeTo(agg, at, {
  client = proxy, headers = person, upgrade = 'websocket', method = 'GET',
} = {}) {
  return new Promise((resolve, reject) => {
    const req = https.request({
      host:       '127.0.0.1',
      port:       agg.port,
      path:       at,
      method,
      ca:         agg.ca,
      servername: SVC_NAME,
      agent:      false,
      headers:    {
        connection: 'Upgrade', upgrade, 'sec-websocket-key': crypto.randomBytes(16).toString('base64'), 'sec-websocket-version': '13', ...headers,
      },
      ...(client || {}),
    });

    req.on('upgrade', (res, socket) => {
      socket.destroy();
      resolve({ status: 101, headers: res.headers });
    });
    req.on('response', (res) => {
      let text = '';

      res.on('data', (chunk) => {
        text += chunk;
      });
      res.on('end', () => resolve({ status: res.statusCode, body: JSON.parse(text || 'null') }));
    });
    req.on('error', reject);
    req.end();
  });
}

/** One plain request straight to the aggregator over TLS: status, headers and body. */
function plainTo(agg, at, { client = proxy, headers = person, method = 'GET' } = {}) {
  return new Promise((resolve, reject) => {
    const req = https.request({
      host: '127.0.0.1', port: agg.port, path: at, method, ca: agg.ca, servername: SVC_NAME, agent: false, headers, ...(client || {}),
    }, (res) => {
      let text = '';

      res.on('data', (chunk) => {
        text += chunk;
      });
      res.on('end', () => {
        let body = text;

        try {
          body = JSON.parse(text);
        } catch {
          body = text;
        }
        resolve({ status: res.statusCode, headers: res.headers, body });
      });
    });

    req.on('error', reject);
    req.end();
  });
}

const decodeCaller = (value) => JSON.parse(Buffer.from(String(value), 'base64url').toString('utf8'));
const terminalAsk = socketAskSegment('mode=shell&cols=120&rows=40');
const terminalRoute = `/conversations/p-ws-1/terminal/${ terminalAsk }`;
const chatQuery = chatSocketQuery({
  off: 5, soff: 0, sub: '', proj: '-workspaces-ws-dashboard', home: '/workspace/.home', cli: 'claude',
});
const chatRoute = `/conversations/p-ws-1/chat/${ socketAskSegment(chatQuery) }`;

// ── Discovery ───────────────────────────────────────────────────────────────────────────────────

test('discovery: streams is a parent with its kind and no verbs, streams/proxy says get alone, last; nothing a sweeping controller asks for', async(t) => {
  const list = uiAggResourceList();
  const byName = Object.fromEntries(list.resources.map((r) => [r.name, r]));

  // After C4b's writes (agentcredentials went in P3.13) and, since multi-user P1.7, installationvalues (multiuser-p1-values-page.test.mjs).
  assert.deepEqual(list.resources.slice(11), [
    {
      name: 'streams', singularName: 'stream', namespaced: true, kind: 'Stream', verbs: [],
    },
    {
      name: 'streams/proxy', singularName: '', namespaced: true, kind: 'StreamProxyOptions', verbs: ['get'],
    },
  ]);
  assert.equal(list.resources.length, 13);
  // The garbage collector and quota need list and watch, the namespace controller delete; none here.
  for (const r of [byName.streams, byName['streams/proxy']]) {
    assert.ok(!r.verbs.some((v) => ['list', 'watch', 'delete', 'deletecollection', 'create'].includes(v)), r.name);
  }
  // Over the wire, as the APIService's availability check reads it, with a dev-api that must not be asked.
  const devApi = {
    get: async() => assert.fail('discovery asked dev-api'), write: async() => assert.fail('discovery wrote'), open: async() => assert.fail('discovery opened a stream'), report: () => ({}),
  };
  const agg = await serving(t, { devApi });
  const availability = await plainTo(agg, BASE, { headers: { 'X-Remote-User': 'system:kube-aggregator', 'X-Remote-Group': 'system:masters' } });

  assert.equal(availability.status, 200);
  assert.deepEqual(availability.body, uiAggResourceList());
});

// ── The path form ───────────────────────────────────────────────────────────────────────────────

test('the path: streams/<kind>/proxy then dev-api\'s own route, each kind its one route, the ask in the path', () => {
  assert.deepEqual(Object.keys(UI_AGG_STREAM_ROUTES), ['hub', 'chat', 'terminal', 'agents']);
  assert.deepEqual(UI_AGG_STREAM_KINDS, Object.keys(UI_AGG_STREAM_ROUTES), 'the page opens the kinds the process serves');
  assert.deepEqual(uiAggStreamTarget(`${ STREAMS }/terminal/proxy${ terminalRoute }`), { namespace: NS, kind: 'terminal', path: terminalRoute });
  assert.deepEqual(uiAggStreamTarget(`${ STREAMS }/hub/proxy/events`), { namespace: NS, kind: 'hub', path: '/events' });
  assert.equal(uiAggStreamTarget(`${ BASE }/namespaces/${ NS }/devapis/hub/proxy/events`), null);
  assert.equal(uiAggStreamTarget(`${ STREAMS }/hub`), null, 'the parent is no stream');
  assert.equal(uiAggStreamShown({ path: terminalRoute }), '/conversations/p-ws-1/terminal', 'the log names no ask');

  const ok = (kind, route, upgrade = 'websocket') => uiAggStreamRefusal({ target: { namespace: NS, kind, path: route }, method: 'GET', upgrade });
  const refused = (kind, route, over = {}) => {
    const answer = uiAggStreamRefusal({
      target: { namespace: NS, kind, path: route }, method: 'GET', upgrade: 'websocket', ...over,
    });

    return answer ? [answer.status, answer.body.reason] : null;
  };

  // The four the page opens.
  assert.equal(ok('hub', '/events'), null);
  assert.equal(ok('chat', chatRoute), null);
  assert.equal(ok('terminal', terminalRoute), null);
  assert.equal(ok('terminal', '/conversations/agent_pr-9-3/terminal'), null, 'an ask is optional, as dev-api\'s route has it');
  assert.equal(ok('agents', '/agents-api/stream', ''), null);
  // Refused before dev-api is asked, and never a 503 or a 404 but for what is not here.
  assert.deepEqual(refused('terminal', chatRoute), [404, 'NotFound'], 'a chat under the terminal\'s name');
  assert.deepEqual(refused('chat', terminalRoute), [404, 'NotFound']);
  assert.deepEqual(refused('hub', '/events/stream'), [404, 'NotFound'], 'the hub\'s event stream stays on dev-api\'s road');
  assert.deepEqual(refused('terminal', '/conversations/../terminal'), [404, 'NotFound']);
  assert.deepEqual(refused('terminal', '/conversations/p-ws-1/terminal/a?b'), [404, 'NotFound'], 'an ask is base64url and nothing else');
  assert.deepEqual(refused('agents', '/agents-api/chat', { upgrade: '' }), [404, 'NotFound'], 'the agents\' other routes are reads, not streams');
  assert.deepEqual(refused('exec', '/events'), [404, 'NotFound']);
  assert.deepEqual(refused('__proto__', '/events'), [404, 'NotFound']);
  assert.deepEqual(uiAggStreamRefusal({ target: { namespace: 'default', kind: 'hub', path: '/events' }, method: 'GET', upgrade: 'websocket' }).status, 404);
  assert.deepEqual(refused('hub', '/events', { method: 'POST' }), [405, 'MethodNotAllowed']);
  assert.deepEqual(refused('hub', '/events', { upgrade: '' }), [426, 'UpgradeRequired'], 'the page\'s question after a refused open');
  assert.deepEqual(refused('terminal', terminalRoute, { upgrade: 'SPDY/3.1' }), [400, 'BadRequest'], 'WebSockets only');
  assert.deepEqual(refused('agents', '/agents-api/stream', { upgrade: 'websocket' }), [400, 'BadRequest']);
  assert.deepEqual(refused('hub', '/events', { devApi: null }), [503, 'ServiceUnavailable']);

  // Every page URL is one of these, with no query on a socket's, and its ask comes back whole.
  for (const [kind, route, upgrade] of [['hub', '/events', 'websocket'], ['chat', chatRoute, 'websocket'], ['terminal', terminalRoute, 'websocket'], ['agents', '/agents-api/stream?watch=sessions', '']]) {
    const url = new URL(uiAggStreamUrl(kind, route, 'ui-aggregator-api', 'wss://rancher.example'));
    const target = uiAggStreamTarget(url.pathname.replace(/^\/k8s\/clusters\/local/, ''));

    assert.ok(target, url.href);
    assert.equal(uiAggStreamRefusal({ target, method: 'GET', upgrade }), null, url.href);
    if (upgrade) {
      assert.equal(url.search, '', 'a socket carries no query: an upgrade loses it on the service proxy\'s road');
    }
  }
  assert.equal(socketAskOf(uiAggStreamUrl('chat', chatRoute).split('/').pop()).toString(), chatQuery, 'the ask survives in the path');
});

// ── End to end: the pass-through ────────────────────────────────────────────────────────────────

test('end to end: a terminal through the apiserver and the aggregator to dev-api, bytes both ways untouched, the protocol, the person, Nagle off', async(t) => {
  const dev = await fakeDevApi(t);
  const agg = await serving(t, { devApiUrl: dev.url });
  const api = await fakeApiserver(t, agg);
  // What a page could forge: dev-api's caller header and a bearer token. The apiserver drops the
  // second; the first it passes on, and the aggregator never does.
  const page = socketClient(api.url(`${ STREAMS }/terminal/proxy${ terminalRoute }`), { protocols: ['base64.channel.k8s.io'], headers: { 'x-dev-caller': forgedCaller, authorization: 'Bearer forged' } });

  await until(() => page.opened, 'the terminal to open');
  assert.equal(page.protocol, 'base64.channel.k8s.io', 'dev-api\'s answer as it came: its protocol');
  const [opened] = dev.seen.filter((s) => s.upgrade);

  assert.equal(opened.url, terminalRoute, 'dev-api\'s own route, the ask in its path, no query');
  assert.deepEqual(opened.caller, { ...personAsSent, via: 'ui-aggregator-api' }, 'the front proxy\'s person, believed by dev-api\'s gate');
  assert.deepEqual(decodeCaller(opened.headers['x-dev-caller']), personAsSent, 'not the forged header');
  assert.match(opened.headers.authorization, /^Bearer token:system:serviceaccount:dev-system:ui-aggregator-api:dev-api:\d+$/, 'the token minted for dev-api');
  assert.deepEqual(Object.keys(opened.headers).filter((h) => /^(x-remote|impersonate|cookie|origin)/.test(h)), [], 'nothing else of the request');
  assert.deepEqual(dev.counted, ['ui-aggregator-api:GET /conversations/{name}/terminal'], 'counted without its ask');

  // Text, binary with every byte value, and one past 64 KiB: each comes back exactly.
  const every = Buffer.from(Array.from({ length: 256 }, (_, i) => i));
  const large = crypto.randomBytes(70_000);

  page.ws.send('0aGVsbG8=');
  page.ws.send(every);
  page.ws.send(large);
  await until(() => page.heard.length === 3, 'three frames back');
  assert.equal(page.heard[0], 'echo:0aGVsbG8=');
  assert.ok(Buffer.compare(page.heard[1], every) === 0, 'binary as it went');
  assert.ok(Buffer.compare(page.heard[2], large) === 0, 'a frame with a 64-bit length as it went');
  assert.deepEqual(dev.frames.map((f) => f.opcode), [OP_TEXT, OP_BINARY, OP_BINARY]);

  const state = agg.agg.status();

  assert.deepEqual([state.streams.opened, state.streams.open, state.streams.byKind, state.streams.byStatus], [1, 1, { terminal: 1 }, { 101: 1 }]);
  assert.doesNotMatch(JSON.stringify(state), /user-abc12|mallory/, '/status names no one');
  assert.ok(agg.lines.some((l) => /^for user-abc12: terminal stream \/conversations\/p-ws-1\/terminal answered 101 in \d+ ms$/.test(l)), agg.lines.join('\n'));
  assert.ok(!agg.lines.some((l) => l.includes(terminalAsk)), 'the ask is in no log line');

  // The page closes: its close frame reaches dev-api, dev-api's answer reaches the page, both ends go.
  page.ws.close(1000, 'done');
  await until(() => page.closed, 'the close');
  assert.equal(page.closed.code, 1000);
  assert.equal(page.closed.reason, 'bye', 'dev-api\'s close frame, as it sent it');
  assert.equal(dev.frames.at(-1).opcode, OP_CLOSE);
  await until(() => agg.agg.status().streams.open === 0, 'the stream counted closed');

  // Nagle off on both of the aggregator's connections, as dev-api's own relay has it.
  assert.match(fnOf(shipped, 'async function uiAggStreamUpgrade('), /socket\.setNoDelay\(true\);[\s\S]*up\.setNoDelay\(true\);/);
  assert.match(fnOf(shipped, '  async function open(', '  '), /socket\.setNoDelay\(true\);/);
});

test('end to end: dev-api closing reaches the page with its code; dev-api going away ends the page\'s socket; a chat and the hub the same way', async(t) => {
  const dev = await fakeDevApi(t);
  const agg = await serving(t, { devApiUrl: dev.url });
  const api = await fakeApiserver(t, agg);
  const chat = socketClient(api.url(`${ STREAMS }/chat/proxy${ chatRoute }`));

  await until(() => chat.opened, 'the chat');
  chat.ws.send('{"ask":1,"sub":""}');
  await until(() => chat.heard.length, 'the echo');
  assert.equal(chat.heard[0], 'echo:{"ask":1,"sub":""}');
  dev.sockets[0].end(closeFrame(4000, 'agents-api went'));
  await until(() => chat.closed, 'the close');
  assert.deepEqual(chat.closed, { code: 4000, reason: 'agents-api went' }, 'a close dev-api sent, as it sent it');

  const hub = socketClient(api.url(`${ STREAMS }/hub/proxy/events`));

  await until(() => hub.opened, 'the hub');
  assert.equal(dev.seen.filter((s) => s.upgrade).at(-1).url, '/events');
  // A dev-api rollout: its socket goes without a word, and the page's goes with it.
  dev.sockets[1].destroy();
  await until(() => hub.closed, 'the hub\'s close');
  assert.equal(hub.closed.code, 1006, 'gone, which the page reconnects');
  await until(() => agg.agg.status().streams.open === 0, 'nothing left open');
  assert.deepEqual(agg.agg.status().streams.byKind, { chat: 1, hub: 1 });
});

test('end to end: who may open one - no front proxy, a forged one, a refused caller - and nothing reaches dev-api', async(t) => {
  const dev = await fakeDevApi(t);
  const agg = await serving(t, { devApiUrl: dev.url });
  const at = `${ STREAMS }/terminal/proxy${ terminalRoute }`;

  assert.equal((await upgradeTo(agg, at, { client: null })).status, 401, 'no certificate: the apiserver\'s services proxy');
  assert.match((await upgradeTo(agg, at, { client: null })).body.message, /no client certificate/);
  assert.equal((await upgradeTo(agg, at, { client: forgedProxy })).status, 401, 'another CA\'s');
  assert.equal((await upgradeTo(agg, at, { headers: {} })).status, 401, 'no user named');
  assert.equal(dev.seen.length, 0, 'dev-api was never asked');
  assert.ok(agg.agg.status().refused['no-certificate'] >= 2);

  // The gate refuses the aggregator's account (its review not allowed yet in a rollout): a 503, which
  // the page reads as "nothing was opened", and the token is minted afresh after a 401.
  const refusing = await fakeDevApi(t, { gate: callerIdentityGate({ review: reviewFake({ refuse: true }), hash: (token) => `h:${ token }` }) });
  const agg2 = await serving(t, { devApiUrl: refusing.url });
  const refused = await upgradeTo(agg2, at);

  assert.equal(refused.status, 503);
  assert.match(refused.body.message, /dev-api would not take the caller from ui-aggregator-api, so it opened no stream/);
  assert.equal(refused.body[UI_AGG_ANSWERED_BY], undefined, 'not marked: nothing ran');
  assert.equal(agg2.devApi.report().tokenHeld, false, 'a 401 drops the token');
  assert.deepEqual(refusing.counted, ['refused:GET /conversations/{name}/terminal']);
  assert.equal(refusing.seen.length, 0, 'no route ran');
});

test('end to end: what comes back when there is no stream - dev-api\'s own refusal marked, unreachable a 503, not upgraded a 502, a plain GET a 426', async(t) => {
  const dev = await fakeDevApi(t);
  const agg = await serving(t, { devApiUrl: dev.url });
  const at = `${ STREAMS }/chat/proxy${ chatRoute }`;

  // A dev-api from before a route: its own 404, marked, so the page shows it rather than falling back.
  dev.answer = { status: 404, body: { error: 'No such path.' } };
  const old = await upgradeTo(agg, at);

  assert.deepEqual([old.status, old.body.error, old.body[UI_AGG_ANSWERED_BY]], [404, 'No such path.', 'dev-api']);
  dev.answer = { status: 200, body: { ok: true } };
  assert.equal((await upgradeTo(agg, at)).status, 502, 'answered and not upgraded');
  dev.answer = null;

  // The page's question after a refused open, answered here without dev-api.
  const asked = dev.seen.length;
  const probe = await plainTo(agg, at);

  assert.deepEqual([probe.status, probe.body.reason], [426, 'UpgradeRequired']);
  assert.equal((await plainTo(agg, at, { method: 'POST' })).status, 405);
  assert.equal(dev.seen.length, asked, 'dev-api not asked for either');
  // Paths that are not streams, as upgrades: 404 here, before dev-api.
  assert.equal((await upgradeTo(agg, `${ BASE }/namespaces/${ NS }/devapis/conversations/proxy/refresh`)).status, 404);
  assert.equal((await upgradeTo(agg, `${ STREAMS }/terminal/proxy${ chatRoute }`)).status, 404);
  assert.equal((await upgradeTo(agg, `${ BASE }/namespaces/default/streams/hub/proxy/events`)).status, 404);
  assert.equal((await upgradeTo(agg, `${ STREAMS }/terminal/proxy${ terminalRoute }`, { upgrade: 'SPDY/3.1' })).status, 400);
  assert.equal(dev.seen.length, asked);

  // dev-api not there at all: never reached, a 503 saying nothing was opened.
  const gone = await serving(t, { devApiUrl: 'http://127.0.0.1:1' });
  const unreachable = await upgradeTo(gone, at);

  assert.equal(unreachable.status, 503);
  assert.match(unreachable.body.message, /dev-api could not be reached for .* so no stream was opened/);
  assert.deepEqual(gone.agg.status().streams.byStatus, { 503: 1 });
});

test('end to end: the agents\' event stream passed on as it arrives, its query and version kept, and let go when the page goes', async(t) => {
  const dev = await fakeDevApi(t);
  const agg = await serving(t, { devApiUrl: dev.url });
  const api = await fakeApiserver(t, agg);
  const stop = new AbortController();
  const response = await fetch(`http://127.0.0.1:${ api.port }${ STREAMS }/agents/proxy/agents-api/stream?watch=sessions%2Csessions%3Aws`, { headers: { accept: 'text/event-stream' }, signal: stop.signal });

  assert.equal(response.status, 200);
  assert.equal(response.headers.get('content-type'), 'text/event-stream');
  assert.equal(response.headers.get('x-state-api'), '3', 'the version the page checks, passed on');
  const reader = response.body.getReader();
  const first = new TextDecoder().decode((await reader.read()).value);

  assert.equal(first, ': open\n\n', 'the first bytes before the stream ends');
  const [asked] = dev.seen;

  assert.equal(asked.url, '/agents-api/stream?watch=sessions%2Csessions%3Aws', 'its query arrives: a plain GET\'s does');
  assert.deepEqual(asked.caller, { ...personAsSent, via: 'ui-aggregator-api' });
  dev.streams[0].write('data: {"name":"sessions","ok":true}\n\n');
  assert.equal(new TextDecoder().decode((await reader.read()).value), 'data: {"name":"sessions","ok":true}\n\n', 'a frame as dev-api wrote it');
  stop.abort();
  await until(() => dev.closed === 1, 'dev-api to be let go');
  assert.deepEqual(agg.agg.status().streams.byKind, { agents: 1 });
  assert.deepEqual(agg.agg.status().streams.byStatus, { 200: 1 });
});

// ── Readiness ───────────────────────────────────────────────────────────────────────────────────

test('readiness never depends on dev-api: with dev-api gone, /readyz, discovery and whoami answer and only the streams fail', async(t) => {
  const kube = fakeKube();
  const client = uiAggDevApiClient({ kube: kube.kube, url: 'http://127.0.0.1:1' });
  const asked = [];
  const devApi = {
    ...client,
    open: (...args) => {
      asked.push('open');

      return client.open(...args);
    },
    get: (...args) => {
      asked.push('get');

      return client.get(...args);
    },
  };
  const agg = await serving(t, { kube, devApi });

  await agg.agg.tick();
  assert.deepEqual(asked, [], 'the clock asks dev-api nothing');
  const ready = await plainTo(agg, '/readyz', { client: null, headers: {} });

  assert.deepEqual([ready.status, ready.body], [200, { ready: true, why: '' }]);
  assert.equal((await plainTo(agg, BASE)).status, 200);
  assert.equal((await plainTo(agg, `${ BASE }/whoami`)).status, 200);
  assert.deepEqual(asked, [], 'nor readiness, discovery or whoami');
  assert.equal((await upgradeTo(agg, `${ STREAMS }/hub/proxy/events`)).status, 503);
  assert.equal((await plainTo(agg, `${ STREAMS }/agents/proxy/agents-api/stream?watch=sessions`)).status, 503);
  assert.deepEqual(asked, ['open', 'open']);
  assert.equal((await plainTo(agg, '/readyz', { client: null, headers: {} })).status, 200, 'and still Ready');

  // In the source: readiness, the clock, the TLS sync and the listener name no stream and no dev-api.
  const aggregator = read('ui-aggregator-api/aggregator.mjs');

  for (const head of ['  async function run(', '  function tick(', '  async function syncTls(', '  function readiness(', '  function nextTickMs(']) {
    assert.doesNotMatch(fnOf(aggregator, head, '  '), /devApi|[Ss]tream/, head);
  }
  assert.doesNotMatch(fnOf(aggregator, '  async function listen(', '  '), /devApi/);
  assert.match(fnOf(aggregator, '  async function listen(', '  '), /created\.on\('upgrade', upgrade\);/);
});

// ── dev-api ─────────────────────────────────────────────────────────────────────────────────────

test('dev-api: every upgrade meets the gate first; a claim of nobody is served as before; a person the aggregator vouched for is never a workspace pod', async() => {
  const counted = [];
  const reviews = [];
  const gate = callerIdentityGate({
    review: async(token, audience) => {
      reviews.push(audience);

      return reviewFake()(token, audience);
    },
    hash: (token) => `h:${ token }`,
  });
  const upgradeCaller = shippedUpgradeCaller(gate, counted);
  const socket = () => ({
    ended: '', end(text) {
      this.ended = text;
    },
  });
  const url = (at) => new URL(at, 'http://dev-api');
  const token = 'token:system:serviceaccount:dev-system:ui-aggregator-api:dev-api:1';
  const claim = Buffer.from(JSON.stringify(personAsSent)).toString('base64url');

  // Through the aggregator: believed, put on the request, counted by its route without the ask.
  const believed = { headers: { authorization: `Bearer ${ token }`, 'x-dev-caller': claim } };

  assert.equal(await upgradeCaller(believed, socket(), url(chatRoute)), true);
  assert.deepEqual(believed.devCaller, { ...personAsSent, via: 'ui-aggregator-api' });
  // By the service proxy, claiming nobody: served as every socket was.
  const direct = { headers: {} };

  assert.equal(await upgradeCaller(direct, socket(), url('/events')), true);
  assert.equal(direct.devCaller, null);
  // A claim it cannot prove: answered with why, marked as the gate's, and no further.
  const forged = socket();

  assert.equal(await upgradeCaller({ headers: { 'x-dev-caller': claim } }, forged, url(terminalRoute)), false);
  assert.match(forged.ended, /^HTTP\/1\.1 401 Refused\r\ncontent-type: application\/json\r\ncontent-length: \d+\r\nconnection: close\r\n\r\n\{"error":".*","callerRefused":true\}$/);
  assert.deepEqual(counted, ['ui-aggregator-api:GET /conversations/{name}/chat', 'direct:GET /events', 'refused:GET /conversations/{name}/terminal']);
  assert.deepEqual(reviews, ['dev-api'], 'one review, held for the next');

  // The dispatcher: the gate before any route, the socket's errors caught while it asks.
  const src = devApiSource();
  const dispatcher = src.slice(src.indexOf("server.on('upgrade', async (req, socket, head) => {"), src.indexOf('\n});\n', src.indexOf("server.on('upgrade', async")));

  assert.match(dispatcher, /^server\.on\('upgrade', async \(req, socket, head\) => \{\n {2}const url = new URL\(req\.url, 'http:\/\/dev-api'\);\n {2}socket\.on\('error', \(\) => \{\}\);\n {2}if \(!await upgradeCaller\(req, socket, url\)\) \{\n {4}return;\n {2}\}\n {2}const wantsEvents/);

  // callerOf: a vouched person is nobody's workspace, before any lookup by address (the aggregator's
  // pod is in dev-system, which the lookup read as a workspace "system": C4a's rancher-token hand-over
  // was refused for it).
  const callerOf = fnOf(src, 'async function callerOf(');
  // eslint-disable-next-line no-new-func
  const run = new Function('k8s', 'callerByIp', 'INSTANCES', `${ callerOf }\nreturn callerOf;`)(() => assert.fail('no lookup'), new Map(), '/x');

  assert.deepEqual(await run({ devCaller: { username: 'user-abc12' }, socket: { remoteAddress: '10.42.0.9' } }), {
    owner: '', repo: '', workspace: '', rancherUrl: '',
  });
});

// ── The page: the two roads, and the question after a refused open ─────────────────────────────

test('the page: a stream\'s address on each road ends in the same route of dev-api\'s', () => {
  assert.equal(UI_AGG_STREAMS_BASE, `/k8s/clusters/local/apis/${ UI_AGG_GROUP }/v1alpha1/namespaces/dev-system/streams`);
  assert.equal(UI_AGG_STREAM_DEV_API, '/k8s/clusters/local/api/v1/namespaces/dev-system/services/http:dev-api:8080/proxy');
  assert.equal(uiAggStreamUrl('hub', '/events', 'ui-aggregator-api', 'wss://h'), `wss://h${ UI_AGG_STREAMS_BASE }/hub/proxy/events`);
  assert.equal(uiAggStreamUrl('hub', '/events', 'dev-api', 'wss://h'), `wss://h${ UI_AGG_STREAM_DEV_API }/events`);
  assert.equal(uiAggStreamUrl('agents', '/agents-api/stream?watch=sessions'), `${ UI_AGG_STREAMS_BASE }/agents/proxy/agents-api/stream?watch=sessions`);
  assert.throws(() => uiAggStreamUrl('exec', '/x'), /is not a stream the page opens/);
});

test('the page: what the question after a refused open says - only an unmarked 404 or 503 is an absent aggregator', async() => {
  const answer = (status, body = null, statusText = '') => uiAggStreamAnswer(new Response(body === null ? '' : typeof body === 'string' ? body : JSON.stringify(body), { status, statusText }));

  // Absent: the group not served (the apiserver's NotFound), an older pod that does not know streams, the APIService unavailable.
  assert.deepEqual(await answer(404, { kind: 'Status', code: 404, message: 'the server could not find the requested resource' }), { absent: true, status: 404, why: 'ui-aggregator-api answered 404: the server could not find the requested resource' });
  assert.equal((await answer(503, 'service unavailable\n')).absent, true, 'kube-aggregator\'s text 503');
  // Not absent: it is there (426), the person may not (403), dev-api's or the apiserver's own answers.
  assert.equal((await answer(426, { reason: 'UpgradeRequired' })).absent, false);
  assert.equal((await answer(403, { message: 'forbidden' })).absent, false);
  assert.equal((await answer(404, { error: 'No such path.', [UI_AGG_ANSWERED_BY]: 'dev-api' })).absent, false);
  assert.equal((await answer(503, { message: 'x', [UI_AGG_ANSWERED_BY]: 'apiserver' })).absent, false);
  assert.equal((await answer(200)).absent, false);
  // The probe asks the socket's path on the page's own origin, and a network error is not absence.
  const asked = [];
  const probe = await uiAggStreamProbe(`wss://rancher.example${ UI_AGG_STREAMS_BASE }/hub/proxy/events`, {
    fetch: async(at, init) => {
      asked.push([at, init.headers.accept]);

      return new Response('', { status: 503 });
    },
  });

  assert.deepEqual(asked, [[`${ UI_AGG_STREAMS_BASE }/hub/proxy/events`, 'application/json']]);
  assert.equal(probe.absent, true);
  assert.deepEqual(await uiAggStreamProbe('wss://h/x', { fetch: async() => { throw new TypeError('Failed to fetch'); } }), { absent: false, status: 0, why: 'the road through ui-aggregator-api could not be asked about: Failed to fetch' });
});

/** A fake WebSocket for the page's code: every one made, and nothing opened until the test says. */
function fakeSockets() {
  const made = [];

  class FakeSocket {
    constructor(url) {
      this.url = String(url);
      this.sent = [];
      this.readyState = 0;
      made.push(this);
    }

    open() {
      this.readyState = 1;
      this.onopen?.();
    }

    send(text) {
      this.sent.push(text);
    }

    close() {
      if (this.readyState !== 3) {
        this.readyState = 3;
        this.onclose?.({ code: 1006 });
      }
    }
  }

  return { FakeSocket, made };
}

/** events.ts as it ships, over stubs for the page's API and the real road module, loaded fresh for each `name`. */
async function hubModule(name) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'step-c5-hub-'));
  const real = (file) => pathToFileURL(path.join(PKG, file)).href;

  fs.writeFileSync(path.join(dir, 'page-calls.mjs'), 'export function countPageCall() {}\nexport function notePageStream(note) { globalThis.c5Hub.notes.push(note); }\n');
  fs.writeFileSync(path.join(dir, 'api.mjs'), 'export const clusterBase = (c) => `/k8s/clusters/${ c }`;\nexport const DEV_API = \'/k8s/clusters/local/api/v1/namespaces/dev-system/services/http:dev-api:8080/proxy\';\nexport const devApiLoadUrl = (url) => url;\nexport async function devFetch() { return {}; }\nexport const readRegistrarDoc = async() => ({});\nexport const readWorkspaceStatusDoc = async() => ({});\n');
  fs.writeFileSync(path.join(dir, 'dev-log.mjs'), 'export function note(line) { globalThis.c5Hub.log.push(line); }\n');
  fs.writeFileSync(path.join(dir, 'admin-hold.mjs'), `${ read('admin-hold.mjs') }\n// An administrator's page: the shell has answered.\ntakeAdminAnswer(true);\n`);
  fs.writeFileSync(path.join(dir, 'events.ts'), read('events.ts')
    .replace("from './page-calls';", "from './page-calls.mjs';")
    .replace("from './api';", "from './api.mjs';")
    .replace("from './dev-log.mjs';", "from './dev-log.mjs';")
    .replace("from './call-counter.mjs';", `from '${ real('call-counter.mjs') }';`)
    .replace("from './events-retry.mjs';", `from '${ real('events-retry.mjs') }';`)
    .replace("from './ui-aggregator-stream.mjs';", `from '${ real('ui-aggregator-stream.mjs') }';`)
    .replace("from './dev-api/news.mjs';", `from '${ real('dev-api/news.mjs') }';`));

  return import(`${ pathToFileURL(path.join(dir, 'events.ts')).href }?${ name }`);
}

test('the page: the hub opens through the aggregator, falls back only when it is absent and only before it opened, and notes the road', async(t) => {
  const { FakeSocket, made } = fakeSockets();
  const streams = [];
  const saved = {
    window: globalThis.window, document: globalThis.document, WebSocket: globalThis.WebSocket, EventSource: globalThis.EventSource, fetch: globalThis.fetch, setTimeout: globalThis.setTimeout,
  };
  const hub = {
    notes: [], log: [], asked: [], answer: () => new Response('', { status: 426 }),
  };
  const realTimeout = globalThis.setTimeout;

  globalThis.c5Hub = hub;
  // The page knows its cluster's group (install-names.ts), so a socket opens at once; multiuser-p3-u1-dry-run waits.
  uiAggChooseGroup(UI_AGG_GROUP);
  globalThis.window = { location: { protocol: 'https:', host: 'rancher.example', origin: 'https://rancher.example' } };
  globalThis.document = { visibilityState: 'visible', addEventListener() {} };
  globalThis.WebSocket = FakeSocket;
  globalThis.EventSource = class {
    constructor(url) {
      this.url = url;
      streams.push(this);
    }

    close() {}
  };
  globalThis.fetch = async(at) => {
    hub.asked.push(String(at));

    return hub.answer(at);
  };
  // The backoff, short enough to wait for.
  globalThis.setTimeout = (fn, ms, ...rest) => realTimeout(fn, Math.min(ms, 5), ...rest);
  t.after(() => Object.assign(globalThis, saved));
  const aggregator = `wss://rancher.example${ UI_AGG_STREAMS_BASE }/hub/proxy/events`;
  const devApi = `wss://rancher.example${ UI_AGG_STREAM_DEV_API }/events`;
  const read = async() => ({});

  // 1. Through the aggregator: opened, noted, and no question asked.
  let events = await hubModule('opened');
  let unwatch = events.watch('/tools', () => {}, { read });

  assert.deepEqual(made.map((s) => s.url), [aggregator]);
  made[0].open();
  assert.deepEqual(hub.notes.map((n) => [n.stream, n.path, n.status, n.why]), [['hub', 'ui-aggregator-api', 101, '']]);
  assert.equal(hub.asked.length, 0);
  // Dropped after it opened: opened again on the aggregator's road, with no question and no fallback.
  made[0].close();
  await until(() => made.length === 2, 'the reconnect');
  assert.equal(made[1].url, aggregator, 'never moved mid-stream');
  assert.equal(hub.asked.length, 0);
  unwatch();

  // 2. Absent (kube-aggregator's 503): the same socket by dev-api's service proxy, at once.
  made.length = 0;
  hub.notes.length = 0;
  hub.answer = () => new Response('service unavailable', { status: 503 });
  events = await hubModule('absent');
  unwatch = events.watch('/tools', () => {}, { read });
  made[0].close();
  await until(() => made.length === 2, 'the fallback');
  assert.deepEqual(hub.asked, [`${ UI_AGG_STREAMS_BASE }/hub/proxy/events`], 'one question, on the page\'s origin');
  assert.equal(made[1].url, devApi);
  made[1].open();
  assert.deepEqual(hub.notes.map((n) => [n.path, n.status]), [['dev-api', 503], ['dev-api', 101]]);
  assert.match(hub.notes[1].why, /^ui-aggregator-api answered 503/, 'and why the fallback was taken');
  // That socket drops: the next open tries the aggregator again (a fallback lasts one open).
  made[1].close();
  await until(() => made.length === 3, 'the reconnect');
  assert.equal(made[2].url, aggregator);
  unwatch();

  // 3. There (426) and still not opened: the rule from before C5, a chain that carries no socket, so the event stream.
  made.length = 0;
  hub.asked.length = 0;
  hub.notes.length = 0;
  hub.answer = () => new Response('', { status: 426 });
  events = await hubModule('present');
  unwatch = events.watch('/tools', () => {}, { read });
  made[0].close();
  await until(() => streams.length === 1, 'the event stream');
  assert.equal(streams[0].url, `${ UI_AGG_STREAM_DEV_API }/events/stream?sub=%2Ftools`);
  assert.equal(made.length, 1, 'no socket by dev-api\'s road');
  assert.deepEqual(hub.notes.map((n) => [n.path, n.status]), [['ui-aggregator-api', 426]]);
  unwatch();

  // 4. The person refused (403): theirs, not routed around - no dev-api socket, no event stream; asked again later on the same road.
  made.length = 0;
  streams.length = 0;
  hub.answer = () => new Response(JSON.stringify({ kind: 'Status', code: 403, message: 'forbidden' }), { status: 403 });
  events = await hubModule('refused');
  unwatch = events.watch('/tools', () => {}, { read });
  made[0].close();
  await until(() => made.length === 2, 'the next try');
  assert.equal(made[1].url, aggregator);
  assert.equal(streams.length, 0);
  unwatch();
});

/** conversations.ts's socket URL builders as they ship, for a page served from `origin`. */
async function conversationUrls(origin) {
  const source = read('conversations.ts');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'step-c5-urls-'));
  const file = path.join(dir, 'urls.ts');
  const api = read('api.ts');
  const apiLine = (prefix) => api.slice(api.indexOf(prefix), api.indexOf('\n', api.indexOf(prefix)));

  fs.writeFileSync(file, [
    `import { isConversationId } from '${ pathToFileURL(path.join(PKG, 'conversation-id.mjs')).href }';`,
    `import { socketAskSegment } from '${ pathToFileURL(path.join(PKG, 'socket-ask.mjs')).href }';`,
    `import { uiAggStreamUrl } from '${ pathToFileURL(path.join(PKG, 'ui-aggregator-stream.mjs')).href }';`,
    `const window = { location: { origin: ${ JSON.stringify(origin) } } };`,
    'const clusterBase = (cluster: string) => `/k8s/clusters/${ cluster }`;',
    // dev-api's base URL as api.ts ships it since step 21 (DEV_API), which conversations.ts imports.
    apiLine('const PROXIED_API ='),
    "const DEV_SYSTEM_NAMESPACE = 'dev-system';",
    fnOf(read('api.ts'), 'export function devApiOn('),
    apiLine('export const DEV_API =').replace('DEFAULT_CLUSTER', "'local'"),
    `export ${ fnOf(source, 'function conversationPath(') }`,
    fnOf(source, 'export function conversationTerminalUrl('),
    fnOf(source, 'export function conversationChatUrl('),
    fnOf(source, 'function socketPath('),
  ].join('\n'));

  return import(pathToFileURL(file).href);
}

test('the page: a chat\'s push opens through the aggregator, falls back only when it is absent and only before it opened, and notes the road', async(t) => {
  const chatSource = read('chat-conversation.ts');
  const urls = await conversationUrls('https://rancher.example');
  const { FakeSocket, made } = fakeSockets();
  const rig = {
    notes: [], asked: [], answer: () => new Response('', { status: 404 }), document: { hidden: false }, readByAsking: 0,
  };
  const saved = { WebSocket: globalThis.WebSocket, fetch: globalThis.fetch };
  const at = (file) => pathToFileURL(path.join(PKG, file)).href;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'step-c5-chat-'));
  const file = path.join(dir, 'chat.ts');

  globalThis.c5Chat = rig;
  globalThis.WebSocket = FakeSocket;
  globalThis.fetch = async(url) => {
    rig.asked.push(String(url));

    return rig.answer();
  };
  t.after(() => Object.assign(globalThis, saved));
  rig.chatUrl = (id, query, road) => urls.conversationChatUrl(id, query, road);
  fs.writeFileSync(file, [
    `import { chatSocketQuery, chatSocketRetry, CHAT_SOCKET_OPEN_MS, CHAT_SOCKET_SILENCE_MS } from '${ at('chat-socket.mjs') }';`,
    `import { wasStable } from '${ at('events-retry.mjs') }';`,
    `import { uiAggStreamProbe } from '${ at('ui-aggregator-stream.mjs') }';`,
    'const rig = (globalThis as any).c5Chat;',
    'const setTimeout = (fn: any, ms: number) => globalThis.setTimeout(fn, Math.min(ms, 5));',
    'const ref = (value: any) => ({ value });',
    'const document = rig.document;',
    'const notePageStream = (note: any) => rig.notes.push(note);',
    'const conversationChatUrl = (id: string, query: string, road: string) => rig.chatUrl(id, query, road);',
    chatSource.slice(chatSource.indexOf('const POLL_MS'), chatSource.indexOf('\n', chatSource.indexOf('const POLL_MS'))),
    chatSource.slice(chatSource.indexOf('const PUSH_ASK_MS'), chatSource.indexOf('\n', chatSource.indexOf('const PUSH_ASK_MS'))),
    'const enabled = ref(true); const inAgentPod = ref(true); const paneId = ref(\'p-ws-1\'); const cli = ref(\'claude\');',
    'const workdir = ref(\'/workspaces/ws/dashboard\'); const paneHome = ref(\'/workspace/.home\'); const view = ref(\'main\');',
    'const sub = ref({ offset: 0 }); const offset = ref(0); const error = ref(\'\'); const polledAt = ref(\'\'); const clock = ref(0);',
    'const projectKey = () => \'-workspaces-ws-dashboard\';',
    'function readByAsking() { rig.readByAsking++; }',
    'function derive() {} function prunePending() {} function clearManager() {} const isFramed = () => true; const absorb = () => true;',
    chatSource.slice(chatSource.indexOf('  const pushed = ref(false);'), chatSource.indexOf('  /* ── Lifecycle')),
    'export { begin, unfollow, pushed };',
  ].join('\n'));
  const chat = await import(pathToFileURL(file).href);
  const aggregator = `wss://rancher.example${ UI_AGG_STREAMS_BASE }/chat/proxy/conversations/p-ws-1/chat/`;
  const devApi = `wss://rancher.example${ UI_AGG_STREAM_DEV_API }/conversations/p-ws-1/chat/`;

  // Absent (the group not served): the question, then the push by dev-api's road at once.
  chat.begin();
  assert.ok(made[0].url.startsWith(aggregator), made[0].url);
  made[0].close();
  await until(() => made.length === 2, 'the fallback');
  assert.ok(rig.asked[0].startsWith(`${ UI_AGG_STREAMS_BASE }/chat/proxy/conversations/p-ws-1/chat/`), 'asked on the page\'s origin');
  assert.ok(made[1].url.startsWith(devApi), made[1].url);
  assert.equal(made[1].url.split('/').pop(), made[0].url.split('/').pop(), 'the same ask, in the path');
  made[1].open();
  assert.deepEqual(rig.notes.map((n) => [n.stream, n.path, n.status]), [['chat', 'dev-api', 404], ['chat', 'dev-api', 101]]);
  // Dropped after it opened: the next open is the aggregator's, and no question is asked.
  made[1].close();
  await until(() => made.length === 3, 'the reopen');
  assert.ok(made[2].url.startsWith(aggregator));
  assert.equal(rig.asked.length, 1);

  // There (426): not a fallback; the push is asked for again later, on the aggregator's road.
  rig.answer = () => new Response('', { status: 426 });
  made[2].close();
  await until(() => made.length === 4, 'the retry');
  assert.ok(made[3].url.startsWith(aggregator));
  assert.equal(rig.asked.length, 2);
  made[3].open();
  assert.deepEqual(rig.notes.at(-1), { ...rig.notes.at(-1), path: 'ui-aggregator-api', status: 101, why: '' });
  chat.unfollow();
});

test('the page: a terminal\'s socket opens through the aggregator, and an open it refused asks why before anything else', async() => {
  const vue = read('components/PodTerminal.vue');
  const methodOf = (head) => vue.slice(vue.indexOf(head), vue.indexOf('\n    },\n', vue.indexOf(head)) + 7);
  const connect = methodOf('    connect(pod) {');

  // The road is taken for this open and put back for the next; whether it opened decides what a close means.
  assert.match(connect, /const road = this\.road;\n\s+const because = this\.roadWhy;\n\s+const url = target \? conversationTerminalUrl\(target\.id, target\.mode, this\.terminalSize\(\), road\) : this\.podExecUrl\(pod\);/);
  assert.match(connect, /this\.road = 'ui-aggregator-api';\n\s+this\.roadWhy = '';/);
  assert.match(connect, /socket\.addEventListener\(EVENT_CONNECTED, \(\) => \{\n\s+opened = true;\n\s+if \(target\) \{\n\s+notePageStream\(\{\n\s+stream: 'terminal', path: road, status: 101, why: because,/);
  assert.match(connect, /if \(!opened && road === 'ui-aggregator-api'\) \{\n\s+this\.afterAggregatorRefused\(socket, url, pod\);\n\s+\} else \{\n\s+this\.afterTerminalClose\(\);/);
  assert.match(vue, /road: {9}'ui-aggregator-api',\n\s+roadWhy: {6}'',/, 'the aggregator\'s by default');

  const notes = [];
  let answer = { absent: true, status: 503, why: 'ui-aggregator-api answered 503' };
  const asked = [];
  // eslint-disable-next-line no-new-func
  const { afterAggregatorRefused } = new Function('uiAggStreamProbe', 'notePageStream', `return { ${ methodOf('    async afterAggregatorRefused(socket, url, pod) {') } };`)(async(url) => {
    asked.push(url);

    return answer;
  }, (note) => notes.push(note));
  const pane = (over = {}) => ({
    unmounted: false,
    socket:    'the socket',
    road:      'ui-aggregator-api',
    roadWhy:   '',
    calls:     [],
    connect(pod) {
      this.calls.push(['connect', pod, this.road, this.roadWhy]);
    },
    afterTerminalClose() {
      this.calls.push(['afterTerminalClose']);
    },
    ...over,
  });

  // Absent: the same terminal by dev-api's road, now.
  let p = pane();

  await afterAggregatorRefused.call(p, 'the socket', 'wss://h/x', 'pod-1');
  assert.deepEqual(asked, ['wss://h/x']);
  assert.deepEqual(p.calls, [['connect', 'pod-1', 'dev-api', 'ui-aggregator-api answered 503']]);
  assert.deepEqual(notes.map((n) => [n.stream, n.path, n.status]), [['terminal', 'dev-api', 503]]);
  // There, or the person refused: a close like any other, asked again on the aggregator's road.
  answer = { absent: false, status: 426, why: 'ui-aggregator-api answered 426' };
  p = pane();
  await afterAggregatorRefused.call(p, 'the socket', 'wss://h/x', 'pod-1');
  assert.deepEqual(p.calls, [['afterTerminalClose']]);
  assert.equal(p.road, 'ui-aggregator-api');
  // Another socket opened meanwhile (a person's reconnect), or the pane gone: nothing.
  p = pane({ socket: 'a newer socket' });
  await afterAggregatorRefused.call(p, 'the socket', 'wss://h/x', 'pod-1');
  p.unmounted = true;
  await afterAggregatorRefused.call(p, 'a newer socket', 'wss://h/x', 'pod-1');
  assert.deepEqual(p.calls, []);
});

test('the page: the agents\' event stream through the aggregator, dev-api\'s road only when it is absent, and noted', async(t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'step-c5-pod-state-'));
  const PASS = '/k8s/clusters/local/api/v1/namespaces/dev-system/services/http:dev-api:8080/proxy/agents-api';
  const AGG = `${ UI_AGG_STREAMS_BASE }/agents/proxy/agents-api`;
  const saved = { fetch: globalThis.fetch, setTimeout: globalThis.setTimeout };
  const realTimeout = globalThis.setTimeout;
  const net = { asked: [], aggregator: 'stream', notes: [] };
  // An event stream that runs until the page aborts it, as dev-api's does.
  const sse = (signal) => new Response(new ReadableStream({
    start(c) {
      c.enqueue(new TextEncoder().encode(`: open\n\ndata: ${ JSON.stringify({ name: 'sessions', ok: true, text: 'pushed' }) }\n\n`));
      signal?.addEventListener('abort', () => c.error(new Error('aborted')));
    },
  }), { status: 200, headers: { 'x-state-api': '3' } });

  globalThis.c5PodState = net;
  // dev-api's base URL, api.ts' DEV_API since step 21.
  fs.writeFileSync(path.join(dir, 'api-stub.mjs'), `export const DEV_API = '${ PASS.slice(0, -'/agents-api'.length) }';\nexport const devApiResponse = (url, init) => fetch(url, init);\n`);
  fs.writeFileSync(path.join(dir, 'page-calls-stub.mjs'), 'export function notePageStream(note) { globalThis.c5PodState.notes.push(note); }\n');
  fs.writeFileSync(path.join(dir, 'session-guard-stub.mjs'), 'export function noteRancherAnswer() {}\n');
  fs.writeFileSync(path.join(dir, 'pod-state.ts'), read('pod-state.ts')
    .replace(/from '\.\/api'/, "from './api-stub.mjs'")
    .replace(/from '\.\/page-calls'/, "from './page-calls-stub.mjs'")
    .replace(/from '\.\/session-guard'/, "from './session-guard-stub.mjs'")
    .replace(/from '\.\/ui-aggregator-stream\.mjs'/, `from '${ pathToFileURL(path.join(PKG, 'ui-aggregator-stream.mjs')).href }'`));
  globalThis.fetch = async(url, init = {}) => {
    const at = String(url);

    net.asked.push(at);
    if (at.startsWith(`${ AGG }/stream`)) {
      if (net.aggregator === 'stream') {
        return sse(init.signal);
      }

      return new Response(JSON.stringify(net.aggregator.body), { status: net.aggregator.status });
    }
    if (at.startsWith(`${ PASS }/stream`)) {
      return sse(init.signal);
    }

    return new Response(JSON.stringify({ version: 3, ok: true, text: 'read', age: 0 }), { status: 200, headers: { 'x-state-api': '3' } });
  };
  globalThis.setTimeout = (fn, ms, ...rest) => realTimeout(fn, Math.min(ms, 5), ...rest);
  t.after(() => Object.assign(globalThis, saved));
  const load = async(name) => import(`${ pathToFileURL(path.join(dir, 'pod-state.ts')).href }?${ name }`);
  const streamsAsked = () => net.asked.filter((u) => u.includes('/stream?'));

  // Through the aggregator: dev-api's road never asked.
  let mod = await load('aggregator');

  assert.equal(await mod.podStateText('/sessions'), 'read');
  await until(() => mod.podFeedState().live, 'the stream');
  assert.deepEqual(streamsAsked(), [`${ AGG }/stream?watch=sessions`], 'the query in place: a plain GET keeps it');
  assert.equal(await mod.podStateText('/sessions'), 'pushed');
  assert.deepEqual(net.notes.map((n) => [n.stream, n.path, n.status, n.why]), [['agents', 'ui-aggregator-api', 200, '']]);
  mod.resetPodState();

  // Absent (the group not served): dev-api's road, said why.
  net.asked.length = 0;
  net.notes.length = 0;
  net.aggregator = { status: 404, body: { kind: 'Status', code: 404, message: 'the server could not find the requested resource' } };
  mod = await load('absent');
  await mod.podStateText('/sessions');
  await until(() => mod.podFeedState().live, 'the stream by dev-api');
  assert.deepEqual(streamsAsked(), [`${ AGG }/stream?watch=sessions`, `${ PASS }/stream?watch=sessions`]);
  assert.deepEqual(net.notes.map((n) => [n.path, n.status]), [['dev-api', 200]]);
  assert.match(net.notes[0].why, /^ui-aggregator-api answered 404/);
  mod.resetPodState();

  // dev-api's own 404, marked: shown as a failed stream and tried again later, never sent the other way.
  net.asked.length = 0;
  net.notes.length = 0;
  net.aggregator = { status: 404, body: { error: 'That agents-api route is not passed through.', [UI_AGG_ANSWERED_BY]: 'dev-api' } };
  mod = await load('marked');
  await mod.podStateText('/sessions');
  await until(() => streamsAsked().length >= 2, 'a second try');
  assert.ok(streamsAsked().every((u) => u.startsWith(AGG)), 'never dev-api\'s road');
  assert.deepEqual(net.notes[0], { ...net.notes[0], path: 'ui-aggregator-api', status: 404 });
  assert.equal(mod.podFeedState().live, false);
  mod.resetPodState();
});

test('the page: window.__devCalls.streams() and the socket counts name the road', async() => {
  const calls = read('page-calls.ts');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'step-c5-calls-'));
  const file = path.join(dir, 'kind.ts');

  fs.writeFileSync(file, `export ${ fnOf(calls, 'function socketKind(') }`);
  const { socketKind } = await import(pathToFileURL(file).href);

  assert.equal(socketKind(uiAggStreamUrl('hub', '/events', 'ui-aggregator-api', 'wss://h')), 'ui-aggregator-api hub');
  assert.equal(socketKind(uiAggStreamUrl('chat', chatRoute, 'ui-aggregator-api', 'wss://h')), 'ui-aggregator-api chat');
  assert.equal(socketKind(uiAggStreamUrl('terminal', terminalRoute, 'ui-aggregator-api', 'wss://h')), 'ui-aggregator-api terminal');
  assert.equal(socketKind(uiAggStreamUrl('terminal', terminalRoute, 'dev-api', 'wss://h')), 'dev-api terminal', 'the fallback as before');
  assert.equal(socketKind(uiAggStreamUrl('hub', '/events', 'dev-api', 'wss://h')), 'dev-api events');
  assert.match(calls, /w\.__devCalls = \{ report: .*, streams: \(\) => streams\.slice\(\) \};/);
  assert.match(fnOf(calls, 'export function notePageStream('), /streams\.push\(stream\);[\s\S]*counter\.count\(`stream:\$\{ stream\.stream \} via \$\{ stream\.path \}`\);/);
  // Every place a stream opens notes its road.
  for (const [file, kind] of [['events.ts', 'hub'], ['chat-conversation.ts', 'chat'], ['components/PodTerminal.vue', 'terminal'], ['pod-state.ts', 'agents']]) {
    assert.match(read(file), new RegExp(`stream: '${ kind }', path: `), file);
  }
});

test('the URL shapes the live checks pick sockets by: a terminal\'s has /terminal/, a chat\'s ends /chat/<ask>, each decodes', async() => {
  const urls = await conversationUrls('https://rancher.example.com');
  const terminal = urls.conversationTerminalUrl('p-lte-x-2', 'claude', { cols: 120, rows: 40 });
  const chat = urls.conversationChatUrl('p-lte-x-2', chatQuery);

  assert.equal(terminal, `wss://rancher.example.com${ UI_AGG_STREAMS_BASE }/terminal/proxy/conversations/p-lte-x-2/terminal/${ socketAskSegment('mode=claude&cols=120&rows=40') }`);
  assert.equal(chat, `wss://rancher.example.com${ UI_AGG_STREAMS_BASE }/chat/proxy/conversations/p-lte-x-2/chat/${ socketAskSegment(chatQuery) }`);
  // scratchpad/mob/typing.mjs picks the terminal socket so; stepA5c.mjs the chat's, and decodes both asks.
  assert.ok(/tty=(1|true)/.test(terminal) || /terminal|\/pty|shell/.test(terminal));
  assert.match(chat, /\/chat\b/);
  for (const [url, kind, query] of [[terminal, 'terminal', 'mode=claude&cols=120&rows=40'], [chat, 'chat', chatQuery]]) {
    const [, found, segment] = /\/(chat|terminal)\/([A-Za-z0-9_-]+)(?:\?|$)/.exec(url);

    assert.deepEqual([found, Buffer.from(segment, 'base64url').toString()], [kind, query]);
  }
  // And the hub's, which no live script picks but the counts name.
  assert.equal(uiAggStreamUrl('hub', '/events', 'ui-aggregator-api', 'wss://rancher.example.com'), `wss://rancher.example.com${ UI_AGG_STREAMS_BASE }/hub/proxy/events`);
});

// ── RBAC ────────────────────────────────────────────────────────────────────────────────────────

test('the RBAC: get on streams/proxy, bound to no one (aggregated into edit and admin until P1.5); the process gains no right', () => {
  const objects = uiAggregatorObjects({ namespace: NS });

  assert.deepEqual(objects.streamsRole, {
    apiVersion: 'rbac.authorization.k8s.io/v1',
    kind:       'ClusterRole',
    // Aggregated into edit and admin until P1.5 (multiuser-p1-no-aggregation.test.mjs).
    metadata:   { name: 'ui-aggregator-api-streams', labels: { app: UI_AGG_NAME } },
    rules: [{ apiGroups: [UI_AGG_GROUP], resources: ['streams/proxy'], verbs: ['get'] }],
  });
  assert.equal(UI_AGG_STREAMERS, 'ui-aggregator-api-streams');
  // Granted exactly what discovery serves.
  const served = uiAggResourceList().resources.find((r) => r.name === 'streams/proxy');

  assert.deepEqual(objects.streamsRole.rules[0].verbs, served.verbs);
  assert.ok(!Object.values(objects).some((o) => o?.roleRef?.name === UI_AGG_STREAMERS), 'bound to no one of its own');
  // The process's own rights are as C3 left them: it opens dev-api's streams with the token it mints.
  assert.deepEqual(objects.clusterRole.rules.map((r) => r.verbs.join()), ['get,patch', 'impersonate', 'impersonate']);
  assert.deepEqual(objects.role.rules.map((r) => r.resources.join()), ['secrets', 'secrets', 'serviceaccounts/token']);
  // Installed after C4b's role and before the Deployment, kept current like the others.
  const api = read('api.ts');
  const install = fnOf(api, 'export async function ensureUiAggregatorApi(');
  const at = (text) => install.indexOf(text);

  assert.ok(at('objects.kubeWritersRole') < at('objects.streamsRole') && at('objects.streamsRole') < at('objects.deployment'));
  assert.match(install, /await ensureVersioned\('rbac\.authorization\.k8s\.io\.clusterroles', null, UI_AGG_STREAMERS, objects\.streamsRole, 'rules', base\);/);
});

// ── One place, and the sizes ────────────────────────────────────────────────────────────────────

test('the process opens dev-api\'s streams from the stream routes alone, through one client function, and the size budgets hold', () => {
  assert.equal((shipped.match(/devApi\.open\(/g) || []).length, 2, 'one call for an upgrade, one for an event stream');
  assert.match(fnOf(shipped, 'async function uiAggStreamUpgrade('), /await devApi\.open\(identity, \{/);
  assert.match(fnOf(shipped, 'async function uiAggStreamGet('), /await devApi\.open\(identity, \{/);
  assert.equal((shipped.match(/\.on\('upgrade', upgrade\)/g) || []).length, 1, 'one upgrade listener');
  // The upgrade's own headers and nothing else of the request go to dev-api: the client adds the token and the caller.
  assert.match(fnOf(shipped, 'async function uiAggStreamUpgrade('), /\[\s*'sec-websocket-key',\s*'sec-websocket-version',\s*'sec-websocket-protocol'\s*\]/);

  // ui-aggregator-api: 92 KB since C5 (tests/ui-aggregator-api-size.test.mjs says why).
  const agg = JSON.stringify({ 'server.mjs': shipped, version: '0.0.0' }).length;

  assert.ok(agg - MU_P1.aggregator - MU_P2.aggregator < 92_000 && agg > 80_000, `ui-aggregator-api is ${ agg } bytes as the PUT carries it`);
  // dev-api: C5's pieces, and nothing else grew.
  const devSource = devApiSource();
  const share = c5Share(devSource);

  assert.ok(share > 600 && share < 1_200, `C5's pieces of dev-api: ${ share } bytes`);
  assert.ok(devSource.length - share - C5_SCATTERED - step9Share(devSource) - STEP9_SCATTERED - step10Share(devSource) - STEP10_SCATTERED - step11Share(devSource) - STEP11_SCATTERED - step12Share(devSource) - STEP12_SCATTERED - step13Share(devSource) - STEP13_SCATTERED - step14Share(devSource) - STEP14_SCATTERED - step17Share(devSource) - STEP17_SCATTERED - step21Share(devSource) - STEP21_SCATTERED - livedevP0bShare(devSource) - LIVEDEV_P0B_SCATTERED - livedevP1Share(devSource) - LIVEDEV_P1_SCATTERED - livedevP3Share(devSource) - LIVEDEV_P3_SCATTERED - livedevP5aShare(devSource) - LIVEDEV_P5A_SCATTERED - livedevP5bShare(devSource) - LIVEDEV_P5B_SCATTERED - livedevP5cShare(devSource) - LIVEDEV_P5C_SCATTERED - afterP5bShare(devSource) - AFTER_P5B_SCATTERED <= C4B_DEV_API, `dev-api ships at ${ devSource.length }, ${ share } of it C5's`);
  assert.ok(devApiAsSent() < 900_000, `dev-api is ${ devApiAsSent() } as the PUT carries it`);
  // external-services-api carries none of it.
  const ext = read('ext-api.generated.ts');

  assert.doesNotMatch(ext, /streams\/proxy|uiAggStream/);
  assert.doesNotMatch(devSource, /uiAggStream|streams\/proxy/, 'dev-api knows nothing of the aggregator\'s paths');
});
