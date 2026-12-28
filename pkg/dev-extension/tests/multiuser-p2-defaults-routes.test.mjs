// Multi-user phase 2, P2.11 (designs/multi-user/phase2-plan.md, P2.11; pm B2; pm round 4 B1): a person's own defaults
// over the cluster's, the `/me/` routes that write them, their secret store, their My Work layout and their preferences,
// each where their record says it is. server.mjs's own code, sliced out as it ships, over an apiserver in memory and
// person-scope.mjs's records; person-defaults.mjs (D's), layout-store.mjs (B's), prefs-writes.mjs and seed-rollout.mjs
// are the real modules. person-defaults.mjs's own rules are D's test, tests/multiuser-p2-defaults-resolve.test.mjs.
//
// Proofs: no test here makes an HTTP request. The guard's rule is run on the caller caller-class.mjs would classify, and
// each handler is called with that caller on its request, so there is no x-dev-proof to carry.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { EventEmitter } from 'node:events';
import { AsyncLocalStorage } from 'node:async_hooks';
import { fileURLToPath } from 'node:url';

import { personScopeFor, PERSON_SCOPE_AGENT_POD } from '../dev-api/person-scope.mjs';
import { personIdNamespace } from '../person-id.mjs';
import {
  personDefaultsFor, personDefaultsOwn, PERSON_DEFAULTS_MAP, PERSON_DEFAULTS_KEYS, PERSON_DEFAULTS_SKILLS,
} from '../dev-api/person-defaults.mjs';
import { layoutStoreFor } from '../dev-api/layout-store.mjs';
import { prefsWritesFor } from '../dev-api/prefs-writes.mjs';
import { seedRollouts } from '../dev-api/seed-rollout.mjs';
import { heldFor } from '../dev-api/hub-pace.mjs';
import {
  routeGuardFind, routeGuardParse, routeGuardRule, ROUTE_GUARD_UNFINISHED,
} from '../dev-api/route-guard.mjs';
import { objectOwnerFor } from '../dev-api/object-owner.mjs';
import { k8sUpsertConfigMap, k8sUpsertSecret } from '../dev-api/k8s-upsert.mjs';
import * as tokenEndsModule from '../dev-api/token-ends.mjs';
import {
  SKILLS_MAP, SKILL_NAME, SKILL_FILE, overrideKey, aiSkillsStoreFor,
} from '../dev-api/ai-skills-store.mjs';
import { secretStoreOwnerName, secretFromList } from '../secret-stores.mjs';
import {
  launchFor, launchProblem, launchDefaultsOf, LAUNCH_CLIS,
} from '../launch-options.mjs';
import { commentStyleOf } from '../comment-style.mjs';

const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const server = fs.readFileSync(path.join(PKG, 'dev-api', 'server.mjs'), 'utf8');
const A = 'local---u-a';
const C = 'local---u-c';
const NS = 'dev-system';
const FAKE = 'FAKE-secret-value-0123';
/** A ready stamp's seed version (agent-reads.mjs), which a workspace's own version must stay. */
const STAMP_SEED = /^[0-9a-f]{1,16}\+[0-9a-f]{1,40}(\+[0-9]{1,32})?$/;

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

/** A top-level statement that spans lines, from `head` to its closing `});`. */
function statement(head) {
  const start = server.indexOf(`\n${ head }`) + 1;

  assert.ok(start > 0, `server.mjs has no ${ head }`);

  return server.slice(start, server.indexOf('\n});\n', start) + 4);
}

/** The route table's lines from the one starting `first` to the end of the one starting `last`. */
function routeLines(first, last) {
  const start = server.indexOf(`\n${ first }`) + 1;
  const end = server.indexOf('\n', server.indexOf(`\n${ last }`, start) + 1);

  assert.ok(start > 0 && end > start, `server.mjs has no routes from ${ first }`);

  return server.slice(start, end);
}

function built(stubs, code, names) {
  const keys = Object.keys(stubs);

  // eslint-disable-next-line no-new-func
  return new Function(...keys, `${ code }\nreturn { ${ names.join(', ') } };`)(...keys.map((k) => stubs[k]));
}

const failure = (status, message) => Object.assign(new Error(message), { status });
const b64 = (text) => Buffer.from(text, 'utf8').toString('base64');

/** ConfigMaps and Secrets in memory, as far as dev-api's own apiserver client reaches them here. */
function apiserver() {
  const objects = new Map();
  const calls = [];
  const broken = new Set();
  let rv = 100;
  const stamp = (o) => ({ ...o, metadata: { ...o.metadata, resourceVersion: String(++rv) } });

  async function k8s(p, init = {}) {
    const method = init.method || 'GET';
    const m = /^\/api\/v1\/namespaces\/([^/]+)\/(configmaps|secrets)(?:\/([^/?]+))?(?:\?.*)?$/.exec(p);

    calls.push(`${ method } ${ p.replace(/\?.*$/, '') }`);
    if (!m) {
      throw failure(404, `no ${ p }`);
    }
    const [, namespace, kind, name] = m;
    const key = `${ kind }/${ namespace }/${ name }`;
    const body = init.body ? JSON.parse(init.body) : null;

    if (broken.has(key)) {
      throw failure(500, 'the apiserver is not answering');
    }
    if (!name) {
      if (method === 'POST') {
        const made = `${ kind }/${ namespace }/${ body.metadata.name }`;

        if (objects.has(made)) {
          throw failure(409, 'already exists');
        }
        objects.set(made, stamp(body));

        return structuredClone(objects.get(made));
      }

      return { items: [...objects].filter(([k]) => k.startsWith(`${ kind }/${ namespace }/`)).map(([, o]) => structuredClone(o)) };
    }
    const now = objects.get(key);

    if (!now) {
      throw failure(404, `${ key } not found`);
    }
    if (method === 'GET') {
      return structuredClone(now);
    }
    if (method === 'DELETE') {
      objects.delete(key);

      return {};
    }
    if (method === 'PATCH') {
      const data = { ...now.data };

      for (const [k, v] of Object.entries(body.data || {})) {
        if (v === null) {
          delete data[k];
        } else {
          data[k] = v;
        }
      }
      objects.set(key, stamp({ ...now, data }));

      return structuredClone(objects.get(key));
    }
    if (body.metadata?.resourceVersion && body.metadata.resourceVersion !== now.metadata.resourceVersion) {
      throw failure(409, 'the object has been modified');
    }
    objects.set(key, stamp(body));

    return structuredClone(objects.get(key));
  }

  return {
    k8s,
    calls,
    broken,
    put:    (kind, namespace, name, data, labels = {}) => objects.set(`${ kind }/${ namespace }/${ name }`, stamp({ metadata: { namespace, name, labels }, data })),
    data:   (kind, namespace, name) => objects.get(`${ kind }/${ namespace }/${ name }`)?.data,
    object: (kind, namespace, name) => objects.get(`${ kind }/${ namespace }/${ name }`),
    writes: () => calls.filter((c) => !c.startsWith('GET ')),
  };
}

