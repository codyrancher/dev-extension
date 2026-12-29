// Fresh-install admin adoption (POST /system/adopt) and external-services-api v8+ startup change-stream 400 loop fix.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  personEnsure, personRecordBody, personRecordLegacyPlaces, personRecordMounts,
  PERSON_RECORD_AGENT_POD, PERSON_RECORD_KINDS,
} from '../dev-api/person-record.mjs';
import { personScopeAdopted } from '../dev-api/person-scope.mjs';
import {
  personIdCanonical, personIdNamespace, personIdValid, PERSON_ID_STORE_SECRET,
} from '../person-id.mjs';
import { uiAggDevApiAllowed } from '../ui-aggregator-api/dev-api-writes.mjs';
import { extServicesRetry } from '../dev-api/external-services.mjs';

const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const server = fs.readFileSync(path.join(PKG, 'dev-api', 'server.mjs'), 'utf8');
const openapi = fs.readFileSync(path.join(PKG, 'dev-api', 'openapi.mjs'), 'utf8');
const installSetup = fs.readFileSync(path.join(PKG, 'install-setup.ts'), 'utf8');
const installReadiness = fs.readFileSync(path.join(PKG, 'install-readiness.ts'), 'utf8');
const installRemove = fs.readFileSync(path.join(PKG, 'install-remove.ts'), 'utf8');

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

const failure = (status, message) => Object.assign(new Error(message), { status });

const DEV_API_DEPLOYMENT = {
  spec: {
    template: {
      spec: {
        volumes: [
          { name: 'agent', hostPath: { path: '/var/lib/rancher/dev-extension/agent' } },
          { name: 'workspaces', hostPath: { path: '/var/lib/rancher/dev-workspaces' } },
          { name: 'users', hostPath: { path: '/var/lib/rancher/dev-extension/users' } },
        ],
        containers: [{
          name:         'api',
          volumeMounts: [
            { name: 'agent', mountPath: '/agent-workspace' },
            { name: 'workspaces', mountPath: '/dev-workspaces' },
            { name: 'users', mountPath: '/dev-users' },
          ],
        }],
      },
    },
  },
};

function harnessAdopt({
  records = [], nothing = true, caller = { class: 'person', admin: true, username: 'user-admin1' },
  displayName = 'Default Admin', alreadyExists = false,
} = {}) {
  const state = { records, nothing, forgot: 0, ensured: [], posted: [], kept: [] };
  const { systemAdopt } = built({
    NAMESPACE:               'dev-system',
    WS_PERSON_READER:        { namespace: 'dev-system', name: 'external-services-api' },
    SECRET_KIND_LABEL:       'dev.rancher.io/kind',
    PERSON_ID_STORE_SECRET,
    PERSON_RECORD_AGENT_POD,
    PERSON_RECORD_KINDS,
    personIdNamespace,
    personRecordMounts,
    personRecordLegacyPlaces,
    personScopeAdopted,
    personIdValid,
    failure,
    fs:                      {},
    k8s:                     async(p, init) => {
      if (p.endsWith('/deployments/dev-api')) {
        return DEV_API_DEPLOYMENT;
      }
      if (init?.method === 'POST') {
        const body = JSON.parse(init.body);

        state.posted.push({ path: p, body });
        if (alreadyExists) {
          throw failure(409, 'AlreadyExists');
        }

        return body;
      }

      return null;
    },
    peopleRecordsNow:        async() => state.records,
    // Whose the kept data is, over real folders, is kept-data.test.mjs's.
    adoptFound:              async() => ({ earlier: '', ask: !(typeof state.nothing === 'function' ? await state.nothing() : state.nothing) }),
    adoptAsked:              async() => false,
    adoptOwnerKeep:          (userId) => state.kept.push(userId),
    personUnsaved:           async() => Object.assign(failure(409, 'whose'), { finish: 'whose' }),
    meNothingHeld:           { forget: () => { state.forgot++; } },
    routeGuard:              { caller: async() => caller },
    meNameOf:                async() => displayName,
    people:                  { people: async() => state.records || [] },
    personEnsure:            async(opts) => {
      state.ensured.push(opts);
      const record = {
        v:           1,
        userId:      opts.userId,
        owner:       personIdCanonical(opts.userId),
        displayName: opts.displayName,
        home:        opts.adopt.home,
        paths:       opts.adopt.paths,
        parts:       opts.adopt.parts,
        agentPod:    opts.adopt.agentPod,
        moved:       [...opts.adopt.moved],
        state:       'active',
        adoptedBy:   'person-adopt',
        finishedBy:  '',
      };

      state.records = [...(state.records || []), record];

      return { record, wrote: ['namespace', 'record'] };
    },
  }, slice('systemAdopt'), ['systemAdopt']);

  return { systemAdopt, state };
}

