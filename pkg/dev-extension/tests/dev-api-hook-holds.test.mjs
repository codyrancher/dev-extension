// An administrator's holds on a person's hooks. A hook runs only when three switches allow it: the person's own, an
// administrator's hold on that hook, and one on all of their hooks. Each administrator action sets or lifts its own hold
// and nothing else, so lifting one never turns on a hook the person turned off. A held tool does not start or renew, and
// holding it stops what runs, its data kept.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { hooksStoreCreate, hooksStoreToolHookOff } from '../dev-api/hooks-store.mjs';

const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const ADMIN = { admin: true, userId: 'u-admin1', owner: 'admin-d', name: 'Admin D' };
const PERSON = { admin: false, userId: 'u-person1', owner: 'person-a', name: 'Person A' };
const PAGE = '<template><UiEmpty title="hi" /></template><script>export default {};</script>';
const TOOL_YAML = [
  'kind: tool', 'apiVersion: 1', 'name: notebook', 'label: Notebook', 'what: A notebook.',
  'image: quay.io/jupyter/base-notebook:2026-11-01', 'port: 8888',
].join('\n');

/** ConfigMaps in memory, by namespace and name: what the store reads and writes. */
function fakeK8s(maps) {
  let rv = 1;
  const missing = () => Object.assign(new Error('NotFound'), { status: 404 });

  return async(url, init = {}) => {
    const method = (init.method || 'GET').toUpperCase();
    const [pathname] = url.split('?');
    const list = /^\/api\/v1\/namespaces\/([^/]+)\/configmaps$/.exec(pathname);
    const item = /^\/api\/v1\/namespaces\/([^/]+)\/configmaps\/([^/]+)$/.exec(pathname);

    if (list && method === 'GET') {
      return { items: [...maps.values()].filter((cm) => cm.metadata.namespace === list[1]) };
    }
    if (list && method === 'POST') {
      const body = JSON.parse(init.body);
      const saved = { ...body, metadata: { ...body.metadata, namespace: list[1], resourceVersion: String(rv++) } };

      maps.set(`${ list[1] }/${ body.metadata.name }`, saved);

      return saved;
    }
    if (item) {
      const key = `${ item[1] }/${ item[2] }`;

      if (method === 'GET') {
        if (!maps.has(key)) {
          throw missing();
        }

        return maps.get(key);
      }
      if (method === 'PUT') {
        if (!maps.has(key)) {
          throw missing();
        }
        const body = JSON.parse(init.body);
        const saved = { ...body, metadata: { ...body.metadata, namespace: item[1], resourceVersion: String(rv++) } };

        maps.set(key, saved);

        return saved;
      }
      if (method === 'DELETE') {
        maps.delete(key);

        return {};
      }
    }
    throw new Error(`unexpected ${ method } ${ url }`);
  };
}

/** A store over the fake, a scratch hooks root, and what it stopped and audited. */
function rig({ k8s = fakeK8s } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hooks-holds-'));
  let clock = 1_780_000_000_000;
  const maps = new Map();
  const stopped = [];
  const audits = [];
  const store = hooksStoreCreate({
    k8s:           k8s(maps),
    hooksRootFor:  (p) => path.join(dir, p.userId, 'hooks'),
    now:           () => (clock += 1000),
    onToolDeleted: async() => assert.fail('a hold deletes nothing: the tool\'s data disk stays'),
    onToolHeld:    async(person, toolKind) => {
      stopped.push(`${ person.userId }/${ toolKind }`);
    },
  });
  const hold = (id, reason = 'r') => store.adminSetHookEnabled(ADMIN, PERSON.userId, id, false, { reason, audit: (a) => audits.push(a) });
  const lift = (id, reason = 'fixed') => store.adminSetHookEnabled(ADMIN, PERSON.userId, id, true, { reason, audit: (a) => audits.push(a) });
  const all = (on, reason = 'maintenance') => store.adminSetAllEnabled(ADMIN, PERSON.userId, on, { reason, audit: (a) => audits.push(a) });
  const mine = async(id) => (await store.list(PERSON)).hooks.find((h) => h.id === id);
  const sheet = async(id) => (await store.adminListForPerson(ADMIN, PERSON.userId)).hooks.find((h) => h.id === id);

  /** A hook's stored meta changed under the store. */
  const edit = (name, change) => {
    const cm = [...maps.values()].find((m) => m.metadata.name === name);
    const meta = JSON.parse(cm.data['meta.json']);

    change(meta);
    cm.data['meta.json'] = JSON.stringify(meta);
  };

  return {
    store, stopped, audits, hold, lift, all, mine, sheet, edit, done: () => fs.rmSync(dir, { recursive: true, force: true }),
  };
}

