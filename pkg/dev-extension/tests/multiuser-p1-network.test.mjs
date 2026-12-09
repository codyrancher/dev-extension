// Multi-user P1.10 (S11, S12): tool Services are ClusterIP, toolState names no node port, and dev-api keeps the
// NetworkPolicies network-policies.mjs describes (network-policy-loop.mjs), probing each write before and after and
// putting back one that cut its target off. The loop over a fake apiserver and fake probes; server.mjs's own pieces.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  networkPolicyLoopFor, networkPolicyLoopReach, networkPolicyLoopReached, networkPolicyLoopSources, NETWORK_POLICY_LOOP_SETTLE_MS,
} from '../dev-api/network-policy-loop.mjs';
import { NETWORK_POLICIES_LABEL } from '../dev-api/network-policies.mjs';
import { systemHealthNetwork, systemHealthOf } from '../dev-api/system-health.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const server = fs.readFileSync(path.join(here, '..', 'dev-api', 'server.mjs'), 'utf8');
const failure = (status, message) => Object.assign(new Error(message), { status });

/** A top-level function of server.mjs, whole. */
function fn(name) {
  const start = server.search(new RegExp(`^(async )?function ${ name }\\(`, 'm'));
  const end = server.indexOf('\n}\n', start);

  assert.ok(start >= 0 && end > start, `server.mjs has no ${ name }`);

  return server.slice(start, end + 2);
}

/** An apiserver holding NetworkPolicies, with every write recorded. */
function apiserver(initial = []) {
  const held = new Map(initial.map((p) => [`${ p.metadata.namespace }/${ p.metadata.name }`, p]));
  const writes = [];
  let rv = 1;

  async function k8s(p, init = {}) {
    const method = init.method || 'GET';
    const body = init.body ? JSON.parse(init.body) : null;

    writes.push(method === 'GET' ? null : `${ method } ${ p.replace('/apis/networking.k8s.io/v1/namespaces/', '') }`);
    if (method === 'GET' && p.startsWith('/apis/networking.k8s.io/v1/networkpolicies?labelSelector=')) {
      return { items: [...held.values()] };
    }
    const m = /^\/apis\/networking\.k8s\.io\/v1\/namespaces\/([^/]+)\/networkpolicies(?:\/([^/?]+))?$/.exec(p);

    if (!m) {
      throw failure(404, p);
    }
    const key = `${ m[1] }/${ m[2] || body?.metadata?.name }`;

    if (method === 'POST') {
      if (held.has(key)) {
        throw failure(409, key);
      }
      held.set(key, { ...body, metadata: { ...body.metadata, resourceVersion: String(rv++) } });

      return held.get(key);
    }
    if (method === 'PUT') {
      held.set(key, { ...body, metadata: { ...body.metadata, resourceVersion: String(rv++) } });

      return held.get(key);
    }
    if (method === 'DELETE') {
      if (!held.delete(key)) {
        throw failure(404, key);
      }

      return {};
    }
    throw failure(405, p);
  }

  return { k8s, held, writes: () => writes.filter(Boolean) };
}

const A = 'local---u-a';
const B = 'local---u-b';
const INPUTS = {
  workspaces: [
    { name: 'lte-a', namespace: 'dev-lte-a', owner: A },
    { name: 'lte-a2', namespace: 'dev-lte-a2', owner: A },
    { name: 'lte-b', namespace: 'dev-lte-b', owner: B },
  ],
  tools: [
    {
      namespace: 'dev-lte-a-dev-server', workspace: 'lte-a', kind: 'dev-server', port: 8005, scheme: 'https',
    },
    {
      namespace: 'dev-lte-b-firefox', workspace: 'lte-b', kind: 'firefox', port: 3000, scheme: 'http',
    },
  ],
  browserOwner:     A,
  apiserverSources: ['10.42.0.1'],
};