test('POST /system/adopt adopts the installing admin on a brand-new fresh install and is idempotent', async() => {
  const { systemAdopt, state } = harnessAdopt();
  const res = await systemAdopt({});

  assert.deepEqual(res, {
    adopted: true,
    owner:   'local---user-admin1',
    userId:  'user-admin1',
    name:    'Default Admin',
    wrote:   ['namespace', 'record'],
  });
  assert.equal(state.ensured.length, 1);
  assert.equal(state.ensured[0].adopt.agentPod, PERSON_RECORD_AGENT_POD);
  assert.deepEqual(state.ensured[0].adopt.moved, PERSON_RECORD_KINDS);
  assert.equal(state.ensured[0].adopt.home, '/var/lib/rancher/dev-extension/agent');
  assert.equal(state.forgot, 1, 'meNothingHeld cache is cleared after adoption');
  assert.deepEqual(state.kept, ['user-admin1'], 'and whose the first places are is written beside them');
  assert.equal(state.posted.length, 2, 'seeds empty secrets Secret and prefs ConfigMap');
  assert.equal(state.posted[0].path, '/api/v1/namespaces/dev-u-user-admin1/secrets');
  assert.equal(state.posted[0].body.metadata.name, PERSON_ID_STORE_SECRET);
  assert.deepEqual(state.posted[0].body.data, {});
  assert.equal(state.posted[1].path, '/api/v1/namespaces/dev-u-user-admin1/configmaps');
  assert.equal(state.posted[1].body.metadata.name, 'prefs');
  assert.equal(state.posted[1].body.data['prefs.json'], '{}\n');

  // Tolerates 409 AlreadyExists when seeding secrets/prefs.
  const existingSeeds = harnessAdopt({ alreadyExists: true });

  await existingSeeds.systemAdopt({});
  assert.equal(existingSeeds.state.posted.length, 2);

  // Calling again is a no-op returning the existing adopted owner.
  const again = await systemAdopt({});

  assert.deepEqual(again, {
    adopted: true,
    owner:   'local---user-admin1',
    userId:  'user-admin1',
    name:    'Default Admin',
    wrote:   [],
  });
  assert.equal(state.ensured.length, 1, 'personEnsure is not called a second time');
});

test('POST /system/adopt asks whose data is here when nothing says so, and refuses unreadable records and callers who are no user', async() => {
  const legacy = harnessAdopt({ records: [], nothing: false });

  await assert.rejects(legacy.systemAdopt({}), (e) => e.status === 409 && e.finish === 'whose');
  assert.equal(legacy.state.ensured.length, 0);

  const unread = harnessAdopt({ records: null });

  await assert.rejects(unread.systemAdopt({}), (e) => e.status === 503);

  // What the cluster holds not read is not data found: the page asks again after a 503, and never after a 409.
  const unsaid = harnessAdopt({ nothing: () => Promise.reject(failure(503, 'ask again')) });

  await assert.rejects(unsaid.systemAdopt({}), (e) => e.status === 503);
  assert.equal(unsaid.state.ensured.length, 0);

  const nonUser = harnessAdopt({ caller: { class: 'person', admin: true, username: '' } });

  await assert.rejects(nonUser.systemAdopt({}), (e) => e.status === 400);
});

test('personEnsure honors adopt.moved when provided and defaults to [] when omitted', async() => {
  const objects = new Map();
  const k8s = async(p, init = {}) => {
    const method = init.method || 'GET';

    if (method === 'GET') {
      if (!objects.has(p)) {
        throw failure(404, 'not found');
      }

      return structuredClone(objects.get(p));
    }
    const body = JSON.parse(init.body);
    const key = method === 'POST' ? `${ p }/${ body.metadata.name }` : p;

    objects.set(key, body);

    return body;
  };
  const mounts = personRecordMounts(DEV_API_DEPLOYMENT, 'api');
  const legacy = personRecordLegacyPlaces(mounts);
  const reader = { namespace: 'dev-system', name: 'external-services-api' };

  const fresh = await personEnsure({
    k8s,
    fs:          {},
    userId:      'u-fresh1',
    displayName: 'Fresh Admin',
    adopt:       { ...legacy, agentPod: PERSON_RECORD_AGENT_POD, moved: [...PERSON_RECORD_KINDS], finishedBy: '' },
    reader,
    mounts,
  });

  assert.deepEqual(fresh.record.moved, PERSON_RECORD_KINDS);
  assert.equal(fresh.record.adoptedBy, 'person-adopt');
  assert.equal(fresh.record.agentPod, PERSON_RECORD_AGENT_POD);

  const upgraded = await personEnsure({
    k8s,
    fs:          {},
    userId:      'u-upgr1',
    displayName: 'Upgraded Admin',
    adopt:       { ...legacy, agentPod: PERSON_RECORD_AGENT_POD, finishedBy: '' },
    reader,
    mounts,
  });

  assert.deepEqual(upgraded.record.moved, []);
  assert.ok(personRecordBody(fresh.record));
});