test('a hook the person turned off stays off when a hold on it is lifted, and reads as theirs', async() => {
  const r = rig();

  try {
    await r.store.put(PERSON, 'h', { kind: 'page', title: 'H', path: 'h', source: PAGE });
    await r.store.setEnabled(PERSON, 'h', false);
    await r.hold('h', 'r');
    const lifted = await r.lift('h');

    assert.deepEqual([lifted.enabled, lifted.staysOff], [false, 'own']);
    assert.deepEqual([(await r.mine('h')).enabled, (await r.mine('h')).adminDisabled], [false, undefined]);
    assert.deepEqual([(await r.sheet('h')).state, (await r.sheet('h')).adminDisabled], ['off', false], 'off by the person on the sheet');
    assert.equal((await r.store.list(PERSON)).notices[0].staysOff, lifted.staysOff, 'and their notice says so');
    assert.deepEqual(r.audits.map((a) => a.action), ['hooks-disable-one', 'hooks-enable-one']);
  } finally {
    r.done();
  }
});

test('a hook that was on runs again once its hold is lifted', async() => {
  const r = rig();

  try {
    await r.store.put(PERSON, 'h', { kind: 'page', title: 'H', path: 'h', source: PAGE });
    await r.hold('h');
    assert.deepEqual([(await r.mine('h')).enabled, (await r.mine('h')).adminDisabled], [false, true], 'off while it is held, for whoever reads `enabled` alone');
    const lifted = await r.lift('h');

    assert.deepEqual([lifted.enabled, lifted.staysOff], [true, undefined]);
    assert.deepEqual([(await r.mine('h')).enabled, (await r.mine('h')).adminDisabled], [true, undefined]);
  } finally {
    r.done();
  }
});

test('while held the person may edit it, or turn it off for good, but not on', async() => {
  const r = rig();
  const save = (id, title) => r.store.put(PERSON, id, { kind: 'page', title: id, path: id, enabled: false, source: PAGE.replace('hi', title) });

  try {
    await r.store.put(PERSON, 'h', { kind: 'page', title: 'H', path: 'h', source: PAGE });
    await r.store.put(PERSON, 'g', { kind: 'page', title: 'G', path: 'g', source: PAGE });
    await r.hold('h');
    await r.hold('g');
    await assert.rejects(() => r.store.setEnabled(PERSON, 'h', true), (e) => e.status === 403 && e.message === 'Only an administrator can turn it back on.');
    const edited = await save('h', 'v2');

    assert.deepEqual([edited.meta.enabled, edited.meta.adminDisabled, edited.meta.adminDisabledReason], [false, true, 'r'], 'an edit keeps the hold');
    await save('g', 'v2');
    await r.store.setEnabled(PERSON, 'g', false);
    await r.hold('g', 'another reason');
    await r.lift('h');
    await r.lift('g');
    assert.equal((await r.mine('h')).enabled, true, 'a page that saves what it was shown (off, held) did not turn it off for good');
    assert.equal((await r.mine('g')).enabled, false, 'its own Turn off did');
  } finally {
    r.done();
  }
});

test('a version saved while the hook was held restores as the person had it, not as the hold left it', async() => {
  const r = rig();

  try {
    await r.store.put(PERSON, 'h', { kind: 'page', title: 'H', path: 'h', source: PAGE });
    await r.hold('h');
    await r.store.put(PERSON, 'h', { kind: 'page', title: 'H', path: 'h', source: PAGE.replace('hi', 'v2') });
    await r.lift('h');
    await r.store.put(PERSON, 'h', { kind: 'page', title: 'H', path: 'h', source: PAGE.replace('hi', 'v3') });
    assert.equal((await r.store.restore(PERSON, 'h', 2)).meta.enabled, true);
  } finally {
    r.done();
  }
});