/** A loop whose probes answer from `answers` (by service, before and after a write). */
function loop({
  server: api = apiserver(), inputs = INPUTS, mode = 'on', holder = true, cut = [],
} = {}) {
  const probes = [];
  const written = new Set();
  const logs = [];
  const realK8s = api.k8s;

  // Which namespaces have a policy now, for the probes.
  api.k8s = async(p, init = {}) => {
    const out = await realK8s(p, init);
    const ns = /namespaces\/([^/]+)\/networkpolicies/.exec(p)?.[1];

    if (ns && (init.method === 'POST' || init.method === 'PUT')) {
      written.add(ns);
    }
    if (ns && init.method === 'DELETE') {
      written.delete(ns);
    }

    return out;
  };
  const l = networkPolicyLoopFor({
    k8s:    (p, init) => api.k8s(p, init),
    // A target in `cut` stops answering once a policy is written in front of it.
    reach:  async(probe) => {
      probes.push(probe && `${ probe.via } ${ probe.scheme ? `${ probe.scheme }:` : '' }${ probe.namespace }/${ probe.service }:${ probe.port }`);

      return { reached: !(cut.includes(probe.namespace) && written.has(probe.namespace)), error: 'error trying to reach service: i/o timeout' };
    },
    inputs: async() => (typeof inputs === 'function' ? inputs() : inputs),
    mode:   () => mode,
    holder: () => holder,
    sleep:  async(ms) => {
      assert.equal(ms, NETWORK_POLICY_LOOP_SETTLE_MS);
    },
    now: () => Date.UTC(2026, 11, 8, 12),
    log: (line) => logs.push(line),
  });

  return {
    l, api, probes, logs,
  };
}

test('the first look writes every policy, each probed the way it is reached, before and after', async() => {
  const { l, api, probes } = loop();
  const report = await l.tick();

  assert.deepEqual(api.writes(), [
    'POST dev-agents/networkpolicies', 'POST dev-system/networkpolicies', 'POST dev-lte-a-dev-server/networkpolicies', 'POST dev-lte-b-firefox/networkpolicies',
  ]);
  assert.deepEqual(probes, [
    'direct dev-agents/agents-api:8111', 'direct dev-agents/agents-api:8111',
    'proxy dev-system/github-browser:3000', 'proxy dev-system/github-browser:3000',
    'proxy https:dev-lte-a-dev-server/dev-lte-a-dev-server:8005', 'proxy https:dev-lte-a-dev-server/dev-lte-a-dev-server:8005',
    'proxy http:dev-lte-b-firefox/dev-lte-b-firefox:3000', 'proxy http:dev-lte-b-firefox/dev-lte-b-firefox:3000',
  ]);
  assert.equal(report.written, 4);
  assert.deepEqual(report.rolledBack, []);
  // A's tool lets in A's two workspaces and no one else's.
  const tool = api.held.get('dev-lte-a-dev-server/dev-tool');

  assert.deepEqual(tool.spec.ingress[0].from[1], { namespaceSelector: { matchExpressions: [{ key: 'kubernetes.io/metadata.name', operator: 'In', values: ['dev-lte-a', 'dev-lte-a2'] }] } });
  assert.ok(tool.spec.ingress[0].from.some((f) => f.ipBlock?.cidr === '10.42.0.1/32'), 'the apiserver\'s proxy, for the person\'s pages');

  // Nothing moved: nothing is written or probed again.
  probes.length = 0;
  const again = await l.tick();

  assert.equal(again.held, 4);
  assert.equal(again.written, 4);
  assert.deepEqual(probes, []);
});

test('a policy that cuts its target off is put back at once, listed, and not written again while it would be the same', async() => {
  const { l, api, logs } = loop({ cut: ['dev-lte-b-firefox'] });
  const report = await l.tick();

  assert.equal(api.held.has('dev-lte-b-firefox/dev-tool'), false, 'none was there before, so none is there now');
  assert.ok(api.held.has('dev-lte-a-dev-server/dev-tool'));
  assert.deepEqual(report.rolledBack, [{
    policy: 'dev-lte-b-firefox/dev-tool', why: 'its target answered before the policy and not after (error trying to reach service: i/o timeout), so it was deleted again', at: '2026-12-08T12:00:00.000Z',
  }]);
  assert.match(logs[0], /^dev-lte-b-firefox\/dev-tool: removed: /);
  const writes = api.writes().length;

  await l.tick();
  assert.equal(api.writes().length, writes, 'the same policy is not tried again');

  const health = systemHealthNetwork(l.report());

  assert.match(health.warn, /dev-lte-b-firefox\/dev-tool/);
  assert.equal(systemHealthOf({ network: l.report() }).attention, 1);
  assert.equal(systemHealthNetwork({}), null, 'before its first look');
});