const recordOf = (userId, owner, moved, extra = {}) => ({
  v: 1, userId, owner, paths: {}, agentPod: '', moved, state: 'active', adoptedBy: '', ...extra,
});
/** A, the adopted person (the agent pod's, an administrator), and C, a person with a record of their own. */
const recordA = (moved = ['docs', 'prefs', 'secrets']) => recordOf('u-a', A, moved, { agentPod: PERSON_SCOPE_AGENT_POD, adoptedBy: 'person-adopt' });
const recordC = (moved = ['docs']) => recordOf('u-c', C, moved);

/** What shipped and the skills repository's: one skill. */
const BAKED = 'The skill as the repository has it.';

/**
 * server.mjs's defaults, `/me/` routes, secrets, layout, preferences and skill rollout, as they ship, over `api`. The
 * records are read from `state.records` at each call; with none adopted it is before Finish.
 */
function rig({ records = [recordA(), recordC()] } = {}) {
  const api = apiserver();
  const state = { records };
  const callerRequest = new AsyncLocalStorage();
  const people = personScopeFor({
    storage: new AsyncLocalStorage(),
    detach:  (fn) => callerRequest.run(undefined, fn),
    records: async() => state.records,
    mounts:  {},
  });
  const published = [];
  const said = {
    kicked: 0, saved: [], prepared: [],
  };
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mu-p2-defaults-'));
  const owners = { 'ws-a': A, 'ws-c': C };
  const registrarDoc = { workspaces: [] };
  const fakeSnapshot = {
    sha:         '0123456789abcdef0123',
    files:       { 'layout.mjs': 'shipped', 'skills/my-pr-review/SKILL.md': BAKED },
    automations: { defs: {} },
  };
  const aiSkillsStore = aiSkillsStoreFor({
    k8s:               async(p, init) => {
      if (p.endsWith('/dev-ai-skills')) {
        return {
          metadata: { name: 'dev-ai-skills', namespace: NS, resourceVersion: '1' },
          data:     { 'snapshot.json.gz.b64': zlib.gzipSync(Buffer.from(JSON.stringify(fakeSnapshot))).toString('base64') },
        };
      }

      return api.k8s(p, init);
    },
    namespace:         NS,
    failure,
    githubRaw:         async() => ({ text: async() => '0123456789abcdef0123' }),
    githubOwner:       async() => '',
    ghRest:            async() => ({}),
    bakedSeed:         () => ({ 'CLAUDE.dev.md': 'shipped' }),
    skillOverridesFor: (person) => fns.personDefaults.skillOverridesFor(person),
    defaultsPerson:    () => fns.defaultsPerson(),
    routeGuardCaller:  async(req) => req?.caller || null,
    peopleAgent:       async() => null,
    devSettingsFn:     () => ({ skillsRepo: 'org/skills' }),
  });
  const code = [
    slice('readDoc'), slice('writeDoc'),
    line('const COMMENT_STYLE_DOC = '), line('const COMMENT_STYLE_KEY = '), line('const commentStyleHeld = '), slice('commentStyle'), slice('commentStyleSave'),
    line('const AGENT_DEFAULTS_DOC = '), line('const AGENT_DEFAULTS_KEY = '), line('const agentDefaultsHeld = '), slice('agentDefaults'), slice('agentDefaultsSave'), slice('launchOfAsk'),
    slice('promptOverrides'),
    line('const ACTIONS_MAP = '), line('const ACTIONS_KEY = '), slice('actionsDocRead'), slice('actionsDocWrite'), slice('actionsEditedBody'),
    statement('const personDefaults = personDefaultsFor({'), line('const personDefaultsMaps = '), slice('personDefaultsMap'), slice('defaultsPerson'), slice('defaultsOf'),
    slice('workspacePersonOf'),
    slice('partsPerson'), slice('personFinish'), slice('personUnsaved'), slice('personFinished'), slice('personHere'),
    slice('defaultsOwnWrite'), slice('defaultsWhere'), slice('actionsChecked'), slice('promptMine'), slice('skillMine'), line('const SECRET_KEY = '), slice('secretsMine'),
    slice('personStoreValue'), statement('const tokenEnds = tokenEndsFor({'), slice('tokenCopyRead'), slice('tokenEndsTick'), line('let tokenEndsTicking = '),
    statement('const layoutStore = layoutStoreFor({'), slice('layoutChange'), slice('prefsScopeOf'), statement('const prefsWrites = prefsWritesFor({'),
    slice('readSeedRollouts'), slice('readSeedRollout'), slice('seedRolloutRunning'), line('let seedRolloutOwners = '), statement('const skillRollout = seedRollouts({'),
    slice('seedRolloutAnswer'),
    line('const ROUTES_TEXT = '), slice('routeText'), slice('readBody'),
    'const routes = [',
    routeLines("  ['PUT', /^\\/me\\/comment-style$/", "  ['PATCH', /^\\/me\\/secrets$/"),
    routeLines("  ['PATCH', /^\\/prefs\\/(", "  ['DELETE', /^\\/prefs\\/([a-z0-9][a-z0-9.-]{0,200})\\/layout$/"),
    routeLines("  ['GET', /^\\/agent-seed$/", "  ['GET', /^\\/agent-seed\\/rollout$/"),
    line("  ['PUT', /^\\/comment-style$/"), routeLines("  ['PUT', /^\\/actions$/", "  }, 'a'],"),
    '];',
  ].join('\n');

  const fns = built({
    k8s:                    api.k8s,
    k8sUpsertConfigMap,
    k8sUpsertSecret,
    NAMESPACE:              NS,
    SKILLS_MAP,
    SKILL_NAME,
    SKILL_FILE,
    overrideKey,
    skillOverrides:         aiSkillsStore.skillOverrides,
    aiSkillsFiles:          aiSkillsStore.aiSkillsFiles,
    writeConfigValue:       aiSkillsStore.writeConfigValue,
    dropSkillOverride:      aiSkillsStore.dropSkillOverride,
    writeSkillOverride:     aiSkillsStore.writeSkillOverride,
    agentSeed:              aiSkillsStore.agentSeed,
    seedVersion:            aiSkillsStore.seedVersion,
    listSkills:             aiSkillsStore.listSkills,
    readSkill:              aiSkillsStore.readSkill,
    process:                { env: {} },
    failure,
    heldFor,
    people,
    callerRequest,
    routeGuard:             { caller: async(req) => req?.caller || null },
    personOf:               async(req) => req?.person || null,
    personMade:             async(person) => person,
    ROUTE_GUARD_UNFINISHED,
    meNothingHeld:          { forget() {}, get: async() => false },

    // Every migration R2 needs is applied once person-adopt is (N=21's partial Finish: multiuser-p2-nothing-borrowed).
    personMigrationsOpen: async() => false,

    secretStores:           heldFor(30_000, () => api.k8s(`/api/v1/namespaces/${ NS }/secrets`)),
    personStoresHeld:       new Map(),
    ...tokenEndsModule,
    SECRET_STORES_HOLD_MS:  30_000,
    devSettings:            () => ({}),
    tokenEndsLive:          async() => ({}),
    extServices:            { call: async(p, ask) => state.provider?.(ask) || null },
    SECRET_KIND_LABEL:      'dev.rancher.io/kind',
    PERSON_ID_STORE_SECRET: 'secrets',
    secretStoreOwnerName,
    secretFromList,
    personIdNamespace,
    personDefaultsFor,
    personDefaultsOwn,
    PERSON_DEFAULTS_MAP,
    PERSON_DEFAULTS_KEYS,
    PERSON_DEFAULTS_SKILLS,
    layoutStoreFor,
    prefsWritesFor,
    seedRollouts,
    launchFor,
    launchProblem,
    launchDefaultsOf,
    LAUNCH_CLIS,
    commentStyleOf,
    hubPublish:             (match) => published.push(match),
    saveSkill:              async(name, body) => said.saved.push([name, body.path, body.content]),
    kickSeedRollout:        () => said.kicked++,
    agentSeedSkills:        async() => ({}),
    workspaceOwnerOf:       (name) => owners[name] || '',
    workspacePrepare:       async(name) => {
      said.prepared.push(name);

      return { skipped: false };
    },
    registrarDoc,
    SEED_ROLLOUT_FILE:      path.join(root, '.seed-rollout.json'),
    auto:                   { holder: true },
    fs,
    console:                { log() {}, error() {} },
  }, code, [
    'personDefaults', 'defaultsPerson', 'defaultsOf', 'launchOfAsk', 'actionsEditedBody', 'workspacePersonOf', 'layoutStore',
    'prefsWrites', 'skillRollout', 'seedRolloutAnswer', 'readBody', 'routes', 'ROUTES_TEXT', 'personDefaultsMaps', 'tokenEnds', 'tokenEndsTick',
  ]);
  fns.agentSeed = aiSkillsStore.agentSeed;
  fns.seedVersion = aiSkillsStore.seedVersion;
  fns.listSkills = aiSkillsStore.listSkills;
  fns.readSkill = aiSkillsStore.readSkill;
  /** A caller on the page, the agent pod, or a workspace's command, as caller-class.mjs would say and person-scope.mjs place. */
  const callers = {
    A:     { class: 'person', names: [A], admin: true },
    C:     { class: 'person', names: [C], admin: false },
    agent: { class: 'agent', person: A, names: [A], admin: true },
  };
  /** A request as the dispatcher makes it: its caller, their person (partsPersonOf), and the handler run under it. */
  const as = async(who, fn) => {
    const caller = callers[who] || who;
    const person = caller.class === 'agent' ? await people.agent() : await people.forCaller(caller);
    const req = { caller, person, devPerson: person };

    return callerRequest.run(req, () => fn(req));
  };
  const call = (who, method, p, body = {}) => as(who, (req) => {
    const route = fns.routes.find(([verb, re]) => verb === method && re.test(p));

    assert.ok(route, `${ method } ${ p } is served`);

    return route[2](route[1].exec(p), new URL(`http://dev-api${ p }`), body, req);
  });
  /** Each held map is held five seconds; a test that writes behind dev-api's back forgets them, as time would. */
  const forget = () => fns.personDefaultsMaps.forEach((h) => h.forget());

  return {
    ...fns, api, state, people, published, said, registrarDoc, as, call, forget, callers, rolloutFile: path.join(root, '.seed-rollout.json'),
  };
}

