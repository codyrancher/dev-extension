// Multi-user phase 2, P2.5 and R2's P2.15 (designs/multi-user/phase2-plan.md 2.4, S18, I4, I5): external-services-api
// reads one named person. Each call's token comes from the store of the person `x-dev-owner` names and nobody else's,
// read by name in their namespace once their record says it moved, and from nowhere else; a GitHub, Jira or
// Confluence call that names nobody, the change stream included, is refused before any store is read or any call made;
// each person has a GitHub store of their own, in the folder their record names; and the call log says whose each
// call was.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { AsyncLocalStorage } from 'node:async_hooks';

import {
  extPersonRecord, extPersonStoreDir, extPersonStoresFor, extPersonGithub, EXT_PERSON_STORE_MOUNT, EXT_PERSON_USERS_MOUNT,
} from '../ext-api/person-store.mjs';
import { githubService } from '../ext-api/github-service.mjs';
import { jiraService } from '../ext-api/jira-service.mjs';
import { confluenceService } from '../ext-api/confluence-service.mjs';
import { extHttpHandler, EXT_HTTP_VERSION } from '../ext-api/ext-http.mjs';
import { EXT_OPENAPI } from '../ext-api/ext-openapi.mjs';
import { EXT_API_STORE_MOUNT, extApiObjects } from '../ext-api-install.mjs';
import { NODE_USERS_MOUNT, NODE_WORKSPACES } from '../node-folders.mjs';
import { personRecordParse, personRecordNamespaceTrusted } from '../dev-api/person-record.mjs';
import { personIdOf } from '../person-id.mjs';
import {
  apiserver, seedStore, seedRecord, sha, b64,
} from './multiuser-p2-migrate-rig.mjs';

const A = 'u-4xw7c';
const B = 'u-g2f2f';
const C = 'u-hfxl7';
const JIRA = 'https://jira.example.com';
const CONFLUENCE = 'https://confluence.example.com';
const TOKENS = {
  alice: 'ghp_alice_P25_DO_NOT_PRINT_0001', bob: 'ghp_bob_P25_DO_NOT_PRINT_0002', aliceOld: 'ghp_aliceold_P25_DO_NOT_PRINT_3',
};
const LOGINS = { [TOKENS.alice]: 'alice-gh', [TOKENS.bob]: 'bob-gh', [TOKENS.aliceOld]: 'alice-old-gh' };
/** Rancher's users, by the principal-derived names a store may be under: Alice has a GitHub principal too. */
const NAMES = { 'github-user---4242': A };
const personOf = async(owner) => personIdOf(owner) || NAMES[owner] || '';

/** `userId`'s store where secret-store moved it: `dev-u-<id>/secrets`. */
function seedMovedStore(api, userId, data) {
  return api.seed(`/api/v1/namespaces/dev-u-${ userId }/secrets/secrets`, {
    metadata: { name: 'secrets', namespace: `dev-u-${ userId }` }, data: Object.fromEntries(Object.entries(data).map(([k, v]) => [k, b64(v)])),
  });
}

/** Alice's record: adopted, keeping today's folders, with `moved` as given. */
function adopt(api, moved = []) {
  return seedRecord(api, {
    userId:    A,
    adoptedBy: 'person-adopt',
    moved,
    paths:     {
      notes:       `${ NODE_WORKSPACES }/.strata`,
      automations: `${ NODE_WORKSPACES }/.automations`,
      artifacts:   `${ NODE_WORKSPACES }/.artifacts`,
      githubStore: `${ NODE_WORKSPACES }/.github-store`,
    },
  });
}

/**
 * external-services-api as server.mjs wires it, over an apiserver in memory: the people, one GitHub store per person
 * made as `make` makes it, the fetch counting each call by person, and Jira and Confluence on the same stores.
 */
