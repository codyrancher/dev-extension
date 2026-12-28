// Multi-user phase 2, P2.10 (designs/multi-user/phase2-plan.md, P2.10 and 2.1): Jira, reviews, Dependabot and
// credential asks per person. server.mjs's own functions, sliced out as they ship, over temp folders standing for the
// node's: each person's parts of the artifact store are under their record's `artifacts`, a review document staged
// into a workspace is its owner's, and the held Jira queue and the asks are each person's own.
//
// Proofs: no test here makes an HTTP request. Each handler runs inside the request store the dispatcher sets, with the
// caller caller-class.mjs would classify, so there is no x-dev-proof header to carry.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { AsyncLocalStorage } from 'node:async_hooks';
import { fileURLToPath } from 'node:url';

import { personScopeFor, personScopeActive, personScopeAdopted, PERSON_SCOPE_AGENT_POD } from '../dev-api/person-scope.mjs';
import { personIdOf } from '../person-id.mjs';
import { reviewDocsFor } from '../dev-api/review-docs.mjs';
import { CREDENTIAL_ASK_MISSING, credentialAskAdd, credentialAskList } from '../dev-api/credential-asks.mjs';

const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const server = fs.readFileSync(path.join(PKG, 'dev-api', 'server.mjs'), 'utf8');
const A = 'local---u-a';
const C = 'local---u-c';

function slice(name) {
  const start = server.search(new RegExp(`^(async )?function ${ name }\\(`, 'm'));
  const end = server.indexOf('\n}\n', start);

  assert.ok(start >= 0 && end > start, `server.mjs has no ${ name }`);

  return server.slice(start, end + 2);
}

/** One top-level line of server.mjs, as it ships. */
function line(head) {
  const start = server.indexOf(`\n${ head }`) + 1;

  assert.ok(start > 0, `server.mjs has no ${ head }`);

  return server.slice(start, server.indexOf('\n', start));
}

function built(stubs, code, names) {
  const keys = Object.keys(stubs);

  // eslint-disable-next-line no-new-func
  return new Function(...keys, `${ code }\nreturn { ${ names.join(', ') } };`)(...keys.map((k) => stubs[k]));
}

const NODE = '/var/lib/rancher';
const recordA = {
  v: 1, userId: 'u-a', owner: A, paths: { artifacts: `${ NODE }/dev-workspaces/.artifacts` }, agentPod: PERSON_SCOPE_AGENT_POD, moved: [], state: 'active', adoptedBy: 'person-adopt',
};
const recordC = {
  v: 1, userId: 'u-c', owner: C, paths: { artifacts: `${ NODE }/users/u-c/artifacts` }, agentPod: '', moved: ['secrets', 'prefs', 'docs', 'automations'], state: 'active', adoptedBy: '',
};
const callers = {
  [A]: { class: 'person', names: [A], username: 'u-a', admin: true },
  [C]: { class: 'person', names: [C], username: 'u-c', admin: true },
};

/**
 * server.mjs's parts of the artifact store over a temp node. `instances` are the workspaces with their owner labels;
 * `records` every person record (with none adopted it is before Finish).
 */
