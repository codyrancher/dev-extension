// Multi-user phase 4, Wave 2 + P4.10 (Builder A): unit tests for P4.2 (proof-checked CDP relay & per-person
// browser/signin/contexts/tabs), P4.4 (per-person tool limits, password strip, clusterFull), P4.5 (/me/ranchers/ec2),
// P4.8 (admin-only read-only /system/fs & releaseRunnerShipped lte-live owner), and P4.10 (browser-adopt migration).
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  BROWSER_RELAY_PREFIX, BROWSER_RELAY_HOST,
  browserRelayUrl, browserRelayCheckCaller, browserRelayTarget, browserRelayPath,
  browserRelayRewriteBody, browserRelayHttp, browserRelayUpgrade,
} from '../dev-api/browser-relay.mjs';
import {
  TOOL_LIMITS, TOOL_LIMITS_PER_PERSON, TOOL_LIMIT_ONE,
  toolLimit, toolPerPersonLimit, toolLimitsFrom, toolStripPassword, toolSlotCheck, toolSlotRefusal,
} from '../tool-limits.mjs';
import {
  MIGRATE_P4_BROWSER_NAME, MIGRATE_P4_REGISTRY, MIGRATE_P4_BROWSER,
  migrateP4Phased, migrateP4BrowserPlaces, migrateP4BrowserCounts,
} from '../dev-api/migrate-p4-browser.mjs';
import { MIGRATE_P2_REGISTRY } from '../dev-api/migrate-p2.mjs';
import { MIGRATE_P3_REGISTRY } from '../dev-api/migrate-p3.mjs';
import { devApiSource } from './dev-api-shipped.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const serverSrc = fs.readFileSync(path.join(here, '..', 'dev-api', 'server.mjs'), 'utf8');
const sha256 = (text) => crypto.createHash('sha256').update(text).digest('hex');

// ── P4.2: Proof-checked CDP relay & per-person browser routes ────────────────────────────────────────────────

test('P4.2: browserRelayCheckCaller requires a proven caller and refuses unproven workspace pods with 403', () => {
  assert.equal(browserRelayCheckCaller({ class: 'person', username: 'u-alice' }).ok, true);
  assert.equal(browserRelayCheckCaller({ class: 'agent', userId: 'u-alice' }).ok, true);
  assert.equal(browserRelayCheckCaller({ class: 'workspace', workspace: 'lte-a', proof: { person: 'local---u-bob' } }).ok, true);

  const unprovenWs = browserRelayCheckCaller({ class: 'workspace', workspace: 'lte-a' });

  assert.equal(unprovenWs.ok, false);
  assert.equal(unprovenWs.status, 403);

  const anon = browserRelayCheckCaller(null);

  assert.equal(anon.ok, false);
  assert.equal(anon.status, 403);
});

test('P4.2: browserRelayTarget routes each actor to their own browser pod and validates/rewrites CDP paths', () => {
  const alice = { owner: 'local---u-alice', userId: 'u-alice', agentPod: 'dev-agents/agent' };
  const bob = { owner: 'local---u-bob', userId: 'u-bob' };

  assert.equal(browserRelayUrl('http://dev-api.dev-system.svc.cluster.local:8080/'), 'http://dev-api.dev-system.svc.cluster.local:8080/browser/cdp');
  assert.deepEqual(browserRelayTarget(alice), {
    namespace: 'dev-system', service: 'github-browser', adopted: true, host: 'github-browser.dev-system.svc.cluster.local', port: 9222,
  });
  assert.deepEqual(browserRelayTarget(bob), {
    namespace: 'dev-u-u-bob', service: 'browser', adopted: false, host: 'browser.dev-u-u-bob.svc.cluster.local', port: 9222,
  });
  assert.equal(browserRelayTarget(null), null);

  assert.equal(browserRelayPath(`${ BROWSER_RELAY_PREFIX }/json/version`), '/json/version');
  assert.equal(browserRelayPath(`${ BROWSER_RELAY_PREFIX }/json/new`, '?https%3A%2F%2Fgithub.com'), '/json/new?https%3A%2F%2Fgithub.com');
  assert.equal(browserRelayPath(`${ BROWSER_RELAY_PREFIX }/devtools/browser/abc-123`), '/devtools/browser/abc-123');
  assert.equal(browserRelayPath(`${ BROWSER_RELAY_PREFIX }/../etc/passwd`), '');
  assert.equal(browserRelayPath(`${ BROWSER_RELAY_PREFIX }/arbitrary/path`), '');

  const rewritten = browserRelayRewriteBody(
    JSON.stringify({ webSocketDebuggerUrl: 'ws://127.0.0.1:9222/devtools/browser/id-1' }),
    'dev-api.dev-system.svc.cluster.local:8080',
  );

  assert.equal(JSON.parse(rewritten).webSocketDebuggerUrl, 'ws://dev-api.dev-system.svc.cluster.local:8080/browser/cdp/devtools/browser/id-1');
});

