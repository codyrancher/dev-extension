// Multi-user phase 2, step P2.4: the acting person. Every call dev-api makes for somebody names them (I4): a request
// its caller, a loop the person it runs for (person-scope.mjs), and a call that finds nobody is refused before it is
// sent, never answered with the standing owner's token. person-scope.mjs and external-services.mjs over fakes, and
// server.mjs's own functions run over stubs.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { AsyncLocalStorage } from 'node:async_hooks';
import { fileURLToPath } from 'node:url';

import { personScopeAdopted, personScopeFor, personScopeRecords } from '../dev-api/person-scope.mjs';
import { extServicesClient } from '../dev-api/external-services.mjs';
import {
  liveSlotAlwaysStep, liveSlotWaiting, LIVE_SLOT_WAIT_SETUP, LIVE_SLOT_WAIT_PERSON,
} from '../dev-api/live-slot.mjs';
import { personRecordBody } from '../dev-api/person-record.mjs';
import { personIdCanonical } from '../person-id.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const read = (file) => fs.readFileSync(path.join(here, '..', file), 'utf8');
const server = read('dev-api/server.mjs');

/** One top-level function of server.mjs, from its first line to the `}` that closes it. */
function slice(head) {
  const start = server.indexOf(head);

  assert.ok(start >= 0, `server.mjs has ${ head }`);

  return server.slice(start, server.indexOf('\n}\n', start) + 2);
}

/** Code from server.mjs, run with what it names handed in. */
function built(stubs, code, names) {
  const keys = Object.keys(stubs);

  // eslint-disable-next-line no-new-func
  return new Function(...keys, `${ code }\nreturn { ${ names.join(', ') } };`)(...keys.map((k) => stubs[k]));
}

const A = 'u-4xw7c';
const C = 'u-cst4c';
const PLACES = { notes: '/n/.strata', automations: '/n/.automations', artifacts: '/n/.artifacts', githubStore: '/n/.github-store' };

/** A record as person-record.mjs writes it, and the private namespace that makes it trusted. */
function recorded(userId, extra = {}) {
  const record = {
    v: 1, userId, owner: personIdCanonical(userId), displayName: userId, projectId: '', home: `/users/${ userId }`, paths: PLACES, parts: [],
    agentPod: '', moved: [], state: 'active', adoptedBy: '', finishedBy: '', ...extra,
  };
  const namespace = { metadata: { name: `dev-u-${ userId }`, labels: { 'dev.rancher.io/kind': 'person', 'dev.rancher.io/user': userId } } };

  return { configMap: personRecordBody(record), namespace };
}

/** The people over fixed records, with a real AsyncLocalStorage. */
function peopleOver({ records = [] } = {}) {
  return personScopeFor({
    storage: new AsyncLocalStorage(),
    records: async() => personScopeRecords(records.map((r) => r.configMap), records.map((r) => r.namespace)),
  });
}

/** A adopted, the agent pod's: the people after Finish. */
const ADOPTED = () => [recorded(A, { adoptedBy: 'person-adopt', agentPod: 'dev-agents/agent' })];

/** The client over a fetch that records each request's headers. */
function clientOver() {
  const sent = [];
  const client = extServicesClient({
    url:   'http://ext',
    mint:  async() => ({ token: 'minted', expiresAt: Date.now() + 3_600_000 }),
    fetch: async(url, init) => {
      sent.push({ url, headers: init.headers });

      return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { 'content-type': 'application/json', 'x-external-services-api': '8' } });
    },
  });

  return { client, sent };
}

// ── The client: nobody's call is refused before it is sent ──────────────────────────────────────

test('a call that names no person is refused with 409 and noPerson, and nothing is minted or sent', async() => {
  const { client, sent } = clientOver();

  await assert.rejects(client.call('/github/rest', { method: 'POST' }), (e) => e.status === 409 && e.noPerson === true && /^No person: GitHub runs only for someone/.test(e.message));
  await assert.rejects(client.raw('/jira/attachments/1', { what: 'jira', owner: '' }), (e) => e.noPerson === true);
  assert.equal(sent.length, 0);
  assert.equal(client.report().noPerson, 2, 'each refusal is counted');
  // Mutation: send `owner: ''` as before, and this is the request that went with the standing owner's token.
  const refused = await client.call('/x', { owner: '' }).catch((e) => e);

  assert.doesNotMatch(refused.message, /secret stores hold/, 'F3.1: not the old text');
});