function world({ seed = () => {}, clock = { now: Date.now() } } = {}) {
  const api = apiserver();
  const reads = [];
  const k8s = (at, init) => {
    reads.push(at);

    return api.k8s(at, init);
  };
  const als = new AsyncLocalStorage();
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'p25-'));
  const today = '/github-store/items';
  const calls = [];
  const made = [];

  seed(api);
  const people = extPersonStoresFor({
    k8s, personOf, hash: sha, dir: today, now: () => clock.now,
  });

  /** The outside world: GitHub says whose a token is; Jira and Confluence say whose key they were sent. */
  async function outside(url, init = {}) {
    const u = new URL(url);
    const auth = String(init.headers?.authorization || init.headers?.Authorization || '').replace(/^Bearer /, '');
    const service = u.host === 'api.github.com' ? 'github' : u.origin === JIRA ? 'jira' : 'confluence';

    await people.called(service, String(als.getStore()?.owner || ''));
    calls.push({ service, path: u.pathname, auth });
    if (service === 'github') {
      return new Response(JSON.stringify(u.pathname === '/user' ? { login: LOGINS[auth] || '' } : {}), { status: LOGINS[auth] ? 200 : 401 });
    }

    return new Response(JSON.stringify({ results: [] }), { status: 200, headers: { 'content-type': 'application/json' } });
  }

  const service = extPersonGithub({
    people,
    asking: () => als.getStore() || {},
    make:   (owner, dir) => {
      const as = () => ({ ...(als.getStore() || {}), owner });
      const one = githubService({
        fetch: (input, init) => als.run(as(), () => outside(input, init)), store: (asked, fresh) => people.storeOf(asked, fresh), asking: as, fs, path, dir: path.join(root, dir),
      });

      const entry = {
        owner, dir, one, started: 0, stopped: 0,
      };
      const { start, stop } = one;

      one.start = () => (entry.started++, start());
      one.stop = () => (entry.stopped++, stop());
      made.push(entry);

      return one;
    },
  });
  const jira = jiraService({
    fetch: outside, store: (owner) => people.storeOf(owner), asking: () => als.getStore() || {}, base: JIRA,
  });
  const confluence = confluenceService({
    fetch: outside, store: (owner) => people.storeOf(owner), asking: () => als.getStore() || {}, base: CONFLUENCE,
  });

  return {
    api, reads, als, people, service, jira, confluence, calls, made, today, close: () => {
      service.stop();
      fs.rmSync(root, { recursive: true, force: true });
    },
  };
}

