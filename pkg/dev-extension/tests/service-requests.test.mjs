// What Workbench's own pods ask of the node, and how long their probes wait (the overload release, S1 to S3 of
// designs/capacity/spec.md). On 2026-12-27 a full machine starved every service of ours: they asked for nothing, so they
// shared a cgroup of weight 1 beside the workspaces' 332, a one-second readiness probe took dev-api out of its Service,
// and the shared browser was restarted 21 times. The rules are service-requests.mjs's; the installers are
// api-bootstrap.ts's and agent.ts's own functions, cut out and run over a small cluster that merges patches as the
// apiserver does.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  SERVICE_FULL_NODE, SERVICE_HOLD_MS, SERVICE_LOOK_MS, SERVICE_READINESS, SERVICE_REQUESTS, SERVICE_REQUESTS_ANNOTATION, agentLimitRange, agentRequestNext, podWaitsForRoom,
  serviceRequestNext, serviceRequestsOf, serviceRequestsRecord, serviceRoom,
} from '../service-requests.mjs';
import { SHARED_BROWSER_PROBES } from '../shared-browser-install.mjs';
import { extApiObjects, EXT_API_NAME } from '../ext-api-install.mjs';
import { uiAggregatorObjects } from '../ui-aggregator-install.mjs';

const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (file) => fs.readFileSync(path.join(PKG, file), 'utf8');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'service-requests-'));
const K = '/k8s/clusters/local';
const OURS = '0.3.2000';
const NOW = Date.parse('2026-12-28T12:00:00Z');
const VL = 'dev.rancher.io/version';
const SOURCE = 'dev.rancher.io/source-version';
const SERVICES = ['external-services-api', 'dev-api', 'ui-aggregator-api'];

process.on('exit', () => fs.rmSync(dir, { recursive: true, force: true }));

/** A Node as Rancher annotates it, by CPUs, GiB, and what its pods ask for. */
const node = ({ cpu = 12, gib = 62, asked = { cpu: '8990m', memory: '37638Mi' }, more = {} } = {}) => ({
  metadata: { name: 'node-1', annotations: { ...(asked ? { 'management.cattle.io/pod-requests': JSON.stringify({ ...asked, pods: '77' }) } : {}) } },
  status:   { allocatable: { cpu: String(cpu), memory: `${ gib * 1024 * 1024 }Ki`, pods: '110' } },
  ...more,
});
const roomOf = (cpu, memory = 20_000, size = SERVICE_FULL_NODE) => ({ size, left: { cpu, memory } });
const pending = (app, message = '0/1 nodes are available: 1 Insufficient cpu. preemption: 0/1 nodes are available.') => ({
  metadata: { name: `${ app }-new`, labels: { app } }, spec: { containers: [] }, status: { phase: 'Pending', conditions: [{ type: 'PodScheduled', status: 'False', reason: 'Unschedulable', message }] },
});

// ── The rules ─────────────────────────────────────────────────────────────────────────────────

test('the room is what the node can give out less what Rancher counts its pods as asking for; unknown is unknown', () => {
  assert.deepEqual(serviceRoom([node()]), { size: { cpu: 12_000, memory: 63_488 }, left: { cpu: 3010, memory: 25_850 } });
  assert.equal(serviceRoom([]), null);
  assert.equal(serviceRoom(undefined), null);
  assert.equal(serviceRoom([node({ asked: null })]), null, 'Rancher has not counted its pods yet');
  assert.equal(serviceRoom([node({ more: { spec: { unschedulable: true } } })]), null, 'a cordoned node has no room');
  assert.equal(serviceRoom([node({ asked: { cpu: '11', memory: '1Gi' } }), node({ asked: { cpu: '2', memory: '1Gi' } })]).left.cpu, 10_000, 'of several, the roomiest');
});

test('a full-size node is asked for the numbers in the spec; a small one for a sixth of its CPU at most, and a workspace still fits', () => {
  const asks = (size, asked) => {
    const room = serviceRoom([node({ ...size, asked })]);
    const each = Object.keys(SERVICE_REQUESTS).filter((name) => name !== 'agent').map((name) => serviceRequestNext({ name, object: {}, resources: {}, room }));

    return { each: [...each, agentRequestNext({ limitRange: null, pods: [], room })], room };
  };
  const big = asks({ cpu: 12, gib: 62 }, { cpu: '8990m', memory: '37638Mi' });

  assert.deepEqual(big.each.map(serviceRequestsOf), [
    { cpu: '500m', memory: '512Mi' }, { cpu: '200m', memory: '128Mi' }, { cpu: '100m', memory: '128Mi' }, { cpu: '200m', memory: '1024Mi' }, { cpu: '1000m', memory: '4096Mi' },
  ]);
  // The smallest machine setup takes (install-checks.mjs), with k3s's and Rancher's own pods on it.
  const small = asks({ cpu: 2, gib: 8 }, { cpu: '300m', memory: '300Mi' });
  const sum = (key) => small.each.reduce((n, r) => n + r[key], 0);

  assert.ok(small.each.every((r) => r?.full), JSON.stringify(small.each));
  assert.ok(sum('cpu') <= 2000 / 6 + 5 && sum('memory') <= 1024, `${ sum('cpu') }m ${ sum('memory') }Mi`);
  // lte.ts's workspace, its dev server and its browser.
  assert.ok(2000 - 300 - sum('cpu') >= 500 + 500 + 250, 'CPU for a workspace');
  assert.ok(8192 - 300 - sum('memory') >= 2048 + 1024 + 1024, 'memory for a workspace');
});