test('a person\'s call names them; the service\'s own call names nobody, and is sent', async() => {
  const { client, sent } = clientOver();

  await client.call('/github/rest', { owner: 'local---u-4xw7c' });
  await client.call('/system/calls?minutes=5', { service: true });
  assert.equal(sent[0].headers['x-dev-owner'], 'local---u-4xw7c');
  assert.equal(sent[1].headers['x-dev-owner'], undefined, 'no person, and no empty one either');
  assert.equal(sent[1].headers['x-dev-secret-owner'], undefined);
});

// ── Loops: each person's calls are their own ────────────────────────────────────────────────────

test('two people under each() make two calls, each with their own x-dev-owner', async() => {
  const people = peopleOver({ records: [recorded(A, { adoptedBy: 'person-adopt', agentPod: 'dev-agents/agent' }), recorded(C)] });
  const { client, sent } = clientOver();
  const ran = await people.each(async() => client.call('/github/rest', { owner: people.now()?.owner }));

  assert.deepEqual(ran.map((r) => r.ok), [true, true]);
  assert.deepEqual(sent.map((s) => s.headers['x-dev-owner']).sort(), [personIdCanonical(A), personIdCanonical(C)]);
});

test('a timer started after agentLoops() acts as the agent pod\'s person, read when it acts; a run() does not leak', async() => {
  const people = peopleOver({ records: ADOPTED() });
  const seen = await new Promise((resolve) => {
    // Its own async context, as dev-api's listen callback is: the mark stays in it.
    setImmediate(() => {
      people.agentLoops();
      setTimeout(async() => resolve({ acting: (await people.acting())?.owner, now: people.now() }), 1);
    });
  });

  assert.equal(seen.acting, 'local---u-4xw7c');
  // Before Finish (R2) the agent pod is nobody's, so such a timer acts for nobody.
  const before = peopleOver();

  assert.equal(await new Promise((resolve) => {
    setImmediate(() => {
      before.agentLoops();
      setTimeout(async() => resolve(await before.acting()), 1);
    });
  }), null);
  assert.equal(seen.now, null, 'now() is a person, never the mark');
  assert.equal(await people.acting(), null, 'outside the loops, nobody');
});

// ── githubOwner: asked, else the request, else the loop, else nobody ────────────────────────────

test('githubOwner: the asked owner, the request\'s, the loop\'s; outside all of them it is \'\' and the call is refused', async() => {
  const people = peopleOver({ records: ADOPTED() });
  const callerRequest = new AsyncLocalStorage();
  const { githubOwner } = built({ people, callerRequest, personOwnerOf: async(req) => req.owner }, slice('async function githubOwner('), ['githubOwner']);

  assert.equal(await githubOwner('local---u-cst4c'), 'local---u-cst4c');
  assert.equal(await githubOwner(), '');
  assert.equal(await callerRequest.run({ owner: 'local---u-page' }, () => githubOwner()), 'local---u-page');
  assert.equal(await people.run(await people.agent(), () => githubOwner()), 'local---u-4xw7c');
  // And what that '' becomes: a refusal, with nothing sent.
  const { client, sent } = clientOver();

  await assert.rejects(client.call('/github/rest', { owner: await githubOwner() }), (e) => e.noPerson);
  assert.equal(sent.length, 0);
});

// ── No call goes as nobody, and every direct call says whose it is ──────────────────────────────