test('P4.2: browserRelayHttp sends Host: 127.0.0.1:9222, rewrites debugger URL, and browserRelayUpgrade tunnels WS bytes', async() => {
  let seenHost = '';
  let seenUpgradePath = '';
  let seenUpgradeHost = '';
  const fakeBrowser = http.createServer((req, res) => {
    seenHost = req.headers.host || '';
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ Browser: 'Chrome/Test', webSocketDebuggerUrl: 'ws://127.0.0.1:9222/devtools/browser/xyz' }));
  });

  const openSockets = new Set();
  fakeBrowser.on('upgrade', (req, sock) => {
    openSockets.add(sock);
    sock.on('close', () => openSockets.delete(sock));
    seenUpgradePath = req.url || '';
    seenUpgradeHost = req.headers.host || '';
    sock.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n');
    sock.on('data', (chunk) => sock.write(chunk));
  });

  await new Promise((resolve) => fakeBrowser.listen(0, '127.0.0.1', resolve));
  const browserPort = fakeBrowser.address().port;
  const target = { host: '127.0.0.1', port: browserPort };

  const relay = http.createServer(async(req, res) => {
    await browserRelayHttp({
      req, res, target, upstreamPath: browserRelayPath(req.url), lookup: async() => ({ address: '127.0.0.1' }), httpModule: http,
    });
  });

  relay.on('upgrade', (req, socket, head) => {
    openSockets.add(socket);
    socket.on('close', () => openSockets.delete(socket));
    browserRelayUpgrade({
      req, socket, head, target, upstreamPath: browserRelayPath(req.url), lookup: async() => ({ address: '127.0.0.1' }), netModule: net,
    });
  });

  await new Promise((resolve) => relay.listen(0, '127.0.0.1', resolve));
  const relayPort = relay.address().port;

  try {
    const resp = await fetch(`http://127.0.0.1:${ relayPort }/browser/cdp/json/version`);
    const body = await resp.json();

    assert.equal(resp.status, 200);
    assert.equal(seenHost, BROWSER_RELAY_HOST);
    assert.equal(body.webSocketDebuggerUrl, `ws://127.0.0.1:${ relayPort }/browser/cdp/devtools/browser/xyz`);

    // When proxied through dev-proof's loopback listener, x-forwarded-host keeps WebSocket upgrades on 127.0.0.1:<port>.
    const fwdResp = await fetch(`http://127.0.0.1:${ relayPort }/browser/cdp/json/version`, {
      headers: { 'x-forwarded-host': '127.0.0.1:43210' },
    });
    const fwdBody = await fwdResp.json();

    assert.equal(fwdBody.webSocketDebuggerUrl, 'ws://127.0.0.1:43210/browser/cdp/devtools/browser/xyz');

    // Non-loopback x-forwarded-host is ignored and falls back to Host.
    const badFwdResp = await fetch(`http://127.0.0.1:${ relayPort }/browser/cdp/json/version`, {
      headers: { 'x-forwarded-host': 'evil.example:9222' },
    });
    const badFwdBody = await badFwdResp.json();

    assert.equal(badFwdBody.webSocketDebuggerUrl, `ws://127.0.0.1:${ relayPort }/browser/cdp/devtools/browser/xyz`);

    const echoed = await new Promise((resolve, reject) => {
      const sock = net.connect({ host: '127.0.0.1', port: relayPort }, () => {
        sock.write('GET /browser/cdp/devtools/browser/xyz HTTP/1.1\r\nHost: 127.0.0.1\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n\r\n');
      });
      let buf = '';

      sock.on('data', (chunk) => {
        buf += chunk.toString('utf8');
        if (buf.includes('101 Switching Protocols') && !buf.includes('PING-CDP')) {
          sock.write('PING-CDP');
        } else if (buf.includes('PING-CDP')) {
          sock.destroy();
          resolve(buf);
        }
      });
      sock.on('error', reject);
    });

    assert.equal(seenUpgradePath, '/devtools/browser/xyz');
    assert.equal(seenUpgradeHost, BROWSER_RELAY_HOST);
    assert.ok(echoed.includes('PING-CDP'));
  } finally {
    for (const s of openSockets) {
      s.destroy();
    }
    relay.closeAllConnections?.();
    fakeBrowser.closeAllConnections?.();
    relay.close();
    fakeBrowser.close();
  }
});

