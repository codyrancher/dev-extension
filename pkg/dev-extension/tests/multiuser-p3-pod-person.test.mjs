// Multi-user phase 3, P3.9 (designs/multi-user/phase3-plan.md): the automations act for their own person once each
// person has a pod. A conversation started in a person's new pod takes their launch defaults (person-defaults.mjs),
// the cluster's for someone with none of their own; a resource trigger watches for its owner, so a change is matched
// against that person's automations, in their scope, and runs for them. Where the run starts (the owner's pod,
// agentsApiFor) is the start and stop code's, stubbed here.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { AsyncLocalStorage } from 'node:async_hooks';
import { fileURLToPath } from 'node:url';

import { agentPlacesAdopted } from '../dev-api/agent-places.mjs';
import { personDefaultsFor } from '../dev-api/person-defaults.mjs';
import { launchFor, launchProblem } from '../launch-options.mjs';
import { triggersOfDef } from '../dev-api/automation-rules.mjs';
import { makeEvent } from '../dev-api/automation-events.mjs';

const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const server = fs.readFileSync(path.join(PKG, 'dev-api', 'server.mjs'), 'utf8');

function slice(name) {
  const start = server.search(new RegExp(`^(async )?function ${ name }\\(`, 'm'));
  const end = server.indexOf('\n}\n', start);

  assert.ok(start >= 0 && end > start, `server.mjs has no ${ name }`);

  return server.slice(start, end + 2);
}

/** The top-level text from the line starting `from` to the end of the line starting `to`. */
function span(from, to) {
  const start = server.indexOf(`\n${ from }`) + 1;
  const last = server.indexOf(`\n${ to }`, start - 1) + 1;

  assert.ok(start > 0 && last >= start, `server.mjs has ${ from } … ${ to }`);

  return server.slice(start, server.indexOf('\n', last) + 1);
}

function built(stubs, code, names) {
  const keys = Object.keys(stubs);

  // eslint-disable-next-line no-new-func
  return new Function(...keys, `${ code }\nreturn { ${ names.join(', ') } };`)(...keys.map((k) => stubs[k]));
}

const failure = (status, message) => Object.assign(new Error(message), { status });
// A is the person adopted from before; C is new, with a pod of their own. Both have their documents moved.
const A = {
  owner: 'local---u-a', userId: 'u-a', agentPod: 'dev-agents/agent', adoptedBy: 'person-adopt', state: 'active', moved: ['docs'],
};
const C = {
  owner: 'local---u-c', userId: 'u-c', agentPod: '', state: 'active', moved: ['docs'],
};

/** People as person-scope.mjs runs them: `run` sets whom everything under it acts for. */
function scoped() {
  const storage = new AsyncLocalStorage();

  return {
    run:     (person, fn) => storage.run(person || null, fn),
    now:     () => storage.getStore() || null,
    adopted: async() => A,
  };
}

function launchRig() {
  const people = scoped();
  const own = new Map([['dev-u-u-a/defaults', { data: { 'agent-defaults.json': JSON.stringify({ claude: { model: 'opus-own', effort: 'high' } }) } }]]);
  const personDefaults = personDefaultsFor({
    own:     async(namespace, name) => own.get(`${ namespace }/${ name }`) || null,
    cluster: async(kind) => (kind === 'agent-defaults' ? { claude: { model: 'sonnet-cluster' } } : null),
  });
  const code = [slice('defaultsPerson'), slice('defaultsOf'), slice('launchOfAsk')].join('\n');

  return {
    people,
    ...built({
      people, partsPerson: () => people.now(), personDefaults, launchFor, launchProblem, failure,
    }, code, ['launchOfAsk']),
  };
}