test('server.mjs sends no `owner: \'\'` to external-services-api: a call is a person\'s or the service\'s own', () => {
  const calls = [];

  for (const head of ['githubCall(', 'githubRaw(', 'atlassianCall(', 'extServices.call(', 'extServices.raw(']) {
    for (let at = server.indexOf(head); at >= 0; at = server.indexOf(head, at + 1)) {
      let depth = 0;
      let end = at + head.length - 1;

      for (; end < server.length; end++) {
        depth += server[end] === '(' ? 1 : server[end] === ')' ? -1 : 0;
        if (!depth) {
          break;
        }
      }
      calls.push(server.slice(at, end + 1));
    }
  }
  assert.ok(calls.length > 40, `the calls are found (${ calls.length })`);
  assert.deepEqual(calls.filter((c) => /owner: ''/.test(c)), []);
  // Where each owner comes from: githubOwner's precedence (asked, request, loop), or the service's own.
  assert.match(slice('async function githubCall('), /\.\.\.\(service \? \{ service \} : \{ owner: await githubOwner\(owner\) \}\)/);
  assert.match(slice('async function atlassianCall('), /owner: await githubOwner\(owner\)/);
  assert.match(server, /extServices\.raw\(`\/jira\/attachments\/\$\{ jiraAsset\[1\] \}`, \{ what: 'jira', owner: await personOwnerOf\(req\)/);
  assert.match(server, /extServices\.call\('\/system\/credentials', \{ service: true, what: 'credentials' \}\)/);
  assert.match(server, /githubCall\(`\/system\/calls\?minutes=\$\{ minutes \}`, \{ service: true \}\)/);
});

// ── Workspaces: made for someone, never for the newest workspace's owner (I5) ───────────────────

test('a workspace made with no person is refused, and one made for a person takes nothing of anybody else\'s', async() => {
  const request = slice('async function workspaceRequest(');

  assert.match(request, /const owner = req \? await secretOwnerOf\(req\)\.catch\(\(\) => ''\) : String\(person \|\| \(await personActing\(\)\)\?\.owner \|\| ''\);\n\n\s+if \(!owner\) \{\n\s+throw Object\.assign\(failure\(409, `No person: a workspace is made only for someone/);
  const { ownWorkspaces } = built({ LABEL_WORKSPACE: 'dev.rancher.io/workspace', LTE_APP: 'lte-workspace' }, slice('function ownWorkspaces('), ['ownWorkspaces']);
  const ws = (name, owner, at) => ({
    metadata: { name, creationTimestamp: at, labels: { 'dev.rancher.io/workspace': name, ...(owner ? { 'dev.rancher.io/owner': owner } : {}) } }, spec: { app: 'lte-workspace' },
  });
  const all = [ws('a1', 'local---u-a', '2026-12-01'), ws('c1', 'local---u-c', '2026-12-09'), ws('old', '', '2026-12-10')];

  assert.deepEqual(ownWorkspaces(all, 'local---u-a').map((i) => i.metadata.name), ['a1']);
  assert.deepEqual(ownWorkspaces(all, ''), [], 'nobody owns nothing, and is given nobody\'s');
  // Mutation: the newest-owner fallback back in wsMakeInstallation, and this fails.
  assert.match(slice('async function wsMakeInstallation('), /const who = String\(owner \|\| ''\);/);
  assert.doesNotMatch(slice('async function wsMakeInstallation('), /recent\?\.metadata\?\.labels\?\.\['dev\.rancher\.io\/owner'\]/);
});

// ── The live build: as lte-live's owner or the agent pod's person, else it waits and says why ───

/** liveAlwaysTick and its two helpers over stubs: `records` are the people. */
function liveRig({ records = [], instance = null } = {}) {
  const people = peopleOver({ records });
  const said = [];
  const made = [];
  const stubs = {
    people,
    peopleRecordsNow:    async() => records,
    adoptFound:          async() => ({ ask: false }),
    personScopeAdopted,
    auto:                { holder: true },
    liveAlwaysHeld:      { running: false },
    k8s:                 async() => (instance ? structuredClone(instance) : Promise.reject(Object.assign(new Error('404'), { status: 404 }))),
    INSTANCES:           '/apis/x',
    LIVE_SLOT_WORKSPACE: 'lte-live',
    LIVE_SLOT_TITLE:     'Live',
    LIVE_SLOT_KIND:      'extension-live',
    wsDeletingNames:     () => new Set(),
    liveSlotAlwaysStep:  (o) => liveSlotAlwaysStep({ ...o, repo: 'rancher/dashboard' }),
    liveSlotWaiting,
    liveSlotBound:       async() => null,
    liveSlotRepos:       () => ['rancher/dashboard'],
    liveAlwaysSay:       (line) => said.push(line),
    workspaceRequest:    async(body) => made.push({ body, as: people.now()?.owner }),
    stopTool:            async() => {},
    startTool:           async() => made.push({ start: true, as: people.now()?.owner }),
  };
  const code = ['async function personFinish(', 'async function liveAlwaysPerson(', 'async function liveAlwaysWaiting(', 'async function liveAlwaysTick('].map(slice).join('\n');

  return { ...built(stubs, code, ['liveAlwaysTick', 'liveAlwaysWaiting']), said, made };
}

test('the live keeper makes lte-live as whoever set Workbench up; before the setup it waits, and says so', async() => {
  const after = liveRig({ records: ADOPTED() });

  await after.liveAlwaysTick();
  assert.deepEqual(after.made.map((m) => m.as), ['local---u-4xw7c'], after.said.join('; '));

  const fresh = liveRig();

  await fresh.liveAlwaysTick();
  assert.deepEqual(fresh.made, [], 'nothing is made for nobody');
  assert.deepEqual(fresh.said, [`waiting: ${ LIVE_SLOT_WAIT_SETUP }`]);
  assert.equal(await fresh.liveAlwaysWaiting(null), LIVE_SLOT_WAIT_SETUP);
  // Set up by somebody the first places were not for: the live build is theirs all the same.
  assert.equal(await liveRig({ records: [recorded(A, { adoptedBy: 'person-adopt', state: 'active' })] }).liveAlwaysWaiting(null), '');
  // Whoever set it up has no access any more: nobody to build it as, and no setup to wait for.
  const gone = liveRig({ records: [recorded(A, { adoptedBy: 'person-adopt', agentPod: 'dev-agents/agent', state: 'removed' }), recorded(C)] });

  await gone.liveAlwaysTick();
  assert.deepEqual(gone.said, [`waiting: ${ LIVE_SLOT_WAIT_PERSON }`]);
  assert.equal(await after.liveAlwaysWaiting(null), '', 'someone to act for: not waiting');
  assert.match(server, /waiting: binding \? '' : await liveAlwaysWaiting\(/, '/live says it');
});

test('the live keeper starts the build as lte-live\'s owner when that person has a record, else as the agent pod\'s', async() => {
  const instance = { metadata: { uid: 'x', labels: { 'dev.rancher.io/owner': personIdCanonical(C) } } };
  const records = [recorded(A, { adoptedBy: 'person-adopt', agentPod: 'dev-agents/agent' }), recorded(C)];
  const owned = liveRig({ records, instance });

  await owned.liveAlwaysTick();
  assert.deepEqual(owned.made, [{ start: true, as: personIdCanonical(C) }]);
  const nobodys = liveRig({ records, instance: { metadata: { uid: 'x', labels: { 'dev.rancher.io/owner': 'local---u-gone1' } } } });

  await nobodys.liveAlwaysTick();
  assert.deepEqual(nobodys.made, [{ start: true, as: personIdCanonical(A) }], 'an owner with no record: the agent pod\'s person');
});

test('whose access was removed, by an owner name of either form; nobody without a record, and nobody before a setup', async() => {
  const agent = recorded(A, { adoptedBy: 'person-adopt', agentPod: 'dev-agents/agent' });
  const over = (...records) => peopleOver({ records });
  const gone = recorded(C, { state: 'removed' });

  assert.equal(await over(agent, gone).removed(personIdCanonical(C)), true);
  assert.equal(await over(agent, recorded(C)).removed(personIdCanonical(C)), false);
  assert.deepEqual([await over(agent, gone).removed(personIdCanonical(A)), await over(agent, gone).removed('')], [false, false]);
  assert.equal(await over(gone).removed(personIdCanonical(C)), false);
});

// ── A record planted in a project is nobody's ───────────────────────────────────────────────────

test('a person record planted in a project-owned dev-u-* namespace is ignored: no adoption, no agent person, no paths', async() => {
  const forged = recorded(C, { adoptedBy: 'person-adopt', agentPod: 'dev-agents/agent', paths: { ...PLACES, notes: '/users/u-4xw7c/strata' } });

  forged.namespace.metadata.annotations = { 'field.cattle.io/projectId': 'local:p-cst4c' };
  const people = peopleOver({ records: [forged] });

  assert.deepEqual(await people.people(), [], 'still before Finish: nobody');
  assert.equal(await people.adopted(), false);
  assert.equal(await people.agent(), null);
  assert.equal((await people.byOwner(personIdCanonical(C))).record, false, 'C is a person with no record');
  // Mutation: trust the ConfigMap alone (no namespace check), and the forged record is the adopted agent person.
  const trusted = recorded(C, { adoptedBy: 'person-adopt', agentPod: 'dev-agents/agent' });

  assert.equal((await peopleOver({ records: [trusted] }).agent()).owner, personIdCanonical(C));
  assert.match(server, /kube\.add\('personNamespaces', \{ path: '\/api\/v1\/namespaces', query: label\('dev\.rancher\.io\/kind=person'\) \}\);/);
  assert.match(slice('async function peopleRecordsNow('), /return records && namespaces \? personScopeRecords\(records\.items, namespaces\.items\) : null;/);
});