test('a new conversation starts with its creator\'s defaults: A\'s own model for A, the cluster\'s for C and for nobody, the cluster\'s again when A\'s cannot be read', async() => {
  const r = rig();

  r.api.put('configmaps', NS, 'dev-agent-defaults', { 'defaults.json': JSON.stringify({ cli: 'claude', claude: { model: 'sonnet', effort: 'high' } }) });
  r.api.put('configmaps', 'dev-u-u-a', 'defaults', { 'agent-defaults.json': JSON.stringify({ cli: 'claude', claude: { model: 'opus', effort: 'max' } }) });

  assert.deepEqual(await r.as('A', () => r.launchOfAsk('claude', {})), {
    cli: 'claude', model: 'opus', effort: 'max', mode: '',
  });
  assert.deepEqual(await r.as('C', () => r.launchOfAsk('claude', {})), {
    cli: 'claude', model: 'sonnet', effort: 'high', mode: '',
  });
  assert.equal((await r.launchOfAsk('', {})).model, 'sonnet', 'a loop with nobody: the cluster\'s');
  assert.equal((await r.as('A', () => r.launchOfAsk('claude', { model: 'haiku' }))).model, 'haiku', 'what the creator asks for still wins');
  // A loop as A (people.run) is A's too.
  assert.equal((await r.people.run(recordA(), () => r.launchOfAsk('claude', {}))).model, 'opus');
  // A failed read of A's own (not a 404) is the cluster's, so the conversation still starts.
  r.api.broken.add('configmaps/dev-u-u-a/defaults');
  r.forget();
  assert.equal((await r.as('A', () => r.launchOfAsk('claude', {}))).model, 'sonnet');
});