test('with little room a service asks for a quarter, and with none for nothing; never so much that the next workspace no longer fits', () => {
  const ask = (left, memory) => serviceRequestNext({ name: 'dev-api', object: {}, resources: {}, room: roomOf(left, memory) });

  assert.equal(ask(1000).cpu, 500);
  assert.deepEqual([ask(999).cpu, ask(999).full], [125, false], 'the whole would leave less than a workspace asks for');
  assert.equal(ask(225).cpu, 125);
  assert.equal(ask(224), undefined);
  assert.equal(ask(-300), undefined, 'a node given out beyond what it has');
  assert.equal(ask(5000, 300), undefined, 'memory counts as CPU does');
  assert.equal(serviceRequestNext({ name: 'dev-api', object: {}, resources: {}, room: null }), undefined, 'a room nobody could read is asked for nothing');
});

test('services written in one load take from one room, so together they never ask for more than there is', () => {
  const room = roomOf(1200);
  const first = serviceRequestNext({ name: 'dev-api', object: {}, resources: {}, room });
  const second = serviceRequestNext({ name: 'ui-aggregator-api', object: {}, resources: {}, room });

  assert.deepEqual([first.cpu, second.cpu, room.left.cpu], [500, 200, 500]);
  assert.equal(serviceRequestNext({ name: 'github-browser', object: {}, resources: {}, room }).cpu, 50);
});

test('an administrator\'s own resources are never changed: requests, a limit alone, or a request changed after Workbench wrote it', () => {
  const wrote = { metadata: { annotations: { [SERVICE_REQUESTS_ANNOTATION]: serviceRequestsRecord({ cpu: 500, memory: 512, full: true }) } } };
  const next = (object, resources, more = {}) => serviceRequestNext({
    name: 'dev-api', object, resources, room: roomOf(9000), rolling: true, ...more,
  });

  assert.equal(next({}, { requests: { cpu: '2', memory: '4Gi' } }), undefined);
  assert.equal(next({}, { limits: { memory: '4Gi' }, requests: { memory: '4Gi' } }), undefined);
  assert.equal(next(wrote, { requests: { cpu: '1', memory: '512Mi' } }), undefined);
  assert.equal(next(wrote, { requests: { cpu: '500m', memory: '512Mi' }, limits: { cpu: '4' } }, { room: roomOf(400) }), undefined, 'a limit added beside ours');
  assert.equal(next({}, { requests: { cpu: '2', memory: '4Gi' } }, { waits: true }), undefined, 'not even one that does not fit');
  // Ours, as the apiserver writes the amounts back ("0.5" and "512Mi"): lowered when a release's new pod has to fit beside the old one.
  const lowered = serviceRequestNext({ name: 'dev-api', object: wrote, resources: { requests: { cpu: '500m', memory: '512Mi' } }, room: roomOf(400), rolling: true });

  assert.equal(lowered.cpu, 125);
});

test('between releases a request is only raised; one that found no room asks for nothing for a day', () => {
  const at = (request) => ({ metadata: { annotations: { [SERVICE_REQUESTS_ANNOTATION]: serviceRequestsRecord(request) } } });
  const quarter = { cpu: 125, memory: 128, full: false };
  const has = { requests: { cpu: '125m', memory: '128Mi' } };
  const next = (more) => serviceRequestNext({ name: 'dev-api', object: at(quarter), resources: has, now: NOW, ...more });

  assert.equal(next({ room: roomOf(5000) }).cpu, 500);
  assert.equal(next({ room: roomOf(300) }), undefined, 'the same');
  assert.equal(next({ room: roomOf(0) }), undefined, 'it runs, so it keeps what it has');
  const held = next({ room: null, waits: true });

  assert.deepEqual(held, { cpu: 0, memory: 0, heldUntil: new Date(NOW + SERVICE_HOLD_MS).toISOString() });
  assert.equal(serviceRequestsOf(held), null);
  const after = (now) => serviceRequestNext({ name: 'dev-api', object: at(held), resources: {}, room: roomOf(5000), now });

  assert.equal(after(NOW + SERVICE_HOLD_MS - 1), undefined);
  assert.equal(after(NOW + SERVICE_HOLD_MS + 1).cpu, 500);
});

