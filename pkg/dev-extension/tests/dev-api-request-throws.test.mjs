// What one request throws must stay that request's. dev-api's handler is an async function, so a throw outside its
// routes' own try was a rejection nobody took, and node ends the process for one: every page, watch and chat of
// everybody with it. A body that is not JSON sent to /jira/, a path of `//`, a watched path of `//` and a file that
// goes while it is sent each did that.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import { EventEmitter, once } from 'node:events';
import { fileURLToPath } from 'node:url';

const server = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '../dev-api/server.mjs'), 'utf8');

function slice(name) {
  const at = server.search(new RegExp(`^(async )?function ${ name }\\(`, 'm'));

  assert.ok(at > 0, name);

  return server.slice(at, server.indexOf('\n}\n', at) + 2);
}

/** server.mjs's own handlers of a request and of an upgrade, listening, over stubs that let everything through. */
async function listening(stubs) {
  const from = server.indexOf('const server = http.createServer(');
  const gone = [];
  const given = {
    http,
    fs,
    AUTO_HOST:           'dev-api-a',
    WRITE_FORWARD_POD:   'x-pod',
    callerIdentity:      { check: async() => ({ ok: true, caller: null }) },
    inboundCalls:        { count() {} },
    shapeOf:             (p) => p,
    meNothingHeld:       { forget() {} },
    writeForwardWanted:  () => false,
    prKeyedUrl() {},
    routeGuard:          { check: async() => null, enforcing: () => false },
    BROWSER_RELAY_METHODS: [],
    byteRange:           () => null,
    console:             { log() {}, error() {} },
    upgradeCaller:       async() => true,
    ...stubs,
  };
  const code = [
    'readBody', 'send', 'sendFailure', 'sendBytes', ...(server.includes('\nfunction sendFile(') ? ['sendFile'] : []),
  ].map(slice).join('\n');
  const listener = new Function(...Object.keys(given), `${ code }\n${ server.slice(from, server.indexOf('\n// -- Housekeeping ', from)) }\nreturn server;`)(...Object.values(given));
  const note = (e) => gone.push(String(e?.message || e));

  process.on('unhandledRejection', note);
  process.on('uncaughtException', note);
  await once(listener.listen(0, '127.0.0.1'), 'listening');

  return {
    port:  listener.address().port,
    gone,
    close: () => {
      process.off('unhandledRejection', note);
      process.off('uncaughtException', note);
      listener.closeAllConnections();
      listener.close();
    },
  };
}

/** What `text` sent to the port is answered, or '' when the connection only closes; 'nothing' after a second. */
async function said(port, text) {
  const socket = net.connect(port, '127.0.0.1');
  let got = '';

  socket.on('data', (c) => {
    got += c;
  });
  socket.on('error', () => {});
  socket.write(text);
  const how = await Promise.race([once(socket, 'close').then(() => got), new Promise((resolve) => setTimeout(resolve, 1_000, 'nothing'))]);

  socket.destroy();

  return how;
}

const ask = (line, more = '') => `${ line } HTTP/1.1\r\nhost: dev-api\r\nconnection: close\r\n${ more }\r\n`;

test('a body that is not JSON, and a path that is not one, are answered, and the process goes on', async() => {
  const on = await listening({});

  try {
    const bad = await said(on.port, `${ ask('POST /jira/rest/api/2/issue/A-1/transitions', 'content-length: 5\r\n') }{"a":`);

    assert.match(bad, /^HTTP\/1\.1 500 [\s\S]*The body is not JSON\./);
    assert.match(await said(on.port, ask('GET //')), /^HTTP\/1\.1 500 [\s\S]*Invalid URL/);
    assert.equal(await said(on.port, 'GET // HTTP/1.1\r\nhost: dev-api\r\nconnection: Upgrade\r\nupgrade: websocket\r\n\r\n'), '', 'closed');
    assert.deepEqual(on.gone, []);
  } finally {
    on.close();
  }
});

test('a file that goes between being found and being read ends its own answer', async() => {
  const on = await listening({
    fs: { ...fs, statSync: () => ({ size: 10 }) }, artifactFile: () => '/nowhere/at-all.webm', ARTIFACT_TYPES: {}, extOf: () => 'webm',
  });

  try {
    assert.notEqual(await said(on.port, ask('GET /my-work/pr/1/artifact?path=a.webm')), 'nothing');
    assert.deepEqual(on.gone, []);
  } finally {
    on.close();
  }
});

test('a watched path that is not one is refused on its own', async() => {
  const sent = [];
  const line = (start) => server.slice(server.indexOf(start), server.indexOf('\n', server.indexOf(start)));
  const { join, hubKey } = new Function('watchableEvery', 'watches', `${ line('const HUB_SHARED = ') }\n${ slice('hubKey') }\n${ slice('join') }\nreturn { join, hubKey };`)(() => 0, new Map());
  const client = Object.assign(new EventEmitter(), { owner: 'a', topics: new Set(), send: (text) => sent.push(JSON.parse(text)) });

  assert.equal(hubKey(client, '//'), 'a\u0000//');
  assert.equal(hubKey(client, '/live?x=1'), '\u0000/live?x=1');
  join(client, '//');
  assert.deepEqual(sent, [{ t: '//', e: 'That path is not watchable.' }]);
});