function parts({
  records = [recordA, recordC], instances = { 'lte-pr-7': C }, made = () => recordC,
} = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mu-p2-parts-'));
  const workspaces = path.join(root, 'dev-workspaces');
  const users = path.join(root, 'dev-users');
  const callerRequest = new AsyncLocalStorage();
  const people = personScopeFor({
    storage: new AsyncLocalStorage(),
    detach:  (fn) => callerRequest.run(undefined, fn),
    records: async() => records,
    mounts:  { workspaces, users, nodeWorkspaces: `${ NODE }/dev-workspaces` },
  });
  const items = Object.entries(instances).map(([name, owner]) => ({ metadata: { name, labels: { 'dev.rancher.io/owner': owner } }, spec: { values: { repo: 'rancher/dashboard' } } }));
  const fns = built({
    WORKSPACES_ROOT:     workspaces,
    callerRequest,
    people,
    personOf:            async(req) => people.forCaller(req.caller),
    // personHere after Finish: an administrator's record is made (personMade), anyone else is refused.
    personHere:          async(req) => {
      if (!req.caller.admin) {
        throw Object.assign(new Error('Only an administrator can use this yet.'), { status: 403 });
      }

      return made(req.caller.names[0]);
    },
    // The person's pod looked at before their request reads it (N=45): nothing here reads a pod.
    personPodKnown:      async() => {},
    kubeList:            (kind) => ({ instances: { items }, personRecords: { items: records }, personNamespaces: { items: [] } })[kind],
    personScopeRecords:  (configMaps) => configMaps,
    personScopeActive,
    personScopeAdopted,
    personIdOf,
    LABEL_WORKSPACE:     'dev.rancher.io/workspace',
    failure:             (status, message) => Object.assign(new Error(message), { status }),
    fs,
    path,
    process:             { pid: 7 },
    console:             { error: () => {} },
  }, [
    line('const reviewStore = '), slice('partsPersonOf'), slice('partsPerson'), slice('partsAt'), slice('partsRoot'), slice('personOwns'), slice('workspaceOwnerOf'),
    slice('partsRootOfWorkspace'), slice('jiraKey'), slice('jiraFile'),
    line('const dependabotFile = '), slice('readStoreDoc'), slice('writeStoreDoc'), slice('recordJiraChange'), slice('jiraChanges'),
    slice('pendingJiraRecommendation'), slice('pendingJiraAsked'),
  ].join('\n'), ['partsPersonOf', 'partsRoot', 'partsRootOfWorkspace', 'jiraFile', 'dependabotFile', 'recordJiraChange', 'jiraChanges', 'readStoreDoc', 'writeStoreDoc', 'pendingJiraAsked']);
  const docs = reviewDocsFor({
    fs,
    path,
    root:            fns.partsRoot,
    rootOf:          fns.partsRootOfWorkspace,
    workspacesRoot:  () => workspaces,
    workspaceRepo:   (name) => (instances[name] ? 'rancher/dashboard' : ''),
    defaultRepo:     'rancher/dashboard',
    workspacesForPr: (num) => Object.keys(instances).filter((name) => name === `lte-pr-${ num }`),
  });
  /** `fn` as a request of `owner`'s, the way the dispatcher runs a route. */
  const as = async(owner, fn) => {
    const req = { caller: callers[owner] };

    await fns.partsPersonOf(req);

    return callerRequest.run(req, fn);
  };

  return {
    ...fns, docs, as, people, workspaces, users, callerRequest,
  };
}

test('the Jira change log, a bug\'s triage and the Dependabot map are each person\'s own, with whose each change was', async() => {
  const p = parts();

  await p.as(A, () => p.recordJiraChange({ key: 'SURE-1', what: 'moved' }));
  await p.as(C, () => p.recordJiraChange({ key: 'SURE-2', what: 'commented' }));
  await p.as(A, () => p.writeStoreDoc(p.jiraFile('sure-1', 'recommendation.json'), { move: 'triage' }));
  await p.as(C, () => p.writeStoreDoc(p.dependabotFile(), { 9: { pr: 9, owner: C } }));

  assert.deepEqual((await p.as(A, () => p.jiraChanges(1))).map((c) => [c.key, c.owner]), [['SURE-1', A]]);
  assert.deepEqual((await p.as(C, () => p.jiraChanges(1))).map((c) => [c.key, c.owner]), [['SURE-2', C]]);
  assert.equal(await p.as(C, () => p.readStoreDoc(p.jiraFile('SURE-1', 'recommendation.json'))), null, 'A\'s triage is not C\'s');
  assert.deepEqual(await p.as(A, () => p.pendingJiraAsked('SURE-1')), { move: 'triage' });
  await assert.rejects(p.as(C, () => p.pendingJiraAsked('SURE-1')), { status: 404, message: 'There is no pending recommendation for SURE-1.' });
  assert.equal(await p.as(A, () => p.readStoreDoc(p.dependabotFile())), null, 'C\'s Dependabot map is not A\'s');
  assert.ok(fs.existsSync(path.join(p.workspaces, '.artifacts', '.jira', 'changes.json')), 'A\'s where they always were');
  assert.ok(fs.existsSync(path.join(p.users, 'u-c', 'artifacts', '.dependabot', 'reviews.json')), 'C\'s in C\'s home');
  // A loop run for C (people.run) reads C's, outside any request.
  assert.deepEqual((await p.people.run(recordC, async() => p.jiraChanges(1))).map((c) => c.key), ['SURE-2']);
});