test('a pod waits for room only when the scheduler never placed it and says CPU or memory is short', () => {
  assert.equal(podWaitsForRoom(pending('dev-api')), true);
  assert.equal(podWaitsForRoom(pending('dev-api', '0/1 nodes are available: 1 Insufficient memory.')), true);
  assert.equal(podWaitsForRoom(pending('dev-api', '0/1 nodes are available: 1 node(s) had untolerated taint {disk-pressure: }.')), false);
  assert.equal(podWaitsForRoom({ ...pending('dev-api'), spec: { nodeName: 'node-1' } }), false);
  assert.equal(podWaitsForRoom({ metadata: {}, spec: { nodeName: 'node-1' }, status: { conditions: [{ type: 'PodScheduled', status: 'True' }] } }), false);
});

// ── The probes ────────────────────────────────────────────────────────────────────────────────

test('readiness waits five seconds for an answer and lets a pod go after a minute of misses; nothing restarts a service that is slow', () => {
  const bodies = {
    'external-services-api': extApiObjects({ namespace: 'dev-system', workspacesHostPath: '/x' }).deployment,
    'ui-aggregator-api':     uiAggregatorObjects({ namespace: 'dev-system' }).deployment,
  };

  for (const [name, probe] of Object.entries(SERVICE_READINESS)) {
    assert.equal(probe.timeoutSeconds, 5, name);
    assert.equal(probe.periodSeconds * probe.failureThreshold, 60, `${ name }: gone is noticed in a minute`);
    if (bodies[name]) {
      const [container] = bodies[name].spec.template.spec.containers;

      assert.deepEqual({ ...container.readinessProbe, httpGet: undefined }, { ...probe, httpGet: undefined }, name);
      assert.ok(container.readinessProbe.httpGet && !container.livenessProbe, name);
    }
  }
});

test('the shared browser\'s probe: gone is a miss at once and restarted in about a minute; silent is a miss unless the node was busy all the while', () => {
  const { livenessProbe, startupProbe } = SHARED_BROWSER_PROBES;
  const [shell, flag, script] = livenessProbe.exec.command;
  const bin = fs.mkdtempSync(path.join(dir, 'bin-'));
  const tool = (name, text) => fs.writeFileSync(path.join(bin, name), `#!/bin/sh\n${ text }\n`, { mode: 0o755 });
  const stat = path.join(bin, 'stat');
  // What the processors do while curl waits: `used` ticks of a hundred.
  const run = (curl, used) => {
    fs.writeFileSync(stat, 'cpu  5000 0 0 9000 0 0 0 0 0 0\n');
    tool('curl', `echo 'cpu  ${ 5000 + used } 0 0 ${ 9100 - used } 0 0 0 0 0 0' > ${ stat }\nexit ${ curl }`);

    return spawnSync(`/bin/${ shell }`, [flag, script.replaceAll('/proc/stat', stat)], { env: { PATH: `${ bin }:/usr/bin:/bin` }, encoding: 'utf8' }).status;
  };

  assert.deepEqual([shell, flag], ['sh', '-c']);
  assert.equal(run(0, 100), 0, 'it answers');
  assert.equal(run(7, 100), 7, 'refused: gone, however busy the node');
  assert.equal(run(28, 24), 28, 'silent on a node with time to spare: hung, whatever the load average says');
  assert.equal(run(28, 89), 28);
  assert.equal(run(28, 90), 0, 'silent on a full one: starved');
  assert.equal(livenessProbe.periodSeconds * livenessProbe.failureThreshold, 60);
  assert.ok(livenessProbe.timeoutSeconds > Number(/-m (\d+)/.exec(script)[1]) + 5, 'the probe outlasts curl, or a silent one is a miss anyway');
  assert.equal(startupProbe.periodSeconds * startupProbe.failureThreshold, 300, 'five minutes to start in on a slow machine');
  assert.deepEqual(startupProbe.exec, livenessProbe.exec);
});

// ── The installers ────────────────────────────────────────────────────────────────────────────

function cut(text, head, end = '\n}\n') {
  const at = text.indexOf(head);

  assert.ok(at >= 0, head);

  return text.slice(at, text.indexOf(end, at) + end.length);
}

