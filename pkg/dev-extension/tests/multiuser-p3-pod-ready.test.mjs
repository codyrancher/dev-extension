// Multi-user phase 3, N=45 (phase3-checks.md): a person's pod started from 0 never turned Ready. agents-api in it is
// started only by dev-api's exec (agents-api.mjs's supervisor); the supervisor execs only into a pod dev-api calls
// running; N=44 made running mean Ready; and Ready waits for agents-api to answer its probe. Each waited on the other.
// Here the pieces run together: server.mjs's personPodLook, personPodRunningNow and personPodKnown as written, the real
// supervisor and personPodState, and a fake pod whose Ready is agents-api answering, which only the exec starts.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { personPodState, personPodUp } from '../dev-api/person-pod.mjs';
import { agentsApiSupervisor, AGENTS_API_VERSION } from '../dev-api/agents-api.mjs';

const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const server = fs.readFileSync(path.join(PKG, 'dev-api', 'server.mjs'), 'utf8');
const NS = 'dev-u-u-test';

function slice(name) {
  const start = server.search(new RegExp(`^(async )?function ${ name }\\(`, 'm'));
  const end = server.indexOf('\n}\n', start);

  assert.ok(start >= 0 && end > start, `server.mjs has no ${ name }`);

  return server.slice(start, end + 2);
}

function built(stubs, code, names) {
  const keys = Object.keys(stubs);

  // eslint-disable-next-line no-new-func
  return new Function(...keys, `${ code }\nreturn { ${ names.join(', ') } };`)(...keys.map((k) => stubs[k]));
}

/**
 * The cluster, one step at a time: a Deployment scaled to `replicas`, its pod Pending then Running, and agents-api in
 * it, which answers (and so makes the pod Ready, as its readiness probe would) only once an exec has started it.
 */
function cluster({ replicas = 0, phase = '', api = false } = {}) {
  const c = {
    replicas, phase, api, execs: [],
    step() {
      if (!c.replicas) {
        Object.assign(c, { phase: '', api: false });
      } else {
        c.phase = c.phase ? 'Running' : 'Pending';
      }
    },
    pods() {
      return c.phase ? [{
        metadata: { name: 'agent-7d-x' },
        status:   { phase: c.phase, conditions: [{ type: 'Ready', status: c.phase === 'Running' && c.api ? 'True' : 'False' }] },
      }] : [];
    },
  };

  return c;
}

/** server.mjs's look and its map, over `c`, and the supervisor of `c`'s agents-api as agentsApiOwn makes it. */
function rig(c) {
  const map = new Map();
  const made = built({
    personPodRead:  async() => ({
      metadata: { generation: 1, annotations: {} },
      spec:     { replicas: c.replicas },
      status:   { observedGeneration: 1, updatedReplicas: 1 },
    }),
    k8s:               async(p) => (p.includes('/pods?') ? (c.looks = (c.looks || 0) + 1, { items: c.pods() }) : { items: [] }),
    personPodState,
    personPodUp,
    personPodRunning:  map,
    personPodLooking:  new Map(),
    agentPodNamespaceOf: (person) => person?.namespace || '',
    agentGate:         { ask: async() => true },
    PERSON_POD_NAME:   'agent',
  }, ['personPodLook', 'personPodRunningNow', 'personPodKnown'].map(slice).join('\n'), ['personPodLook', 'personPodRunningNow', 'personPodKnown']);
  const refused = Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' });
  const supervisor = agentsApiSupervisor({
    url:     'http://agents-api.test:8111',
    fetch:   async() => {
      if (!c.api) {
        throw Object.assign(new Error('fetch failed'), { cause: refused });
      }

      return new Response(JSON.stringify({ ok: true, version: AGENTS_API_VERSION }), { status: 200, headers: { 'x-state-api': String(AGENTS_API_VERSION) } });
    },
    // state-api.sh start, as agentPodIn and podExec run it: into a pod that runs, else nothing to exec into.
    exec:    async(verb) => {
      c.execs.push(verb);
      if (c.phase !== 'Running') {
        throw new Error('the agent pod is not running');
      }
      c.api = true;

      return { pod: 'agent-7d-x', out: 'started\ntoken 0123456789abcdef0123456789abcdef' };
    },
    running: () => made.personPodRunningNow(NS),
    sleep:   async() => {},
  });

  return { ...made, map, supervisor };
}

