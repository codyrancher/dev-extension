// V81: in a workspace's command `$CLAUDE_BROWSER_CDP` and `$GITHUB_BROWSER_CDP` named dev-api at its plain address, which
// it refuses there (403), so every skill that connects to the variable itself failed: recordings, screenshots, uploads.
//
// The `.env` environmentScript writes is sourced here by the real text of bin/dev-shell and bin/e2e-shell, under the
// real broker (seed/dev-proof), against dev-api's own relay (dev-api/browser-relay.mjs) with a stand-in for Chromium
// behind it. Skipped, saying why, where there is no python3.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  browserRelayCheckCaller, browserRelayHttp, browserRelayPath, browserRelayUpgrade, browserRelayUrl,
} from '../dev-api/browser-relay.mjs';
import { decodeFrames, encodeFrame, OP_TEXT, WS_GUID } from '../dev-api/ws-frame.mjs';
import {
  proofKeyMake, proofKeyParse, proofMint, proofRedeem, proofReplayGuard, proofSessionCheck, PROOF_SESSION_MS,
} from '../workspace-proof.mjs';
import { environmentScript, rootScript } from '../workspace-provision.mjs';
import { devShellText, e2eShellText } from './dev-shell-text.mjs';

const BROKER = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'seed', 'dev-proof');
const SKIP = spawnSync('python3', ['--version']).status === 0 ? false : 'no python3 here: the broker is python3, and every workspace image has it';
const WORKSPACE = 'lte-alice';
const WHO = { crypto, keys: proofKeyParse({ current: proofKeyMake(crypto) }), workspace: WORKSPACE };

/** Connects as the skills do, to the address in the variable it is given, and says back what the browser echoes. */
const CONNECT = `
const at = process.env[process.argv[1]];
const ask = () => fetch(at + '/json/version');
const first = await ask();
if (!first.ok) { console.log(first.status); process.exit(0); }
const ws = new WebSocket((await first.json()).webSocketDebuggerUrl);
const echo = (text) => new Promise((resolve) => {
  ws.onmessage = (e) => resolve(e.data);
  ws.onclose = () => resolve('closed');
  ws.readyState === WebSocket.OPEN ? ws.send(text) : resolve('closed');
});
await new Promise((resolve) => { ws.onopen = resolve; });
console.log(await echo('open'));
if (process.argv[2]) {
  await new Promise((resolve) => process.stdin.once('data', resolve));
  console.log((await ask()).status, await echo('still open'));
}
process.exit(0);
`;

async function listen(t, server) {
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => {
    server.close(resolve);
    server.closeAllConnections();
  }));

  return server.address().port;
}