/** The page's functions as they are, over `globalThis.sr`; a fresh module each time, as each page load is. */
async function page() {
  const api = read('api-bootstrap.ts');
  const agent = read('agent.ts');
  const file = path.join(dir, `page-${ Math.random() }.ts`);
  const url = (name) => JSON.stringify(pathToFileURL(path.join(PKG, name)).href);

  fs.writeFileSync(file, [
    cut(api, 'import {\n  SERVICE_LOOK_MS', ';\n').replace("'./service-requests.mjs'", url('service-requests.mjs')),
    `import { agentLimitRange, agentPodStuck, agentRequestNext } from ${ url('service-requests.mjs') };`,
    `import { sharedBrowserDeploymentNext, sharedBrowserInUse, sharedBrowserTurn } from ${ url('shared-browser-install.mjs') };`,
    'type Json = any;',
    'const T = (globalThis as any).sr;',
    `const [CHANNEL, OUR_VERSION, VERSION_LABEL, DEV_SYSTEM_NAMESPACE, DEV_API]: string[] = [T.channel, '${ OURS }', '${ VL }', 'dev-system', '/devapi'];`,
    `const [RESTART_ANNOTATION, SOURCE_ANNOTATION, GITHUB_BROWSER_NAME, GITHUB_BROWSER_CHROME_CLI, DEFAULT_CLUSTER] = ['dev.rancher.io/restarted-at', '${ SOURCE }', 'github-browser', 'the flags', 'local'];`,
    'const [AGENT_NS, AGENT_OBJECT] = [\'dev-agents\', \'agent\'];',
    'const clusterBase = (cluster: string) => `/k8s/clusters/${ cluster }`;',
    'const activeBase = () => clusterBase(DEFAULT_CLUSTER);',
    'const devFetch = (...args: any[]) => T.fetch(...args);',
    'const setTimeout = (fn: () => void, ms: number) => T.timers.push({ fn, ms });',
    'const clearTimeout = () => undefined;',
    'const Date = T.Date;',
    'const note = (...args: any[]) => T.notes.push(args.join(\': \'));',
    'const noteInstall = (what: string, why: string | null) => why && T.notes.push(`${ what }: ${ why }`);',
    'const noteFailed = (what: string, e: any) => T.notes.push(`${ what }: ${ e.message }`);',
    'const markInstallWriting = () => undefined; const verifyInstallNow = () => undefined;',
    'const installPinned = async() => T.pinned; const pinnedHere = () => T.here;',
    'const sourcesHeld = { has: () => true };',
    'let nodeRoomRead: any = null; let githubBrowserTimer: any = null; let githubBrowserQuietAt = 0;',
    cut(api, 'const TEMPLATE_PROOF_MODES', ';\n'),
    ...['function sourceKey(', 'function sourceAnnotations(', 'export function laterThan(', 'export function templateHolds(', 'export function nodeRoom(', 'function serviceContainer(', 'async function requestNext(',
      'async function waitsForRoom(', 'async function requestInBody(', 'async function ensure(', 'async function patchContainer(', 'function lookForRoom(', 'async function fitDeployment(', 'async function rollDeployment(',
      'async function rollOntoSource(', 'async function ensureTemplate(', 'async function ensureGithubBrowserCurrent('].map((head) => cut(api, head)),
    cut(agent, 'export async function ensureAgentRequests('),
    'export { ensure, rollDeployment, rollOntoSource, ensureTemplate, ensureGithubBrowserCurrent };',
  ].join('\n'));

  return import(pathToFileURL(file).href);
}

/** A strategic merge: maps key by key, null takes a key away, containers by name. */
function merge(live, change) {
  if (Array.isArray(change)) {
    const out = [...(live || [])];

    for (const item of change) {
      const at = out.findIndex((x) => x.name === item.name);

      out.splice(at < 0 ? out.length : at, 1, merge(out[at], item));
    }

    return out;
  }
  if (!change || typeof change !== 'object') {
    return change;
  }
  const out = { ...(live || {}) };

  for (const [key, value] of Object.entries(change)) {
    if (value === null) {
      delete out[key];
    } else {
      out[key] = merge(out[key], value);
    }
  }

  return out;
}