test('a conversation started in a person\'s new pod takes their own defaults: C\'s the cluster\'s, A\'s A\'s model', async() => {
  const { people, launchOfAsk } = launchRig();

  // Started by a loop that acts for nobody (the pod came up later), naming whose it is.
  assert.equal((await launchOfAsk('', {}, C)).model, 'sonnet-cluster', 'C has none of their own');
  assert.equal((await launchOfAsk('', {}, A)).model, 'opus-own', 'A\'s own model');
  assert.equal((await launchOfAsk('', {}, A)).effort, 'high');
  assert.equal((await launchOfAsk('', {}, null)).model, 'sonnet-cluster', 'nobody\'s is the cluster\'s');
  // Started in the person's own scope (their request, their automation's run): the acting person's.
  assert.equal((await people.run(C, () => launchOfAsk(''))).model, 'sonnet-cluster');
  assert.equal((await people.run(A, () => launchOfAsk(''))).model, 'opus-own');
  // A person named beats whoever is acting, and what was asked beats either.
  assert.equal((await people.run(A, () => launchOfAsk('', {}, C))).model, 'sonnet-cluster');
  assert.equal((await launchOfAsk('', { model: 'haiku-asked' }, A)).model, 'haiku-asked');
  await assert.rejects(launchOfAsk('', { effort: 'huge' }, C), (e) => e.status === 400);
});

/**
 * The resource triggers over each person's automations home (autoOf), with the watch, the run and its start stubbed:
 * `watches` is every watch started, with whom it was started for; `fire(i, change, resource)` is a change on the i-th,
 * seen in the context it was started in. `runs` and `started` say for whom each run was made and started.
 */
function resourceRig() {
  const people = scoped();
  const partsPerson = () => people.now();
  const homes = new Map();
  const autoOf = (person = partsPerson()) => {
    const key = person?.owner || '';

    if (!homes.has(key)) {
      homes.set(key, { state: { status: {} } });
    }

    return homes.get(key);
  };
  const by = () => people.now()?.owner || '';
  const watches = [];
  const runs = [];
  const started = [];
  const recorded = [];
  const inFlight = [];
  const ref = {};
  const stubs = {
    agentPlacesAdopted,
    vm,
    people,
    partsPerson,
    autoOf,
    autoPeople:          homes,
    auto:                new Proxy({}, { get: (none, key) => autoOf()[key] }),
    triggersOfDef,
    makeEvent,
    autoReadJson:        () => ({}),
    autoWriteJson:       () => {},
    autoPath:            (file) => file,
    resolveResourceType: async(type) => ({ path: `/api/v1/${ type }s`, namespaced: true }),
    resourceListPath:    (resolved, namespace) => `${ resolved.path }${ namespace ? `?namespace=${ namespace }` : '' }`,
    watchResourcePath:   async(pathKey, loop) => {
      const watch = { pathKey, loop, by: by() };

      watches.push(watch);
      while (!loop.abort.signal.aborted) {
        const { change, resource, done } = await new Promise((resolve) => {
          watch.fire = resolve;
        });

        ref.resourceChanged(pathKey, change, resource);
        done();
      }
    },
    newAutoRun: (def, trigger) => {
      runs.push({ automation: def.name, trigger, by: by() });

      return { id: `run-${ runs.length }` };
    },
    startAutoRun: (def, run) => {
      const p = (async() => {
        started.push({ automation: def.name, run: run.id, by: by() });
      })();

      inFlight.push(p);

      return p;
    },
    autoAppend: (events) => recorded.push(...events.map((e) => ({ by: by(), automations: e.matches.map((m) => m.automation) }))),
  };
  const code = [
    span('const RESOURCE_BURST = ', 'const RESOURCE_BURST_MS'),
    span('const resourceWatchTypes', '});'),
    span('const resourceSeenPath', 'const resourceSeenPath'),
    span('const resourceId = ', 'const resourceId = '),
    ...['autoAdopted', 'resourceSeen', 'resourceFilter', 'resourceTriggers', 'fireResourceChange', 'trimResource', 'resourceChanged',
      'resourceTick', 'stopResourceWatches', 'stopEveryResourceWatch'].map(slice),
  ].join('\n');
  const got = built(stubs, code, ['resourceTick', 'resourceChanged', 'stopEveryResourceWatch', 'resourceWatchOf']);

  ref.resourceChanged = got.resourceChanged;
  const fire = async(i, change, resource) => {
    let done;
    const handled = new Promise((resolve) => {
      done = resolve;
    });

    watches[i].fire({ change, resource, done });
    await handled;
    await Promise.all(inFlight.splice(0));
  };

  return {
    ...got, people, homes, watches, runs, started, recorded, fire,
  };
}