test('a review document is its workspace owner\'s, staged from there, whoever writes it; one with no workspace is the writer\'s', async() => {
  const p = parts();

  // C's review workspace: the agent in it and the stage tick (a loop, nobody's) both reach C's document.
  await p.as(C, () => p.docs.write('rancher/dashboard', 7, 'comments.json', [{ id: 1, body: 'C\'s finding' }]));
  const atC = path.join(p.users, 'u-c', 'artifacts', 'rancher__dashboard-pr-7', 'review', 'comments.json');

  assert.ok(fs.existsSync(atC));
  assert.equal(fs.readlinkSync(path.join(p.workspaces, 'lte-pr-7', 'artifacts', 'review', 'comments.json')), atC, 'the staged name points into C\'s parts');
  assert.deepEqual(p.docs.read('rancher/dashboard', 7, 'comments.json'), [{ id: 1, body: 'C\'s finding' }], 'the tick reads C\'s');
  // A pull request with no workspace on the node: A's and C's are two documents.
  await p.as(A, () => p.docs.write('rancher/dashboard', 8, 'run.json', { state: 'findings', owner: A }));
  assert.equal(await p.as(C, () => p.docs.read('rancher/dashboard', 8, 'run.json')), null);
  assert.equal((await p.as(A, () => p.docs.read('rancher/dashboard', 8, 'run.json'))).owner, A);
  assert.deepEqual(await p.as(C, () => p.docs.reposWith(8)), [], 'nor does C\'s number-only route find A\'s');
});

test('after Finish someone with no record gets their own parts or none, never the adopted person\'s', async() => {
  let making = 0;
  const p = parts({
    records: [recordA],
    made:    () => {
      making++;

      return recordC;
    },
  });

  // C, an administrator with no record yet: theirs is made on their first route, and their change is in their home.
  await p.as(C, () => p.recordJiraChange({ key: 'SURE-4' }));
  assert.equal(making, 1);
  assert.ok(fs.existsSync(path.join(p.users, 'u-c', 'artifacts', '.jira', 'changes.json')));
  assert.equal(fs.existsSync(path.join(p.workspaces, '.artifacts', '.jira', 'changes.json')), false, 'not in A\'s');
  // D, who is not an administrator: refused, not lent A's.
  callers['local---u-d'] = { class: 'person', names: ['local---u-d'], username: 'u-d', admin: false };
  await assert.rejects(p.as('local---u-d', async() => p.jiraChanges(1)), (e) => e.status === 403);
});

test('before Finish no record is read: the parts are phase 1\'s folder, nobody\'s, and nothing is borrowed', async() => {
  // C's record is left from a Finish that was undone: it is not read until Finish is done again (2.2). R2 has no legacy
  // person, so C and A are people with no record; their routes answer the guard's 409 (multiuser-p2-nothing-borrowed),
  // and what still reaches these functions is a loop acting for nobody, which phase 1's folder is.
  const p = parts({ records: [{ ...recordC }] });

  await p.as(C, () => p.recordJiraChange({ key: 'SURE-3' }));
  assert.ok(fs.existsSync(path.join(p.workspaces, '.artifacts', '.jira', 'changes.json')));
  assert.equal(p.partsRootOfWorkspace('lte-pr-7'), '', 'no record is read before Finish');
  assert.equal(await p.people.run(null, () => p.partsRoot()), path.join(p.workspaces, '.artifacts'));
  await p.as(A, () => p.jiraChanges(1));
  const { since, ...borrowed } = p.people.report();

  assert.ok(since);
  assert.deepEqual(borrowed, {
    standingOwner: 0, onlyStore: 0, newestOwner: 0, legacyPlace: 0, adminLegacyOwner: 0,
  });
});