/** The cluster one Workbench runs on: its Node, its Deployments, its pods and the agent's LimitRange. */
function world({ asked, cpu, gib, deployments = {}, limitRange = null, pods = [] } = {}) {
  const it = {
    channel: 'stable', pinned: false, here: false, now: NOW, node: node({ asked, cpu, gib }), deployments, limitRange, pods, writes: [], reads: [], notes: [], timers: [], browser: { reachable: true, others: [], shared: [], contexts: [] },
  };

  it.Date = class extends Date {
    constructor(...args) {
      super(...(args.length ? args : [it.now]));
    }

    static now() {
      return it.now;
    }
  };
  it.fetch = async(full, init = {}) => {
    const method = init.method || 'GET';
    const [url] = full.split('?');
    const body = init.body ? JSON.parse(init.body) : null;
    const name = url.split('/').pop();
    const gone = () => {
      throw Object.assign(new Error('404 not found'), { status: 404 });
    };

    (method === 'GET' ? it.reads : it.writes).push({ method, url, body, type: init.headers?.['Content-Type'] || '' });
    if (url === '/devapi/browser/contexts') {
      return it.browser;
    }
    if (url === '/devapi/agents/conversations') {
      return { conversations: [] };
    }
    if (url === `${ K }/v1/nodes`) {
      return { data: [structuredClone(it.node)] };
    }
    if (url.endsWith('/pods')) {
      return { items: it.pods };
    }
    if (url.includes('/limitranges')) {
      if (method === 'GET') {
        return it.limitRange ? structuredClone(it.limitRange) : gone();
      }
      it.limitRange = body;

      return body;
    }
    if (url.includes('/pods/') && method === 'DELETE') {
      it.pods = it.pods.filter((p) => p.metadata.name !== name);

      return {};
    }
    if (method === 'POST') {
      it.deployments[body.metadata.name] = body;

      return body;
    }
    if (!it.deployments[name]) {
      return gone();
    }
    if (method === 'PUT') {
      it.deployments[name] = body;
    } else if (method === 'PATCH') {
      it.deployments[name] = merge(it.deployments[name], body);
    }

    return structuredClone(it.deployments[name]);
  };
  globalThis.sr = it;

  return it;
}

const container = (it, name) => it.deployments[name].spec.template.spec.containers[0];
const requests = (it, name) => container(it, name).resources?.requests;
const template = (it, name) => JSON.stringify(it.deployments[name].spec.template);
const EXT_BODY = () => extApiObjects({ namespace: 'dev-system', workspacesHostPath: '/x' }).deployment;

/** A service's Deployment as release 0.3.1067 left it: nothing asked for, Kubernetes' own probe timings. */
function before(name, { source = '0.3.1067', resources = {} } = {}) {
  const live = name === EXT_API_NAME ? EXT_BODY() : { metadata: { namespace: 'dev-system', name, labels: { app: name } }, spec: { template: { metadata: {}, spec: { containers: [{ name: 'api', image: 'node:24', env: [{ name: 'PORT', value: '8080' }], readinessProbe: { httpGet: { path: '/', port: 8080 } } }] } } } };
  const [first] = live.spec.template.spec.containers;

  live.metadata.resourceVersion = '7';
  live.spec.template.metadata.annotations = { [SOURCE]: source };
  first.resources = resources;
  Object.assign(first.readinessProbe, { timeoutSeconds: 1, failureThreshold: 3, successThreshold: 1, periodSeconds: name === 'dev-api' ? 10 : 5 });

  return live;
}

/** The day a service asks for nothing is over. */
function dayLater(object) {
  const record = JSON.parse(object.metadata.annotations[SERVICE_REQUESTS_ANNOTATION]);

  assert.ok(Date.parse(record.heldUntil) > Date.now(), JSON.stringify(record));
  object.metadata.annotations[SERVICE_REQUESTS_ANNOTATION] = JSON.stringify({ ...record, heldUntil: new Date(Date.now() - 1).toISOString() });
}

const three = (more) => Object.fromEntries(SERVICES.map((name) => [name, before(name, more)]));

/** What a page load does to the three services once their sources are written (`release`), or found current. */
async function load(it, release = false) {
  const fns = await page();

  it.writes.length = 0;
  it.timers.length = 0;
  if (!await fns.ensureTemplate('dev-system', EXT_API_NAME, EXT_BODY()) && release) {
    await fns.rollDeployment('dev-system', EXT_API_NAME);
  } else if (!release) {
    await fns.rollOntoSource('dev-system', EXT_API_NAME);
  }
  for (const name of ['dev-api', 'ui-aggregator-api']) {
    await fns[release ? 'rollDeployment' : 'rollOntoSource']('dev-system', name);
  }

  return fns;
}