test('a hold set by an earlier release, which kept no switch, turns the hook on when lifted, as it did there', async() => {
  const r = rig();

  try {
    await r.store.put(PERSON, 'h', { kind: 'page', title: 'H', path: 'h', source: PAGE });
    await r.hold('h');
    r.edit('hook-h', (meta) => delete meta.ownEnabled);
    assert.equal((await r.lift('h')).enabled, true);
  } finally {
    r.done();
  }
});

test('"all back on" lifts only the all-hold; a hook held on its own stays held, with its reason', async() => {
  const r = rig();

  try {
    await r.store.put(PERSON, 'h1', { kind: 'page', title: 'H1', path: 'h1', source: PAGE });
    await r.store.put(PERSON, 'h2', { kind: 'page', title: 'H2', path: 'h2', source: PAGE });
    await r.hold('h1', 'polls too often');
    await r.all(false);
    await r.all(true);
    const listed = await r.store.list(PERSON);
    const h1 = listed.hooks.find((h) => h.id === 'h1');

    assert.deepEqual([h1.adminDisabled, h1.adminDisabledReason], [true, 'polls too often']);
    assert.deepEqual([listed.hooks.find((h) => h.id === 'h2').enabled, listed.adminOff], [true, null]);
    assert.equal(r.audits.length, 3, 'one audit record per action');
  } finally {
    r.done();
  }
});

test('lifting a hold that would put two chat hooks on one sigil leaves the lifted one off, and says it stays off', async() => {
  const r = rig();
  const chat = (title, enabled) => ({
    kind: 'chat', title, sigil: 'deploy', enabled, source: PAGE,
  });

  try {
    await r.store.put(PERSON, 'c1', chat('C1', true));
    await r.store.put(PERSON, 'c2', chat('C2', false));
    await r.hold('c1');
    await r.store.setEnabled(PERSON, 'c2', true);
    const lifted = await r.lift('c1');

    assert.deepEqual([lifted.enabled, lifted.staysOff], [false, 'sigil']);
    assert.deepEqual([(await r.mine('c1')).enabled, (await r.mine('c2')).enabled], [false, true]);
    assert.equal((await r.store.list(PERSON)).notices[0].staysOff, lifted.staysOff, 'and their notice says so');
  } finally {
    r.done();
  }
});

test('a held hook, or one turned off, with the sigil does not keep a lifted one off', async() => {
  const r = rig();
  const chat = (title, enabled) => ({
    kind: 'chat', title, sigil: 'deploy', enabled, source: PAGE,
  });

  try {
    await r.store.put(PERSON, 'c1', chat('C1', true));
    await r.hold('c1');
    await r.store.put(PERSON, 'c2', chat('C2', true));
    await r.hold('c2');
    await r.store.put(PERSON, 'c3', chat('C3', false));
    const lifted = await r.lift('c1');

    assert.deepEqual([lifted.enabled, lifted.staysOff], [true, undefined]);
    const second = await r.lift('c2');

    assert.deepEqual([second.enabled, second.staysOff], [false, 'sigil'], 'and then it is the other one that stays off');
  } finally {
    r.done();
  }
});

test('lifting a hold that is not there answers 409, and audits nothing', async() => {
  const r = rig();

  try {
    await r.store.put(PERSON, 'h', { kind: 'page', title: 'H', path: 'h', source: PAGE });
    await r.store.setEnabled(PERSON, 'h', false);
    await assert.rejects(() => r.lift('h'), (e) => e.status === 409);
    assert.deepEqual([(await r.mine('h')).enabled, r.audits.length], [false, 0]);
  } finally {
    r.done();
  }
});