/** A Chromium that names its websocket as one does, and echoes what is sent on it. */
function chromium(t) {
  const server = http.createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ webSocketDebuggerUrl: 'ws://127.0.0.1:9222/devtools/browser/one' }));
  });

  server.on('upgrade', (req, socket) => {
    let left = Buffer.alloc(0);

    socket.on('error', () => {});
    socket.on('end', () => socket.end());
    socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${
      crypto.createHash('sha1').update(req.headers['sec-websocket-key'] + WS_GUID).digest('base64') }\r\n\r\n`);
    socket.on('data', (chunk) => {
      const { frames, rest } = decodeFrames(Buffer.concat([left, chunk]));

      left = rest;
      frames.filter((f) => f.opcode === OP_TEXT).forEach((f) => socket.write(encodeFrame(OP_TEXT, f.payload)));
    });
  });

  return listen(t, server);
}

/**
 * A workspace's tree with both shells, and dev-api: the ticket (none with `tickets: false`), its trade, which is
 * external-services-api's, and the relay. `later(ms)` moves dev-api's clock; `run(command)` runs one, its lines to
 * `onLine`, with the `.env` that `environment` wrote.
 */
async function rig(t, { tickets = true } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'v81-'));
  const ws = path.join(dir, WORKSPACE);
  const bin = path.join(dir, 'bin');
  const target = { host: '127.0.0.1', port: await chromium(t) };
  const guard = proofReplayGuard();
  let ahead = 0;
  const now = () => Date.now() + ahead;
  const refusal = (req) => {
    let proof = null;

    try {
      proof = {
        person: proofSessionCheck({
          ...WHO, owner: 'alice', headers: req.headers, now: now(),
        }).p,
      };
    } catch { /* none, or one that has ended: the relay says what that means */ }

    return browserRelayCheckCaller({ class: 'workspace', proof });
  };
  const server = http.createServer(async(req, res) => {
    let body = '';

    for await (const chunk of req) {
      body += chunk;
    }
    if (req.url.endsWith('/proofs')) {
      return res.end(tickets ? JSON.stringify(proofMint({
        ...WHO, person: 'alice', origin: 'dev-shell', now: now(),
      })) : '{}');
    }
    if (req.url.endsWith('/redeem')) {
      return res.end(proofRedeem({
        ...WHO, owner: 'alice', ticket: body.trim(), guard, now: now(),
      }).session);
    }
    const check = refusal(req);

    if (!check.ok) {
      res.writeHead(check.status);

      return res.end(check.error);
    }

    return browserRelayHttp({
      req, res, target, upstreamPath: browserRelayPath(req.url), httpModule: http,
    });
  });

  server.on('upgrade', (req, socket, head) => (refusal(req).ok ? browserRelayUpgrade({
    req, socket, head, target, upstreamPath: browserRelayPath(req.url), netModule: net,
  }) : socket.destroy()));
  const devApi = `http://127.0.0.1:${ await listen(t, server) }`;
  const stub = (file, text) => fs.writeFileSync(file, `#!/bin/sh\n${ text }\n`, { mode: 0o755 });

  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  for (const sub of ['dashboard', 'bin', '.home/.config/gh', '.kube']) {
    fs.mkdirSync(path.join(ws, sub), { recursive: true });
  }
  fs.mkdirSync(bin);
  fs.copyFileSync(BROKER, path.join(bin, 'dev-proof'));
  fs.chmodSync(path.join(bin, 'dev-proof'), 0o755);
  fs.writeFileSync(path.join(dir, 'account'), 'made-up');
  fs.writeFileSync(path.join(ws, 'connect.mjs'), CONNECT);
  stub(path.join(ws, 'bin', 'rancher-credential-dev'), ':');
  stub(path.join(bin, 'kubectl'), 'while [ "$1" != -- ]; do shift; done\nshift\nexec "$@"');
  stub(path.join(bin, 'setpriv'), 'while [ "${1#--}" != "$1" ]; do shift; done\nexec "$@"');
  for (const [name, text] of [['dev-shell', devShellText(WORKSPACE)], ['e2e-shell', e2eShellText(WORKSPACE)]]) {
    fs.writeFileSync(path.join(bin, name), text.replace(`WS="/workspaces/${ WORKSPACE }"`, `WS="${ ws }"`).replaceAll('/seed/dev-proof', path.join(bin, 'dev-proof')), { mode: 0o755 });
  }

  return {
    devApi,
    env: path.join(ws, '.env'),
    later: (ms) => {
      ahead += ms;
    },
    /** `.env` as the setup writes it, which runs under a proof of its own: that one's address must not end up in it. */
    environment: (browserCdp = browserRelayUrl(devApi), githubCdp = browserRelayUrl(devApi)) => {
      const script = environmentScript({
        workspace: WORKSPACE, browserCdp, githubCdp, devApi, helper: true, rancherHelper: true,
      });

      execFileSync('bash', ['-c', `chown() { :; }\n${ rootScript(ws, script) }`], { env: { PATH: process.env.PATH, DEV_PROOF_API: 'http://127.0.0.1:1' } });
    },
    run: (command, { shell = 'dev-shell', onLine = () => {} } = {}) => new Promise((resolve, reject) => {
      const child = spawn(path.join(bin, shell), [command], {
        timeout: 30_000,
        env:     {
          PATH: `${ bin }:${ process.env.PATH }`, CLAUDE_HARNESS_API: devApi, DEV_PROOF_SERVICE: devApi, DEV_PROOF_DEV_API: devApi, DEV_PROOF_EXT_TOKEN: path.join(dir, 'account'),
        },
      });
      let out = '';
      let err = '';

      child.stdout.on('data', (chunk) => {
        out += chunk;
        onLine(String(chunk).trim(), child);
      });
      child.stderr.on('data', (chunk) => {
        err += chunk;
      });
      child.on('error', reject);
      child.on('close', (code) => (code === 0 ? resolve(out.trim()) : reject(new Error(`exit ${ code }: ${ out }${ err }`))));
    }),
  };
}

const BOTH = ['CLAUDE_BROWSER_CDP', 'GITHUB_BROWSER_CDP'];
const connect = (name, more = '') => `node --input-type=module -e "$(cat "$WSD/connect.mjs")" ${ name } ${ more }`;
const NAMES = 'echo "$HARNESS_API $CLAUDE_HARNESS_API $CLAUDE_BROWSER_CDP $GITHUB_BROWSER_CDP"';

test('a skill that connects to either variable reaches the browser, which the .env from before refused it', { skip: SKIP }, async(t) => {
  const at = await rig(t);

  at.environment();
  const text = fs.readFileSync(at.env, 'utf8');

  for (const shell of ['dev-shell', 'e2e-shell']) {
    for (const name of BOTH) {
      assert.equal(await at.run(connect(name), { shell }), 'open', `${ shell }, ${ name }`);
    }
  }
  // The skills are told to source .env in a command of their own, which put the plain addresses back.
  assert.equal(await at.run(`set -a; . "$WSD/.env"; set +a; ${ connect(BOTH[0]) }`), 'open', 'sourced again in the command');
  // Before: the same lines without the new one.
  fs.writeFileSync(at.env, text.split('\n').filter((line) => !line.includes('DEV_PROOF_API')).join('\n'));
  assert.equal(await at.run(connect(BOTH[0])), '403');
  assert.equal(await at.run(connect(BOTH[1])), '403');
});

test('a connection stays open past the end of the proof it was made under, when a new one is refused', { skip: SKIP }, async(t) => {
  const at = await rig(t);

  at.environment();
  const said = await at.run(connect(BOTH[0], 'and-wait'), {
    onLine: (line, child) => {
      if (line === 'open') {
        at.later(PROOF_SESSION_MS + 1);
        child.stdin.write('go on\n');
      }
    },
  });

  assert.deepEqual(said.split('\n'), ['open', '403 still open']);
  assert.equal(await at.run(connect(BOTH[0])), 'open', 'the next command has a proof of its own');
});

test('only an address that is dev-api\'s moves, and only in a command with a proof', { skip: SKIP }, async(t) => {
  const at = await rig(t);
  // Sourced again, since dev-shell itself moves the first two after its own.
  const moved = `set -a; . "$WSD/.env"; set +a; [ "$HARNESS_API" = "$DEV_PROOF_API" ] && [ "$CLAUDE_HARNESS_API" = "$DEV_PROOF_API" ] && echo "$CLAUDE_BROWSER_CDP $GITHUB_BROWSER_CDP" | sed "s#$DEV_PROOF_API#proof#g"`;
  const own = ['http://localhost:9222', 'http://10.0.0.7:9222', '', `${ at.devApi }1/browser/cdp`];

  for (const address of own) {
    at.environment(address);
    assert.equal(await at.run(moved), `${ address } proof/browser/cdp`.trim(), address || 'unset');
  }
  const bare = await rig(t, { tickets: false });
  const plain = [bare.devApi, bare.devApi, browserRelayUrl(bare.devApi), browserRelayUrl(bare.devApi)];

  bare.environment();
  assert.equal(await bare.run(NAMES), plain.join(' '), 'no ticket, so no proof');
  // Sourced by a script that stops at an error or an unset name, and read as text (rancher-login.mjs, dev-api).
  for (const shell of ['sh', 'bash']) {
    assert.equal(execFileSync(shell, ['-euc', `. "$1"; ${ NAMES }`, shell, bare.env], { env: { PATH: process.env.PATH }, encoding: 'utf8' }).trim(), plain.join(' '));
  }
  const read = Object.fromEntries([...fs.readFileSync(bare.env, 'utf8').matchAll(/^([A-Z_]+)=(.*)$/gm)].map((m) => [m[1], m[2]]));

  assert.deepEqual(['HARNESS_API', 'CLAUDE_HARNESS_API', ...BOTH].map((name) => read[name]), plain);
});