test('PUT /comment-style, everyone\'s, is an administrator\'s; PUT /me/agent-defaults is the caller\'s own and nobody else\'s', async() => {
  const r = rig();
  const classOf = (method, p) => routeGuardFind([r.routes], method, p)?.cls;

  r.api.put('configmaps', NS, 'dev-agent-defaults', { 'defaults.json': JSON.stringify({ claude: { model: 'sonnet' } }) });
  // The guard: the cluster's route is class a:defaults (P4.6: admins and delegated defaults editors), so a plain person is refused it.
  assert.equal(classOf('PUT', '/comment-style'), 'a:defaults');
  assert.equal(routeGuardRule(r.callers.C, routeGuardParse('a:defaults')).status, 403);
  assert.equal(routeGuardRule(r.callers.A, routeGuardParse('a:defaults')).pass, true);
  for (const p of ['/me/agent-defaults', '/me/comment-style', '/me/actions', '/me/prompts/review', '/me/skills/my-pr-review', '/me/secrets']) {
    assert.equal(classOf(p === '/me/secrets' ? 'PATCH' : 'PUT', p), 'p', p);
  }
  assert.equal(classOf('DELETE', '/me/prompts/review'), 'p');
  assert.equal(classOf('POST', '/me/skills/my-pr-review/reset'), 'p');

  // A's own: written in A's namespace, read by A, and the cluster's untouched for C.
  const kept = await r.call('A', 'PUT', '/me/agent-defaults', { claude: { model: 'haiku' } });

  assert.equal(kept.claude.model, 'haiku');
  assert.equal(JSON.parse(r.api.data('configmaps', 'dev-u-u-a', 'defaults')['agent-defaults.json']).claude.model, 'haiku');
  assert.equal(JSON.parse(r.api.data('configmaps', NS, 'dev-agent-defaults')['defaults.json']).claude.model, 'sonnet');
  assert.equal((await r.as('A', () => r.defaultsOf('agent-defaults'))).claude.model, 'haiku');
  assert.equal((await r.as('C', () => r.defaultsOf('agent-defaults'))).claude.model, 'sonnet');
  assert.ok(r.published.some((f) => f('/me/agent-defaults')), 'the topic is told');
  assert.equal(r.api.object('configmaps', 'dev-u-u-a', 'defaults').metadata.labels['dev.rancher.io/owner'], A, 'made with its owner');
  // A second write is merged over A's own, not over everyone's.
  assert.deepEqual((await r.call('A', 'PUT', '/me/agent-defaults', { claude: { effort: 'low' } })).claude, { model: 'haiku', effort: 'low', mode: '' });
  // A value its CLI does not take is a 400, and nothing is written.
  const before = r.api.writes().length;

  await assert.rejects(r.call('A', 'PUT', '/me/agent-defaults', { claude: { effort: 'huge' } }), (e) => e.status === 400);
  assert.equal(r.api.writes().length, before);
});

test('the other /me writes: the comment style and the actions whole, a prompt and a skill\'s file a key each, each over everyone\'s and taken back to it', async() => {
  const r = rig();

  r.api.put('configmaps', NS, 'dev-skills', { prompt__answerFeedback: 'Everyone\'s words', skill__other: 'Everyone\'s other' });
  // The comment style.
  assert.equal((await r.call('A', 'PUT', '/me/comment-style', { maxSentences: 7 })).maxSentences, 7);
  assert.equal((await r.as('A', () => r.defaultsOf('comment-style'))).maxSentences, 7);
  assert.notEqual((await r.as('C', () => r.defaultsOf('comment-style'))).maxSentences, 7);
  assert.deepEqual(await r.call('A', 'PUT', '/me/comment-style', { maxChars: 123 }).then((st) => [st.maxSentences, st.maxChars]), [7, 123], 'merged over A\'s own');
  assert.ok(r.published.some((f) => f('/comment-style')));
  // The actions, read by the prompts dev-api sends itself for the person they are for.
  await r.call('A', 'PUT', '/me/actions', { actions: { edited: { 'full-review': { body: 'A\'s review words' } } } });
  assert.equal(await r.actionsEditedBody('full-review', recordA()), 'A\'s review words');
  assert.equal(await r.actionsEditedBody('full-review', recordC()), '');
  await assert.rejects(r.call('A', 'PUT', '/me/actions', { actions: [] }), (e) => e.status === 400);
  // A prompt: A's own over everyone's, and DELETE shows everyone's again.
  await r.call('A', 'PUT', '/me/prompts/answerFeedback', { template: 'A\'s words' });
  assert.equal((await r.as('A', () => r.defaultsOf('prompts'))).answerFeedback, 'A\'s words');
  assert.equal((await r.as('C', () => r.defaultsOf('prompts'))).answerFeedback, 'Everyone\'s words');
  await r.call('A', 'DELETE', '/me/prompts/answerFeedback');
  assert.equal((await r.as('A', () => r.defaultsOf('prompts'))).answerFeedback, 'Everyone\'s words');
  await assert.rejects(r.call('A', 'PUT', '/me/prompts/answerFeedback', { template: '  ' }), (e) => e.status === 400);
  // A skill's file: A's own copy, which everyone else does not see; the same text as everyone's is no copy at all.
  const saved = await r.call('A', 'PUT', '/me/skills/my-pr-review', { content: 'A\'s skill' });

  assert.deepEqual([saved.ok, saved.overridden, saved.commit], [true, true, null]);
  assert.equal((await r.readSkill('my-pr-review', recordA())).content, 'A\'s skill');
  assert.equal((await r.readSkill('my-pr-review', recordC())).content, BAKED);
  assert.equal((await r.listSkills(recordA())).find((s) => s.name === 'my-pr-review').overridden, true);
  assert.equal((await r.listSkills(recordC())).find((s) => s.name === 'my-pr-review').overridden, false);
  assert.equal(r.said.kicked, 1, 'its rollout is kicked');
  await r.call('A', 'PUT', '/me/skills/other', { content: 'Everyone\'s other' });
  assert.ok(!('skill__other' in r.api.data('configmaps', 'dev-u-u-a', 'skills')), 'everyone\'s text is not kept as A\'s');
  assert.equal((await r.call('A', 'POST', '/me/skills/my-pr-review/reset', {})).overridden, false);
  assert.equal((await r.readSkill('my-pr-review', recordA())).content, BAKED);
  await assert.rejects(r.call('A', 'PUT', '/me/skills/-bad', { content: 'x' }), (e) => e.status === 400);
  await assert.rejects(r.call('A', 'PUT', '/me/skills/my-pr-review', { path: '../x', content: 'x' }), (e) => e.status === 400);
  // Nothing of A's was written to everyone's.
  assert.deepEqual(Object.keys(r.api.data('configmaps', NS, 'dev-skills')).sort(), ['prompt__answerFeedback', 'skill__other']);
  assert.equal(r.api.data('configmaps', NS, 'dev-comment-style'), undefined);
  assert.equal(r.api.data('configmaps', NS, 'dev-actions'), undefined);
});