const onPods = (name, filter = '') => ({
  name, enabled: true, triggers: [{ type: 'resource', resource: { type: 'pod', event: 'any', filter } }], action: 'script',
});
const pod = (name, namespace = 'team-one') => ({ apiVersion: 'v1', kind: 'Pod', metadata: { name, namespace, resourceVersion: '7' } });

test('a resource trigger watches for its owner: a change is matched under C\'s scope against C\'s automations and runs for C', async() => {
  const r = resourceRig();

  await r.people.run(A, () => r.resourceTick([onPods('a-pods')]));
  await r.people.run(C, () => r.resourceTick([onPods('c-pods', 'resource.metadata.name.startsWith("web")')]));
  assert.deepEqual(r.watches.map((w) => [w.pathKey, w.by]), [['/api/v1/pods', A.owner], ['/api/v1/pods', C.owner]], 'a watch each, started for each');
  assert.deepEqual(r.watches.map((w) => w.loop.triggers.map((t) => t.def.name)), [['a-pods'], ['c-pods']], 'each with only its own automations');
  // Each person's status says only their own watch.
  assert.deepEqual(r.homes.get(C.owner).state.status.resources.watches.map((w) => w.automations), [['c-pods']]);

  await r.fire(1, { id: 'team-one/web-1', event: 'created' }, pod('web-1'));
  assert.deepEqual(r.runs, [{ automation: 'c-pods', trigger: 'resource', by: C.owner }], 'matched against C\'s, made for C');
  assert.deepEqual(r.started, [{ automation: 'c-pods', run: 'run-1', by: C.owner }], 'and started for C');
  assert.deepEqual(r.recorded, [{ by: C.owner, automations: ['c-pods'] }], 'in C\'s own log');
  // C's filter is C's: a pod it does not match runs nothing, and A's automation is never asked by C's watch.
  await r.fire(1, { id: 'team-one/db-1', event: 'created' }, pod('db-1'));
  assert.equal(r.runs.length, 1);
  // A's watch, A's run.
  await r.fire(0, { id: 'team-one/db-1', event: 'created' }, pod('db-1'));
  assert.deepEqual(r.runs.at(-1), { automation: 'a-pods', trigger: 'resource', by: A.owner });
  // One person's tick that wants nothing stops only their own watch; losing the lease stops everyone's.
  await r.people.run(C, () => r.resourceTick([]));
  assert.equal(r.watches[1].loop.abort.signal.aborted, true);
  assert.equal(r.watches[0].loop.abort.signal.aborted, false, 'A\'s goes on');
  r.stopEveryResourceWatch();
  assert.equal(r.watches[0].loop.abort.signal.aborted, true);
  assert.equal(r.people.run(A, () => r.resourceWatchOf().loops.size), 0);
});

// -- P3.9's seed (rev 1, D's part moved to A): what runs in a person's own pod reads that person ------------------

const SEED_DIR = path.join(PKG, 'seed', 'agent');
const guideTemplate = fs.readFileSync(path.join(SEED_DIR, 'session-claude.md'), 'utf8');