test('wiring: POST /system/adopt is registered as admin, documented in OpenAPI, allowed by aggregator, and called before readyCard/releaseSetupHold', () => {
  assert.match(server, /\['POST', \/\^\\\/system\\\/adopt\$\/, async\(m, url, body, req\) => wsLocked\('\/system\/adopt', async\(\) => systemSetupDone\(await systemAdopt\(req, body\), body\?\.done\)\), 'a'\]/);
  assert.match(openapi, /'\/system\/adopt': \{/);
  assert.equal(uiAggDevApiAllowed('POST', '/system/adopt'), true);
  assert.match(installSetup, /devFetch\(`\$\{ DEV_API \}\/system\/adopt`, \{\s+method: 'POST'/);
  assert.match(installReadiness, /await markSetupDone\(\);[\s\S]{0,650}?return true;\s*\}\s*\}\s*installState\.setupDoneAt = Date\.now\(\);\s*installState\.setUp = true;\s*installState\.readyCard = true;\s*releaseSetupHold\(\);/);
});

test('followGithub exits quietly without logging or retrying when an ownerless stream hits a v8+ external-services-api', async() => {
  const logs = [];
  let calls = 0;
  let speaksPerson = false;
  const { followGithub } = built({
    people:           { agent: async() => null },
    extServices:      {
      speaks: (what) => what === 'person' && speaksPerson,
      follow: async() => {
        calls++;
        // Simulates external-services-api v8 answering 400 with x-external-services-api: 8, which sets held.version = 8.
        speaksPerson = true;

        return 'it answered 400';
      },
    },
    githubFrame:      () => {},
    shadowFrame:      () => {},
    extServicesRetry,
    console:          { log: (line) => logs.push(line) },
  }, slice('followGithub'), ['followGithub']);

  await followGithub('', new AbortController().signal);
  assert.equal(calls, 1, 'does not retry the ownerless stream once v8+ is detected');
  assert.deepEqual(logs, [], 'does not log a 400 retry line on v8+ startup');

  // Verify dev-api also probes GET / before followGithubAll starts.
  assert.match(server, /setTimeout\(\(\) => extServices\.call\('\/', \{ service: true \}\)\.catch\(\(\) => \{\}\), 2_000\);/);
});

test('fetchDependabot returns empty unconnected payload when GitHub token is not set, and rethrows real errors', async() => {
  const run = (githubCall) => built({ githubCall }, slice('fetchDependabot'), ['fetchDependabot']).fetchDependabot;

  const unconnected = await run(async() => {
    throw failure(503, 'No GitHub token is set. Add one in Workbench\'s Settings.');
  })('rancher/dashboard');

  assert.deepEqual(unconnected, {
    groups:    [],
    prs:       [],
    url:       'https://github.com/rancher/dashboard/security/dependabot',
    repo:      'rancher/dashboard',
    connected: false,
  });

  await assert.rejects(
    run(async() => {
      throw Object.assign(failure(503, 'external-services-api is not answering'), { unavailable: true });
    })('rancher/dashboard'),
    (e) => e.status === 503 && e.unavailable === true,
  );

  await assert.rejects(
    run(async() => {
      throw failure(502, 'GitHub GET -> 500');
    })('rancher/dashboard'),
    (e) => e.status === 502,
  );
});

test('install-remove cleans up per-person dev-u-* namespaces, admission policies before namespaces, workbench-user/workbench-defaults-editor ClusterRoles, and bindings', () => {
  assert.match(installRemove, /import \{ AGENT_NS, AGENT_CREDENTIAL_POLICY \} from '\.\/pod';/);
  assert.match(installRemove, /async namespaces\(\) \{\n\s+\/\/[^\n]+\n\s+await removeAdmissionPolicies\(\);/);
  assert.match(installRemove, /const names = new Set<string>\(\[AGENT_CREDENTIAL_POLICY\]\);/);
  assert.match(installRemove, /labelSelector=dev\.rancher\.io%2Fkind%3Dperson/);
  assert.match(installRemove, /ns\.metadata\?\.labels\?\.\['dev\.rancher\.io\/kind'\] === 'person' && \/\^dev-u-\/\.test\(ns\.metadata\?\.name \|\| ''\)/);
  assert.match(installRemove, /\[\.\.\.installCreates\(\)\.flatMap\(\(i\) => i\.objects\), \.\.\.installAccessObjects\(\)\]/);
  assert.match(installRemove, /await del\(`\$\{ ROLE_KINDS\.ClusterRole \}\/\$\{ WORKBENCH_DEFAULTS_EDITOR \}`\)/);
  assert.match(installRemove, /crb\.roleRef\?\.name === WORKBENCH_USER && \/\^workbench-user-\[ug\]-\/\.test\(name\)/);
});