test('an update: each service is written once, with its requests, its probe and the roll together; the next page writes nothing', async() => {
  const it = world({ deployments: three() });

  await load(it, true);
  assert.deepEqual(it.writes.map((w) => w.url.split('/').pop()), SERVICES, 'one write each, in the order they roll');
  assert.deepEqual(SERVICES.map((name) => requests(it, name)), [{ cpu: '100m', memory: '128Mi' }, { cpu: '500m', memory: '512Mi' }, { cpu: '200m', memory: '128Mi' }]);
  for (const name of SERVICES) {
    const { readinessProbe, image, env } = container(it, name);

    assert.deepEqual({ ...SERVICE_READINESS[name], httpGet: readinessProbe.httpGet, successThreshold: 1 }, { successThreshold: 1, ...readinessProbe }, name);
    assert.ok(readinessProbe.httpGet && image === 'node:24' && env.length, `${ name }: the rest of its container is as it was`);
    assert.equal(it.deployments[name].spec.template.metadata.annotations[SOURCE], OURS, name);
  }
  // The strategic merge names the container; a merge patch would have replaced the list with these few fields.
  assert.equal(it.writes[1].type, 'application/strategic-merge-patch+json');
  const was = SERVICES.map((name) => template(it, name));

  await load(it);
  assert.deepEqual(it.writes, []);
  assert.deepEqual(SERVICES.map((name) => template(it, name)), was);
  assert.ok(!it.reads.slice(-4).some((r) => r.url.endsWith('/nodes')), 'and does not read the node: they have all they ask for');
});

test('a node with no room: the update rolls them asking for nothing, and a later page asks once there is room, without the restart stamp', async() => {
  const it = world({ asked: { cpu: '11900m', memory: '30Gi' }, deployments: three() });

  await load(it, true);
  assert.deepEqual([it.writes.length, ...SERVICES.map((name) => requests(it, name))], [3, undefined, undefined, undefined]);
  assert.ok(SERVICES.every((name) => container(it, name).readinessProbe.timeoutSeconds === 5), 'the probes come all the same');
  await load(it);
  assert.deepEqual(it.writes, [], 'still no room: left alone');
  it.node = node();
  await load(it);
  assert.deepEqual(it.writes.map((w) => w.url.split('/').pop()), SERVICES);
  assert.ok(it.writes.every((w) => !w.body.spec.template.metadata), 'two pages that raise it at once make one change');
  assert.equal(requests(it, 'dev-api').cpu, '500m');
});

test('a node nobody could read, and a Deployment without the container, roll as they always did', async() => {
  const it = world({ asked: null, deployments: three() });

  await load(it, true);
  assert.deepEqual(SERVICES.map((name) => requests(it, name)), [undefined, undefined, undefined]);
  assert.ok(SERVICES.every((name) => it.deployments[name].spec.template.metadata.annotations[SOURCE] === OURS));
  const odd = before('dev-api');

  odd.spec.template.spec.containers[0].name = 'renamed';
  const other = world({ deployments: { 'dev-api': odd } });

  await (await page()).rollDeployment('dev-system', 'dev-api');
  assert.deepEqual([other.writes[0].type, other.writes[0].url], ['application/merge-patch+json', `${ K }/v1/apps.deployments/dev-system/dev-api`]);
  assert.equal(other.deployments['dev-api'].spec.template.spec.containers.length, 1, 'no container added');
});

test('an administrator\'s resources outlast an update and every page after it', async() => {
  const own = { requests: { cpu: '2', memory: '3Gi' }, limits: { memory: '6Gi' } };
  const it = world({ deployments: three({ resources: own }) });

  await load(it, true);
  await load(it);
  assert.deepEqual(it.writes, []);
  assert.deepEqual(SERVICES.map((name) => container(it, name).resources), [own, own, own]);
  assert.ok(SERVICES.every((name) => container(it, name).readinessProbe.timeoutSeconds === 5));
});

test('a new pod that found no room is asked again a minute later by the page that rolled it: nothing asked, and not raised for a day', async() => {
  const it = world({ deployments: three() });

  await load(it, true);
  assert.deepEqual(it.timers.map((t) => t.ms), [SERVICE_LOOK_MS, SERVICE_LOOK_MS, SERVICE_LOOK_MS]);
  it.deployments['dev-api'].status = { replicas: 2, unavailableReplicas: 1 };
  // Not up yet either, but not for want of room.
  it.deployments['ui-aggregator-api'].status = { replicas: 2, unavailableReplicas: 1 };
  it.pods = [pending('dev-api')];
  it.writes.length = 0;
  for (const { fn } of it.timers.splice(0)) {
    fn();
  }
  await new Promise((resolve) => setImmediate(resolve));
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(it.writes.map((w) => w.url.split('/').pop()), ['dev-api'], 'only the one that waits');
  assert.equal(requests(it, 'dev-api'), undefined);
  assert.equal(requests(it, 'ui-aggregator-api').cpu, '200m');
  it.pods = [];
  it.deployments['dev-api'].status = {};
  await load(it);
  assert.deepEqual(it.writes, []);
  dayLater(it.deployments['dev-api']);
  await load(it);
  assert.equal(requests(it, 'dev-api').cpu, '500m');
});