/** The HTTP handler of a world on a port, with a gate that lets dev-api's `Bearer good` in. */
async function listening(w) {
  const auth = {
    check:  async(header) => (header === 'Bearer good' ? { ok: true, user: 'system:serviceaccount:dev-system:dev-api' } : { ok: false, status: 401, reason: 'Who are you?' }),
    report: () => ({}),
  };
  const srv = http.createServer(extHttpHandler({
    service: w.service, jira: w.jira, confluence: w.confluence, auth, calls: { report: () => w.people.calls() }, asking: w.als, openapi: EXT_OPENAPI,
  }));

  await new Promise((resolve) => srv.listen(0, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${ srv.address().port }`;

  return {
    ask: (target, owner, init = {}) => fetch(`${ url }${ target }`, { ...init, headers: { authorization: 'Bearer good', ...(owner === undefined ? {} : { 'x-dev-owner': owner }), ...(init.headers || {}) } }),
    close: () => {
      srv.closeAllConnections();

      return new Promise((resolve) => srv.close(resolve));
    },
  };
}

const ALICE = { GH_TOKEN: TOKENS.alice, JIRA_TOKEN: 'jira-alice-P25-0001', CONFLUENCE_TOKEN: 'conf-alice-P25-0001' };
const BOB = { GH_TOKEN: TOKENS.bob, JIRA_TOKEN: 'jira-bob-P25-0002', CONFLUENCE_TOKEN: 'conf-bob-P25-0002' };

/** Alice adopted and Bob with a record, each store moved to its person's namespace. */
const seedTwo = (api) => {
  adopt(api, ['secrets']);
  seedMovedStore(api, A, ALICE);
  seedRecord(api, { userId: B, moved: ['secrets'] });
  seedMovedStore(api, B, BOB);
};

/** Phase 1's stores, still in dev-system under every name they had, and no record moving any. */
const seedOld = (api) => {
  seedStore(api, `local---${ A }`, ALICE);
  seedStore(api, 'github-user---4242', { GH_TOKEN: TOKENS.aliceOld, JIRA_TOKEN: 'jira-alice-old' });
  seedStore(api, `local---${ B }`, BOB);
};

// ── Whose store ────────────────────────────────────────────────────────────────────────────────

test('two people\'s tokens are read by name: each call is made with the store of the person it names', async() => {
  const w = world({ seed: seedTwo });
  const at = await listening(w);

  try {
    assert.deepEqual(await (await at.ask('/github/viewer', `local---${ A }`)).json(), { login: 'alice-gh' });
    assert.deepEqual(await (await at.ask('/github/viewer', `local---${ B }`)).json(), { login: 'bob-gh' });
    const jira = await at.ask('/jira/rest', `local---${ B }`, { method: 'POST', body: JSON.stringify({ path: '/rest/api/2/myself' }) });

    assert.equal(jira.status, 200);
    assert.equal(w.calls.at(-1).service, 'jira');
    assert.match(w.calls.at(-1).auth, /jira-bob-P25-0002/, 'Bob\'s Jira key for Bob');
    await at.ask('/confluence/search?q=fleet', `local---${ A }`);
    assert.match(w.calls.at(-1).auth, /conf-alice-P25-0001/);
    // x-dev-secret-owner, which R1's dev-api sent, chooses nothing and is not read.
    assert.deepEqual(await (await at.ask('/github/viewer', `local---${ B }`, { headers: { 'x-dev-secret-owner': `local---${ A }` } })).json(), { login: 'bob-gh' });
    assert.equal(w.people.report().secretOwnerHeader, 0, 'not even counted');
  } finally {
    await at.close();
    w.close();
  }
});

test('a GitHub, Jira or Confluence call that names nobody, the change stream too, is refused with no store read and no call made', async() => {
  const w = world({ seed: seedTwo });
  const at = await listening(w);

  try {
    // One call made first, so Alice's record, store and GitHub store are held and a read for nobody would show.
    await at.ask('/github/viewer', `local---${ A }`);
    const reads = w.reads.length;
    const calls = w.calls.length;

    for (const [target, init] of [
      ['/github/items', {}], ['/github/viewer', {}], ['/github/status', {}], ['/github/wanted', { method: 'PUT', body: '{}' }], ['/github/stream', {}],
      ['/github/rest', { method: 'POST', body: JSON.stringify({ path: '/user' }) }],
      ['/jira/rest', { method: 'POST', body: JSON.stringify({ path: '/rest/api/2/myself' }) }], ['/jira/attachments/7', {}],
      ['/confluence/search?q=x', {}], ['/confluence/pages/42', {}],
    ]) {
      for (const owner of [undefined, '', 'Not A Name!']) {
        const resp = await at.ask(target, owner, { ...init, headers: { 'x-dev-secret-owner': `local---${ A }` } });

        // Before the body is read: a stream answered would never end.
        assert.equal(resp.status, 400, `${ target } as ${ JSON.stringify(owner) }`);
        const body = await resp.json();

        assert.equal(body.noPerson, true);
        assert.match(body.error, /^No person:/);
      }
    }
    assert.equal(w.reads.length, reads, 'no store read for nobody');
    assert.equal(w.calls.length, calls, 'no call made for nobody');
    assert.equal(w.made.length, 1, 'no store made for nobody');
    // The service's own routes name nobody, and are answered.
    assert.equal((await at.ask('/system/calls')).status, 200);
    assert.equal((await at.ask('/')).headers.get('x-external-services-api'), String(EXT_HTTP_VERSION));
  } finally {
    await at.close();
    w.close();
  }
});

test('a name that is no Rancher user\'s is nobody, and one store never answers for a person with none', async() => {
  // Phase 1 answered a call nobody could place with the only store there was, and the standing owner's for nobody's:
  // here Carol has no store and Alice's is the only one, in the old place and the new.
  const w = world({
    seed: (api) => {
      seedStore(api, `local---${ A }`, { GH_TOKEN: TOKENS.alice });
      adopt(api, ['secrets']);
      seedMovedStore(api, A, { GH_TOKEN: TOKENS.alice });
    },
  });

  try {
    assert.equal(await w.people.storeOf(`local---${ C }`), null);
    assert.equal(await w.people.storeOf(''), null);
    assert.equal(await w.people.storeOf('someone-else'), null);
    await w.als.run({ owner: `local---${ C }` }, async() => {
      assert.equal(await w.service.viewer(), '', 'Carol has no token, so no login');
    });
    await assert.rejects(w.als.run({ owner: 'someone-else' }, () => w.service.viewer()), (e) => e.status === 400 && /not a Rancher user here/.test(e.message));
    assert.ok(w.calls.every((c) => c.auth !== TOKENS.alice), 'Alice\'s token was not used for anyone else');
    assert.equal(await w.service.token(`local---${ C }`), '');
    assert.equal(await w.service.token('someone-else'), '', 'a credential for a name that is nobody\'s is none');
  } finally {
    w.close();
  }
});

test('a store is read by name in the person\'s namespace once their record says it moved, and only then; nothing lists the stores', async() => {
  const w = world({
    seed: (api) => {
      seedTwo(api);
      seedStore(api, `local---${ A }`, { GH_TOKEN: 'ghp_old_place_P25_DO_NOT_PRINT_5' });
    },
  });

  try {
    const store = await w.people.storeOf(`local---${ A }`);

    assert.equal(Buffer.from(store.data.GH_TOKEN, 'base64').toString(), TOKENS.alice, 'the new place, not the old');
    assert.equal(Buffer.from((await w.people.storeOf('github-user---4242')).data.JIRA_TOKEN, 'base64').toString(), 'jira-alice-P25-0001', 'by any name of hers');
    assert.ok(w.reads.includes(`/api/v1/namespaces/dev-u-${ A }/secrets/secrets`));
  } finally {
    w.close();
  }

  // R2 (S18, I5): a store still in dev-system is read for nobody, under any name, adopted or not. Nothing lists the
  // stores and no store there is read by name, so a person whose store did not move has no token: they are asked for
  // one rather than handed somebody's.
  const old = world({
    seed: (api) => {
      seedOld(api);
      adopt(api);
    },
  });

  try {
    for (const owner of [`local---${ A }`, 'github-user---4242', `local---${ B }`]) {
      assert.equal(await old.people.storeOf(owner), null, owner);
      assert.equal(await old.people.storeOf(owner, true), null, `${ owner }, fresh`);
      assert.equal(await old.service.token(owner), '', `${ owner }'s credential`);
    }
    assert.equal(await old.als.run({ owner: `local---${ B }` }, () => old.service.viewer()), '', 'no token, so no login');
    assert.ok(!old.reads.some((at) => at.startsWith('/api/v1/namespaces/dev-system/')), 'nothing read in dev-system');
    assert.ok(!old.reads.some((at) => at.includes('/secrets?') || /\/secrets$/.test(at)), 'no LIST of Secrets anywhere');
    assert.ok(old.calls.every((c) => !c.auth), 'no call carried a token');
    assert.deepEqual(old.people.report(), {
      since: old.people.report().since, oldStore: 0, legacyPlace: 0, ownerlessStream: 0, secretOwnerHeader: 0,
    }, 'nothing borrowed');
  } finally {
    old.close();
  }
});