test('N=45: a pod started from 0 reaches Ready: agents-api is started on the pod being up, not on its Ready', async() => {
  const c = cluster();
  const r = rig(c);

  await r.personPodLook(NS);
  assert.equal(r.map.get(NS).running, false, 'at 0, nothing to exec into');
  await assert.rejects(r.supervisor.call('/healthz'), /stopped/);
  c.replicas = 1;
  const states = [];

  // Each round: the cluster moves, the drawer's GET /me/agent looks, and something reads agents-api (the minute's
  // tend, a listing, or GET /me/agent's own ask while the pod is up and not answering).
  for (let i = 0; i < 6 && states[states.length - 1] !== 'running'; i++) {
    c.step();
    const { state, up } = await r.personPodLook(NS);

    states.push(state.state);
    if (up && state.state !== 'running') {
      await r.supervisor.call('/healthz').catch(() => null);
    }
  }
  assert.deepEqual(states, ['starting', 'starting', 'running'], 'Pending, then up and starting agents-api, then Ready');
  assert.deepEqual(c.execs, ['start'], 'one exec, into the running pod');
  // Mutation: personPodLook's `running: up` back to `state.state === 'running'` (Ready) - the supervisor never execs and
  // the states stay `starting`.
});

test('N=45: a pod this process has not looked at is not called up, and a request looks before it reads', async() => {
  const c = cluster({ replicas: 0 });
  const r = rig(c);

  // A dev-api just started, a pod at 0: the first ask is refused at once, with no exec into a pod that is not there.
  assert.equal(r.personPodRunningNow(NS), false);
  assert.equal(r.map.get(NS).guess, true);
  await assert.rejects(r.supervisor.call('/healthz'), /stopped/);
  assert.deepEqual(c.execs, []);
  // A pod that is up, after a restart of dev-api: a request's look (partsPersonOf, a socket) finds it before reading.
  const up = cluster({ replicas: 1, phase: 'Running', api: true });
  const r2 = rig(up);

  await Promise.all([r2.personPodKnown({ namespace: NS }), r2.personPodKnown({ namespace: NS })]);
  assert.equal(up.looks, 1, 'a page\'s first requests share one look');
  await r2.personPodKnown({ namespace: NS });
  assert.equal(up.looks, 1, 'and once it is known, nothing is looked at for a request');
  assert.deepEqual(r2.map.get(NS).running, true);
  assert.equal(r2.map.get(NS).guess, undefined);
  assert.equal((await r2.supervisor.call('/healthz')).ok, true);
  // Mutation: an unread namespace counted up again (`running: true`) - the first deepEqual on execs fails.
});

test('N=45: the split is in server.mjs: up for the supervisor, Ready for the drawer, and the start asked of an up pod', () => {
  assert.match(slice('personPodLook'), /personPodRunning\.set\(namespace, \{ at: Date\.now\(\), running: up \}\);/);
  assert.match(slice('personAgentAnswer'), /if \(!adopted && up && state\.state !== 'running'\) \{\n {4}agentsApiOwn\.of\(person\.owner, namespace\)\.call\('\/healthz'\)\.catch\(\(\) => null\);/);
  assert.match(slice('partsPersonOf'), /await personPodKnown\(req\.devPerson\);/);
  for (const socket of ['serveTerminal', 'serveChat', 'serveMachineTerminal']) {
    assert.match(slice(socket), /await agentsApiUpgrade\(req, /, 'a socket through agentsApiOf, and so through partsPersonOf');
  }
  // The drawer's `running` stays Ready's (N=44): a pod up and not answering is `starting`.
  const pod = { metadata: { name: 'p' }, status: { phase: 'Running', conditions: [{ type: 'Ready', status: 'False' }] } };

  assert.equal(personPodUp([pod]), true);
  assert.equal(personPodUp([{ ...pod, metadata: { name: 'p', deletionTimestamp: 'now' } }]), false, 'a pod going away is not one to exec into');
  assert.equal(personPodUp([{ ...pod, status: { phase: 'Pending' } }]), false);
});