test('where a /me write goes before its person has somewhere: 409 for a record whose documents are not moved yet, and for everyone before Finish', async() => {
  // Adopted, and A's documents not copied yet (person-docs not applied).
  const r = rig({ records: [recordA([]), recordC()] });

  for (const [method, p, body] of [['PUT', '/me/comment-style', { maxSentences: 1 }], ['PUT', '/me/agent-defaults', {}], ['PUT', '/me/actions', { actions: {} }], ['PUT', '/me/prompts/x', { template: 't' }], ['DELETE', '/me/prompts/x', {}], ['PUT', '/me/skills/my-pr-review', { content: 'x' }]]) {
    await assert.rejects(r.call('A', method, p, body), (e) => e.status === 409, `${ method } ${ p }`);
  }
  assert.deepEqual(r.api.writes(), []);

  // Before Finish (R2, P2.15): nobody's, the administrator included, with the gate's words; nothing written anywhere,
  // everyone's included, which R1's legacy administrator wrote through these routes.
  const before = rig({ records: [] });

  for (const who of ['A', 'C']) {
    for (const [method, p, body] of [['PUT', '/me/comment-style', { maxSentences: 1 }], ['PUT', '/me/prompts/x', { template: 't' }], ['PUT', '/me/skills/my-pr-review', { content: 'x' }], ['PUT', '/me/actions', { actions: {} }]]) {
      await assert.rejects(before.call(who, method, p, body), (e) => e.status === 409 && e.message === ROUTE_GUARD_UNFINISHED.needed, `${ who } ${ method } ${ p }`);
    }
  }
  assert.deepEqual(before.api.writes(), []);
  assert.deepEqual(before.said.saved, []);
});

test('a workspace is laid out with its owner\'s own skills and nobody else\'s; A\'s edit rolls out to A\'s workspaces alone; each version stays a ready stamp\'s', async() => {
  const r = rig();
  const prepared = () => r.said.prepared.splice(0).sort();

  r.registrarDoc.workspaces.push({ name: 'ws-a', owner: A, state: 'running' }, { name: 'ws-c', owner: C, state: 'running' }, { name: 'ws-off', owner: A, state: 'stopped' });
  r.api.put('configmaps', NS, 'dev-skills', { skill__other: 'Everyone\'s other' });
  r.api.put('configmaps', 'dev-u-u-a', 'skills', { 'skill__my-pr-review': 'A\'s skill' }, { 'dev.rancher.io/owner': A });

  const seedA = await r.agentSeed(await r.workspacePersonOf('ws-a'));
  const seedC = await r.agentSeed(await r.workspacePersonOf('ws-c'));

  assert.equal(seedA['skills/my-pr-review/SKILL.md'], 'A\'s skill');
  assert.equal(seedC['skills/my-pr-review/SKILL.md'], BAKED);
  assert.equal(seedC['skills/other/SKILL.md'], 'Everyone\'s other');
  assert.equal(seedA['skills/other/SKILL.md'], 'Everyone\'s other', 'everyone\'s under A\'s');
  // GET /agent-seed and its version, as a workspace's pod asks: for its owner, the request's person.
  const pod = (name, owner) => ({ class: 'workspace', workspace: name, owner, names: [owner] });

  assert.equal((await r.call(pod('ws-a', A), 'GET', '/agent-seed'))['skills/my-pr-review/SKILL.md'], 'A\'s skill');
  assert.equal((await r.call(pod('ws-c', C), 'GET', '/agent-seed'))['skills/my-pr-review/SKILL.md'], BAKED);
  assert.equal((await r.call(pod('ws-a', A), 'GET', '/agent-seed/version')).version, await r.seedVersion(recordA()));

  const [versionA, versionC, nobody] = [await r.seedVersion(recordA()), await r.seedVersion(recordC()), await r.seedVersion(null)];

  assert.notEqual(versionA, versionC);
  assert.equal(versionC, nobody, 'someone with nothing of their own has everyone\'s version');
  for (const v of [versionA, versionC]) {
    assert.match(v, STAMP_SEED);
  }

  // The rollouts: the first look takes each owner's version as laid out; then A's edit prepares A's running workspace.
  await r.skillRollout.check();
  assert.deepEqual(prepared(), []);
  const saved = await r.call('A', 'PUT', '/me/skills/my-pr-review', { content: 'A\'s skill, again' });

  r.forget();
  await r.skillRollout.check();
  assert.deepEqual(prepared(), ['ws-a'], 'A\'s workspace, and not C\'s');
  assert.equal(r.seedRolloutAnswer(A).rolled, saved.version, 'the version A\'s save answered is the one A\'s rollout says it laid out');
  assert.equal(r.seedRolloutAnswer(C).rolled, versionC);
  // Everyone's edit moves everyone's.
  r.api.put('configmaps', NS, 'dev-skills', { skill__other: 'Everyone\'s other, edited' });
  await r.skillRollout.check();
  assert.deepEqual(prepared(), ['ws-a', 'ws-c']);
  // A process that is not the holder answers from the file, each owner's under `owners`.
  assert.deepEqual(Object.keys(JSON.parse(fs.readFileSync(r.rolloutFile, 'utf8')).owners).sort(), ['', A, C]);
});