/** server.mjs's held Jira queue, read as each person in turn. */
function jiraQueue() {
  const reads = [];
  const acting = new AsyncLocalStorage();
  const fns = built({
    githubOwner:       async() => acting.getStore() || '',
    jiraQueueRead:     async() => {
      reads.push(acting.getStore());

      return { myself: { displayName: `signed in as ${ acting.getStore() }` } };
    },
    jiraFetch:         async() => ({}),
    jiraBase:          () => 'https://jira',
    businessDaysSince: () => 0,
    devSettings:       () => ({ jiraQueue: [] }),
  }, [line('const JIRA_QUEUE_HOLD_MS = '), line('const jiraQueueHeld = '), slice('myWorkJiraQueue')].join('\n'), ['myWorkJiraQueue']);

  return { ...fns, reads, as: (owner, fn) => acting.run(owner, fn) };
}

test('each person\'s held Jira answer says "signed in as" them', async() => {
  const q = jiraQueue();

  assert.equal((await q.as(A, () => q.myWorkJiraQueue())).myself.displayName, `signed in as ${ A }`);
  assert.equal((await q.as(C, () => q.myWorkJiraQueue())).myself.displayName, `signed in as ${ C }`);
  assert.equal((await q.as(A, () => q.myWorkJiraQueue())).myself.displayName, `signed in as ${ A }`, 'held for A');
  assert.deepEqual(q.reads, [A, C], 'one read each, then held');
});

/** server.mjs's Confluence call and the asks, with no Confluence token for anyone. */
function asks() {
  const acting = new AsyncLocalStorage();
  const fns = built({
    atlassianCall:        async() => {
      throw new Error('No Confluence token is set.');
    },
    githubOwner:          async() => acting.getStore() || '',
    CREDENTIAL_ASK_MISSING,
    credentialAskAdd,
    credentialAskList,
    hubPublish:           () => {},
  }, `${ [slice('confluenceCall'), line('let credentialAsks = '), slice('credentialAskNote')].join('\n') }\nconst list = (owners) => credentialAskList(credentialAsks, Date.now(), owners);`, ['confluenceCall', 'list']);

  return { ...fns, as: (owner, fn) => acting.run(owner, fn) };
}

test('an ask is the acting person\'s, a background read\'s included: A\'s is in A\'s list and not C\'s', async() => {
  const k = asks();
  const quiet = { reason: 'The Lab reads its page.', renew: false };

  await assert.rejects(k.as(A, () => k.confluenceCall('/confluence/pages/1', quiet)));
  assert.deepEqual(k.list([A]).asks.map((a) => a.owner), [A]);
  assert.deepEqual(k.list([C]).asks, []);
  // A's open ask does not stop C's own (renew: false asks once per person, not once for everyone).
  await assert.rejects(k.as(C, () => k.confluenceCall('/confluence/pages/1', quiet)));
  assert.deepEqual(k.list([C]).asks.map((a) => a.owner), [C]);
});

test('server.mjs: the dispatcher reads the person before every route, and a review\'s run records whose it is', () => {
  assert.match(server, /await partsPersonOf\(req\);\n\s+const answer = await callerRequest\.run\(req, \(\) => handler\(m, url, body, req\)\);/);
  assert.match(server, /await partsPersonOf\(req\);\n\n\s+return callerRequest\.run\(req, \(\) => handler\(m, url, \{\}, req\)\);/, 'and before a hub topic\'s read');
  assert.match(server, /\.\.\.\(req\?\.devPerson\?\.owner \? \{ owner: req\.devPerson\.owner \} : \{\}\),\n\s+\};\n\n\s+await writeReview\(repo, num, 'run\.json', run\);/);
  assert.match(server, /root: +partsRoot,\n\s+rootOf: +partsRootOfWorkspace,/);
  // For P2.13's own-only lists (B): each registrar row says whose it is.
  assert.match(server, /ws\.role = labels\[LABEL_ROLE\] \|\| '';\n[^\n]*\n\s+ws\.owner = String\(labels\['dev\.rancher\.io\/owner'\] \|\| ''\);/);
});
