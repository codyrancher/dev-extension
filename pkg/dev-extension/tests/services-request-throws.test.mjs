// What one request throws must stay that request's. A path of `//` is no URL, and `new URL` throws on it: in an
// http server's handler nobody takes that throw, and node ends the process for one. ui-aggregator-api, ext-api and the
// certificate service each serve everybody, and answer a path before they know who asks. agents-api takes every throw,
// but one of an upgrade's left its socket open with nobody behind it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { AsyncLocalStorage } from 'node:async_hooks';
import { spawn } from 'node:child_process';
import { EventEmitter, once } from 'node:events';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import tls from 'node:tls';
import { PassThrough } from 'node:stream';
import { fileURLToPath } from 'node:url';

import { extHttpHandler } from '../ext-api/ext-http.mjs';
import { uiAggregator } from '../ui-aggregator-api/aggregator.mjs';
import { uiAggStreamGet } from '../ui-aggregator-api/streams.mjs';
import { uiAggKeyPair, uiAggCertificate } from '../ui-aggregator-api/x509.mjs';
import { DIE_WITH_PARENT } from './die-with-parent.mjs';

const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** What `text` sent on a connection is answered, '' when it only closes, or 'nothing' after two seconds. */
async function said(socket, text) {
  let got = '';

  socket.on('data', (c) => {
    got += c;
  });
  socket.on('error', () => {});
  socket.write(text);
  const how = await Promise.race([once(socket, 'close').then(() => got), sleep(2_000).then(() => 'nothing')]);

  socket.destroy();

  return how;
}

const ask = (line, more = '') => `${ line } HTTP/1.1\r\nhost: here\r\nconnection: close\r\n${ more }\r\n`;

/** Everything thrown that nobody took, which would have ended the process. */
function untaken(t) {
  const gone = [];
  const note = (e) => gone.push(String(e?.message || e));

  process.on('unhandledRejection', note);
  process.on('uncaughtException', note);
  t.after(() => {
    process.off('unhandledRejection', note);
    process.off('uncaughtException', note);
  });

  return gone;
}

test('ui-aggregator-api: a path that is not one is refused, a request\'s and an upgrade\'s, and it goes on', async(t) => {
  const gone = untaken(t);
  const pair = uiAggKeyPair();
  const now = Date.now();
  const ca = uiAggCertificate({
    commonName: 'front', publicKey: pair.publicKey, signingKey: pair.privateKey, usage: 'ca', notBefore: now - 60_000, notAfter: now + 86_400_000,
  });
  const agg = uiAggregator({
    port: 0,
    host: '127.0.0.1',
    kube: async(at, init = {}) => {
      if (at.includes('extension-apiserver-authentication')) {
        return { data: { 'requestheader-client-ca-file': ca, 'requestheader-username-headers': '["X-Remote-User"]' } };
      }
      if (init.method === 'POST') {
        return {};
      }
      throw Object.assign(new Error('404'), { status: 404 });
    },
  });

  await agg.tick();
  t.after(() => agg.stop());
  const connect = async() => {
    const socket = tls.connect({ port: agg.status().port, host: '127.0.0.1', rejectUnauthorized: false });

    await once(socket, 'secureConnect');

    return socket;
  };

  assert.match(await said(await connect(), ask('GET //')), /^HTTP\/1\.1 400 [\s\S]*Invalid URL/);
  assert.match(await said(await connect(), 'GET // HTTP/1.1\r\nhost: here\r\nconnection: Upgrade\r\nupgrade: websocket\r\n\r\n'), /^HTTP\/1\.1 400 /);
  assert.match(await said(await connect(), ask('GET /readyz')), /^HTTP\/1\.1 200 /);
  assert.deepEqual(gone, []);
});

test('ui-aggregator-api: a caller gone before dev-api answered leaves no stream open behind it', async() => {
  const up = new PassThrough();
  const res = Object.assign(new EventEmitter(), {
    destroyed: false, writeHead() {}, flushHeaders() {}, write: () => false, end() {}, destroy() {},
  });

  await uiAggStreamGet({
    req:     { method: 'GET', headers: {} },
    res,
    target:  { path: '/agents-api/stream' },
    refusal: null,
    devApi:  {
      open: async() => {
        res.destroyed = true;
        res.emit('close');

        return { status: 200, response: Object.assign(up, { headers: {} }) };
      },
    },
  });
  assert.equal(up.destroyed, true);
});

