// Multi-user phase 2, P2.12 (designs/multi-user/phase2-plan.md, P2.12; F24.4, F45, I5): the Lab, Releases, the VPN
// status, the release runner and the skills snapshot, each read as a named person with that person's own tokens.
// server.mjs's own code, sliced out as it ships, over person-scope.mjs's records and a fake external-services-api that
// logs whose token each call was made with. releases-read.mjs's and lab-status.mjs's holds (C's) are the real modules;
// their own rules are C's test, tests/multiuser-p2-reader-holds.test.mjs.
//
// Proofs: no test here makes an HTTP request. Each handler is called with its request's person, as the dispatcher
// does after the guard, so there is no x-dev-proof to carry.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { AsyncLocalStorage } from 'node:async_hooks';
import { EventEmitter } from 'node:events';
import { fileURLToPath } from 'node:url';

import { personScopeFor, PERSON_SCOPE_AGENT_POD } from '../dev-api/person-scope.mjs';
import { heldFor } from '../dev-api/hub-pace.mjs';
import { CREDENTIAL_ASK_MISSING, credentialAskAdd, credentialAskList } from '../dev-api/credential-asks.mjs';
import { labPagesBy, labPageId, labTarget } from '../dev-api/lab-status.mjs';
import * as releasesModule from '../dev-api/releases-read.mjs';
import { devSettingsSkills, devSettingsMissing } from '../dev-settings.mjs';
import {
  releaseVerifyShipRefusal, releaseVerifyOwnerRefusal, RELEASE_VERIFY_OWNER_KEYS,
} from '../dev-api/release-verify.mjs';

const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
import zlib from 'node:zlib';
import { sharedVpnFor } from '../dev-api/shared-vpn.mjs';
import { aiSkillsStoreFor } from '../dev-api/ai-skills-store.mjs';

const server = fs.readFileSync(path.join(PKG, 'dev-api', 'server.mjs'), 'utf8');
const sharedVpnSrc = fs.readFileSync(path.join(PKG, 'dev-api', 'shared-vpn.mjs'), 'utf8');
const aiSkillsSrc = fs.readFileSync(path.join(PKG, 'dev-api', 'ai-skills-store.mjs'), 'utf8');
const A = 'local---u-a';
const C = 'local---u-c';
const E = 'local---u-e';
const PRIVATE = 'acme/skills-priv';
const DEFAULT = 'acme/skills';
const NO_GITHUB = 'No GitHub token is set. Add one in Workbench\'s Settings.';
const NO_CONFLUENCE = 'No Confluence token is set for you.';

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

/** A top-level statement that spans lines, from `head` to its closing line, `close`. */
function statement(head, close = '});') {
  const start = server.indexOf(`\n${ head }`) + 1;

  assert.ok(start > 0, `server.mjs has no ${ head }`);

  return server.slice(start, server.indexOf(`\n${ close }\n`, start) + close.length + 2);
}

function built(stubs, code, names) {
  const keys = Object.keys(stubs);

  // eslint-disable-next-line no-new-func
  return new Function(...keys, `${ code }\nreturn { ${ names.join(', ') } };`)(...keys.map((k) => stubs[k]));
}

const failure = (status, message) => Object.assign(new Error(message), { status });
const recordOf = (userId, owner, extra = {}) => ({
  v: 1, userId, owner, paths: {}, agentPod: '', moved: ['docs', 'prefs', 'secrets'], state: 'active', adoptedBy: '', ...extra,
});
const RECORDS = [
  recordOf('u-a', A, { agentPod: PERSON_SCOPE_AGENT_POD, adoptedBy: 'person-adopt' }),
  recordOf('u-c', C),
  recordOf('u-e', E),
];

/** A tarball's stand-in: the repository's paths and texts, which the rig's `untar` reads back. */
const tarOf = (repo) => Buffer.from(JSON.stringify({
  'rancher-dashboard/.claude/skills/my-pr-review/SKILL.md': `${ repo }'s review`,
  'rancher-dashboard/seed/layout.mjs':                       `${ repo }'s layout`,
}));

/**
 * server.mjs's readers, as they ship. `tokens` says what each owner's tokens can do: `{ github: [repos] | false,
 * confluence: bool }`; `ext` logs every call to external-services-api as `{ as, what }`.
 */