test('a page of an older release, a pinned one and a live build change none of it', async() => {
  const it = world({ deployments: three({ source: '0.3.3000' }) });

  it.deployments[EXT_API_NAME].metadata.labels[VL] = '0.3.3000';
  await load(it);
  assert.deepEqual(it.writes, [], 'a later release rolled them');
  const pinned = Object.assign(world({ deployments: three({ source: OURS }) }), { pinned: true });

  await load(pinned);
  assert.deepEqual([pinned.writes, pinned.reads], [[], []]);
  const live = Object.assign(world({ deployments: three() }), { channel: 'live' });

  await load(live, true);
  await (await page()).ensureAgentRequests();
  assert.deepEqual(live.writes, []);
});

test('a first install: a Deployment is made asking for what the node has room for', async() => {
  const it = world({ cpu: 4, gib: 16, asked: { cpu: '500m', memory: '500Mi' } });
  const fns = await page();

  await fns.ensure('apps.deployments', 'dev-system', EXT_API_NAME, EXT_BODY());
  await fns.ensure('services', 'dev-system', 'other', { metadata: { name: 'other' } });
  assert.deepEqual(requests(it, EXT_API_NAME), { cpu: '33m', memory: '43Mi' });
  assert.deepEqual(JSON.parse(it.deployments[EXT_API_NAME].metadata.annotations[SERVICE_REQUESTS_ANNOTATION]), { cpu: 33, memory: 43, full: true });
  assert.equal(it.reads.filter((r) => r.url.endsWith('/nodes')).length, 1);
});

// ── The shared browser ────────────────────────────────────────────────────────────────────────

const browserNow = () => ({ metadata: { namespace: 'dev-system', name: 'github-browser', labels: { app: 'github-browser', [VL]: '0.3.1036' } }, spec: { strategy: { type: 'Recreate' }, template: { spec: { containers: [{ name: 'github-browser', image: 'x', env: [], resources: {} }] } } } });

test('the shared browser takes its requests and probes in one replacement, once nobody uses it; one that found no room is put back at once', async() => {
  const it = world({ deployments: { 'github-browser': browserNow() } });
  const fns = await page();

  it.browser.shared = [{ url: 'https://github.com/' }, { url: 'about:blank' }];
  await fns.ensureGithubBrowserCurrent();
  it.now += 10 * 60_000;
  await fns.ensureGithubBrowserCurrent();
  assert.deepEqual(it.writes, [], 'in use');
  it.browser.shared = [];
  await fns.ensureGithubBrowserCurrent();
  it.now += 60_000;
  await fns.ensureGithubBrowserCurrent();
  assert.equal(it.writes.length, 1);
  assert.deepEqual([requests(it, 'github-browser'), container(it, 'github-browser').livenessProbe], [{ cpu: '200m', memory: '1024Mi' }, SHARED_BROWSER_PROBES.livenessProbe]);
  await (await page()).ensureGithubBrowserCurrent();
  assert.equal(it.writes.length, 1, 'current');

  // Recreate: the old pod is gone, the new one waits, and nobody can say whether the browser is in use.
  it.deployments['github-browser'].status = { unavailableReplicas: 1 };
  it.pods = [pending('github-browser')];
  it.browser = null;
  await (await page()).ensureGithubBrowserCurrent();
  assert.equal(it.writes.length, 2);
  assert.equal(requests(it, 'github-browser'), undefined);
  assert.equal(it.deployments['github-browser'].spec.template.spec.containers.length, 1);
});

// ── The agent pod ─────────────────────────────────────────────────────────────────────────────

/** An agent pod the LimitRange gave its requests, as admission marks one. */
const pendingAgent = (message) => {
  const pod = pending('agent', message);

  pod.metadata.annotations = { 'kubernetes.io/limit-ranger': 'LimitRanger plugin set: cpu, memory request for container claude' };

  return pod;
};
const agentPod = (resources = {}) => ({ metadata: { name: 'agent-1', labels: { app: 'agent' } }, spec: { nodeName: 'node-1', containers: [{ name: 'claude', resources }] }, status: { phase: 'Running', conditions: [{ type: 'PodScheduled', status: 'True' }] } });

test('the agent pod\'s Deployment asks for nothing itself, since any change to its template ends every chat in it', () => {
  assert.doesNotMatch(cut(read('agent.ts'), 'function deploymentSpec('), /resources/);
  assert.ok(read('agent.ts').indexOf('ensureAgentRequests().catch') < read('agent.ts').indexOf('ensureCurrent([...sharedSteps(), ...agentSteps()])'), 'its LimitRange is there before a pod is made');
});

