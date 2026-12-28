// Unit tests for Live Hooks Phase 2 Builder A (LH2.0, LH2.1, LH2.2).
// Covers:
// - LH2.0: shared hook validator, HOOKS.md guide, and dev-api soft-line bump (700,000 -> 760,000)
// - LH2.1: admin-only `/me/hooks*` store, ConfigMaps in `dev-u-<uid>`, 10-version history + `last-working.json`
//   beyond 10 (F-8), status isolated from ConfigMaps, 60/min rate limit (S-10), KV storage, and `person-reader` watch RBAC
// - LH2.2: private `hooks` workspace (`h-hooks-*`, `dev.rancher.io/kind: private-workspace`, excluded from sharing)
//   and `hooks` CLI in seed (`hooks-cli.mjs`, boot hash `19c4e946b44b0aed` unchanged).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  HOOKS_VALIDATE_KINDS,
  HOOKS_VALIDATE_MAX_FILE_BYTES,
  HOOKS_VALIDATE_MAX_TOTAL_BYTES,
  hooksValidateId,
  hooksValidatePath,
  hooksValidateApiVersion,
  hooksValidateImports,
  hooksValidateSfc,
  hooksValidateManifest,
  hooksValidateHook,
} from '../dev-api/hooks-validate.mjs';
import {
  HOOKS_GUIDE_VERSION,
  hooksGuideMarkdown,
  hooksGuideStock,
} from '../dev-api/hooks-guide.mjs';
import {
  HOOKS_STORE_KIND_LABEL,
  HOOKS_STORE_KIND_VALUE,
  HOOKS_STORE_ID_LABEL,
  HOOKS_STORE_HOOK_KIND_LABEL,
  hooksStoreCreate,
  hooksStoreRequireAdmin,
} from '../dev-api/hooks-store.mjs';
import { personNamespaceObjects } from '../dev-api/person-namespace.mjs';
import {
  PRIVATE_WORKSPACE_KIND,
  PRIVATE_WORKSPACE_HOOKS,
  privateWorkspaceBody,
  privateWorkspaceOwnsId,
} from '../dev-api/private-workspaces.mjs';
import { hooksCliRun } from '../seed/hooks-cli.mjs';
import { devApiAsSent } from './dev-api-shipped.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const PKG = path.join(here, '..');