test('a tool hook says why it may not run, with the reason, and a hold stops what runs; a lift starts nothing', async() => {
  const r = rig();
  const off = async() => (await r.store.listToolHooks(PERSON.userId)).find((h) => h.id === 'nb').off;

  try {
    await r.store.put(PERSON, 'nb', { kind: 'tool', source: TOOL_YAML });
    await r.store.put(PERSON, 'pg', { kind: 'page', title: 'P', path: 'p', source: PAGE });
    assert.equal(await off(), '');
    await r.all(false, 'maintenance');
    assert.equal(await off(), 'An administrator turned off all of your hooks: maintenance');
    assert.deepEqual(r.stopped, ['u-person1/u-notebook'], 'the all-hold stops the running tool, and only tools');
    await r.all(true);
    assert.equal(await off(), '');
    await r.hold('nb', 'too big');
    assert.equal(await off(), 'An administrator turned off "Notebook": too big');
    assert.deepEqual(r.stopped, ['u-person1/u-notebook', 'u-person1/u-notebook'], 'a hold on the tool stops it too');
    await r.lift('nb');
    assert.equal(await off(), '');
    assert.equal(r.stopped.length, 2, 'lifting a hold starts nothing, and stops nothing');
    await r.store.setEnabled(PERSON, 'nb', false);
    assert.equal(await off(), 'Tool hook "Notebook" is turned off.');
  } finally {
    r.done();
  }
});

test('hooksStoreToolHookOff: the all-hold first, then the hook\'s hold, then the person\'s own switch', () => {
  const meta = { title: 'T', enabled: false, adminDisabled: true, adminDisabledReason: 'one' };

  assert.match(hooksStoreToolHookOff(meta, { allDisabled: true, reason: 'all' }), /all of your hooks: all/);
  assert.match(hooksStoreToolHookOff(meta, { allDisabled: false }), /"T": one/);
  assert.match(hooksStoreToolHookOff({ title: 'T', enabled: false }, {}), /is turned off/);
  assert.equal(hooksStoreToolHookOff({ title: 'T' }, {}), '');
});

/**
 * One of dev-api's functions, as written in server.mjs, over stand-ins for the names it reads. Only what a test
 * reaches needs one; everything else is the global it would be anyway.
 */
function serverFunction(name, scope) {
  const src = fs.readFileSync(path.join(PKG, 'dev-api', 'server.mjs'), 'utf8');
  const text = (fn) => {
    const start = src.search(new RegExp(`(async )?function ${ fn }\\(`));

    assert.ok(start >= 0, `${ fn } is in server.mjs`);

    return src.slice(start, src.indexOf('\n}\n', start) + 2);
  };
  const helpers = ['userToolToStart', 'toolNamespacesNow', 'userToolWithinLimit', 'userToolRow', 'personalToolOf'];

  return new Function('scope', `with (scope) { ${ helpers.map(text).join('\n') }\nreturn (${ text(name) }); }`)(new Proxy(scope, { has: (t, k) => k in t }));
}

const PAST = 'past the hook check';
const failure = (status, message) => Object.assign(new Error(message), { status });

function toolScope(hook, { renew = false, asked = [] } = {}) {
  return {
    failure,
    userToolIsKind:            (k) => k.startsWith('u-'),
    userToolRequireOwner:      async() => ({ inst: { metadata: { uid: 'i' } }, caller: { userId: 'u-caller', owner: 'caller' } }),
    hooksCallerOf:             async() => ({ userId: 'u-caller', owner: 'caller' }),
    hooksStoreRequireCaller:   () => {},
    userToolAllowedForCaller:  () => ({ allowed: true }),
    hooksStore:                { listToolHooks: async(uid) => (asked.push(uid), hook ? [hook] : []) },
    // Past the hook check a start validates the YAML next, and a renew reads the settings next.
    hooksValidateToolYaml:     () => ({ ok: false, errors: [PAST] }),
    devSettingsRefresh:        async() => {
      if (renew) {
        throw new Error(PAST);
      }

      return {};
    },
    userToolPersonalNamespace: (uid, kind) => `dev-${ uid }-${ kind }`,
    toolNs:                    (ws, kind) => `dev-${ ws }-${ kind }`,
    USER_TOOL_OWNER_UID_LABEL: 'dev.rancher.io/owner-uid',
    k8s:                       async(p) => (p === '/api/v1/namespaces/dev-ws-a-u-nb' ? { metadata: { labels: { 'dev.rancher.io/owner-uid': 'u-owner' } } } : null),
  };
}