test('a store under a name that is no Rancher user\'s is nobody\'s, and so is today\'s folder', async() => {
  // A store made before onboarding may be under a name no principal gives; phase 1 answered it as DEV_SECRET_OWNER.
  const w = world({
    seed: (api) => {
      seedStore(api, 'early-store', { GH_TOKEN: TOKENS.alice });
      seedStore(api, 'stranger', { GH_TOKEN: TOKENS.bob });
    },
  });

  try {
    for (const owner of ['early-store', 'stranger']) {
      assert.equal(await w.people.storeOf(owner), null, owner);
      assert.equal(await w.people.dirOf(owner), '', `${ owner } has no folder`);
      await assert.rejects(w.als.run({ owner }, () => w.service.viewer()), (e) => e.status === 400 && /not a Rancher user here/.test(e.message), owner);
    }
    assert.equal(w.made.length, 0, 'no GitHub store made');
    assert.equal(w.calls.length, 0);
  } finally {
    w.close();
  }
});

// ── Whose record ───────────────────────────────────────────────────────────────────────────────

test('a record counts only in the user\'s own namespace, in no project, as dev-api\'s rule has it', () => {
  const api = apiserver();
  const configMap = seedRecord(api, { userId: A });
  const namespace = api.get(`/api/v1/namespaces/dev-u-${ A }`);
  const cases = {
    good:          [configMap, namespace, A],
    inProject:     [configMap, { ...namespace, metadata: { ...namespace.metadata, annotations: { 'field.cattle.io/projectId': 'c-x:p-y' } } }, A],
    projectLabel:  [configMap, { ...namespace, metadata: { ...namespace.metadata, labels: { ...namespace.metadata.labels, 'field.cattle.io/projectId': 'p-y' } } }, A],
    otherUser:     [configMap, { ...namespace, metadata: { ...namespace.metadata, labels: { ...namespace.metadata.labels, 'dev.rancher.io/user': B } } }, A],
    notPerson:     [configMap, { ...namespace, metadata: { ...namespace.metadata, labels: { ...namespace.metadata.labels, 'dev.rancher.io/kind': 'workspace' } } }, A],
    otherName:     [configMap, { ...namespace, metadata: { ...namespace.metadata, name: `dev-u-${ B }` } }, A],
    recordForB:    [configMap, namespace, B],
    unlabeled:     [{ ...configMap, metadata: { ...configMap.metadata, labels: { ...configMap.metadata.labels, 'dev.rancher.io/user': B } } }, namespace, A],
    otherKind:     [{ ...configMap, metadata: { ...configMap.metadata, labels: { ...configMap.metadata.labels, 'dev.rancher.io/kind': 'prefs' } } }, namespace, A],
    ownerElsewise: [{ ...configMap, data: { 'person.json': configMap.data['person.json'].replace(`"owner": "local---${ A }"`, `"owner": "local---${ B }"`) } }, namespace, A],
    noNamespace:   [configMap, null, A],
  };

  for (const [name, [cm, ns, userId]] of Object.entries(cases)) {
    const devApi = !!personRecordParse(cm) && personRecordParse(cm).userId === userId && personRecordNamespaceTrusted(ns, userId);

    assert.equal(!!extPersonRecord(cm, ns, userId), devApi, name);
  }
  assert.ok(extPersonRecord(...cases.good), 'and the good one is read');
});