test('P4.2: server.mjs drops /github/signin and /browser/contexts from HUB_SHARED, scopes tab close with 403, and points githubCdp at relay', () => {
  const hubLine = serverSrc.match(/const HUB_SHARED = new Set\(\[[^\]]+\]\);/)?.[0] || '';

  assert.ok(hubLine, 'HUB_SHARED exists');
  assert.doesNotMatch(hubLine, /\/github\/signin/);
  assert.doesNotMatch(hubLine, /\/browser\/contexts/);
  assert.match(serverSrc, /browserCdp:\s+identity\.leased \? browserRelayUrl\(DEV_API_FOR_PODS\) : 'http:\/\/localhost:9222'/);
  assert.match(serverSrc, /githubCdp:\s+browserRelayUrl\(DEV_API_FOR_PODS\)/);
  assert.match(serverSrc, /if \(!targetInfos\.some\(\(t\) => t\?\.targetId === targetId\)\) \{\s*throw failure\(403, 'Not yours\.'\);/);
});

// ── P4.4: Per-person tool limits, password strip, clusterFull, rancher-master ────────────────────────────────

test('P4.4: per-person tool limits name only caller workspaces; cluster ceiling names nobody else; passwords stripped', () => {
  const NOW = Date.parse('2026-12-12T12:00:00Z');
  const in30 = new Date(NOW + 30 * 60_000).toISOString();
  const in60 = new Date(NOW + 60 * 60_000).toISOString();

  assert.deepEqual(TOOL_LIMITS_PER_PERSON, { 'dev-server': 2, e2e: 1 });
  assert.equal(toolPerPersonLimit('dev-server'), 2);
  assert.equal(toolPerPersonLimit('e2e'), 1);
  assert.equal(toolPerPersonLimit('extension-live'), 0);
  assert.equal(TOOL_LIMIT_ONE['dev-server'], 'dev server');

  const parsed = toolLimitsFrom(JSON.stringify({ perPerson: { 'dev-server': 1, e2e: 2 }, cluster: { 'dev-server': 4 } }));

  assert.deepEqual(parsed.perPerson, { 'dev-server': 1, e2e: 2 });
  assert.deepEqual(parsed.cluster, { 'dev-server': 4, 'extension-live': 1, e2e: 2 });
  assert.deepEqual(toolLimitsFrom('not-json').perPerson, TOOL_LIMITS_PER_PERSON);

  // Strip password for GET /tools while preserving username & secret reference.
  const stripped = toolStripPassword({ kind: 'rancher', workspace: 'lte-a', login: { username: 'admin', password: 'FAKE-password', secret: 'ns/rancher-admin' } });

  assert.deepEqual(stripped.login, { username: 'admin', secret: 'ns/rancher-admin' });
  assert.equal('password' in stripped.login, false);

  // Alice has 2 dev-servers (personal cap 2, cluster cap 3); Bob has 0.
  const holders = [
    { workspace: 'lte-a1', owner: 'local---u-alice', expires: in60 },
    { workspace: 'lte-a2', owner: 'local---u-alice', expires: in30 },
  ];

  // Alice's 3rd dev-server hits personal cap, naming ONLY Alice's workspaces sorted by earliest lease end.
  const alicePersonal = toolSlotCheck('dev-server', 'lte-a3', holders, NOW, { owner: 'local---u-alice' });

  assert.equal(alicePersonal.refused, true);
  assert.equal(alicePersonal.reason, 'personal');
  assert.equal(alicePersonal.status, 409);
  assert.match(alicePersonal.message, /^You can run up to 2 dev servers at a time, and all 2 are in use: lte-a2 \(lease ends in 30 min\), lte-a1 \(lease ends in 1 h\)\./);

  // Alice renewing her existing workspace succeeds.
  assert.equal(toolSlotCheck('dev-server', 'lte-a1', holders, NOW, { owner: 'local---u-alice' }).refused, false);

  // Bob can still start a dev-server (0 of 2 personal, 2 of 3 cluster).
  assert.equal(toolSlotCheck('dev-server', 'lte-b1', holders, NOW, { owner: 'local---u-bob' }).refused, false);

  // Once Bob takes the 3rd slot, Carol (0 of 2 personal) hits the cluster ceiling; refusal names NO workspaces.
  const fullHolders = [...holders, { workspace: 'lte-b1', owner: 'local---u-bob', expires: in60 }];
  const carolCluster = toolSlotCheck('dev-server', 'lte-c1', fullHolders, NOW, { owner: 'local---u-carol' });

  assert.equal(carolCluster.refused, true);
  assert.equal(carolCluster.reason, 'cluster');
  assert.equal(carolCluster.status, 409);
  assert.equal(carolCluster.message, 'All 3 dev servers on this Rancher are in use right now. Try again once one stops or its lease ends.');
  assert.doesNotMatch(carolCluster.message, /lte-a1|lte-a2|lte-b1/);

  // Singular personal refusal for e2e (per-person limit 1).
  const e2ePersonal = toolSlotRefusal('e2e', 'lte-a2', [{ workspace: 'lte-a1', owner: 'local---u-alice', expires: in30 }], NOW, { owner: 'local---u-alice' });

  assert.match(e2ePersonal, /^You can run 1 e2e runner at a time, and lte-a1 \(lease ends in 30 min\) is using yours\./);
});