test('the agent\'s requests are a LimitRange its next pod takes: written once, never a limit, and the running pod is not touched', async() => {
  const it = world({ pods: [agentPod()] });

  await (await page()).ensureAgentRequests();
  assert.deepEqual(it.writes.map((w) => [w.method, w.url]), [['POST', `${ K }/api/v1/namespaces/dev-agents/limitranges`]]);
  assert.deepEqual(it.limitRange.spec, { limits: [{ type: 'Container', defaultRequest: { cpu: '1000m', memory: '4096Mi' } }] });
  assert.deepEqual([it.limitRange.metadata.name, it.limitRange.metadata.labels], ['agent', { app: 'agent', [VL]: OURS }]);
  // As the apiserver writes the amounts back.
  it.limitRange.spec.limits[0].defaultRequest = { cpu: '1', memory: '4Gi' };
  await (await page()).ensureAgentRequests();
  assert.equal(it.writes.length, 1);

  // It follows the room, down as well as up: the pod made from it must fit.
  it.node = node({ asked: { cpu: '11', memory: '40Gi' } });
  await (await page()).ensureAgentRequests();
  assert.deepEqual([it.writes[1].method, it.limitRange.spec.limits[0].defaultRequest], ['PUT', { cpu: '250m', memory: '1024Mi' }]);
  it.node = node({ asked: { cpu: '11900m', memory: '40Gi' } });
  await (await page()).ensureAgentRequests();
  assert.deepEqual(it.limitRange.spec, { limits: [] });
  // What the running pod asks for is free when the next one is made.
  it.pods = [agentPod({ requests: { cpu: '1', memory: '4Gi' } })];
  it.node = node({ asked: { cpu: '11400m', memory: '40Gi' } });
  await (await page()).ensureAgentRequests();
  assert.equal(it.limitRange.spec.limits[0].defaultRequest.cpu, '1000m');
  assert.ok(it.writes.every((w) => w.method !== 'DELETE'));
});

test('an agent pod that found no room: the LimitRange asks for nothing for a day, and the pod that never started is made again', async() => {
  const it = world({ limitRange: agentLimitRange({ namespace: 'dev-agents', name: 'agent', labels: {}, request: { cpu: 1000, memory: 4096, full: true } }), pods: [pendingAgent()] });

  await (await page()).ensureAgentRequests();
  assert.deepEqual(it.writes.map((w) => [w.method, w.url.split('/').pop()]), [['PUT', 'agent'], ['DELETE', 'agent-new']], 'in that order: the next pod is made without');
  assert.deepEqual(it.limitRange.spec, { limits: [] });
  // A tab closed between the two leaves the pod waiting; the next one deletes it.
  it.pods = [pendingAgent()];
  await (await page()).ensureAgentRequests();
  assert.deepEqual([it.writes.length, it.writes[2].method], [3, 'DELETE']);
  it.pods = [agentPod()];
  await (await page()).ensureAgentRequests();
  assert.equal(it.writes.length, 3, 'held');
  dayLater(it.limitRange);
  await (await page()).ensureAgentRequests();
  assert.equal(it.limitRange.spec.limits[0].defaultRequest.cpu, '1000m');

  // Waiting for something else, or for requests an administrator put on the Deployment: nothing is deleted.
  for (const [pod, limits] of [[pendingAgent('1 node(s) had untolerated taint'), true], [pending('agent'), false]]) {
    const other = world({ pods: [pod], limitRange: limits ? it.limitRange : null });

    await (await page()).ensureAgentRequests();
    assert.ok(other.writes.every((w) => w.method !== 'DELETE'), JSON.stringify(other.writes));
  }
});

test('an administrator\'s LimitRange, a later release\'s and one that could not be read are left alone', async() => {
  const ours = () => agentLimitRange({ namespace: 'dev-agents', name: 'agent', labels: { [VL]: OURS }, request: { cpu: 250, memory: 1024 } });
  const changes = [
    (l) => {
      l.spec.limits[0].defaultRequest.cpu = '3';
    },
    (l) => {
      l.spec.limits[0].default = { memory: '8Gi' };
    },
    (l) => {
      l.spec.limits.push({ type: 'Pod', max: { cpu: '4' } });
    },
    (l) => {
      l.metadata.labels[VL] = '0.3.3000';
    },
  ];

  for (const change of changes) {
    const it = world({ limitRange: ours(), pods: [agentPod()] });

    change(it.limitRange);
    await (await page()).ensureAgentRequests();
    assert.deepEqual(it.writes, [], String(change));
  }
  const raised = world({ limitRange: ours(), pods: [agentPod()] });

  await (await page()).ensureAgentRequests();
  assert.equal(raised.writes.length, 1, 'ours is raised, so the four above were left for their own reason');
  const unread = world({ pods: [agentPod()] });
  const { fetch } = unread;

  unread.fetch = async(url, init) => {
    if (url.includes('/limitranges')) {
      throw Object.assign(new Error('503'), { status: 503 });
    }

    return fetch(url, init);
  };
  await (await page()).ensureAgentRequests();
  assert.deepEqual(unread.writes, []);
});