test('the GitHub store\'s folder is the record\'s, as this pod mounts it; a record cannot point at someone else\'s', () => {
  const users = '/var/lib/rancher/extension-studio/users';

  assert.equal(EXT_PERSON_STORE_MOUNT, EXT_API_STORE_MOUNT);
  assert.equal(EXT_PERSON_USERS_MOUNT, NODE_USERS_MOUNT);
  const mounts = extApiObjects({ namespace: 'dev-system', workspacesHostPath: NODE_WORKSPACES }).deployment.spec.template.spec.volumes;

  assert.equal(mounts.find((v) => v.name === 'github-store').hostPath.path, `${ NODE_WORKSPACES }/.github-store`, 'the adopted person\'s folder is the one mounted');
  const dir = (githubStore, adopted = false, userId = A) => extPersonStoreDir({ userId, adopted, githubStore }, '/github-store/items');

  assert.equal(dir(`${ NODE_WORKSPACES }/.github-store`, true), '/github-store/items');
  assert.equal(dir(`${ NODE_WORKSPACES }/.github-store/`, true), '/github-store/items');
  assert.equal(dir(`${ NODE_WORKSPACES }/.github-store`, false), '', 'today\'s folder is the adopted person\'s alone');
  assert.equal(dir(`${ users }/${ A }/github-store`), `/dev-users/${ A }/github-store/items`);
  assert.equal(dir(`${ users }/${ B }/github-store`), '', 'not another person\'s home');
  assert.equal(dir(`${ users }/${ A }/../${ B }/github-store`), '');
  assert.equal(dir('relative/users/u-4xw7c/github-store'), '');
  assert.equal(dir(''), '');
});