/** Rancher and dev-api as a pod sees them: each store by its path, each answer only for the token it was asked with. */
function cluster({ token, me = null }) {
  const asked = [];
  const b64 = (o) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, Buffer.from(v).toString('base64')]));
  const stores = {
    'dev-u-u-c': b64({ GIT_NAME: 'Cee Person', GIT_EMAIL: 'cee@example.com', AGENT_ATTRIBUTION: 'none' }),
    'dev-u-u-a': b64({ GIT_NAME: 'Ay Person', GIT_EMAIL: 'ay@example.com', AGENT_ATTRIBUTION: 'none' }),
  };
  const logins = { 'token-c': ['u-c', 'cee'], 'token-a': ['u-a', 'ay'] };
  const fetchImpl = async(url, init = {}) => {
    const sent = String(init.headers?.Authorization || '').replace(/^Bearer /, '');
    const p = String(url).replace(/^https:\/\/rancher\.test/, '');
    const reply = (status, body) => ({ ok: status === 200, status, json: async() => body });

    asked.push(p);
    if (p === 'http://dev-api.test/me') {
      return me ? reply(200, me) : reply(409, { error: 'not finished' });
    }
    if (sent !== token) {
      return reply(401, {});
    }
    const [id, login] = logins[token];

    if (p === '/v3/users?me=true') {
      return reply(200, { data: [{ id, principalIds: [`local://${ id }`] }] });
    }
    if (p === '/v3/principals') {
      return reply(200, { data: [{ me: true, provider: 'github', principalType: 'user', loginName: login }] });
    }
    if (p.endsWith('/configmaps/dev-settings')) {
      return reply(200, { data: { extensionRepo: 'neutral-org/workbench' } });
    }
    const store = /^\/k8s\/clusters\/local\/api\/v1\/namespaces\/(dev-u-[a-z0-9-]+)\/secrets\/secrets$/.exec(p);

    return store && stores[store[1]] ? reply(200, { data: stores[store[1]] }) : reply(404, {});
  };

  return { fetchImpl, asked };
}

async function guideIn(t, { token, pod, me = null }) {
  const { readSessionValues, renderSessionTemplate } = await import('../seed/agent/session-render.mjs');
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'pod-person-home-'));

  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  fs.mkdirSync(path.join(home, '.rancher'));
  fs.writeFileSync(path.join(home, '.rancher', 'env'), `RANCHER_URL=https://rancher.test\nRANCHER_TOKEN=${ token }\n`);
  const c = cluster({ token, me });
  const values = await readSessionValues({
    home, fetchImpl: c.fetchImpl, pod, api: 'http://dev-api.test',
  });

  return { values, text: renderSessionTemplate(guideTemplate, values), asked: c.asked };
}

const C_POD = { namespace: 'dev-u-u-c', adoptedPod: false, liveBuild: false };
const ADOPTED_POD = { namespace: 'dev-agents', adoptedPod: true, liveBuild: true };
const A_RECORD = { owner: 'local---u-a', userId: 'u-a', moved: ['secrets', 'prefs'] };