test('the layout: A\'s write is told to A\'s watch at once; everyone\'s, written with kubectl, reaches C and not A; C naming A\'s is 403; the YAML as curl sends it', async() => {
  const r = rig();
  const YAML_A = 'v: 1\nwidgets:\n  - type: next-up\n';
  const of = objectOwnerFor({ instance: async() => null });
  const found = (method) => routeGuardFind([r.routes], method, `/prefs/${ A }/layout`);

  for (const method of ['GET', 'PUT', 'DELETE']) {
    assert.equal(found(method)?.cls, 'p:prefs1', method);
    const object = { ...(await of('prefs', found(method).match[1])), ownerUser: 'u-a' };

    assert.equal(routeGuardRule({ ...r.callers.C, admin: true }, routeGuardParse('p:prefs1'), object).status, 403, `C, an administrator too, on A's: ${ method }`);
    assert.equal(routeGuardRule(r.callers.A, routeGuardParse('p:prefs1'), object).pass, true, `A on A's: ${ method }`);
  }
  assert.ok(r.ROUTES_TEXT.has(r.routes.find(([m, re]) => m === 'PUT' && re.test(`/prefs/${ A }/layout`))[2]), 'the PUT takes its body as text');

  assert.deepEqual(await r.call('A', 'GET', `/prefs/${ A }/layout`), { layout: '', source: 'default' });
  assert.deepEqual(await r.call('A', 'PUT', `/prefs/${ A }/layout`, { text: YAML_A }), { layout: YAML_A, source: 'own' });
  assert.ok(r.published.some((f) => f(`/prefs/${ A }/layout`)) && !r.published.some((f) => f(`/prefs/${ C }/layout`)), 'A\'s topic, at once');
  assert.equal(r.api.object('configmaps', 'dev-u-u-a', 'my-work').metadata.labels['dev.rancher.io/owner'], A);
  // Everyone's, as the guide's kubectl writes it: C has it, A keeps their own.
  r.api.put('configmaps', NS, 'dev-my-work', { 'layout.yaml': 'v: 1\n# everyone\'s\n', README: 'kept' });
  assert.equal((await r.call('C', 'GET', `/prefs/${ C }/layout`)).source, 'cluster');
  assert.equal((await r.call('A', 'GET', `/prefs/${ A }/layout`)).source, 'own');
  // JSON works too; a text the page could not read is a 400 and nothing is told.
  assert.equal((await r.call('C', 'PUT', `/prefs/${ C }/layout`, { layout: 'v: 1\n' })).source, 'own');
  const told = r.published.length;

  await assert.rejects(r.call('C', 'PUT', `/prefs/${ C }/layout`, { text: '- not a mapping' }), (e) => e.status === 400);
  assert.equal(r.published.length, told);
  // DELETE: back to everyone's.
  assert.equal((await r.call('A', 'DELETE', `/prefs/${ A }/layout`)).source, 'cluster');
  assert.equal(r.api.data('configmaps', NS, 'dev-my-work').README, 'kept');

  // Before Finish (R2) nobody's layout is written, everyone's map included, which R1's legacy person wrote here.
  const before = rig({ records: [] });

  await assert.rejects(before.call('A', 'PUT', `/prefs/${ A }/layout`, { text: YAML_A }), (e) => e.status === 409);
  await assert.rejects(before.call('C', 'PUT', `/prefs/${ C }/layout`, { text: YAML_A }), (e) => e.status === 409);
  assert.deepEqual(before.api.writes(), []);
});

test('a text route\'s body: YAML as curl --data-binary sends it is `{ text }`, JSON said to be JSON is parsed, and every other route still takes JSON only', async() => {
  const r = rig();
  const req = (type, text, devText) => {
    const q = new EventEmitter();

    Object.assign(q, { headers: type ? { 'content-type': type } : {}, devText });
    setImmediate(() => {
      q.emit('data', Buffer.from(text));
      q.emit('end');
    });

    return q;
  };

  assert.deepEqual(await r.readBody(req('application/x-www-form-urlencoded', 'v: 1\n', true)), { text: 'v: 1\n' });
  assert.deepEqual(await r.readBody(req('', 'v: 1\n', true)), { text: 'v: 1\n' });
  assert.deepEqual(await r.readBody(req('application/json', '{"layout":"v: 1"}', true)), { layout: 'v: 1' });
  await assert.rejects(r.readBody(req('application/x-www-form-urlencoded', 'v: 1\n', false)), /The body is not JSON\./);
  assert.deepEqual(await r.readBody(req('application/x-www-form-urlencoded', '{"a":1}', false)), { a: 1 });
  // A write passed to the lease's holder is read the same way there.
  assert.deepEqual(await r.readBody({ headers: {}, devText: true, devBody: Buffer.from('v: 1\n') }), { text: 'v: 1\n' });
  await assert.rejects(r.readBody({ headers: {}, devBody: Buffer.from('v: 1\n') }), /The body is not JSON\./);
  // The dispatcher marks a text route's request before it reads the body.
  assert.match(server, /req\.devText = ROUTES_TEXT\.has\(handler\);\n\s+const body = method === 'GET' \? \{\} : await readBody\(req\);/);
});

