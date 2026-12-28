// Unit tests for Live Hooks Phase 4 Builder A (LH4.0, LH4.1).
// Covers:
// - LH4.0: hooksEnabled cluster setting (default true, D2), standard-user `/me/hooks*` & `/hooks/*` access,
//   private workspace `h-hooks-*` (W-11), cross-user isolation (S-1, S-2), rate limit (S-10), and `GET /people/hooks-summary` (S-6).
// - LH4.1: admin per-person inspection (`GET /people/:id/hooks`, zero source/error leak, S-6),
//   admin disable/enable one or all hooks with required reason (`400` if blank), D10 lock (`403` on user re-enable,
//   user edit saves while staying off), `dev-u-<uid>/hooks-admin` ConfigMap & owner notices (S-12),
//   `ui-aggregator-api` allowlist, and service bundle size budgets.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { DEV_SETTINGS_KEYS, devSettingsFrom } from '../dev-settings.mjs';
import {
  HOOKS_STORE_ADMIN_CM_NAME,
  HOOKS_STORE_ADMIN_KIND_VALUE,
  HOOKS_STORE_KIND_LABEL,
  HOOKS_STORE_MAX_NOTICES,
  hooksStoreCreate,
  hooksStoreRequireAdmin,
  hooksStoreRequireCaller,
} from '../dev-api/hooks-store.mjs';
import { uiAggDevApiAllowed } from '../ui-aggregator-api/dev-api-writes.mjs';
import { personRoute } from '../admin-hold.mjs';
import { devApiAsSent } from './dev-api-shipped.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const PKG = path.join(here, '..');

/** In-memory Kubernetes ConfigMap fake scoped by namespace + name. */
function makeFakeK8s() {
  const store = new Map();
  let rv = 1;

  const k8s = async(urlPath, init = {}) => {
    const method = (init.method || 'GET').toUpperCase();
    const [pathname, query = ''] = urlPath.split('?');
    const listMatch = /^\/api\/v1\/namespaces\/([^/]+)\/configmaps$/.exec(pathname);
    const itemMatch = /^\/api\/v1\/namespaces\/([^/]+)\/configmaps\/([^/]+)$/.exec(pathname);

    if (listMatch) {
      const ns = listMatch[1];

      if (method === 'GET') {
        const params = new URLSearchParams(query);
        const sel = params.get('labelSelector') || '';
        const [lk, lv] = sel ? sel.split('=') : ['', ''];
        const items = [...store.values()].filter((cm) => cm.metadata.namespace === ns && (!lk || cm.metadata.labels?.[lk] === lv));

        return { items };
      }
      if (method === 'POST') {
        const body = JSON.parse(init.body);
        const key = `${ ns }/${ body.metadata.name }`;

        if (store.has(key)) {
          throw Object.assign(new Error('AlreadyExists'), { status: 409 });
        }
        const saved = { ...body, metadata: { ...body.metadata, namespace: ns, resourceVersion: String(rv++) } };

        store.set(key, saved);

        return saved;
      }
    }
    if (itemMatch) {
      const [, ns, name] = itemMatch;
      const key = `${ ns }/${ name }`;

      if (method === 'GET') {
        if (!store.has(key)) {
          throw Object.assign(new Error('NotFound'), { status: 404 });
        }

        return store.get(key);
      }
      if (method === 'PUT') {
        if (!store.has(key)) {
          throw Object.assign(new Error('NotFound'), { status: 404 });
        }
        const body = JSON.parse(init.body);
        const saved = { ...body, metadata: { ...body.metadata, namespace: ns, resourceVersion: String(rv++) } };

        store.set(key, saved);

        return saved;
      }
      if (method === 'DELETE') {
        if (!store.has(key)) {
          throw Object.assign(new Error('NotFound'), { status: 404 });
        }
        store.delete(key);

        return { status: 'Success' };
      }
    }
    throw Object.assign(new Error(`Unexpected k8s call: ${ method } ${ urlPath }`), { status: 500 });
  };

  return { k8s, store };
}

// ── LH4.0: hooksEnabled setting & standard-user access ──────────────────────────────────────────