function rig() {
  const callerRequest = new AsyncLocalStorage();
  const people = personScopeFor({
    storage:       new AsyncLocalStorage(),
    detach:        (fn) => callerRequest.run(undefined, fn),
    records:       async() => RECORDS,
    standingOwner: async() => '',
    mounts:        {},
  });
  const tokens = {
    [A]: { github: [PRIVATE, DEFAULT, 'acme/dashboard'], confluence: true },
    [C]: { github: [DEFAULT], confluence: false },
    [E]: { github: [PRIVATE, DEFAULT], confluence: true },
  };
  const stores = {
    [A]: {
      VPN_REMOTE: 'vpn.example:1194', VPN_USERNAME: 'ana', VPN_PASSWORD: 'x', VPN_CA: 'ca', VPN_TLS_AUTH: 'ta', GIT_NAME: 'Ana', GIT_EMAIL: 'ana@example.invalid',
    },
    [C]: { GIT_NAME: 'Cyd', GIT_EMAIL: 'cyd@example.invalid' },
  };
  const ext = [];
  const heads = { [PRIVATE]: 'a'.repeat(40), [DEFAULT]: 'd'.repeat(40) };
  const said = {
    saved: [], jobs: [], outage: false, asksTold: 0, knocked: [], prs: [],
  };
  const githubDenied = (as, repo) => (!tokens[as]?.github ? failure(503, NO_GITHUB) : !tokens[as].github.includes(repo) ? Object.assign(failure(404, 'external-services-api answered 404'), { github: 404 }) : null);
  const secretFromStoresFn = async(key, caller = '') => {
    const person = caller ? await people.byOwner(caller) : await fns.personActing();

    return stores[person?.owner]?.[key] || '';
  };
  const githubRawFn = async(apiPath, accept, { owner } = {}) => {
    const as = await fns.githubOwner(owner);
    const repo = /^\/repos\/([^/]+\/[^/]+)\//.exec(apiPath)?.[1] || '';

    ext.push({ as, what: `github raw ${ apiPath }` });
    if (said.outage) {
      throw failure(502, 'external-services-api answered 502');
    }
    const denied = githubDenied(as, repo);

    if (denied) {
      throw denied;
    }
    if (apiPath.includes('/commits/')) {
      return { text: async() => `${ heads[repo] }\n` };
    }
    if (apiPath.includes('/tarball/')) {
      return { arrayBuffer: async() => tarOf(repo) };
    }

    return { text: async() => JSON.stringify({ version: `0.3.9${ as === C ? '2' : '1' }` }) };
  };
  const sharedVpn = sharedVpnFor({
    k8s:                async() => Promise.reject(failure(404, 'not found')),
    namespace:          'dev-system',
    applyObject:        async() => {},
    readDoc:            async() => ({ asks: [] }),
    writeDoc:           async() => {},
    heldFor,
    failure,
    hubPublish:         () => {},
    secretFromStores:   secretFromStoresFn,
    forgetSecretStores: () => {},
    callerOf:           async() => ({}),
    personOf:           async(req) => req?.person || null,
    secretOwnerOf:      async() => '',
    fetch:              async() => Promise.reject(new Error('no pod')),
    net:                {
      connect: (port, host) => {
        const socket = Object.assign(new EventEmitter(), { setTimeout() {}, destroy() {} });

        said.knocked.push(`${ host }:${ port }`);
        setImmediate(() => socket.emit('connect'));

        return socket;
      },
    },
  });
  const aiSkillsStore = aiSkillsStoreFor({
    k8s:                 async(p) => {
      if (p.endsWith('/dev-ai-skills') && said.snapshot) {
        return { data: { 'snapshot.json.gz.b64': zlib.gzipSync(Buffer.from(JSON.stringify(said.snapshot))).toString('base64') } };
      }

      return Promise.reject(failure(404, 'not found'));
    },
    k8sUpsertConfigMapFn: async(_k8s, { data }) => {
      const snap = JSON.parse(zlib.gunzipSync(Buffer.from(data['snapshot.json.gz.b64'], 'base64')).toString('utf8'));

      said.saved.push(snap.sha);
    },
    namespace:          'dev-system',
    failure,
    githubRaw:          githubRawFn,
    githubOwner:        (owner) => fns.githubOwner(owner),
    ghRest:             async() => ({}),
    bakedSeed:          () => ({}),
    skillOverridesFor:  async() => ({ skills: {}, files: {}, version: '' }),
    defaultsPerson:     () => callerRequest.getStore()?.person || null,
    routeGuardCaller:   async() => ({ admin: true }),
    peopleAgent:        async() => null,
    devSettingsFn:      () => ({
      releasePlanning: {
        page: '42', dashboard: 'acme/dashboard', rancher: 'acme/rancher', dynamicContent: 'acme/dc',
      },
      skillsRepo: PRIVATE,
    }),
    untarFn:            (buf) => JSON.parse(buf.toString('utf8')),
    initialDefaultRepo: DEFAULT,
    log:                () => {},
    logError:           () => {},
  });
  const code = [
    slice('personActing'), slice('githubOwner'),
    line('let credentialAsks = '), slice('credentialAskNote'), slice('confluenceCall'),
    statement('const labPage = labPagesBy({'), slice('labStatus'),
    line('const releasesHeld = '), line('const releasesTests = '), line('const releasesPrime = '), line('const releasesStagingDates = '),
    slice('releasesGet'), slice('releasesRead'), slice('releasesChecks'),
    slice('releaseRunnerVersionAt'), slice('releaseRunnerMakeJob'), slice('releaseVerifyShipCheck'),
    'const routes = [',
    line("  ['GET', /^\\/lab$/"), line("  ['GET', /^\\/releases$/"), statement("  ['GET', /^\\/vpn$/", "  }, 'p:me'],"),
    statement("  ['GET', /^\\/skills$/", "  }, 'p'],"),
    '];',
  ].join('\n');
  const fns = built({
    ...releasesModule,
    people,
    callerRequest,
    failure,
    heldFor,
    personOf:                async(req) => req?.person || null,
    personOwnerOf:           async(req) => String(req?.person?.owner || ''),
    routeGuard:              { caller: async() => ({ admin: true }) },
    CREDENTIAL_ASK_MISSING,
    credentialAskAdd,
    credentialAskList,
    hubPublish:              (match) => {
      said.asksTold += match('/secrets/asks') ? 1 : 0;
    },
    atlassianCall:           async(service, p) => {
      const as = await people.acting().then((x) => x?.owner || '');

      ext.push({ as, what: `${ service } ${ p }` });
      if (!tokens[as]?.confluence) {
        throw failure(400, NO_CONFLUENCE);
      }

      return { url: `https://confluence.example/${ p }`, text: '| Rancher | lab | v2.13 | https://10.0.0.9 |', version: { number: 3 }, body: { storage: { value: '' } } };
    },
    labPagesBy,
    labPageId,
    labInstancesFrom:        () => [],
    labTarget,
    labKnock:                async() => null,
    devSettingsMissing,
    devSettings:             () => ({
      releasePlanning: {
        page: '42', dashboard: 'acme/dashboard', rancher: 'acme/rancher', dynamicContent: 'acme/dc',
      },
      skillsRepo: PRIVATE,
    }),
    readDoc:                 async() => null,
    writeDoc:                async() => {},
    auto:                    { holder: false },
    // The history names `said.prs` as merged; a pull request's e2e check is named for the reader whose token read it.
    graphqlPartial:          async(query) => {
      const as = String((await people.acting())?.owner || '');
      const checks = /pullRequest\(number:/.test(query);

      ext.push({ as, what: checks ? 'github checks' : 'github graphql' });
      if (!tokens[as]?.github) {
        throw new Error(NO_GITHUB);
      }
      if (checks) {
        const pr = (n) => ({ commits: { nodes: [{ commit: { statusCheckRollup: { f: { nodes: [{ name: `e2e-test as ${ as }`, status: 'COMPLETED', conclusion: 'SUCCESS', detailsUrl: `${ as }/${ n }` }] }, l: { nodes: [] } } } }] } });

        return { data: { d: Object.fromEntries(said.prs.map((n) => [`p${ n }`, pr(n)])) } };
      }
      const merged = said.prs.map((number) => ({ committedDate: '2026-12-01T00:00:00Z', associatedPullRequests: { nodes: [{ state: 'MERGED', number }] } }));

      return { data: said.prs.length ? { d: { m: { bm: { nodes: merged } } } } : {} };
    },
    releasesImages:          async() => ({ hub: {}, staging: {}, prime: {}, errors: [] }),
    vpnStatus:               sharedVpn.vpnStatus,
    labAnswers:              sharedVpn.labAnswers,
    k8s:                     async(p, opts = {}) => {
      if (opts.method === 'POST') {
        said.jobs.push(JSON.parse(opts.body));

        return {};
      }

      return Promise.reject(failure(404, 'not found'));
    },
    NAMESPACE:               'dev-system',
    secretFromStores:        secretFromStoresFn,
    githubRaw:               githubRawFn,
    aiSkillsStore,
    aiSkillsFiles:           aiSkillsStore.aiSkillsFiles,
    devSettingsSkills,
    devSettingsRefresh:      async() => {},
    aiSkillsDefaultRefresh:  async() => {},
    listSkills:              async(person) => Object.keys((await aiSkillsStore.aiSkillsFiles(false, person)).files).filter((k) => k.endsWith('SKILL.md')).map((k) => ({ name: k })),
    seedVersion:             async() => 'v',
    defaultsPerson:          () => callerRequest.getStore()?.person || null,
    releaseRunnerRepo:       () => 'acme/dashboard',
    RELEASE_RUNNER_PKG:      'dev-extension',
    releaseRunnerJob:        (spec) => ({ metadata: { name: 'dev-release-x' }, spec: { gitName: spec.gitName, gitEmail: spec.gitEmail } }),
    releaseRunnerHeld:       {},
    credentialHelperSource:  () => '',
    EXT_SERVICES_URL:        'http://ext',
    releaseVerifyShipRefusal,
    releaseVerifyOwnerRefusal,
    RELEASE_VERIFY_OWNER_KEYS,
    WORKSPACES_ROOT:         '/nowhere',
    workspaceOwnerOf:        (name) => ({ 'ws-a': A, 'ws-c': C })[name] || '',
    // The Job's release proof (R1), made in r1-release-proof.test.mjs; none here.
    releaseRunnerProof:      async() => '',
    path,
    fs:                      { lstatSync: () => ({ isFile: () => true, size: 10 }), readFileSync: () => '[user]\n\temail = x@example.invalid\n' },
    console:                 { log() {}, error() {} },
  }, code, [
    'routes', 'labStatus', 'releasesGet', 'releasesTests', 'releasesChecks', 'releaseRunnerVersionAt', 'releaseRunnerMakeJob', 'releaseVerifyShipCheck',
    'personActing', 'githubOwner', 'credentialAsksNow: () => credentialAsks',
  ]);
  fns.vpnStatus = sharedVpn.vpnStatus;
  fns.labAnswers = sharedVpn.labAnswers;
  fns.aiSkillsFiles = aiSkillsStore.aiSkillsFiles;
  /** A request by `owner`'s page: the dispatcher's person on it, the handler run under it. */
  const call = async(owner, p) => {
    const person = owner ? await people.byOwner(owner) : null;
    const req = { person };
    const route = fns.routes.find(([verb, re]) => verb === 'GET' && re.test(p.split('?')[0]));

    assert.ok(route, `GET ${ p } is served`);

    return callerRequest.run(req, () => route[2](route[1].exec(p.split('?')[0]), new URL(`http://dev-api${ p }`), {}, req));
  };

  return {
    ...fns, people, tokens, stores, ext, said, heads, call,
  };
}

const asOf = (r, pattern) => r.ext.filter((c) => pattern.test(c.what)).map((c) => c.as);

test('Releases: each reader\'s answer is read with their own tokens and held for them alone; C with no GitHub token gets the no-token error first, and is asked for Confluence', async() => {
  const r = rig();
  const a = await r.call(A, '/releases');

  assert.deepEqual(asOf(r, /./), [A, A], 'the planning page and GitHub, as A');
  assert.deepEqual(a.github.errors, []);
  assert.equal(a.confluence.version, 3);

  r.tokens[C].github = false;
  const c = await r.call(C, '/releases');

  assert.deepEqual(asOf(r, /./), [A, A, C, C], 'C\'s own read, not A\'s answer');
  assert.equal(c.github.errors[0].message, releasesModule.RELEASES_NO_TOKEN);
  assert.match(c.confluence.error, /No Confluence token/);
  assert.deepEqual(r.credentialAsksNow().map((x) => [x.service, x.owner]), [['confluence', C]], 'C is asked, A is not');

  // Held per reader: A again is A's answer with no call; C's refresh asks again, but C's open ask is not made twice.
  assert.equal(await r.call(A, '/releases'), a);
  assert.equal(r.ext.length, 4);
  await r.call(C, '/releases?refresh');
  assert.deepEqual(asOf(r, /./).slice(4), [C, C]);
  assert.equal(r.credentialAsksNow().length, 1);
});

test('Releases: a pull request\'s kept checks are each reader\'s, so C never gets A\'s read of a private repository\'s checks; A\'s refresh drops A\'s alone', async() => {
  const r = rig();
  const [a, c] = await Promise.all([A, C].map((o) => r.people.byOwner(o)));

  r.said.prs = [101];
  assert.deepEqual((await r.call(A, '/releases')).tests[101].map((x) => x.name), [`e2e-test as ${ A }`]);
  assert.deepEqual((await r.call(C, '/releases')).tests[101].map((x) => x.name), [`e2e-test as ${ C }`], 'C\'s own read, not the checks A\'s token read');
  assert.deepEqual(asOf(r, /checks/), [A, C]);
  assert.deepEqual([r.releasesTests(a).size, r.releasesTests(c).size], [1, 1]);

  // A's refresh reads A's checks again, and leaves what C's read kept.
  await r.call(A, '/releases?refresh');
  assert.deepEqual(asOf(r, /checks/), [A, C, A]);
  assert.deepEqual(r.releasesTests(c).get(101).checks.map((x) => x.name), [`e2e-test as ${ C }`]);
  // and C's next read of them answers what C's read kept, with no call to GitHub.
  const again = await r.people.run(c, () => r.releasesChecks({ dashboard: 'acme/dashboard', rancher: 'acme/rancher' }, [101], {}, r.releasesTests(c)));

  assert.deepEqual(again.tests[101].map((x) => x.name), [`e2e-test as ${ C }`]);
  assert.deepEqual(asOf(r, /checks/), [A, C, A]);
});

test('the Lab: the page with the viewer\'s Confluence token, held per person; C with none gets `needs` and one ask, and the page once C connects', async() => {
  const r = rig();
  const a = await r.call(A, '/lab?page=1000003');

  assert.equal(a.page, 'https://confluence.example//confluence/pages/1000003');
  assert.equal(a.needs, undefined);
  assert.deepEqual(asOf(r, /confluence/), [A]);

  const c = await r.call(C, '/lab?page=1000003');

  assert.equal(c.needs, 'confluence');
  assert.equal(c.page, '');
  assert.match(c.pageError, /No Confluence token/);
  assert.deepEqual(asOf(r, /confluence/), [A, C], 'C\'s read is C\'s own: A\'s held page is not C\'s');
  assert.deepEqual(r.credentialAsksNow().map((x) => [x.service, x.owner, x.reason]), [['confluence', C, 'The lab status reads its page from Confluence, and no Confluence token is set for you.']]);
  await r.call(C, '/lab?page=1000003');
  assert.equal(r.credentialAsksNow().length, 1);
  assert.equal(r.said.asksTold, 1, 'asked once while the ask is open, not again on every look');

  // A's is held; C's `needs` is not, so the first read after C connects has the page.
  await r.call(A, '/lab?page=1000003');
  assert.deepEqual(asOf(r, /confluence/), [A, C, C]);
  r.tokens[C].confluence = true;
  assert.equal((await r.call(C, '/lab?page=1000003')).needs, undefined);
  assert.deepEqual(asOf(r, /confluence/), [A, C, C, C]);
});

test('the VPN status: the node\'s tunnel, and whether this person has keys; /vpn and the Lab say each person\'s own', async() => {
  const r = rig();
  const a = await r.call(A, '/vpn');
  const c = await r.call(C, '/vpn');

  assert.equal(a.phase, 'off');
  assert.equal(c.phase, 'off', 'one tunnel for everyone');
  assert.equal(a.configured, true);
  assert.deepEqual(a.missing, []);
  assert.equal(c.configured, false);
  assert.deepEqual(c.missing, ['VPN_REMOTE', 'VPN_USERNAME', 'VPN_PASSWORD', 'VPN_CA', 'VPN_TLS_AUTH']);
  // Named, the person wins over whoever acts: a loop as A asking for C's.
  assert.equal((await r.people.run(RECORDS[0], () => r.vpnStatus(RECORDS[1]))).configured, false);
  assert.equal((await r.call(C, '/lab?page=1')).vpn.phase, 'off');
  // Whether the lab answers by another route: knocked at the probe in the named person's store, never the acting one's.
  r.stores[A].VPN_PROBE = 'lab.example:22';
  assert.equal(await r.people.run(RECORDS[0], () => r.labAnswers(RECORDS[1])), false);
  assert.deepEqual(r.said.knocked, []);
  assert.equal(await r.people.run(RECORDS[1], () => r.labAnswers(RECORDS[0])), true);
  assert.deepEqual(r.said.knocked, ['lab.example:22']);
});

test('the skills: each owner\'s own token reads the repository; one that cannot gets Workbench\'s default, `built-in`, and a commit read once serves everyone who resolves it', async() => {
  const r = rig();
  const people = await Promise.all([A, C, E].map((o) => r.people.byOwner(o)));
  const [a, c, e] = people;
  const forA = await r.aiSkillsFiles(false, a);

  assert.equal(forA.source, 'chosen');
  assert.equal(forA.files['skills/my-pr-review/SKILL.md'], `${ PRIVATE }'s review`);
  assert.deepEqual(r.ext.map((x) => [x.as, x.what.replace(/^github raw \/repos\//, '')]), [[A, `${ PRIVATE }/commits/main`], [A, `${ PRIVATE }/tarball/${ r.heads[PRIVATE] }`]]);
  assert.deepEqual(r.said.saved, [r.heads[PRIVATE]], 'the chosen repository\'s copy is kept');

  r.ext.length = 0;
  const forC = await r.aiSkillsFiles(false, c);

  assert.equal(forC.source, 'built-in');
  assert.equal(forC.files['skills/my-pr-review/SKILL.md'], `${ DEFAULT }'s review`, 'never the private repository\'s');
  assert.deepEqual(r.ext.map((x) => [x.as, x.what.replace(/^github raw \/repos\//, '')]), [[C, `${ PRIVATE }/commits/main`], [C, `${ DEFAULT }/commits/main`], [C, `${ DEFAULT }/tarball/${ r.heads[DEFAULT] }`]]);
  assert.deepEqual(r.said.saved, [r.heads[PRIVATE]], 'Workbench\'s own is never kept as the repository\'s');

  // E resolves the same commit with E's own token, and is served the files A read: no second tarball.
  r.ext.length = 0;
  assert.equal((await r.aiSkillsFiles(false, e)).sha, r.heads[PRIVATE]);
  assert.deepEqual(r.ext.map((x) => [x.as, x.what.replace(/^github raw \/repos\//, '')]), [[E, `${ PRIVATE }/commits/main`]]);
  // Held a minute per owner; nobody named reads as whoever acts.
  r.ext.length = 0;
  assert.equal(await r.aiSkillsFiles(false, a), forA);
  assert.equal(await r.people.run(c, () => r.aiSkillsFiles()), forC);
  assert.deepEqual(r.ext, []);

  // GET /skills says the caller's own: `built-in` with the repository they could not read.
  const answerC = await r.call(C, '/skills');
  const answerA = await r.call(A, '/skills');

  assert.deepEqual([answerC.repo, answerC.source, answerC.failure, answerC.skills.length], [PRIVATE, 'built-in', '', 1]);
  assert.deepEqual([answerA.repo, answerA.source, answerA.failure], [PRIVATE, 'chosen', '']);
  // `?check=1` reads GitHub again now, as the caller; without it the held read answers.
  r.ext.length = 0;
  await r.call(A, '/skills');
  assert.deepEqual(r.ext, []);
  await r.call(A, '/skills?check=1');
  assert.deepEqual(asOf(r, /commits/), [A]);
});

test('the skills when GitHub cannot be reached: each keeps their own copy, said; a refusal is not an outage, so nobody is served what their token cannot read', async() => {
  const r = rig();
  const [a, c, e] = await Promise.all([A, C, E].map((o) => r.people.byOwner(o)));

  await r.aiSkillsFiles(false, a);
  r.said.outage = true;
  const kept = await r.aiSkillsFiles(true, a);

  assert.equal(kept.sha, r.heads[PRIVATE]);
  assert.match(kept.failure, /502/);
  assert.match((await r.call(A, '/skills?check=1')).failure, /502/, 'and GET /skills says why');
  // Nothing held for E: the copy kept here stands in, and after a restart the ConfigMap's.
  assert.equal((await r.aiSkillsFiles(true, e)).files['skills/my-pr-review/SKILL.md'], `${ PRIVATE }'s review`);
  const restarted = rig();

  restarted.said.snapshot = { sha: r.heads[PRIVATE], files: { 'layout.mjs': 'kept', 'skills/x/SKILL.md': 'kept' }, automations: {} };
  restarted.said.outage = true;
  assert.equal((await restarted.aiSkillsFiles(false, e)).files['skills/x/SKILL.md'], 'kept');

  // GitHub back: E's access to the private repository is gone, and so is their token: their own earlier copy of it is not
  // served, and neither is anyone else's.
  r.said.outage = false;
  r.tokens[E].github = false;
  await assert.rejects(r.aiSkillsFiles(true, e), (err) => /No GitHub token/.test(err.message));
  // C can read neither repository (no token at all), so no copy of anyone else's stands in.
  r.tokens[C].github = false;
  await assert.rejects(r.aiSkillsFiles(true, c), (err) => /No GitHub token/.test(err.message));
  // C had Workbench's own before: kept, as theirs.
  r.tokens[C].github = [DEFAULT];
  await r.aiSkillsFiles(true, c);
  r.tokens[C].github = false;
  const still = await r.aiSkillsFiles(true, c);

  assert.deepEqual([still.source, still.files['skills/my-pr-review/SKILL.md']], ['built-in', `${ DEFAULT }'s review`]);
  assert.match(still.failure, /No GitHub token/);
});

test('the release runner: GitHub read and the Job\'s commit name as the person the Ship\'s proof named; Ship\'s check reads the workspace owner\'s store', async() => {
  const r = rig();

  r.tokens[C].github.push('acme/dashboard');
  assert.equal(await r.people.run(RECORDS[0], () => r.releaseRunnerVersionAt('abc', C)), '0.3.92');
  assert.deepEqual(asOf(r, /contents/), [C], 'as the shipper, not the loop\'s person');
  await r.people.run(RECORDS[0], () => r.releaseRunnerMakeJob({ release: {} }, {
    version: '0.3.92', sha: 'abc', workspace: 'ws-c', namespace: 'dev-ws-c', job: 'dev-release-x', owner: C,
  }, ''));
  assert.deepEqual(r.said.jobs[0].spec, { gitName: 'Cyd', gitEmail: 'cyd@example.invalid' });

  // Ship's check, asked as A for C's workspace: C's store, which has no AGENT_ATTRIBUTION and no VPN login; then for
  // A's own, A's, which logs in to the VPN and also lacks AGENT_ATTRIBUTION.
  const asA = (fn) => r.people.run(RECORDS[0], fn);

  await assert.rejects(asA(() => r.releaseVerifyShipCheck('ws-c')), (err) => err.status === 409 && /has no AGENT_ATTRIBUTION,/.test(err.message));
  r.stores[C].AGENT_ATTRIBUTION = 'none';
  await asA(() => r.releaseVerifyShipCheck('ws-c'));
  r.stores[A].AGENT_ATTRIBUTION = 'none';
  delete r.stores[A].VPN_REMOTE;
  await assert.rejects(r.people.run(RECORDS[1], () => r.releaseVerifyShipCheck('ws-a')), (err) => err.status === 409 && /has no VPN_REMOTE,/.test(err.message), 'A\'s store is A\'s, asked as C');
});

test('server.mjs: the routes hand the request\'s person in; every read of a release, the image\'s included, is the shipper\'s; the automations mirror reads as the adopted person', () => {
  for (const pin of [
    /\['GET', \/\^\\\/lab\$\/, async\(m, url, body, req\) => labStatus\(url\.searchParams, await personOf\(req\)\), 'p'\],/,
    /\['GET', \/\^\\\/releases\$\/, async\(m, url, body, req\) => releasesGet\(url, await personOf\(req\)\), 'p'\],/,
    /\['GET', \/\^\\\/vpn\$\/, async\(m, url, body, req\) => \{[\s\S]*?return vpnStatus\(await personOf\(req\)\);\n  \}, 'p:me'\],/,
    /const releasesHeld = releasesHeldBy\(\(person\) => heldFor\(RELEASES_TTL_MS, \(\) => people\.run\(person, \(\) => releasesRead\(devSettings\(\)\.releasePlanning, person\)\)\)\);/,
    // A pull request's checks are the reader's; the images, read from public registries, stay one for everyone.
    /const releasesTests = releasesHeldBy\(\(\) => new Map\(\)\);\nconst releasesPrime = new Map\(\);\nconst releasesStagingDates = new Map\(\);/,
    /releasesTests\(person\)\.clear\(\);\n    releasesPrime\.clear\(\);\n    releasesStagingDates\.clear\(\);/,
    /releasesChecks\(planning, prs, step3, releasesTests\(person\)\)/,
  ]) {
    assert.match(server, pin);
  }
  const shipped = slice('releaseRunnerShipped');
  const start = slice('releaseRunnerStart');
  const pass = slice('releaseRunnerLook');
  const image = slice('releaseRunnerImageStart');
  const vpnRequest = sharedVpnSrc.slice(sharedVpnSrc.indexOf('async function vpnRequest('), sharedVpnSrc.indexOf('async function vpnLogin('));
  const sync = slice('syncAutomationsFromRepo');

  // P4.8: releaseRunnerShipped authors as lte-live's verified admin owner when set, else falls back to personOf(req).
  assert.match(shipped, /if \(taken\.added\) \{[\s\S]*?taken\.entry\.owner = slotOwnerOk \? slotOwner : String\(\(await personOf\(req\)\)\?\.owner \|\| ''\);/);
  assert.match(start, /owner: entry\.owner \|\| '',\n\s+\};/);
  assert.match(pass, /entry\.version = await releaseRunnerVersionAt\(entry\.sha, entry\.owner\);/);
  assert.match(pass, /const waiting = state\.shipped\.filter\(\(e\) => e\.state === 'pending'\)\.pop\(\);\n.*\{ owner: waiting\?\.owner \}/);
  assert.equal((image.match(/, \{ owner: lock\.owner \}\)/g) || []).length, 2);
  assert.match(slice('templatePrompt'), /releaseRunnerVersionAt\('main', workspaceOwnerOf\(workspace\) \|\| ''\)/);
  assert.equal((vpnRequest.match(/vpnStatus\(person\)/g) || []).length, 2);
  assert.match(vpnRequest, /const person = await personOf\(req\);[\s\S]*labAnswers\(person\)/);
  assert.ok(sync.indexOf('aiSkillsFiles(false, person)') > sync.indexOf('find(autoAdopted)'), 'read once the adopted person is known, as them');
  assert.match(sync, /fresh\.source === 'built-in'\) \{\n\s+return;/);
  for (const name of ['agentSeed', 'seedVersion', 'listSkills', 'readSkill']) {
    const startIdx = aiSkillsSrc.indexOf(`async function ${ name }(`);

    assert.ok(startIdx >= 0, `ai-skills-store.mjs has ${ name }`);
    const body = aiSkillsSrc.slice(startIdx, aiSkillsSrc.indexOf('\n  }\n', startIdx) + 5);

    assert.match(body, /aiSkillsFiles\(false, person\)/, `${ name } reads as its person`);
  }
});