test('P4.4: server.mjs filters GET /tools by owner, strips passwords, exposes clusterFull, and keeps rancher-master writes admin-only', () => {
  assert.match(serverSrc, /tools\.push\(toolStripPassword\(item\)\);/);
  assert.match(serverSrc, /limits:\s*\{ perPerson: configured\.perPerson, cluster: configured\.cluster \},\s*clusterFull,/);
  assert.match(serverSrc, /\['PUT', \/\^\\\/rancher-master\$\/[\s\S]*?'a'\],/);
  assert.match(serverSrc, /\['DELETE', \/\^\\\/rancher-master\$\/[\s\S]*?'a'\],/);
});

// ── P4.5 & P4.8: /me/ranchers/ec2, /system/fs, and releaseRunnerShipped lte-live owner ───────────────────────

test('P4.5 & P4.8: /me/ranchers/ec2 is p:me; /system/fs is admin-only read-only; releaseRunnerShipped attributes lte-live owner', () => {
  assert.match(serverSrc, /\['GET', \/\^\\\/me\\\/ranchers\\\/ec2\$\/, async\(m, url, body, req\) => personEc2RanchersGet\(req\), 'p:me'\],/);
  assert.match(serverSrc, /\['PUT', \/\^\\\/me\\\/ranchers\\\/ec2\$\/, async\(m, url, body, req\) => personEc2RanchersPut\(req, body \|\| \{\}\), 'p:me'\],/);
  assert.match(serverSrc, /\['GET', \/\^\\\/system\\\/fs\$\/, async\(m, url\) => systemFsList\(url\), 'a'\],/);
  assert.match(serverSrc, /\['GET', \/\^\\\/system\\\/fs\\\/file\$\/, async\(m, url\) => systemFsFile\(url\), 'a'\],/);
  assert.doesNotMatch(serverSrc, /\['(?:POST|PUT|PATCH|DELETE)', \/\^\\\/system\\\/fs/);
  assert.match(serverSrc, /const slotInstance = await installationNamed\(workspace\)\.catch\(\(\) => null\);[\s\S]*?taken\.entry\.owner = slotOwnerOk \? slotOwner : String\(\(await personOf\(req\)\)\?\.owner \|\| ''\);/);
});

// ── P4.10: browser-adopt migration ───────────────────────────────────────────────────────────────────────────

test('P4.10: MIGRATE_P4_REGISTRY, migrateP4Phased, and migrateP4BrowserPlaces follow phase 4 rules', () => {
  assert.deepEqual(MIGRATE_P4_REGISTRY, [{
    name: MIGRATE_P4_BROWSER_NAME, step: 'P4.10', phase: 4, label: 'Keep the GitHub browser session with its person',
  }]);

  const phased = migrateP4Phased(
    [{ name: 'p1-x' }, { name: MIGRATE_P2_REGISTRY[0].name }, { name: MIGRATE_P3_REGISTRY[0].name }, { name: MIGRATE_P4_BROWSER_NAME }],
    MIGRATE_P2_REGISTRY,
    MIGRATE_P3_REGISTRY,
  );

  assert.deepEqual(phased.map((m) => m.phase), [1, 2, 3, 4]);

  const adopted = { owner: 'local---u-alice', userId: 'u-alice', agentPod: 'dev-agents/agent' };
  const other = { owner: 'local---u-bob', userId: 'u-bob' };

  // Phase 4 R2 (P4.11): pre-Finish dev-system fallback removed; adopted person always reads dev-u-<id>.
  assert.equal(migrateP4BrowserPlaces(adopted).legacy, false);
  assert.equal(migrateP4BrowserPlaces(adopted).signin.namespace, 'dev-u-u-alice');
  assert.equal(migrateP4BrowserPlaces(adopted).contexts.namespace, 'dev-u-u-alice');
  assert.equal(migrateP4BrowserPlaces(other).legacy, false);
  assert.equal(migrateP4BrowserPlaces(other).signin.namespace, 'dev-u-u-bob');
});

test('P4.10: browser-adopt plan/apply/verify/restore/M2/M13/M8 keep dev-system/github-browser untouched', async() => {
  const alice = { owner: 'local---u-alice', userId: 'u-alice', agentPod: 'dev-agents/agent' };
  const store = new Map([
    ['/apis/apps/v1/namespaces/dev-system/deployments/github-browser', { metadata: { uid: 'dep-uid-1', name: 'github-browser' }, spec: { replicas: 1 } }],
    ['/api/v1/namespaces/dev-system/configmaps/dev-github-signin', {
      metadata: { uid: 'signin-uid-1', name: 'dev-github-signin' },
      data:     { 'signin.json': JSON.stringify({ asks: [{ who: 'lte-a', reason: 'upload', at: '2026-12-12T10:00:00Z' }] }) },
    }],
    ['/api/v1/namespaces/dev-system/configmaps/dev-browser-contexts', {
      metadata: { uid: 'ctx-uid-1', name: 'dev-browser-contexts' },
      data:     { 'contexts.json': JSON.stringify({ contexts: { 'lte-a': { id: 'ctx-1', created: '2026-12-12T09:00:00Z', used: '2026-12-12T10:05:00Z' } } }) },
    }],
    ['/api/v1/namespaces/dev-u-u-alice/configmaps/person', {
      apiVersion: 'v1', kind: 'ConfigMap',
      metadata:   { namespace: 'dev-u-u-alice', name: 'person', resourceVersion: '1' },
      data:       { 'person.json': JSON.stringify(alice) },
    }],
  ]);
  const writes = [];
  const k8s = async(p, init = {}) => {
    const method = (init.method || 'GET').toUpperCase();

    if (method === 'GET') {
      if (!store.has(p)) {
        throw Object.assign(new Error(`404 ${ p }`), { status: 404 });
      }

      return structuredClone(store.get(p));
    }
    writes.push({ method, path: p });
    const body = JSON.parse(init.body);
    const key = method === 'POST' ? `${ p }/${ body.metadata.name }` : p;

    store.set(key, body);

    return structuredClone(body);
  };
  const deps = { k8s, hash: sha256, adopted: async() => alice, browserPath: '/var/lib/rancher/dev/browser' };

  // M8 counts in R2 read only dev-u-<id> (empty before apply, populated after apply).
  const beforeCounts = await migrateP4BrowserCounts({ k8s, persons: [alice] });

  assert.equal(beforeCounts.signinAsks.length, 0);
  assert.equal(beforeCounts.browserContexts.length, 0);

  // Plan reads only, writes nothing.
  const plan = await MIGRATE_P4_BROWSER.plan(deps);

  assert.equal(writes.length, 0);
  assert.equal(plan.items.length, 1);
  assert.deepEqual(plan.counts, { signinAsks: 1, browserContexts: 1 });
  assert.deepEqual(MIGRATE_P4_BROWSER.count(plan), { signinAsks: 1, browserContexts: 1 });

  // Apply updates person record and copies asks + contexts; NEVER touches dev-system/*.
  const applied = await MIGRATE_P4_BROWSER.apply(plan.items[0], deps);

  assert.equal(applied.state, 'applied');
  assert.equal(writes.some((w) => w.path.includes('/namespaces/dev-system/')), false, 'never writes to dev-system/*');
  const updatedPerson = JSON.parse(store.get('/api/v1/namespaces/dev-u-u-alice/configmaps/person').data['person.json']);

  assert.equal(updatedPerson.browser, 'dev-system/github-browser');
  assert.equal(updatedPerson.browserPath, '/var/lib/rancher/dev/browser');

  // Verify (M12) passes and M8 counts after Finish find the migrated asks & contexts in dev-u-<id>.
  assert.deepEqual(await MIGRATE_P4_BROWSER.verify(plan.items[0], deps), { ok: true });
  const afterCounts = await migrateP4BrowserCounts({ k8s, persons: [alice] });

  assert.equal(afterCounts.signinAsks.length, 1);
  assert.equal(afterCounts.browserContexts.length, 1);

  // Restore (Undo, M7) writes nothing.
  const writesBeforeRestore = writes.length;
  const restored = await MIGRATE_P4_BROWSER.restore(plan.items[0], deps);

  assert.equal(restored.state, 'restored');
  assert.equal(writes.length, writesBeforeRestore);

  // M13 newest-wins: newer ask in dev-u-u-alice/github-signin is preserved across re-Finish.
  const newerTarget = store.get('/api/v1/namespaces/dev-u-u-alice/configmaps/github-signin');

  newerTarget.data['signin.json'] = JSON.stringify({ asks: [{ who: 'lte-new', reason: 'newer', at: '2026-12-12T12:00:00Z' }] });
  const rePlan = await MIGRATE_P4_BROWSER.plan(deps);
  const reApplied = await MIGRATE_P4_BROWSER.apply(rePlan.items[0], deps);

  assert.equal(reApplied.state, 'applied');
  assert.ok(reApplied.keptNewer?.signin, 'kept newer target asks under M13');
  assert.equal(JSON.parse(store.get('/api/v1/namespaces/dev-u-u-alice/configmaps/github-signin').data['signin.json']).asks[0].who, 'lte-new');

  // M2: mutating old asks between plan and apply fails cleanly.
  const oldSignin = store.get('/api/v1/namespaces/dev-system/configmaps/dev-github-signin');

  oldSignin.data['signin.json'] = JSON.stringify({ asks: [{ who: 'lte-drift', reason: 'changed', at: '2026-12-12T13:00:00Z' }] });
  const m2Fail = await MIGRATE_P4_BROWSER.apply(rePlan.items[0], deps);

  assert.equal(m2Fail.state, 'failed');
  assert.match(m2Fail.why, /changed since the plan/);
});

test('shipped dev-api bundle includes browserRelay, toolSlotCheck, systemFsList, and MIGRATE_P4_BROWSER', () => {
  const shipped = devApiSource();

  assert.ok(shipped.includes('function browserRelayCheckCaller('));
  assert.ok(shipped.includes('function toolSlotCheck('));
  assert.ok(shipped.includes('async function personEc2RanchersGet('));
  assert.ok(shipped.includes('async function systemFsList('));
  assert.ok(shipped.includes('MIGRATE_P4_BROWSER'));
});

test('N=50 regressions: browserRelayHttp ENOTFOUND returns 503 without throwing, /browser/cdp matches server.mjs, browser-adopt uses personPodRoots, GET /tools and GET /defaults/layout are p:me', async() => {
  // (a) ENOTFOUND on browserRelayHttp answers 503 JSON without throwing/crashing.
  let statusCode = 0;
  let headers = {};
  let body = '';
  const fakeRes = {
    headersSent: false,
    writeHead(code, h) {
      statusCode = code;
      headers = h;
      this.headersSent = true;
    },
    end(chunk) {
      body = String(chunk || '');
    },
  };
  const enotfound = Object.assign(new Error('getaddrinfo ENOTFOUND browser.dev-u-u-mg272.svc.cluster.local'), { code: 'ENOTFOUND' });

  await assert.doesNotReject(() => browserRelayHttp({
    req:          { method: 'GET', headers: {} },
    res:          fakeRes,
    target:       { host: 'browser.dev-u-u-mg272.svc.cluster.local', port: 9222 },
    upstreamPath: '/json/version',
    lookup:       async() => {
      throw enotfound;
    },
    httpModule: http,
  }));
  assert.equal(statusCode, 503);
  assert.equal(headers['content-type'], 'application/json');
  assert.match(JSON.parse(body).error, /ENOTFOUND/);

  // (b) /browser/cdp/json/version matches server.mjs handlerRoutes and HTTP/WS relay patterns.
  assert.match(serverSrc, /\{ method: 'GET', pattern: \/\^\\\/browser\\\/cdp\(\?:\\\/\.\*\)\?\$\/, cls: 'p:me' \}/);
  assert.match(serverSrc, /const wantsCdp = \/\^\\\/browser\\\/cdp\(\?:\\\/\.\*\)\?\$\/\.exec\(url\.pathname\);/);
  assert.ok(/^\/browser\/cdp(?:\/.*)?$/.test('/browser/cdp/json/version'));

  // (c) browser-adopt plan deps in server.mjs uses personPodRoots.get() and never undefined personNodeRoots.
  assert.doesNotMatch(serverSrc, /\bpersonNodeRoots\b/);
  assert.match(serverSrc, /MIGRATE_P4_BROWSER[\s\S]{0,300}personPodRoots\.get\(\)/);

  // (d) GET /tools and GET /defaults/layout are both class p:me in server.mjs.
  assert.match(serverSrc, /\['GET', \/\^\\\/defaults\\\/layout\$\/, async\(\) => defaultsLayoutRead\(\), 'p:me'\],/);
  assert.match(serverSrc, /\['GET', \/\^\\\/tools\$\/, [\s\S]*?clusterFull,\n {4}\};\n {2}\}, 'p:me'\],/);
});
