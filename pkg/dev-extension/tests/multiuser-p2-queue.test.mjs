// Multi-user phase 2, P2.9 (designs/multi-user/phase2-plan.md, P2.9): My Work's GitHub queue per person, as server.mjs
// serves it. The queue is read from the caller's own poll (their `auto`), the side reads and pickers are each person's
// own (myWorkReadsBy, tests/multiuser-p2-queue-reads.test.mjs has the module's half) and read with their own token, a
// Refresh polls the caller's GitHub and nobody else's, a followed issue the caller cannot read is a count, and a person
// whose poll found no token gets the usual answer with one reason (pm B6), which the page reads as Connect GitHub.
//
// Proofs: no test here makes an HTTP request. Each route's function runs inside callerRequest, with the request's
// person already resolved as the dispatcher resolves it (partsPersonOf), so there is no x-dev-proof to carry.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { AsyncLocalStorage } from 'node:async_hooks';
import { fileURLToPath } from 'node:url';

import { personScopeFor, PERSON_SCOPE_AGENT_POD } from '../dev-api/person-scope.mjs';
import { myWorkReadsBy, myWorkQueueTokenless, MY_WORK_NO_TOKEN } from '../dev-api/my-work-queue.mjs';
import { queueStanding } from '../my-work-standing.mjs';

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

/** A top-level statement that spans lines, from `head` to its closing `}));`. */
function statement(head, close) {
  const start = server.indexOf(`\n${ head }`) + 1;

  assert.ok(start > 0, `server.mjs has no ${ head }`);

  return server.slice(start, server.indexOf(`\n${ close }\n`, start) + close.length + 2);
}

function built(stubs, code, names) {
  const keys = Object.keys(stubs);

  // eslint-disable-next-line no-new-func
  return new Function(...keys, `${ code }\nreturn { ${ names.join(', ') } };`)(...keys.map((k) => stubs[k]));
}

const recordA = {
  v: 1, userId: 'u-a', owner: A, paths: {}, agentPod: PERSON_SCOPE_AGENT_POD, moved: [], state: 'active', adoptedBy: 'person-adopt',
};
const recordC = {
  v: 1, userId: 'u-c', owner: C, paths: {}, agentPod: '', moved: [], state: 'active', adoptedBy: '',
};

/**
 * The queue's routes over each person's poll state (`polls`, by owner, standing for each one's `auto`, which
 * tests/multiuser-p2-automations.test.mjs runs for real) and a GitHub that answers as whoever the call runs as.
 */
function rig({ polls = {}, readable = { [A]: [3, 4], [C]: [3] } } = {}) {
  const callerRequest = new AsyncLocalStorage();
  const people = personScopeFor({
    storage: new AsyncLocalStorage(), detach: (fn) => callerRequest.run(undefined, fn), records: async() => [recordA, recordC],
  });
  const said = { github: [], polled: [], published: 0, made: [] };
  const who = () => `${ people.now()?.owner || 'nobody' }${ callerRequest.getStore() ? ' in a request' : '' }`;
  const state = (owner) => {
    polls[owner] = polls[owner] || { github: { items: {}, login: '' }, status: { github: {} } };

    return polls[owner];
  };
  // Each person's `auto` as the Proxy answers it: the acting person's (the request's, else the loop's).
  const auto = new Proxy({ holder: true }, {
    get: (shared, key) => (key === 'holder' ? shared.holder : key === 'state' ? state(callerRequest.getStore()?.devPerson?.owner || people.now()?.owner || '') : undefined),
    set: () => true,
  });
  const fns = built({
    auto,
    autoFresh:          () => {},
    callerRequest,
    people,
    failure:            (status, message) => Object.assign(new Error(message), { status }),
    REPO_NAME:          /^[\w.-]+\/[\w.-]+$/,
    myWorkReadsBy,
    myWorkQueueTokenless,
    myWorkQueue:        ({ github, status, pool }) => ({ login: github?.login || '', poll: { reason: status?.error || '' }, pool }),
    // The module's reads, as each person's are made: what they read is who they read it as.
    myWorkReads:        ({ graphql, rest }) => {
      said.made.push(who());

      return {
        sides:   async() => ({ pool: [await graphql('pool', {})], boards: {} }),
        tracked: async(repo, numbers) => (await rest(`/repos/${ repo }/issues?numbers=${ numbers }`)).filter((n) => numbers.includes(n)).map((n) => ({ key: `${ repo }#${ n }` })),
      };
    },
    graphqlPartial:     async() => {
      said.github.push(who());

      return people.now()?.owner || '';
    },
    ghRest:             async() => {
      said.github.push(who());

      return readable[people.now()?.owner] || [];
    },
    pollGithubEvents:   async(force) => said.polled.push([callerRequest.getStore()?.devPerson?.owner || people.now()?.owner || '', force]),
    myWorkQueuePublish: () => {
      said.published++;
    },
  }, [
    slice('partsPerson'), statement('const myWorkSides = myWorkReadsBy(', '}));'), slice('myWorkQueueAnswer'), slice('myWorkQueueRefresh'), slice('myWorkRepoParam'),
    slice('githubIssuesFor'),
  ].join('\n'), ['myWorkQueueAnswer', 'myWorkQueueRefresh', 'githubIssuesFor']);
  /** `fn` as a request of `person`'s, resolved as the dispatcher resolves it. */
  const as = (person, fn) => callerRequest.run({ devPerson: person, devPersonAt: Date.now() }, fn);

  return {
    ...fns, said, as, polls,
  };
}