test('both starts and the renew answer 403 with the hold\'s words, and go on when the hook may run', async() => {
  const why = 'An administrator turned off all of your hooks: maintenance';
  const hook = (scope, off) => ({ id: 'nb', meta: { toolKind: 'u-nb', title: 'NB', scope }, off });
  const calls = [
    ['startUserTool', 'workspace', (fn) => fn('ws-a', 'u-nb', {}, {})],
    ['startPersonalTool', 'personal', (fn) => fn('u-nb', {})],
    ['renewTool', 'workspace', (fn) => fn('ws-a', 'u-nb', 60, {})],
  ];

  for (const [name, scope, call] of calls) {
    const renew = name === 'renewTool';

    await assert.rejects(() => call(serverFunction(name, toolScope(hook(scope, why), { renew }))), (e) => e.status === 403 && e.message === why, `${ name } refuses a held hook`);
    await assert.rejects(() => call(serverFunction(name, toolScope(hook(scope, ''), { renew }))), (e) => e.message === PAST, `${ name } goes on when the hook may run`);
  }
  const asked = [];

  await assert.rejects(() => serverFunction('renewTool', toolScope(null, { renew: true, asked }))('ws-a', 'u-nb', 60, {}), (e) => e.message === PAST);
  assert.deepEqual(asked, ['u-owner'], 'renew reads the tool owner\'s hooks, by the namespace label');
});

test('a workspace\'s tool list says a held tool is off', async() => {
  const listed = async(off) => {
    const list = serverFunction('userToolsForWorkspace', {
      kubeList:                () => ({ items: [] }),
      k8s:                     async() => ({ items: [] }),
      LABEL_TOOL:              'dev.rancher.io/tool',
      LABEL_TOOL_OF:           'dev.rancher.io/tool-of',
      USER_TOOL_LABEL:         'dev.rancher.io/user-tool',
      userToolIsKind:          (k) => String(k || '').startsWith('u-'),
      people:                  { byOwner: async() => ({ userId: 'u-owner' }) },
      personIdOf:              () => '',
      hooksStore:              { listToolHooks: async() => [{ id: 'nb', meta: { toolKind: 'u-nb', title: 'NB' }, off }] },
      podTool:                 async(ws, kind) => ({ kind, running: false }),
    });

    return (await list('ws-a', { metadata: { labels: { 'dev.rancher.io/owner': 'owner-a' } } }, 'owner', {})).find((t) => t.kind === 'u-nb')?.enabled;
  };

  assert.equal(await listed('An administrator turned off "NB": too big'), false);
  assert.equal(await listed(''), true);
});

test('the person\'s tool list says a held tool is off', async() => {
  const listed = async(off) => {
    const list = serverFunction('userToolsForPerson', {
      hooksCallerOf:               async() => ({ userId: 'u-caller' }),
      hooksStoreRequireCaller:     () => {},
      hooksStore:                  { listToolHooks: async() => [{ id: 'nb', meta: { toolKind: 'u-nb', scope: 'personal', title: 'NB' }, off }] },
      kubeList:                    () => ({ items: [] }),
      k8s:                         async() => ({ items: [] }),
      LABEL_TOOL:                  'dev.rancher.io/tool',
      USER_TOOL_OWNER_UID_LABEL:   'dev.rancher.io/owner-uid',
      userToolPersonalNamespace:   (uid, kind) => `${ uid }-${ kind }`,
      userToolIsPersonalNamespace: () => false,
      podTool:                     async(ws, kind) => ({ kind, running: false }),
    });

    return (await list({})).tools.find((t) => t.kind === 'u-nb')?.enabled;
  };

  assert.equal(await listed('An administrator turned off all of your hooks: maintenance'), false);
  assert.equal(await listed(''), true);
});