test('F25.3: the guide in C\'s pod names C\'s git identity and attribution, read from C\'s store with C\'s token', async(t) => {
  // dev-api would answer /me for the adopted person if it were asked: C's pod never asks, its namespace says whose it is.
  const { values, text, asked } = await guideIn(t, { token: 'token-c', pod: C_POD, me: A_RECORD });

  assert.equal(values.gitName, 'Cee Person');
  assert.match(text, /Commits and pull requests you make from here are cee's own work/);
  assert.match(text, /`Co-authored-by: Cee Person <cee@example\.com>` is the person's own identity/);
  assert.doesNotMatch(text, /Ay Person|ay's own/);
  assert.ok(asked.includes('/k8s/clusters/local/api/v1/namespaces/dev-u-u-c/secrets/secrets'));
  assert.ok(!asked.includes('http://dev-api.test/me'));
  // Mutation: storePath ignores the namespace (reads the adopted person through /me) - fails.
});

test('the adopted pod\'s guide is its person\'s: dev-api names them, and their moved store is read', async(t) => {
  const { values, text, asked } = await guideIn(t, { token: 'token-a', pod: ADOPTED_POD, me: A_RECORD });

  assert.equal(values.gitName, 'Ay Person');
  assert.match(text, /are ay's own work/);
  assert.ok(asked.includes('/k8s/clusters/local/api/v1/namespaces/dev-u-u-a/secrets/secrets'));
  // Before Finish dev-api answers 409 and names nobody: no person's namespace is read, only the principal's old store.
  const before = await guideIn(t, { token: 'token-a', pod: ADOPTED_POD });

  assert.ok(!before.asked.some((p) => p.includes('/namespaces/dev-u-')));
  assert.equal(before.values.gitName, '');
});

test('the pod says of itself whether it is the adopted one and whether the live checkout is mounted', async(t) => {
  const { sessionPodFacts } = await import('../seed/agent/session-render.mjs');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pod-person-facts-'));

  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const ns = path.join(dir, 'namespace');
  const facts = (name, live) => {
    if (name === null) {
      fs.rmSync(ns, { force: true });
    } else {
      fs.writeFileSync(ns, `${ name }\n`);
    }

    return sessionPodFacts({ namespaceFile: ns, liveDir: live ? dir : path.join(dir, 'no-such') });
  };

  assert.deepEqual(facts('dev-u-u-c', false), { namespace: 'dev-u-u-c', adoptedPod: false, liveBuild: false });
  assert.deepEqual(facts('dev-agents', true), { namespace: 'dev-agents', adoptedPod: true, liveBuild: true });
  assert.deepEqual(facts(null, false), { namespace: '', adoptedPod: true, liveBuild: false }, 'every pod before phase 3 was the adopted one');
});

test('rev 1: the live build\'s section and line only where lte-live is mounted, the repair command only in the adopted pod', async() => {
  const { renderSessionTemplate, sessionTemplateValues } = await import('../seed/agent/session-render.mjs');
  const render = (adoptedPod, liveBuild) => renderSessionTemplate(guideTemplate, sessionTemplateValues({ adoptedPod, liveBuild }));
  const elsewhere = 'Workbench\'s own code is changed from its live build, which this agent does not reach. If you are\nasked to change Workbench, say so: it is done from the agent of the person whose workspace `lte-live` is.';

  for (const adoptedPod of [true, false]) {
    for (const liveBuild of [true, false]) {
      const text = render(adoptedPod, liveBuild);
      const live = text.slice(text.indexOf('## The live build of Workbench'), text.indexOf('\n## ', text.indexOf('## The live build of Workbench') + 3));

      assert.ok(!text.includes('{{') && !text.includes('}}'), 'no placeholder left');
      assert.equal(live.includes('/workspaces/lte-live/dashboard'), liveBuild, `the section's checkout (adopted ${ adoptedPod }, live ${ liveBuild })`);
      assert.equal(live.includes(elsewhere), !liveBuild, 'design 2.4\'s paragraph in its place');
      assert.equal(/`lte-live`, is Workbench's live build: yours to work on when asked/.test(text), liveBuild, 'the opening line');
      assert.equal(text.includes('A request\n  to change Workbench is a request to edit `lte-live`\'s (above).'), liveBuild);
      assert.equal(text.includes('KUBECONFIG=/seed/pod-kubeconfig kubectl auth whoami'), adoptedPod, 'the repair command');
      assert.equal(text.includes('the `dev-agents` namespace'), adoptedPod);
      assert.equal(text.includes('/var/lib/rancher/extension-studio/agent'), adoptedPod, 'the adopted pod\'s history');
    }
  }
  // Mutation: keep the section whatever liveBuild says - the section and paragraph assertions fail.
});

test('F32.1: the MCP refresher in C\'s pod reads C\'s store, so C\'s agent has no Figma server without C\'s key', async() => {
  const { personStorePlace, personStoreValue } = await import('../seed/agent/person-store.mjs');

  // GET /me from C's pod answers C (dev-api's caller class places a pod by its label and namespace, P3.3).
  assert.deepEqual(personStorePlace({ userId: 'u-c', moved: ['secrets'] }), { namespace: 'dev-u-u-c', name: 'secrets' });
  assert.equal(personStoreValue('FIGMA_API_KEY', {}), '', 'C\'s store has no key: the refresher keeps figma out');
  assert.equal(personStoreValue('FIGMA_API_KEY', { FIGMA_API_KEY: Buffer.from('k').toString('base64') }), 'k');
  // And the refresher runs in C's pod at all: agent.ts splices it into person-boot.sh (multiuser-p3-person-boot).
  assert.match(fs.readFileSync(path.join(PKG, 'agent.ts'), 'utf8'), /files\['person-boot\.sh'\] = withMcpBoot\(/);
});