test('PATCH /me/secrets: the agent pod and a workspace\'s command are refused, proven or not; the answer names keys, never a value; the old store before the move, the new one after', async() => {
  const r = rig({ records: [recordA(), recordC([])] });

  r.api.put('secrets', NS, `dev-secrets-${ C }`, { GH_TOKEN: b64('old'), GONE: b64(FAKE) }, { 'dev.rancher.io/kind': 'secrets', 'dev.rancher.io/owner': C });
  for (const caller of [r.callers.agent, { class: 'workspace', workspace: 'ws-a', owner: A, names: [A], proof: { person: A }, admin: true }, { class: 'workspace', workspace: 'ws-a', owner: A, names: [A], acting: 'owner' }]) {
    await assert.rejects(r.call(caller, 'PATCH', '/me/secrets', { data: { GH_TOKEN: FAKE } }), (e) => e.status === 403, caller.class);
  }
  assert.deepEqual(r.api.writes(), []);

  // C, whose store has not moved: their store here, a key taken out by null.
  const answer = await r.call('C', 'PATCH', '/me/secrets', { data: { GH_TOKEN: FAKE, GONE: null } });

  assert.deepEqual(answer.changed, ['GH_TOKEN', 'GONE']);
  assert.ok(!JSON.stringify(answer).includes(FAKE) && !JSON.stringify(answer).includes(b64(FAKE)), 'no value in the answer');
  assert.deepEqual(r.api.data('secrets', NS, `dev-secrets-${ C }`), { GH_TOKEN: b64(FAKE) });
  assert.equal(r.api.data('secrets', 'dev-u-u-c', 'secrets'), undefined);
  // A, whose store has moved: dev-u-u-a/secrets, made with its labels; nothing here.
  await r.call('A', 'PATCH', '/me/secrets', { data: { JIRA_TOKEN: FAKE } });
  assert.deepEqual(r.api.data('secrets', 'dev-u-u-a', 'secrets'), { JIRA_TOKEN: b64(FAKE) });
  assert.deepEqual(r.api.object('secrets', 'dev-u-u-a', 'secrets').metadata.labels, { 'dev.rancher.io/kind': 'secrets', 'dev.rancher.io/owner': A });
  assert.equal(r.api.data('secrets', NS, `dev-secrets-${ A }`), undefined);
  // A store under another name of theirs too (I2): a key taken out of each, a value set where it is read first.
  r.api.put('secrets', NS, 'dev-secrets-c-old', { OLD: b64('old'), GH_TOKEN: b64('older') }, { 'dev.rancher.io/kind': 'secrets' });
  await r.call({ ...r.callers.C, names: [C, 'c-old'] }, 'PATCH', '/me/secrets', { data: { OLD: 'new', GH_TOKEN: null } });
  assert.deepEqual(r.api.data('secrets', NS, `dev-secrets-${ C }`), { OLD: b64('new') });
  assert.deepEqual(r.api.data('secrets', NS, 'dev-secrets-c-old'), { OLD: b64('old') });
  // Only under the other name: written there, and no second store made.
  const other = rig({ records: [recordA(), recordC([])] });

  other.api.put('secrets', NS, 'dev-secrets-c-old', { OLD: b64('old') }, { 'dev.rancher.io/kind': 'secrets' });
  await other.call({ ...other.callers.C, names: [C, 'c-old'] }, 'PATCH', '/me/secrets', { data: { OLD: 'new' } });
  assert.deepEqual(other.api.data('secrets', NS, 'dev-secrets-c-old'), { OLD: b64('new') });
  assert.equal(other.api.data('secrets', NS, `dev-secrets-${ C }`), undefined);
  // A body that is not keys and text is a 400 before anything is written.
  const before = r.api.writes().length;

  for (const data of [undefined, {}, { 'no/slash': 'x' }, { KEY: 7 }]) {
    await assert.rejects(r.call('C', 'PATCH', '/me/secrets', { data }), (e) => e.status === 400, JSON.stringify(data));
  }
  assert.equal(r.api.writes().length, before);

  // Before Finish (R2): everyone is a 409, and nothing is written into the old stores.
  const first = rig({ records: [] });

  for (const who of ['A', 'C']) {
    await assert.rejects(first.call(who, 'PATCH', '/me/secrets', { data: { GH_TOKEN: FAKE } }), (e) => e.status === 409 && e.message === ROUTE_GUARD_UNFINISHED.needed, who);
  }
  assert.deepEqual(first.api.writes(), []);
});

test('PATCH /me/secrets: a replaced token leaves its person\'s list of ends at once, and a replaced GitHub token moves the cluster\'s copies of the old one, for an administrator alone', async() => {
  const r = rig({ records: [recordA(), recordC(['docs', 'prefs', 'secrets'])] });
  const copy = (name, key) => Buffer.from(r.api.data('secrets', NS, name)[key], 'base64').toString();

  r.api.put('secrets', NS, 'dev-release-packages', { token: b64('old') });
  r.api.put('secrets', NS, 'dev-extension-repo-token', { GH_TOKEN: b64('another') });
  for (const id of ['u-a', 'u-c']) {
    r.api.put('secrets', `dev-u-${ id }`, 'secrets', { GH_TOKEN: b64('old'), JIRA_TOKEN: b64('jira') });
  }
  const asked = [];

  r.state.provider = (ask) => {
    asked.push([ask.owner, ask.body]);

    return { saved: true, state: 'ok', expiresAt: '2027-02-01T00:00:00.000Z', at: '2027-01-01T00:00:00.000Z' };
  };
  await r.tokenEndsTick();
  assert.equal(asked.length, 10);
  assert.ok(asked.every(([owner, body]) => [A, C].includes(owner) && body.saved === true && !('value' in body)), 'no value is sent');
  const list = (who) => r.as(who, (req) => r.tokenEnds.list(req.person));

  assert.deepEqual((await list('A')).tokens.github.copies, ['dev-release-packages']);

  // C's token is the copy's too, and C is no administrator: theirs is saved, and the cluster's Secret is left alone.
  assert.equal((await r.call('C', 'PATCH', '/me/secrets', { data: { GH_TOKEN: FAKE } })).copies, undefined);
  assert.equal(copy('dev-release-packages', 'token'), 'old');
  assert.equal((await list('C')).tokens.github, undefined);
  assert.ok((await list('C')).tokens.jira);
  assert.ok((await list('A')).tokens.github, 'somebody else\'s list is not touched');

  const answer = await r.call('A', 'PATCH', '/me/secrets', { data: { GH_TOKEN: FAKE } });

  assert.deepEqual(answer.copies, [{ name: 'dev-release-packages', updated: true }]);
  assert.ok(!JSON.stringify(answer).includes(FAKE));
  assert.equal(copy('dev-release-packages', 'token'), FAKE);
  assert.equal(copy('dev-extension-repo-token', 'GH_TOKEN'), 'another', 'one that was another token is never updated');
  // The list that cannot be written, or a copy that cannot, does not stop the save.
  r.api.broken.add('configmaps/dev-u-u-a/token-ends');
  r.api.broken.add(`secrets/${ NS }/dev-release-packages`);
  assert.deepEqual((await r.call('A', 'PATCH', '/me/secrets', { data: { GH_TOKEN: 'newer' } })).changed, ['GH_TOKEN']);
  assert.equal(Buffer.from(r.api.data('secrets', 'dev-u-u-a', 'secrets').GH_TOKEN, 'base64').toString(), 'newer');
});