test('holding a tool deletes a workspace\'s and scales a personal one to zero: its namespace gone, the next Start would empty its data', async() => {
  const calls = [];
  const held = serverFunction('userToolHeld', {
    userToolRunningListForUser: async() => [
      { toolKind: 'u-nb', workspace: 'ws-a', personal: false, namespace: 'dev-ws-a-u-nb' },
      { toolKind: 'u-nb', workspace: 'me', personal: true, namespace: 'dev-u-x-u-nb' },
      { toolKind: 'u-other', workspace: 'me', personal: true, namespace: 'dev-u-x-u-other' },
    ],
    stopTool:   async(ws, kind) => calls.push(`stop ${ ws }/${ kind }`),
    toolsMoved: () => {},
    k8s:        async(p, init) => calls.push(`${ init.method } ${ p } ${ init.body }`),
  });

  await held({ userId: 'u-x' }, 'u-nb');
  assert.deepEqual(calls, ['stop ws-a/u-nb', 'PATCH /apis/apps/v1/namespaces/dev-u-x-u-nb/deployments/dev-u-x-u-nb {"spec":{"replicas":0}}']);

  // The hold stands though what runs could not be listed, and the log says a tool of it may still run.
  const said = [];

  await serverFunction('userToolHeld', {
    userToolRunningListForUser: serverFunction('userToolRunningListForUser', { kubeList: () => null, LABEL_TOOL: 'tool', k8s: async() => Promise.reject(new Error('no answer')) }),
    console:                    { error: (...a) => said.push(a.join(' ')) },
  })({ userId: 'u-x' }, 'u-nb');
  assert.deepEqual(said, ['[dev-api] u-nb is held, and what runs of it could not be listed: no answer']);

  const podTool = (replicas) => serverFunction('podTool', {
    userToolIsKind:              () => true,
    userToolIsPersonalNamespace: () => true,
    USER_TOOL_LABEL:             'l',
    TOOL_PORTS:                  {},
    TOOL_SCHEMES:                {},
    TOOL_EXEC_CONTAINERS:        {},
    TOOL_DRIVE_PORTS:            {},
    USER_TOOL_PORT_ANNOTATION:   'p',
    USER_TOOL_SCHEME_ANNOTATION: 's',
    USER_TOOL_LABEL_ANNOTATION:  'n',
    USER_TOOL_OWNER_UID_LABEL:   'u',
    USER_TOOL_OWNER_LABEL:       'o',
    LEASE_ANNOTATION:            'e',
    LEASE_MINUTES_ANNOTATION:    'm',
    podTrouble:                  () => '',
    personPodUnplaced:           () => null,
    k8s:                         async(p) => (p.includes('/deployments/') ? { spec: { replicas } } : p.endsWith('/pods') ? { items: [] } : { metadata: { labels: {}, annotations: {} } }),
  })('', 'u-nb', true, 'dev-u-x-u-nb');

  assert.equal((await podTool(0)).running, false, 'and it is listed as one to start');
  assert.equal((await podTool(1)).running, true);
});

test('a notice dismissed while a tool is being held does not undo the hold: the notice is written again, and the tool stops', async() => {
  let refusals = 0;
  const r = rig({
    k8s: (maps) => {
      const real = fakeK8s(maps);

      return async(url, init = {}) => {
        if (init.method === 'PUT' && refusals > 0 && 'state.json' in (JSON.parse(init.body).data || {})) {
          refusals--;
          throw Object.assign(new Error('the object has been modified'), { status: 409 });
        }

        return real(url, init);
      };
    },
  });

  try {
    await r.store.put(PERSON, 'notebook', { kind: 'tool', title: 'Notebook', source: TOOL_YAML });
    await r.all(true, 'welcome');
    refusals = 1;
    await r.hold('notebook', 'too much memory');
    assert.equal(refusals, 0);
    assert.deepEqual(r.stopped, ['u-person1/u-notebook']);
    assert.deepEqual(r.audits.map((a) => a.action), ['hooks-enable-all', 'hooks-disable-one']);
    const { notices } = await r.store.list(PERSON);

    assert.deepEqual(notices.map((n) => [n.action, n.reason]), [['disable-one', 'too much memory'], ['enable-all', 'welcome']]);
  } finally {
    r.done?.();
  }
});