/** In-memory Kubernetes ConfigMap fake scoped by URL path. */
function makeFakeK8s() {
  const store = new Map();
  let rv = 1;
  const calls = [];

  const k8s = async(urlPath, init = {}) => {
    const method = (init.method || 'GET').toUpperCase();

    calls.push({ method, path: urlPath });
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

  return { k8s, store, calls };
}

// ── LH2.0: Soft-line bump, validator, and HOOKS.md guide ────────────────────────────────────────

test('LH2.0: dev-api soft line is bumped to 800,000 and dev-api asSent stays well under it', () => {
  const pins = ['livedev-phase0b', 'livedev-phase1', 'livedev-phase3', 'livedev-phase5a', 'livedev-phase5b', 'livedev-phase5c', 'refactor-step21'];

  for (const pin of pins) {
    const src = fs.readFileSync(path.join(here, `${ pin }.test.mjs`), 'utf8');

    assert.ok(src.includes('assert.ok(devApiAsSent() < 800_000,'), `${ pin } enforces 800_000`);
  }
  assert.ok(devApiAsSent() < 800_000, `dev-api asSent (${ devApiAsSent() }) < 800,000`);
});

test('LH2.0 validator: validates id, kind, protected paths, apiVersion, SFC rules, imports, and size caps', () => {
  assert.deepEqual(HOOKS_VALIDATE_KINDS, ['nav', 'page', 'module', 'tool', 'chat', 'widget']);
  assert.equal(hooksValidateId('my-work').ok, true);
  assert.equal(hooksValidateId('Bad_Id').ok, false);
  assert.equal(hooksValidateId('').ok, false);

  assert.equal(hooksValidatePath('/reports/daily/').ok, true);
  assert.equal(hooksValidatePath('/reports/daily/').path, 'reports/daily');
  assert.equal(hooksValidatePath('hooks').ok, false);
  assert.equal(hooksValidatePath('hooks/reports').ok, false);
  assert.equal(hooksValidatePath('setup').ok, false);
  assert.equal(hooksValidatePath('setup/step').ok, false);
  assert.equal(hooksValidatePath('../escape').ok, false);

  assert.equal(hooksValidateApiVersion(1).ok, true);
  assert.equal(hooksValidateApiVersion('1.0').ok, true);
  assert.equal(hooksValidateApiVersion(2).ok, false);

  assert.equal(hooksValidateManifest({ id: 'tool-x', kind: 'tool' }).ok, true);
  assert.equal(hooksValidateManifest({ id: 'bad-k', kind: 'unknown' }).ok, false);
  assert.equal(hooksValidateManifest({ id: 'p1', kind: 'page', path: 'reports', title: '' }).ok, false);
  assert.equal(hooksValidateManifest({ id: 'p1', kind: 'page', path: 'reports', title: 'Reports' }).ok, true);

  // SFC checks
  const goodSfc = '<template><div>Hi</div></template><script>import { ref } from "vue"; export default {};</script>';
  const setupSfc = '<template><div>Hi</div></template><script setup>const x = 1;</script>';
  const tsSfc = '<template><div>Hi</div></template><script lang="ts">export default {};</script>';

  assert.equal(hooksValidateSfc(goodSfc).ok, true);
  assert.equal(hooksValidateSfc(setupSfc).ok, false);
  assert.equal(hooksValidateSfc(tsSfc).ok, false);

  // Import allowlist + unstable detection
  const okImports = hooksValidateImports('import { ref } from "vue"; import { devApi } from "@workbench/hooks"; import fmt from "./format";');

  assert.equal(okImports.ok, true);
  assert.equal(okImports.unstable, false);

  const unstableImports = hooksValidateImports('import x from "@workbench/hooks/unstable/my-work";');

  assert.equal(unstableImports.ok, true);
  assert.equal(unstableImports.unstable, true);

  const badImports = hooksValidateImports('import _ from "lodash"; import fs from "node:fs";');

  assert.equal(badImports.ok, false);
  assert.equal(badImports.errors.length, 2);

  // Size caps
  const big = 'a'.repeat(HOOKS_VALIDATE_MAX_FILE_BYTES + 1);
  const bigRes = hooksValidateHook({ id: 'm1', kind: 'module', source: `export const s = "${ big }";` });

  assert.equal(bigRes.ok, false);
  assert.match(bigRes.errors.join('\n'), /per-hook limit/);

  const totalRes = hooksValidateHook({
    id:                 'm2',
    kind:               'module',
    source:             'export const ok = 1;',
    existingTotalBytes: HOOKS_VALIDATE_MAX_TOTAL_BYTES,
    previousBytes:      0,
  });

  assert.equal(totalRes.ok, false);
  assert.match(totalRes.errors.join('\n'), /per-user limit/);
});

test('LH2.0 guide: HOOKS.md documents surface v1.0 and stock route helper works', () => {
  assert.equal(HOOKS_GUIDE_VERSION, '1.1');
  const md = hooksGuideMarkdown();

  for (const token of ['`nav`', '`page`', '`module`', '`hooks`', '`setup`', '@workbench/hooks', 'back-to-rancher', 'hooks put']) {
    assert.ok(md.includes(token), `HOOKS.md mentions ${ token }`);
  }
  const stock = hooksGuideStock('my-work');

  assert.equal(stock.ok, true);
  assert.equal(stock.id, 'my-work');
  assert.match(stock.template, /<template>/);
  assert.equal(hooksGuideStock('does-not-exist').ok, false);
});

// ── LH2.1: Admin-only /me/hooks* store, ConfigMaps, versioning, rate limit, RBAC ────────────────

test('LH2.1: unauthenticated callers receive 401 on hooks store operations and non-admins receive 403 on admin operations', async() => {
  const { k8s } = makeFakeK8s();
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'lh-p2-nonadmin-'));

  try {
    const store = hooksStoreCreate({ k8s, hooksRootFor: () => tmp });
    const nonAdmin = { admin: false, userId: 'u-user1', owner: 'user1' };
    const anon = { admin: false, userId: '', owner: '' };

    assert.throws(() => hooksStoreRequireAdmin(nonAdmin), (e) => e.status === 403);
    for (const fn of [
      () => store.list(anon),
      () => store.get(anon, 'nav'),
      () => store.put(anon, 'nav', { kind: 'nav', source: 'export default () => ({});' }),
      () => store.remove(anon, 'nav'),
      () => store.setEnabled(anon, 'nav', false),
      () => store.versions(anon, 'nav'),
      () => store.restore(anon, 'nav', 1),
      () => store.reportStatus(anon, 'nav', { state: 'ok', version: 1 }),
      () => store.statusSummary(anon),
      () => store.storage(anon, 'nav', { op: 'keys' }),
      () => store.syncWorkspaceFiles(anon),
    ]) {
      await assert.rejects(fn, (e) => e.status === 401);
    }
    for (const fn of [
      () => store.adminSummary(nonAdmin, ['u-user1']),
      () => store.adminListForPerson(nonAdmin, 'u-user1'),
      () => store.adminSetHookEnabled(nonAdmin, 'u-user1', 'nav', false, { reason: 'x' }),
      () => store.adminSetAllEnabled(nonAdmin, 'u-user1', false, { reason: 'x' }),
    ]) {
      await assert.rejects(fn, (e) => e.status === 403);
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('LH2.1: CRUD persists labeled ConfigMap in dev-u-<uid>, mirrors files, keeps last 10 + last-working, and isolates status', async() => {
  const { k8s, store: cmStore, calls } = makeFakeK8s();
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'lh-p2-crud-'));
  let clock = 1_750_000_000_000;
  const admin = { admin: true, userId: 'u-admin1', owner: 'admin1' };

  try {
    const hooks = hooksStoreCreate({
      k8s,
      hooksRootFor: (p) => path.join(tmp, p.userId, 'hooks'),
      now:          () => (clock += 1000),
      rateLimit:    100,
    });
    const pageSrc = (n) => `<template><div>v${ n }</div></template><script>export default { name: 'P${ n }' };</script>`;

    // Save v1
    const v1 = await hooks.put(admin, 'reports', {
      kind: 'page', title: 'Reports', path: 'reports', source: pageSrc(1),
    });

    assert.equal(v1.version, 1);
    const cm = cmStore.get('dev-u-u-admin1/hook-reports');

    assert.ok(cm, 'ConfigMap hook-reports written in dev-u-u-admin1');
    assert.equal(cm.metadata.labels[HOOKS_STORE_KIND_LABEL], HOOKS_STORE_KIND_VALUE);
    assert.equal(cm.metadata.labels[HOOKS_STORE_ID_LABEL], 'reports');
    assert.equal(cm.metadata.labels[HOOKS_STORE_HOOK_KIND_LABEL], 'page');
    assert.equal(cm.data.status, undefined, 'status is never stored in the ConfigMap');
    assert.ok(fs.existsSync(path.join(tmp, 'u-admin1', 'hooks', 'HOOKS.md')));
    assert.ok(fs.existsSync(path.join(tmp, 'u-admin1', 'hooks', 'work', 'reports.vue')));

    // Report v1 as working (pins last-working.json) WITHOUT writing to ConfigMap
    const k8sCountBefore = calls.length;
    const st1 = await hooks.reportStatus(admin, 'reports', { version: 1, state: 'ok' });

    assert.equal(st1.status.state, 'ok');
    assert.equal(calls.length, k8sCountBefore, 'reportStatus never touches Kubernetes ConfigMaps');

    // Save 11 more versions (v2..v12) so v1 falls out of the last-10 window
    for (let n = 2; n <= 12; n++) {
      await hooks.put(admin, 'reports', {
        kind: 'page', title: 'Reports', path: 'reports', source: pageSrc(n),
      });
    }
    const { versions } = await hooks.versions(admin, 'reports');
    const verNums = versions.map((v) => v.version);

    assert.equal(verNums[0], 12);
    assert.ok(verNums.includes(1), 'last-working version v1 is preserved even beyond 10 newer saves (F-8)');
    assert.equal(versions.find((v) => v.version === 1)?.lastWorking, true);

    // Restore v1 -> becomes v13 with restoredFrom: 1
    const restored = await hooks.restore(admin, 'reports', 1);

    assert.equal(restored.version, 13);
    assert.equal(restored.meta.restoredFrom, 1);
    assert.equal(restored.source, pageSrc(1));

    // Disable / enable
    const dis = await hooks.setEnabled(admin, 'reports', false);

    assert.equal(dis.enabled, false);
    const en = await hooks.setEnabled(admin, 'reports', true);

    assert.equal(en.enabled, true);

    // Storage KV
    await hooks.storage(admin, 'reports', { op: 'set', key: 'filter', value: { open: true } });
    const got = await hooks.storage(admin, 'reports', { op: 'get', key: 'filter' });

    assert.deepEqual(got.value, { open: true });
    assert.deepEqual((await hooks.storage(admin, 'reports', { op: 'keys' })).keys, ['filter']);
    await hooks.storage(admin, 'reports', { op: 'delete', key: 'filter' });
    assert.equal((await hooks.storage(admin, 'reports', { op: 'get', key: 'filter' })).value, null);

    // Status summary: what version 1 reported says nothing of version 13.
    assert.equal((await hooks.statusSummary(admin)).counts.ok, 0);
    await hooks.reportStatus(admin, 'reports', { version: 13, state: 'ok' });
    const summary = await hooks.statusSummary(admin);

    assert.equal(summary.counts.total, 1);
    assert.equal(summary.counts.enabled, 1);
    assert.equal(summary.counts.ok, 1);

    // Delete
    await hooks.remove(admin, 'reports');
    assert.equal(cmStore.has('dev-u-u-admin1/hook-reports'), false);
    assert.equal(fs.existsSync(path.join(tmp, 'u-admin1', 'hooks', 'work', 'reports.vue')), false);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('LH2.1: per-person write rate limit (S-10) returns 429 on 61st write while another admin succeeds', async() => {
  const { k8s } = makeFakeK8s();
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'lh-p2-rate-'));
  const adminA = { admin: true, userId: 'u-admin1', owner: 'admin1' };
  const adminC = { admin: true, userId: 'u-admin2', owner: 'admin2' };

  try {
    const hooks = hooksStoreCreate({
      k8s,
      hooksRootFor: (p) => path.join(tmp, p.userId, 'hooks'),
      now:          () => 1_750_000_000_000,
      rateLimit:    60,
    });

    for (let i = 0; i < 60; i++) {
      await hooks.put(adminA, 'nav', { kind: 'nav', source: `export default () => ({ n: ${ i } });` });
    }
    await assert.rejects(
      () => hooks.put(adminA, 'nav', { kind: 'nav', source: 'export default () => ({ n: 61 });' }),
      (e) => e.status === 429,
    );
    const okC = await hooks.put(adminC, 'nav', { kind: 'nav', source: 'export default () => ({});' });

    assert.equal(okC.version, 1);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('LH2.1: person-reader Role in dev-u-<uid> grants get, list, watch on configmaps and server wires admin-only routes', () => {
  const objs = personNamespaceObjects({
    userId: 'u-admin1',
    owner:  'admin1',
    reader: { namespace: 'dev-system', name: 'external-services-api' },
  });
  const cmRule = objs.personRole.rules.find((r) => r.resources.includes('configmaps'));

  assert.ok(cmRule, 'person-reader has a configmaps rule');
  assert.deepEqual([...cmRule.verbs].sort(), ['get', 'list', 'watch']);

  const serverSrc = fs.readFileSync(path.join(PKG, 'dev-api', 'server.mjs'), 'utf8');

  assert.ok(serverSrc.includes("'hooksEnabled'"), 'CLUSTER_SETTINGS_ALLOWED includes hooksEnabled');
  for (const route of [
    "['GET', /^\\/me\\/hooks$/,",
    "['GET', /^\\/me\\/hooks\\/status$/,",
    "['POST', /^\\/me\\/hooks\\/workspace$/,",
    "['GET', /^\\/hooks\\/guide$/,",
  ]) {
    assert.ok(serverSrc.includes(route), `server.mjs registers ${ route }`);
  }
});

// ── LH2.2: Private hooks workspace & hooks CLI in seed ──────────────────────────────────────────

test('LH2.2: private hooks workspace uses private-workspace label, h-hooks-* id, and hooks CLI works end-to-end', async() => {
  const body = privateWorkspaceBody('u-admin1', PRIVATE_WORKSPACE_HOOKS);

  assert.equal(body.metadata.namespace, 'dev-u-u-admin1');
  assert.equal(body.metadata.labels[PRIVATE_WORKSPACE_KIND.key], PRIVATE_WORKSPACE_KIND.value);
  assert.equal(privateWorkspaceOwnsId('hooks', 'h-hooks-1'), true);
  assert.equal(privateWorkspaceOwnsId('hooks', 'p-ws-1'), false);

  // Test hooks CLI commands against a mock fetch
  const seen = [];
  const fakeFetch = async(url, init = {}) => {
    seen.push({ method: init.method || 'GET', url, body: init.body ? JSON.parse(init.body) : null });
    const pathname = new URL(url).pathname;

    if (pathname === '/me/hooks' && init.method === 'GET') {
      return { ok: true, status: 200, text: async() => JSON.stringify({ hooks: [{ id: 'nav', meta: { kind: 'nav', version: 2, enabled: true, title: 'Bar and menu' } }] }) };
    }
    if (pathname === '/me/hooks/nav' && init.method === 'PUT') {
      return { ok: true, status: 200, text: async() => JSON.stringify({ id: 'nav', version: 3 }) };
    }
    if (pathname === '/me/hooks/nav/disable' && init.method === 'POST') {
      return { ok: true, status: 200, text: async() => JSON.stringify({ id: 'nav', enabled: false }) };
    }
    if (pathname === '/me/hooks/nav/restore' && init.method === 'POST') {
      return { ok: true, status: 200, text: async() => JSON.stringify({ id: 'nav', version: 4 }) };
    }
    if (pathname === '/hooks/stock/my-work' && init.method === 'GET') {
      return { ok: true, status: 200, text: async() => JSON.stringify({ id: 'my-work', template: '<template><div/></template>' }) };
    }

    return { ok: false, status: 403, text: async() => JSON.stringify({ error: 'Forbidden' }) };
  };

  const listRes = await hooksCliRun(['list'], { apiBase: 'http://dev-api.test', fetchImpl: fakeFetch });

  assert.equal(listRes.code, 0);
  assert.match(listRes.stdout, /nav\tnav\tv2\ton/);

  const putRes = await hooksCliRun(['put', 'nav', '--kind', 'nav', 'nav.js'], {
    apiBase:   'http://dev-api.test',
    fetchImpl: fakeFetch,
    readFile:  () => 'export default ({ bar, menu }) => ({ bar, menu });',
  });

  assert.equal(putRes.code, 0);
  assert.match(putRes.stdout, /Saved nav \(v3\)/);

  const offRes = await hooksCliRun(['off', 'nav'], { apiBase: 'http://dev-api.test', fetchImpl: fakeFetch });

  assert.equal(offRes.code, 0);
  assert.match(offRes.stdout, /Disabled nav/);

  const revertRes = await hooksCliRun(['revert', 'nav', '1'], { apiBase: 'http://dev-api.test', fetchImpl: fakeFetch });

  assert.equal(revertRes.code, 0);
  assert.match(revertRes.stdout, /Restored nav from v1 as v4/);

  const stockRes = await hooksCliRun(['stock', 'my-work'], { apiBase: 'http://dev-api.test', fetchImpl: fakeFetch });

  assert.equal(stockRes.code, 0);
  assert.match(stockRes.stdout, /<template>/);

  // Verify seed.generated.ts includes hooks-cli.mjs and RELEASE_AGENT_BOOT is unchanged
  const seedGen = fs.readFileSync(path.join(PKG, 'seed.generated.ts'), 'utf8');

  assert.ok(seedGen.includes('"hooks-cli.mjs":'), 'seed.generated.ts ships hooks-cli.mjs');
  const relNotes = fs.readFileSync(path.join(PKG, 'release-notes.generated.ts'), 'utf8');

  assert.ok(relNotes.includes('export const RELEASE_AGENT_BOOT = "19c4e946b44b0aed";'), 'agent boot hash unchanged');
});

test('N=65 Blocker 1 & 3: hooksWorkspaceOpen calls conversationCreate and hooks list/get return flat fields + source alongside meta', async() => {
  const serverSrc = fs.readFileSync(path.join(PKG, 'dev-api', 'server.mjs'), 'utf8');
  const fnStart = serverSrc.indexOf('async function hooksWorkspaceOpen(');
  const fnEnd = serverSrc.indexOf('\n}\n', fnStart);

  assert.ok(fnStart > 0 && fnEnd > fnStart, 'hooksWorkspaceOpen exists in server.mjs');
  const fnBody = serverSrc.slice(fnStart, fnEnd + 3);

  assert.ok(fnBody.includes('await conversationCreate('), 'hooksWorkspaceOpen calls conversationCreate');
  assert.equal(/\bcreateConversation\s*\(/.test(fnBody), false, 'hooksWorkspaceOpen never calls undefined createConversation(');

  const { k8s } = makeFakeK8s();
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'lh-p2-flat-'));
  const admin = { admin: true, userId: 'u-admin1', owner: 'admin1' };

  try {
    const hooks = hooksStoreCreate({ k8s, hooksRootFor: (p) => path.join(tmp, p.userId, 'hooks') });
    const src = '<template><div>Hi</div></template><script>export default { name: "Hello" };</script>';

    await hooks.put(admin, 'hello-page', {
      kind: 'page', title: 'Hello', path: 'hello', source: src,
    });

    const listed = await hooks.list(admin);

    assert.equal(listed.hooks.length, 1);
    const entry = listed.hooks[0];

    assert.equal(entry.id, 'hello-page');
    assert.equal(entry.kind, 'page');
    assert.equal(entry.title, 'Hello');
    assert.equal(entry.path, 'hello');
    assert.equal(entry.version, 1);
    assert.equal(entry.enabled, true);
    assert.equal(entry.unstable, false);
    assert.equal(entry.apiVersion, 1);
    assert.equal(entry.source, src);
    assert.equal(entry.meta.kind, 'page');
    assert.equal(entry.meta.path, 'hello');

    const got = await hooks.get(admin, 'hello-page');

    assert.equal(got.id, 'hello-page');
    assert.equal(got.kind, 'page');
    assert.equal(got.title, 'Hello');
    assert.equal(got.path, 'hello');
    assert.equal(got.version, 1);
    assert.equal(got.enabled, true);
    assert.equal(got.unstable, false);
    assert.equal(got.apiVersion, 1);
    assert.equal(got.source, src);
    assert.equal(got.meta.kind, 'page');
    assert.equal(got.meta.path, 'hello');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