test('a changed policy that cuts its target off is put back as it was', async() => {
  const older = {
    apiVersion: 'networking.k8s.io/v1',
    kind:       'NetworkPolicy',
    metadata:   {
      namespace: 'dev-lte-b-firefox', name: 'dev-tool', resourceVersion: '7', labels: { [NETWORK_POLICIES_LABEL]: 'tool', 'app.kubernetes.io/managed-by': 'dev-api' },
    },
    spec: { podSelector: {}, policyTypes: ['Ingress'], ingress: [{ from: [{ podSelector: {} }] }] },
  };
  const { l, api } = loop({ server: apiserver([older]), cut: ['dev-lte-b-firefox'] });

  await l.tick();
  assert.deepEqual(api.held.get('dev-lte-b-firefox/dev-tool').spec, older.spec);
});

test('without the apiserver\'s address only agents-api\'s policy is written, and nothing of ours is removed', async() => {
  const kept = {
    metadata: { namespace: 'dev-lte-a-dev-server', name: 'dev-tool', labels: { [NETWORK_POLICIES_LABEL]: 'tool', 'app.kubernetes.io/managed-by': 'dev-api' } },
    spec:     { podSelector: {} },
  };
  const { l, api } = loop({ server: apiserver([kept]), inputs: { ...INPUTS, apiserverSources: [] } });
  const report = await l.tick();

  assert.deepEqual(api.writes(), ['POST dev-agents/networkpolicies']);
  assert.match(report.waiting, /not known yet/);
  assert.ok(api.held.has('dev-lte-a-dev-server/dev-tool'));
});

test('off removes every policy dev-api wrote and no other; a process that does not hold the Lease does nothing', async() => {
  const ours = { metadata: { namespace: 'dev-agents', name: 'dev-agents-api', labels: { [NETWORK_POLICIES_LABEL]: 'agents-api', 'app.kubernetes.io/managed-by': 'dev-api' } }, spec: {} };
  const theirs = { metadata: { namespace: 'dev-agents', name: 'theirs', labels: { [NETWORK_POLICIES_LABEL]: 'agents-api' } }, spec: {} };
  const idle = loop({ server: apiserver([ours, theirs]), holder: false });

  await idle.l.tick();
  assert.deepEqual(idle.api.writes(), []);
  const off = loop({ server: apiserver([ours, theirs]), mode: 'off' });
  const report = await off.l.tick();

  assert.deepEqual(off.api.writes(), ['DELETE dev-agents/networkpolicies/dev-agents-api']);
  assert.equal(report.mode, 'off');
  assert.equal(systemHealthNetwork(report).mode, 'off');
});

test('a policy the apiserver refuses is that one\'s failure; the others are written', async() => {
  const api = apiserver();
  const real = api.k8s;

  api.k8s = async(p, init = {}) => {
    if (init.method === 'POST' && p.includes('dev-lte-a-dev-server')) {
      throw failure(403, 'namespace dev-lte-a-dev-server is being terminated');
    }

    return real(p, init);
  };
  const { l } = loop({ server: api });
  const report = await l.tick();

  assert.equal(report.written, 3);
  assert.match(report.failed, /^1 could not be written: dev-lte-a-dev-server\/dev-tool: namespace dev-lte-a-dev-server is being terminated/);
  assert.equal(systemHealthNetwork(report).failed, report.failed);
});

test('a probe: any answer is the target\'s, except the apiserver\'s own word for one it could not reach', async() => {
  assert.deepEqual(networkPolicyLoopReached(200), { reached: true });
  assert.deepEqual(networkPolicyLoopReached(401), { reached: true }, 'agents-api refuses without its token, and answered');
  assert.deepEqual(networkPolicyLoopReached(503, 'the target\'s own 503'), { reached: true });
  assert.equal(networkPolicyLoopReached(503, '{"message":"error trying to reach service: dial tcp 10.42.0.9:3000: i/o timeout"}').reached, false);
  assert.equal(networkPolicyLoopReached(503, 'no endpoints available for service "x"').reached, false);

  const asked = [];
  const reach = networkPolicyLoopReach({
    fetch: async(url, init) => {
      asked.push([url, init.headers?.authorization || '']);
      if (url.includes('down')) {
        throw new Error('The operation was aborted due to timeout');
      }

      return new Response(url.includes('cut') ? 'error trying to reach service: dial tcp: connect: connection refused' : 'ok', { status: url.includes('cut') ? 503 : 200 });
    },
    root:  'https://kubernetes.default.svc',
    token: () => 'sa-token',
  });

  assert.deepEqual(await reach({
    via: 'direct', namespace: 'dev-agents', service: 'agents-api', port: 8111, path: '/',
  }), { reached: true });
  assert.deepEqual(await reach({
    via: 'proxy', namespace: 'dev-x', service: 'dev-x', port: 8005, path: '/', scheme: 'https',
  }), { reached: true });
  assert.equal((await reach({
    via: 'proxy', namespace: 'cut', service: 'cut', port: 3000, path: '/',
  })).reached, false);
  assert.equal((await reach({
    via: 'direct', namespace: 'down', service: 'down', port: 1, path: '/',
  })).reached, false);
  assert.equal(await reach(null), null);
  assert.deepEqual(asked.slice(0, 2), [
    ['http://agents-api.dev-agents.svc:8111/', ''],
    ['https://kubernetes.default.svc/api/v1/namespaces/dev-x/services/https:dev-x:8005/proxy/', 'Bearer sa-token'],
  ]);
});