test('LH4.0: hooksEnabled defaults to true (D2), parses false, and DEV_HOOKS_ENABLED overrides ConfigMap', () => {
  assert.equal(DEV_SETTINGS_KEYS.hooksEnabled.env, 'DEV_HOOKS_ENABLED');
  assert.equal(devSettingsFrom().hooksEnabled, true);
  assert.equal(devSettingsFrom({}).hooksEnabled, true);
  assert.equal(devSettingsFrom({ hooksEnabled: 'true' }).hooksEnabled, true);
  assert.equal(devSettingsFrom({ hooksEnabled: 'false' }).hooksEnabled, false);
  assert.equal(devSettingsFrom({ hooksEnabled: 'FALSE' }).hooksEnabled, false);
  assert.equal(devSettingsFrom({ hooksEnabled: 'true' }, { DEV_HOOKS_ENABLED: 'false' }).hooksEnabled, false);
  assert.equal(devSettingsFrom({ hooksEnabled: 'false' }, { DEV_HOOKS_ENABLED: 'true' }).hooksEnabled, true);
});

test('LH4.0: standard user (admin: false) can CRUD, version, restore, report status, use storage, and sync workspace', async() => {
  const { k8s, store: cmStore } = makeFakeK8s();
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'lh-p4-stduser-'));
  let clock = 1_760_000_000_000;
  const userB = { admin: false, userId: 'u-g2f2f', owner: 'mu-b', name: 'User B' };

  try {
    const store = hooksStoreCreate({
      k8s,
      hooksRootFor: (p) => path.join(tmp, p.userId, 'hooks'),
      now:          () => (clock += 1000),
    });

    assert.equal(hooksStoreRequireCaller(userB).namespace, 'dev-u-u-g2f2f');
    assert.throws(() => hooksStoreRequireAdmin(userB), (e) => e.status === 403);

    const saved = await store.put(userB, 'my-page', {
      kind:   'page',
      title:  'User B Page',
      path:   'mu-b-only',
      source: '<template><UiEmpty title="Hi" /></template><script>export default {};</script>',
    });

    assert.equal(saved.version, 1);
    assert.ok(cmStore.has('dev-u-u-g2f2f/hook-my-page'));

    const listed = await store.list(userB);

    assert.equal(listed.hooks.length, 1);
    assert.equal(listed.adminOff, null);
    assert.deepEqual(listed.notices, []);

    await store.put(userB, 'my-page', {
      kind:   'page',
      title:  'User B Page v2',
      path:   'mu-b-only',
      source: '<template><UiEmpty title="Hi 2" /></template><script>export default {};</script>',
    });
    const versions = await store.versions(userB, 'my-page');

    assert.equal(versions.versions.length, 2);

    const restored = await store.restore(userB, 'my-page', 1);

    assert.equal(restored.version, 3);
    assert.equal(restored.meta.restoredFrom, 1);

    await store.reportStatus(userB, 'my-page', { state: 'ok', version: 3 });
    const summary = await store.statusSummary(userB);

    assert.equal(summary.counts.ok, 1);

    await store.storage(userB, 'my-page', { op: 'set', key: 'k1', value: 'v1' });
    assert.equal((await store.storage(userB, 'my-page', { op: 'get', key: 'k1' })).value, 'v1');

    const synced = await store.syncWorkspaceFiles(userB);

    assert.equal(synced.synced, 1);
    assert.equal(synced.guideWritten, true);

    await store.remove(userB, 'my-page');
    assert.equal((await store.list(userB)).hooks.length, 0);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('LH4.0: per-person isolation (S-1, S-2) and write rate limit (S-10) apply to standard users', async() => {
  const { k8s } = makeFakeK8s();
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'lh-p4-iso-'));
  const userA = { admin: true, userId: 'u-4xw7c', owner: 'mu-a', name: 'Admin A' };
  const userB = { admin: false, userId: 'u-g2f2f', owner: 'mu-b', name: 'User B' };

  try {
    const store = hooksStoreCreate({
      k8s,
      hooksRootFor: (p) => path.join(tmp, p.userId, 'hooks'),
      now:          () => 1_760_000_000_000,
      rateLimit:    3,
    });

    await store.put(userA, 'secret-a', { kind: 'module', source: 'export const x = "ONLY_A";' });
    assert.equal((await store.list(userB)).hooks.length, 0);
    await assert.rejects(() => store.get(userB, 'secret-a'), (e) => e.status === 404);

    await store.put(userB, 'm1', { kind: 'module', source: 'export const a = 1;' });
    await store.put(userB, 'm1', { kind: 'module', source: 'export const a = 2;' });
    await store.put(userB, 'm1', { kind: 'module', source: 'export const a = 3;' });
    await assert.rejects(() => store.put(userB, 'm1', { kind: 'module', source: 'export const a = 4;' }), (e) => e.status === 429);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('LH4.0: server wires /me/hooks* & /hooks/* as p:me and WATCHABLE includes /settings and /me/hooks*', () => {
  const serverSrc = fs.readFileSync(path.join(PKG, 'dev-api', 'server.mjs'), 'utf8');

  for (const snippet of [
    "['GET', /^\\/me\\/hooks$/, async(m, url, body, req) => hooksStore.list(await hooksCallerOf(req)), 'p:me']",
    "['POST', /^\\/me\\/hooks\\/workspace$/, async(m, url, body, req) => hooksWorkspaceOpen(req, body || {}), 'p:me']",
    "['GET', /^\\/people\\/hooks-summary$/, async(m, url, body, req) => hooksAdminSummaryNow(req), 'a']",
    '[/^\\/settings$/, 30_000]',
    '[/^\\/me\\/hooks$/, 15_000]',
    '[/^\\/me\\/hooks\\/status$/, 15_000]',
  ]) {
    assert.ok(serverSrc.includes(snippet), `server.mjs contains ${ snippet }`);
  }
  assert.ok(!serverSrc.includes("hubPublish(['/me/hooks/status'])"), 'broken array hubPublish call is removed');
});

test('LH4.0: adminSummary returns counts only for admins and rejects standard users with 403 (S-6)', async() => {
  const { k8s } = makeFakeK8s();
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'lh-p4-summary-'));
  const admin = { admin: true, userId: 'u-4xw7c', owner: 'mu-a', name: 'Admin A' };
  const userB = { admin: false, userId: 'u-g2f2f', owner: 'mu-b', name: 'User B' };

  try {
    const store = hooksStoreCreate({ k8s, hooksRootFor: (p) => path.join(tmp, p.userId, 'hooks') });

    await store.put(userB, 'h1', { kind: 'module', source: 'export const a = "CANARY_SUM";' });
    await store.put(userB, 'h2', { kind: 'module', source: 'export const b = 2;' });
    await assert.rejects(() => store.adminSummary(userB, ['u-g2f2f', 'u-4xw7c']), (e) => e.status === 403);

    const summary = await store.adminSummary(admin, ['u-g2f2f', 'u-4xw7c', 'u-g2f2f']);

    assert.deepEqual(summary, { peopleWithHooks: 1, totalHooks: 2 });
    assert.ok(!JSON.stringify(summary).includes('CANARY_SUM'));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

// ── LH4.1: Admin per-person inspection (S-6), disable/enable, D10 lock & notices (S-12) ─────────

test('LH4.1: adminListForPerson returns metadata ONLY and never leaks source or error text (S-6)', async() => {
  const { k8s } = makeFakeK8s();
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'lh-p4-s6-'));
  const admin = { admin: true, userId: 'u-4xw7c', owner: 'mu-a', name: 'Admin A' };
  const userB = { admin: false, userId: 'u-g2f2f', owner: 'mu-b', name: 'User B' };

  try {
    const store = hooksStoreCreate({ k8s, hooksRootFor: (p) => path.join(tmp, p.userId, 'hooks') });

    await store.put(userB, 'my-work', {
      kind:   'page',
      title:  'Custom My Work',
      path:   'my-work',
      source: '<template><UiEmpty title="CANARY_SRC_P4" /></template><script>export default {};</script>',
    });
    await store.put(userB, 'broken', {
      kind:   'module',
      title:  'Broken Helper',
      source: 'export const secret = "CANARY_SRC_MOD";',
    });
    await store.reportStatus(userB, 'broken', {
      state:   'runtime-error',
      version: 1,
      error:   'ReferenceError: CANARY_ERR_P4 is not defined',
      line:    42,
    });

    await assert.rejects(() => store.adminListForPerson(userB, 'u-g2f2f'), (e) => e.status === 403);

    const view = await store.adminListForPerson(admin, 'u-g2f2f');
    const serialized = JSON.stringify(view);

    assert.equal(view.userId, 'u-g2f2f');
    assert.equal(view.total, 2);
    assert.equal(view.failing, 1);
    assert.equal(view.adminDisabledCount, 0);
    assert.equal(view.allDisabled, false);
    assert.deepEqual(
      view.hooks.map((h) => ({ id: h.id, title: h.title, kind: h.kind, state: h.state })),
      [
        { id: 'broken', title: 'Broken Helper', kind: 'module', state: 'failing' },
        { id: 'my-work', title: 'Custom My Work', kind: 'page', state: 'on' },
      ],
    );
    for (const h of view.hooks) {
      assert.equal('source' in h, false);
      assert.equal('error' in h, false);
      assert.equal('line' in h, false);
      assert.equal('versions' in h, false);
      assert.equal('storage' in h, false);
    }

    // A tab reports a failure and never a success, so a newer version is no longer the one that failed.
    await store.put(userB, 'broken', { kind: 'module', title: 'Fixed Helper', source: 'export const secret = 1;' });
    assert.equal((await store.adminListForPerson(admin, 'u-g2f2f')).failing, 0);
    assert.deepEqual([(await store.get(userB, 'broken')).status, (await store.list(userB)).hooks.find((h) => h.id === 'broken').status], [null, null]);
    assert.ok(!serialized.includes('CANARY_SRC_P4'), 'never leaks page source canary');
    assert.ok(!serialized.includes('CANARY_SRC_MOD'), 'never leaks module source canary');
    assert.ok(!serialized.includes('CANARY_ERR_P4'), 'never leaks runtime error canary');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('LH4.1: admin disable-one enforces reason, D10 lock (403 on user enable, edit stays off), audit, and notices (S-12)', async() => {
  const { k8s, store: cmStore } = makeFakeK8s();
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'lh-p4-d10-'));
  let clock = 1_760_000_000_000;
  const admin = { admin: true, userId: 'u-4xw7c', owner: 'mu-a', name: 'Admin A' };
  const userB = { admin: false, userId: 'u-g2f2f', owner: 'mu-b', name: 'User B' };
  const audits = [];

  try {
    const store = hooksStoreCreate({
      k8s,
      hooksRootFor: (p) => path.join(tmp, p.userId, 'hooks'),
      now:          () => (clock += 1000),
    });

    await store.put(userB, 'my-work', {
      kind:   'page',
      title:  'Custom My Work',
      path:   'my-work',
      source: '<template><UiEmpty title="v1" /></template><script>export default {};</script>',
    });

    // Blank reason refused with 400.
    await assert.rejects(
      () => store.adminSetHookEnabled(admin, 'u-g2f2f', 'my-work', false, { reason: '   ' }),
      (e) => e.status === 400,
    );

    // Admin disables with reason.
    const offRes = await store.adminSetHookEnabled(admin, 'u-g2f2f', 'my-work', false, {
      reason: 'High API polling',
      audit:  (entry) => audits.push(entry),
    });

    assert.equal(offRes.ok, true);
    assert.equal(offRes.enabled, false);
    assert.equal(offRes.adminDisabled, true);
    assert.equal(audits.length, 1);
    assert.equal(audits[0].action, 'hooks-disable-one');
    assert.equal(audits[0].reason, 'High API polling');

    // D10: user trying to re-enable gets 403 with exact message.
    await assert.rejects(
      () => store.setEnabled(userB, 'my-work', true),
      (e) => e.status === 403 && e.message === 'Only an administrator can turn it back on.',
    );

    // D10: user can still edit and save source; hook stays adminDisabled & enabled=false.
    const edited = await store.put(userB, 'my-work', {
      kind:    'page',
      title:   'Custom My Work',
      path:    'my-work',
      enabled: true,
      source:  '<template><UiEmpty title="v2 fixed" /></template><script>export default {};</script>',
    });

    assert.equal(edited.version, 2);
    assert.equal(edited.meta.enabled, false);
    assert.equal(edited.meta.adminDisabled, true);
    assert.equal(edited.meta.adminDisabledReason, 'High API polling');
    assert.equal(edited.meta.adminDisabledBy, 'Admin A');

    // User's list includes the disable-one notice; hooks-admin ConfigMap uses distinct kind label.
    const adminCm = cmStore.get(`dev-u-u-g2f2f/${ HOOKS_STORE_ADMIN_CM_NAME }`);

    assert.equal(adminCm.metadata.labels[HOOKS_STORE_KIND_LABEL], HOOKS_STORE_ADMIN_KIND_VALUE);
    const listedOff = await store.list(userB);

    assert.equal(listedOff.hooks.length, 1);
    assert.equal(listedOff.notices.length, 1);
    assert.equal(listedOff.notices[0].action, 'disable-one');
    assert.equal(listedOff.notices[0].hookId, 'my-work');
    assert.equal(listedOff.notices[0].reason, 'High API polling');

    // Admin re-enable requires reason, clears lock, and appends enable-one notice.
    await assert.rejects(
      () => store.adminSetHookEnabled(admin, 'u-g2f2f', 'my-work', true, { reason: '' }),
      (e) => e.status === 400,
    );
    const onRes = await store.adminSetHookEnabled(admin, 'u-g2f2f', 'my-work', true, {
      reason: 'Fixed polling',
      audit:  (entry) => audits.push(entry),
    });

    assert.equal(onRes.enabled, true);
    assert.equal(onRes.adminDisabled, false);
    assert.equal(audits.length, 2);
    assert.equal(audits[1].action, 'hooks-enable-one');

    const listedOn = await store.list(userB);

    assert.equal(listedOn.hooks[0].enabled, true);
    assert.equal(listedOn.hooks[0].adminDisabled, undefined);
    assert.equal(listedOn.notices.length, 2);
    assert.equal(listedOn.notices[0].action, 'enable-one');
    assert.equal(listedOn.notices[0].reason, 'Fixed polling');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('LH4.1: admin disable-all & enable-all persist hooks-admin state, cap notices at 30, and clear cleanly (S-12)', async() => {
  const { k8s } = makeFakeK8s();
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'lh-p4-all-'));
  let clock = 1_760_000_000_000;
  const admin = { admin: true, userId: 'u-4xw7c', owner: 'mu-a', name: 'Admin A' };
  const userB = { admin: false, userId: 'u-g2f2f', owner: 'mu-b', name: 'User B' };

  try {
    const store = hooksStoreCreate({
      k8s,
      hooksRootFor: (p) => path.join(tmp, p.userId, 'hooks'),
      now:          () => (clock += 1000),
    });

    await store.put(userB, 'h1', { kind: 'module', source: 'export const x = 1;' });
    await assert.rejects(
      () => store.adminSetAllEnabled(admin, 'u-g2f2f', false, { reason: '' }),
      (e) => e.status === 400,
    );

    const allOff = await store.adminSetAllEnabled(admin, 'u-g2f2f', false, { reason: 'Maintenance' });

    assert.equal(allOff.allDisabled, true);

    const listedOff = await store.list(userB);

    assert.equal(listedOff.adminOff?.allDisabled, true);
    assert.equal(listedOff.adminOff?.by, 'Admin A');
    assert.equal(listedOff.adminOff?.reason, 'Maintenance');
    assert.equal(listedOff.notices[0].action, 'disable-all');

    const adminViewOff = await store.adminListForPerson(admin, 'u-g2f2f');

    assert.equal(adminViewOff.allDisabled, true);
    assert.equal(adminViewOff.hooks[0].state, 'off');

    const allOn = await store.adminSetAllEnabled(admin, 'u-g2f2f', true, { reason: 'Done' });

    assert.equal(allOn.allDisabled, false);
    const listedOn = await store.list(userB);

    assert.equal(listedOn.adminOff, null);
    assert.equal(listedOn.notices[0].action, 'enable-all');

    // Cap notices at HOOKS_STORE_MAX_NOTICES (30).
    for (let i = 0; i < HOOKS_STORE_MAX_NOTICES + 5; i++) {
      await store.adminSetAllEnabled(admin, 'u-g2f2f', i % 2 === 0, { reason: `Step ${ i }` });
    }
    const capped = await store.list(userB);

    assert.equal(capped.notices.length, HOOKS_STORE_MAX_NOTICES);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('LH4.1: ui-aggregator-api allowlists admin hook disable/enable routes and service bundles stay within budgets', () => {
  assert.equal(uiAggDevApiAllowed('POST', '/people/u-g2f2f/hooks/disable'), true);
  assert.equal(uiAggDevApiAllowed('POST', '/people/u-g2f2f/hooks/enable'), true);
  assert.equal(uiAggDevApiAllowed('POST', '/people/u-g2f2f/hooks/my-work/disable'), true);
  assert.equal(uiAggDevApiAllowed('POST', '/people/u-g2f2f/hooks/my-work/enable'), true);
  assert.equal(uiAggDevApiAllowed('DELETE', '/people/u-g2f2f/hooks/my-work/disable'), false);

  const devApiBytes = devApiAsSent();
  const uiAggGen = fs.readFileSync(path.join(PKG, 'ui-aggregator-api.generated.ts'), 'utf8');
  const uiAggSrc = JSON.parse(uiAggGen.slice(uiAggGen.indexOf('= "') + 2, uiAggGen.lastIndexOf('";') + 1));
  const uiAggAsSent = JSON.stringify({ 'server.mjs': uiAggSrc, version: '0.0.0' }).length;

  assert.ok(devApiBytes < 800_000, `dev-api asSent (${ devApiBytes }) < 800,000 soft line`);
  assert.ok(uiAggAsSent < 96_000, `ui-aggregator-api asSent (${ uiAggAsSent }) < 96,000 hard cap`);
});

test('N=70 Blocker 2 & Note A: admin-hold PERSON_ROUTES allows standard-user hook toggles/guide and hooksCallerOf resolves admin displayName', () => {
  // Blocker 2: standard-user hook routes pass client-side personRoute() hold check.
  for (const [method, route] of [
    ['GET', '/hooks/guide'],
    ['GET', '/hooks/stock/my-work'],
    ['POST', '/me/hooks/my-work/enable'],
    ['POST', '/me/hooks/my-work/disable'],
    ['POST', '/me/hooks/my-work/restore'],
    ['POST', '/me/hooks/my-work/revert'],
    ['POST', '/me/hooks/my-work/state'],
    ['POST', '/me/hooks/my-work/status'],
    ['POST', '/me/hooks/my-work/storage'],
  ]) {
    assert.equal(personRoute(method, route), true, `${ method } ${ route } must be in PERSON_ROUTES`);
  }
  assert.equal(personRoute('GET', '/people/hooks-summary'), false);
  assert.equal(personRoute('POST', '/people/u-g2f2f/hooks/disable'), false);
  assert.equal(personRoute('POST', '/people/u-g2f2f/hooks/my-work/disable'), false);

  // Note A: displayName takes precedence over raw owner id (`local---u-...`).
  assert.equal(
    hooksStoreRequireCaller({ admin: true, userId: 'u-4xw7c', owner: 'local---u-4xw7c', displayName: 'Test A' }).name,
    'Test A',
  );
  assert.equal(
    hooksStoreRequireCaller({ admin: true, userId: 'u-4xw7c', owner: 'local---u-4xw7c', username: 'mu-a' }).name,
    'mu-a',
  );
  const serverSrc = fs.readFileSync(path.join(PKG, 'dev-api/server.mjs'), 'utf8');

  assert.match(serverSrc, /async function hooksCallerOf\(req\)[\s\S]{0,600}?person\.displayName[\s\S]{0,200}?meNameOf\(userId\)/);
});