test('the store dir comes from the record; with none, a person\'s home and never today\'s folder', async() => {
  // Phase 1's standing person kept today's folder before Finish; R2 has no standing person, so it is the adopted one's.
  const w = world({ seed: seedOld });

  try {
    assert.equal(await w.people.dirOf(`local---${ A }`), `/dev-users/${ A }/github-store/items`, 'no record: her home');
    assert.equal(await w.people.dirOf('github-user---4242'), `/dev-users/${ A }/github-store/items`, 'by any name of hers');
    assert.equal(w.people.report().legacyPlace, 0);
    assert.equal(await w.people.dirOf(`local---${ B }`), `/dev-users/${ B }/github-store/items`, 'everyone\'s is their home, even before a record says so');
    assert.equal(await w.people.dirOf('someone-else'), '');
    assert.equal(await w.people.dirOf(''), '');
  } finally {
    w.close();
  }

  const after = world({
    seed: (api) => {
      seedTwo(api);
      adopt(api);
      seedRecord(api, { userId: B });
    },
  });

  try {
    assert.equal(await after.people.dirOf(`local---${ A }`), after.today, 'adopted: today\'s folder, as the record says');
    assert.equal(await after.people.dirOf(`local---${ B }`), `/dev-users/${ B }/github-store/items`);
    assert.equal(after.people.report().legacyPlace, 0, 'a record is not borrowing');
  } finally {
    after.close();
  }

  // A record in a namespace someone put in a project points nowhere: Bob's would-be record naming today's folder.
  const planted = world({
    seed: (api) => {
      seedTwo(api);
      seedRecord(api, {
        userId: B, adoptedBy: 'person-adopt', paths: {
          notes: '/x/strata', automations: '/x/automations', artifacts: '/x/artifacts', githubStore: `${ NODE_WORKSPACES }/.github-store`,
        },
      });
      const ns = api.get(`/api/v1/namespaces/dev-u-${ B }`);

      api.seed(`/api/v1/namespaces/dev-u-${ B }`, { ...ns, metadata: { ...ns.metadata, annotations: { 'field.cattle.io/projectId': 'c-x:p-y' } } });
    },
  });

  try {
    assert.equal(await planted.people.dirOf(`local---${ B }`), `/dev-users/${ B }/github-store/items`);
  } finally {
    planted.close();
  }
});

// ── One GitHub store each ──────────────────────────────────────────────────────────────────────

test('two people have two GitHub stores, each in their own folder with their own viewer; two names of one person share one', async() => {
  const w = world({ seed: seedTwo });

  try {
    const as = (owner, fn) => w.als.run({ owner }, fn);

    assert.equal(await as(`local---${ A }`, () => w.service.viewer()), 'alice-gh');
    assert.equal(await as(`local---${ B }`, () => w.service.viewer()), 'bob-gh');
    assert.equal(await as('github-user---4242', () => w.service.viewer()), 'alice-gh');
    assert.deepEqual(w.made.map((m) => [m.owner, m.dir]), [[`local---${ A }`, w.today], [`local---${ B }`, `/dev-users/${ B }/github-store/items`]]);
    // Each store's wanted list is its person's own.
    await as(`local---${ A }`, () => w.service.wanted({ items: [{ repo: 'o/r', number: 5, kind: 'pr', workspace: 'lte-a' }] }));
    await as(`local---${ B }`, () => w.service.wanted({ items: [] }));
    assert.equal(w.made[0].one.state.wanted.items.length, 1, 'Alice\'s store holds what she wants');
    assert.equal(w.made[1].one.state.wanted.items.length, 0, 'and Bob\'s what he does');
    assert.deepEqual(w.made.map((m) => m.started), [1, 1], 'each store\'s loops start once');
    // A credential read alone starts no loops, and the guard knows the token it read.
    const tokenOnly = world({ seed: seedTwo });

    try {
      assert.equal(await tokenOnly.service.token(`local---${ B }`), TOKENS.bob);
      assert.equal(tokenOnly.made.length, 1);
      assert.equal(tokenOnly.made[0].started, 0, 'a credential read starts no loops');
      assert.ok(tokenOnly.service.tokens().includes(TOKENS.bob));
      await tokenOnly.als.run({ owner: `local---${ B }` }, () => tokenOnly.service.viewer());
      assert.deepEqual(tokenOnly.made.map((m) => m.started), [1], 'the same store, started by his first call');
    } finally {
      tokenOnly.close();
    }
  } finally {
    w.close();
  }
});