test('ext-api: a path that is not one is answered, and a body too large is told so', async(t) => {
  const gone = untaken(t);
  const service = { tokens: () => [], write: async() => ({}) };
  const server = http.createServer(extHttpHandler({
    service, asking: new AsyncLocalStorage(), auth: { check: async() => ({ ok: true, user: 'dev-api' }) }, openapi: {},
  }));

  await once(server.listen(0, '127.0.0.1'), 'listening');
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  const connect = () => net.connect(server.address().port, '127.0.0.1');

  assert.match(await said(connect(), ask('GET //')), /^HTTP\/1\.1 500 [\s\S]*Invalid URL/);
  const big = 33 * 1024 * 1024;

  assert.match(await said(connect(), `${ ask('POST /github/write', `x-dev-owner: a\r\ncontent-length: ${ big }\r\n`) }${ 'x'.repeat(big) }`), /^HTTP\/1\.1 413 [\s\S]*too large/);
  assert.deepEqual(gone, []);
});

test('agents-api: an upgrade whose path is not one is refused, not left open', async(t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agents-'));
  const probe = net.createServer().listen(0, '127.0.0.1');

  await once(probe, 'listening');
  const { port } = probe.address();

  await new Promise((resolve) => probe.close(resolve));
  const child = spawn(process.execPath, [...DIE_WITH_PARENT, path.join(PKG, 'seed/agent/state-api.mjs')], {
    env: {
      PATH: process.env.PATH, HOME: dir, STATE_API_PORT: String(port), STATE_API_SEED: dir, STATE_API_TOKEN_FILE: path.join(dir, 'token'), STATE_API_AGENT_ROOT: dir, STATE_API_WORKSPACES: dir,
    },
    stdio: 'ignore',
  });

  t.after(() => {
    child.kill('SIGKILL');
    fs.rmSync(dir, { recursive: true, force: true });
  });
  for (let i = 0; i < 100 && !await fetch(`http://127.0.0.1:${ port }/served`).then((r) => r.ok, () => false); i++) {
    await sleep(50);
  }
  assert.match(await said(net.connect(port, '127.0.0.1'), 'GET // HTTP/1.1\r\nhost: here\r\nconnection: Upgrade\r\nupgrade: websocket\r\n\r\n'), /^HTTP\/1\.1 400 /);
});

/** The certificate service as it ships, but for where it finds its account and the cluster: it runs when imported. */
async function certs(t, kube) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'certs-'));
  const cluster = http.createServer(kube);

  await once(cluster.listen(0, '127.0.0.1'), 'listening');
  fs.writeFileSync(path.join(dir, 'namespace'), 'certs');
  fs.writeFileSync(path.join(dir, 'token'), 'none');
  const source = fs.readFileSync(path.join(PKG, 'certs/control.mjs'), 'utf8')
    .replace("'/var/run/secrets/kubernetes.io/serviceaccount'", JSON.stringify(dir))
    .replace("'https://kubernetes.default.svc'", `'http://127.0.0.1:${ cluster.address().port }'`);
  const probe = net.createServer().listen(0, '127.0.0.1');

  await once(probe, 'listening');
  const { port } = probe.address();

  await new Promise((resolve) => probe.close(resolve));
  fs.writeFileSync(path.join(dir, 'control.mjs'), source);
  const child = spawn(process.execPath, [path.join(dir, 'control.mjs')], {
    env: {
      PATH: process.env.PATH, ACME_WORK: path.join(dir, 'work'), PORT: String(port), SWEEP_MS: '50',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  t.after(() => {
    child.kill('SIGKILL');
    cluster.closeAllConnections();
    cluster.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  await once(child.stdout, 'data');

  return { child, port, work: path.join(dir, 'work') };
}

const json = (res, body) => res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(body));

test('the certificate service answers a challenge, and a path that is not one is not here', async(t) => {
  const { child, port, work } = await certs(t, (req, res) => json(res, { items: [] }));
  const file = path.join(work, 'acme/.well-known/acme-challenge/abc');

  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, 'the answer');
  const get = (at) => said(net.connect(port, '127.0.0.1'), ask(`GET ${ at }`));

  assert.match(await get('/.well-known/acme-challenge/abc'), /^HTTP\/1\.1 200 [\s\S]*the answer/);
  for (const at of ['/%', '//', '/.well-known/acme-challenge', '/.well-known/acme-challenge/none', '/%2e%2e/%2e%2e/namespace']) {
    assert.match(await get(at), /^HTTP\/1\.1 404 [\s\S]*not here/, at);
  }
  assert.equal(child.exitCode, null);
});

test('a certificate that takes longer than the time between sweeps is ordered once', async(t) => {
  const made = [];

  await certs(t, (req, res) => {
    if (req.method === 'POST') {
      made.push(req.url);
    }
    if (req.url === '/apis/networking.k8s.io/v1/ingresses') {
      return json(res, { items: [{ metadata: { name: 'share', namespace: 'dev-a' }, spec: { rules: [{ host: 'share.203.0.113.10.sslip.io' }] } }] });
    }
    if (req.url.includes('/secrets/')) {
      return res.writeHead(404).end('{}');
    }
    json(res, { items: [] });
  });
  await sleep(1_500);
  assert.equal(made.length, 1, 'one solver, so one order');
});