test('two people\'s queues: each from their own poll, with their own login, and their own side reads read as them', async() => {
  const r = rig({
    polls: {
      [A]: { github: { items: {}, login: 'alice' }, status: { github: { ok: true } } },
      [C]: { github: { items: {}, login: 'carol' }, status: { github: { ok: true } } },
    },
  });
  const a = await r.as(recordA, () => r.myWorkQueueAnswer());
  const c = await r.as(recordC, () => r.myWorkQueueAnswer());

  assert.equal(a.login, 'alice');
  assert.equal(c.login, 'carol');
  assert.deepEqual([a.pool, c.pool], [[A], [C]], 'each one\'s pool, read with their own token');
  // Read as the person and outside the request, so a reply to one page is never what another's read is held as.
  assert.deepEqual(r.said.github, [A, C]);
  await r.as(recordA, () => r.myWorkQueueAnswer());
  assert.equal(r.said.made.length, 2, 'one set of reads per person, kept');
});

test('C\'s Refresh polls C\'s GitHub and reads C\'s side again; A\'s poll and A\'s reads are left as they are', async() => {
  const r = rig();

  await r.as(recordA, () => r.myWorkQueueAnswer());
  r.said.github.length = 0;
  await r.as(recordC, () => r.myWorkQueueRefresh());
  assert.deepEqual(r.said.polled, [[C, true]]);
  assert.deepEqual(r.said.github, [C, C], 'C\'s side read, then C\'s answer; nothing of A\'s');
  assert.equal(r.said.published, 1);
});

test('a followed issue the caller cannot read is a count, never named; the same issues for someone who can read them are all there', async() => {
  const r = rig();
  const url = new URL('http://d/github/issues?repo=o/r&numbers=3,4');

  assert.deepEqual(await r.as(recordA, () => r.githubIssuesFor(url)), { repo: 'o/r', issues: [{ key: 'o/r#3' }, { key: 'o/r#4' }], unreadable: 0 });
  assert.deepEqual(await r.as(recordC, () => r.githubIssuesFor(url)), { repo: 'o/r', issues: [{ key: 'o/r#3' }], unreadable: 1 });
});

test('no GitHub token: one reason, the usual shape, nobody\'s login; the page offers Connect GitHub', async() => {
  const r = rig({
    polls: {
      [A]: { github: { items: {}, login: 'alice' }, status: { github: { ok: true } } },
      [C]: { github: { items: {}, login: 'alice' }, status: { github: { ok: false, error: 'No GitHub token, or GitHub would not say whose it is.' } } },
    },
  });
  const c = await r.as(recordC, () => r.myWorkQueueAnswer());

  assert.equal(c.poll.reason, MY_WORK_NO_TOKEN);
  assert.equal(c.login, '', 'not the login a poll before held');
  assert.equal(queueStanding(c).state, 'setup');
  assert.deepEqual(r.said.github, [], 'nothing read for someone with nothing to read with');
  assert.equal((await r.as(recordA, () => r.myWorkQueueAnswer())).login, 'alice');
});

test('before anybody has set Workbench up nothing is polled, so whoever does finds no error of nobody\'s, and a poll at once (V67)', async() => {
  let owner = '';
  let asked = 0;
  const auto = {
    pollNext: 0, polling: false, state: { github: { items: {} }, status: { github: {} } },
  };
  const { pollGithubEvents } = built({
    auto,
    githubOwner:       async() => owner,
    githubViewer:      async() => (asked++, ''),
    extServices:       { waiting: () => false },
    autoSaveState:     () => {},
    myWorkQueuePublish: () => {},
    GITHUB_POLL_MS:    180_000,
    GITHUB_WAIT_RETRY_MS: 10_000,
  }, slice('pollGithubEvents'), ['pollGithubEvents']);

  await pollGithubEvents();
  assert.deepEqual([asked, auto.pollNext, auto.polling, auto.state.status.github], [0, 0, false, {}]);
  owner = A;
  await pollGithubEvents();
  assert.equal(asked, 1);
  assert.match(auto.state.status.github.error, /^No GitHub token/);
});

test('server.mjs: every side read, picker and board move is the caller\'s own', () => {
  assert.doesNotMatch(server, /\bmyWorkSide\./, 'no read of one set of side reads shared by everyone');
  const uses = [...server.matchAll(/myWorkSides\(([^)]*)\)?/g)].map((m) => m[1]);

  assert.ok(uses.length >= 7, 'the queue, its Refresh, the tracked issues, the pickers and a board moved');
  assert.deepEqual([...new Set(uses)], ['partsPerson('], 'each as the caller');
});