test('Finish moving a person\'s folder makes their store again there, and stops the old one', async() => {
  // Alice has no record yet, so her GitHub store is in her home and she has no token; Finish adopts her, moving her
  // store to her namespace and her folder to today's.
  let api;
  const clock = { now: 1_000_000 };
  const w = world({
    clock,
    seed: (a) => {
      api = a;
      seedStore(a, `local---${ A }`, ALICE);
    },
  });

  try {
    assert.equal(await w.als.run({ owner: `local---${ A }` }, () => w.service.viewer()), '', 'no token before her store moves');
    assert.equal(w.made[0].dir, `/dev-users/${ A }/github-store/items`);
    adopt(api, ['secrets']);
    seedMovedStore(api, A, ALICE);
    clock.now += 59_000;
    await w.als.run({ owner: `local---${ A }` }, () => w.service.viewer());
    assert.equal(w.made.length, 1, 'a record is read again a minute on, not on every call');
    clock.now += 2_000;
    assert.equal(await w.als.run({ owner: `local---${ A }` }, () => w.service.viewer()), 'alice-gh');
    assert.deepEqual(w.made.map((m) => [m.owner, m.dir, m.stopped]), [[`local---${ A }`, `/dev-users/${ A }/github-store/items`, 1], [`local---${ A }`, w.today, 0]]);
  } finally {
    w.close();
  }
});

test('the change stream is the named person\'s; one that names nobody follows nobody', async() => {
  const w = world({ seed: seedTwo });

  try {
    const frames = { bob: [], nobody: [] };

    // R1 followed whoever last said what is wanted (Bob, here) for a stream that named nobody.
    await w.als.run({ owner: `local---${ B }` }, () => w.service.wanted({ items: [] }));
    const nobody = w.service.stream((frame) => frames.nobody.push(frame));
    const bob = w.als.run({ owner: `local---${ B }` }, () => w.service.stream((frame) => frames.bob.push(frame)));

    await new Promise((resolve) => setTimeout(resolve, 20));
    nobody();
    bob();
    assert.equal(frames.bob[0]?.kind, 'full', 'Bob\'s stream starts with his store');
    assert.deepEqual(frames.nobody, [], 'nobody\'s stream sends nothing');
    assert.deepEqual(w.made.map((m) => m.owner), [`local---${ B }`], 'no store made for nobody');
    assert.equal(w.people.report().ownerlessStream, 0);
  } finally {
    w.close();
  }
});

// ── The call log ───────────────────────────────────────────────────────────────────────────────

test('the call log tags each call with whose it was, one person under two names once, and counts calls for nobody', async() => {
  const w = world({ seed: seedTwo });

  try {
    await w.als.run({ owner: `local---${ A }` }, () => w.service.viewer());
    await w.als.run({ owner: 'github-user---4242' }, () => w.service.rest({ path: '/repos/o/r' }));
    await w.als.run({ owner: `local---${ B }` }, () => w.jira.rest({ path: '/rest/api/2/myself' }));
    await w.people.called('confluence', '');
    const log = w.people.calls();
    const key = (id) => sha(id).slice(0, 16);

    assert.deepEqual(log.byPerson.github, { [key(A)]: 2 }, 'Alice under both names, as one');
    assert.deepEqual(log.byPerson.jira, { [key(B)]: 1 });
    assert.deepEqual(log.personless, { github: 0, jira: 0, confluence: 1 });
    assert.ok(log.since);
    assert.ok(!JSON.stringify(log).includes(A) && !JSON.stringify(log).includes('local---'), 'no name in the log');
  } finally {
    w.close();
  }
});