test('PATCH /prefs/<A>: dev-system/dev-prefs-<A> before the move, dev-u-<id>/prefs after it, the old place again after restore; GET reads where the write went', async() => {
  const r = rig({ records: [recordA([]), recordC()] });
  const set = (key, value) => ({ ops: [{ op: 'set', path: key, value }] });

  await r.call('A', 'PATCH', `/prefs/${ A }`, set('cli', 'before'));
  assert.equal(JSON.parse(r.api.data('configmaps', NS, `dev-prefs-${ A }`)['prefs.json']).cli, 'before');
  assert.equal((await r.call('A', 'GET', `/prefs/${ A }`)).prefs.cli, 'before');

  // person-docs moved A's preferences (its copy is there), and the record says so.
  r.api.put('configmaps', 'dev-u-u-a', 'prefs', { 'prefs.json': JSON.stringify({ cli: 'before' }) }, { 'dev.rancher.io/owner': A });
  r.state.records = [recordA(['prefs']), recordC()];
  await r.call('A', 'PATCH', `/prefs/${ A }`, set('cli', 'after'));
  assert.equal(JSON.parse(r.api.data('configmaps', 'dev-u-u-a', 'prefs')['prefs.json']).cli, 'after');
  assert.equal(JSON.parse(r.api.data('configmaps', NS, `dev-prefs-${ A }`)['prefs.json']).cli, 'before', 'the old place is left as it was');
  assert.equal((await r.call('A', 'GET', `/prefs/${ A }`)).prefs.cli, 'after');
  assert.ok(r.published.some((f) => f(`/prefs/${ A }`)));
  // A person with no record moved writes where they always did.
  await r.call('C', 'PATCH', `/prefs/${ C }`, set('cli', 'c'));
  assert.ok(r.api.data('configmaps', NS, `dev-prefs-${ C }`));

  // Restored: the record's `moved` has no prefs again.
  r.state.records = [recordA([]), recordC()];
  await r.call('A', 'PATCH', `/prefs/${ A }`, set('cli', 'restored'));
  assert.equal(JSON.parse(r.api.data('configmaps', NS, `dev-prefs-${ A }`)['prefs.json']).cli, 'restored');
  assert.equal(JSON.parse(r.api.data('configmaps', 'dev-u-u-a', 'prefs')['prefs.json']).cli, 'after');
  assert.equal((await r.call('A', 'GET', `/prefs/${ A }`)).prefs.cli, 'restored');
  // The counts list the old place, whoever's it is (scope null).
  assert.equal((await r.prefsWrites.read(A, null)).prefs.cli, 'restored');
});

test('server.mjs: every reader of a default is the acting person\'s, the seed and its rollout are the workspace owner\'s, and the routes are where the page and the guide expect them', () => {
  // Readers.
  for (const route of [
    /\['GET', \/\^\\\/comment-style\$\/, async\(\) => defaultsOf\('comment-style'\), 'p'\],/,
    /\['GET', \/\^\\\/me\\\/agent-defaults\$\/, async\(\) => defaultsOf\('agent-defaults'\), 'p'\],/,
    /\['GET', \/\^\\\/actions\$\/, async\(\) => \(\{ actions: await defaultsOf\('actions'\) \}\), 'p'\],/,
    /\['GET', \/\^\\\/prompts\$\/, async\(\) => \(\{ prompts: await defaultsOf\('prompts'\) \}\), 'p'\],/,
    /commentStyleProblems\(String\(body\?\.body \|\| ''\), await defaultsOf\('comment-style'\), \{ review: !!body\?\.review \}\)/,
    /\['GET', \/\^\\\/skills\\\/\(\[a-z0-9-\]\+\)\$\/, async\(m\) => readSkill\(m\[1\], defaultsPerson\(\)\), 'p'\],/,
    /const person = defaultsPerson\(\);\n[\s\S]{0,400}skills: await listSkills\(person\), version: await seedVersion\(person\),/,
  ]) {
    assert.match(server, route);
  }
  // The prompts dev-api sends itself are those of the person they are for.
  const template = slice('templatePrompt');

  assert.match(template, /const person = workspace && workspaceOwnerOf\(workspace\) \? await workspacePersonOf\(workspace\) : defaultsPerson\(\);/);
  assert.equal((template.match(/actionsEditedBody\('[^']+'(?: : '[^']+')?, person\)/g) || []).length + (template.match(/actionsEditedBody\(template === 'review' \? 'full-review' : 'review-new-commits', person\)/g) || []).length, 4);
  assert.doesNotMatch(template, /promptOverrides\(|actionsEditedBody\('[^']+'\)/);
  // The seed: per workspace owner where a workspace is prepared, and per caller where a pod or a page asks.
  assert.match(server, /\['GET', \/\^\\\/agent-seed\$\/, async\(\) => agentSeed\(defaultsPerson\(\)\), 'w'\],/);
  assert.match(server, /\['GET', \/\^\\\/agent-seed\\\/version\$\/, async\(\) => \(\{ version: await seedVersion\(defaultsPerson\(\)\) \}\), 'w'\],/);
  assert.match(server, /\['GET', \/\^\\\/agent-seed\\\/rollout\$\/, async\(\) => seedRolloutAnswer\(String\(defaultsPerson\(\)\?\.owner \|\| ''\)\), 'p'\],/);
  assert.match(slice('wsPrepare'), /seedMark\(await seedVersion\(await workspacePersonOf\(workspace\)\), ctx, workspace\)/);
  assert.match(slice('wsPrepareOnce'), /seedMark\(await seedVersion\(await workspacePersonOf\(name\)\), /);
  assert.doesNotMatch(server, /seedVersion\(\)/, 'no version is nobody\'s by accident');
  // The layout's topic, and the old routes kept as everyone's.
  assert.match(server, /\[\/\^\\\/prefs\\\/\[a-z0-9\]\[a-z0-9\.-\]\{0,200\}\\\/layout\$\/, 5_000\],/);
  for (const p of ['comment-style']) {
    assert.match(server, new RegExp(`\\['PUT', \\/\\^\\\\\\/${ p }\\$\\/, [^\\n]+, 'a:defaults'\\],`), p);
  }
  for (const [head, cls] of [
    ["  ['PUT', /^\\/actions$/, ", 'a:defaults'],
    ["  ['PUT', /^\\/prompts\\/([A-Za-z0-9-]+)$/, ", 'a'],
    ["  ['DELETE', /^\\/prompts\\/([A-Za-z0-9-]+)$/, ", 'a'],
    ["  ['PUT', /^\\/skills\\/([a-z0-9-]+)$/, ", 'a:defaults'],
  ]) {
    const at = server.indexOf(head);

    assert.ok(at > 0, head);
    assert.ok(server.indexOf(`'${ cls }'],\n`, at) < server.indexOf('\n  [', at + 1), `${ head }: class ${ cls }`);
  }
});