test('the apiserver\'s address is read off the request it proxies back, by its nonce alone', async() => {
  let n = 0;
  const later = [];
  const sources = networkPolicyLoopSources({
    nonce: () => `n${ ++n }`,
    ask:   async(nonce) => {
      sources.seen('someone-else', '10.9.9.9');
      sources.seen(nonce, '::ffff:10.42.0.1');
    },
    setTimer: (f) => later.push(f),
  });

  assert.deepEqual(await sources.learn(), ['10.42.0.1']);
  const silent = networkPolicyLoopSources({ nonce: () => 'x', ask: async() => { throw new Error('403'); }, setTimer: (f) => f() });

  assert.deepEqual(await silent.learn(), [], 'a proxy that never called back teaches nothing');
});

test('server.mjs: tool Services are ClusterIP with no node port, and toolState names none', () => {
  const toolClusterIp = new Function(`${ fn('toolClusterIp') }\nreturn toolClusterIp;`)();
  const service = {
    kind: 'Service', metadata: { name: 'x' }, spec: { type: 'NodePort', selector: { app: 'x' }, ports: [{ name: 'http', port: 3000, targetPort: 'http', nodePort: 31000 }, { name: 'bidi', port: 9223, nodePort: 31001 }] },
  };

  assert.deepEqual(toolClusterIp(service).spec, {
    type: 'ClusterIP', selector: { app: 'x' }, ports: [{ name: 'http', port: 3000, targetPort: 'http' }, { name: 'bidi', port: 9223 }],
  });
  assert.deepEqual(toolClusterIp({ kind: 'Service', spec: { ports: [{ port: 80 }] } }).spec, { type: 'ClusterIP', ports: [{ port: 80 }] }, 'a template with no type says ClusterIP, so a merge patch changes a NodePort one');
  const deployment = { kind: 'Deployment', spec: { replicas: 1 } };

  assert.equal(toolClusterIp(deployment), deployment);
  assert.match(fn('renderTool'), /await applyObject\(toolClusterIp\(rendered\)\);/);
  assert.doesNotMatch(fn('podTool'), /nodePort|NodePort/);
});

test('server.mjs: the loop on the holder, the inputs refused without the installations, the source route, the health input', () => {
  const inputs = fn('networkPolicyInputs');

  assert.match(inputs, /if \(!instances\) \{\n {4}throw new Error/);
  assert.match(inputs, /i\.spec\?\.app !== PREVIEW_APP && i\.spec\?\.namespace === `dev-\$\{ i\.metadata\?\.name \}`/);
  assert.match(server, /holder: \(\) => auto\.holder,\n {2}log: {4}\(line\) => console\.error\(`\[dev-api\] network policies: \$\{ line \}`\),/);
  assert.match(server, /\['GET', \/\^\\\/system\\\/network-source\$\/, async\(m, url, body, req\) => \{\n {4}networkPolicySources\.seen\(url\.searchParams\.get\('n'\), req\?\.socket\?\.remoteAddress\);/);
  assert.match(server, /\n {2}\}, 'h'\],\n/);
  assert.match(server, /setInterval\(\(\) => networkPolicyLoop\.tick\(\), NETWORK_POLICY_LOOP_EVERY_MS\);/);
  assert.match(fn('readSystemHealth'), /network: networkPolicyLoop\.report\(\),/);
});
