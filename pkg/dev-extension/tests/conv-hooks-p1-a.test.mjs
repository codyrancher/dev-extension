// Conversation Hooks Phase 1A tests: chat hook validation, storage, 16 KiB context budget,
// S-6 metadata-only admin listing, CONVERSATION-HOOKS.md + user rules mirrors,
// GET /me/hooks/context, chunked POST /conversations/image (up to 5 MiB),
// session-render.mjs injection, and `hooks context` CLI.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import {
  HOOKS_VALIDATE_KINDS,
  HOOKS_VALIDATE_SIGIL_RE,
  HOOKS_VALIDATE_CHAT_DESC_MAX,
  HOOKS_VALIDATE_CHAT_CONTEXT_MAX,
  HOOKS_VALIDATE_CHAT_CONTEXT_BUDGET,
  hooksValidateSigil,
  hooksValidateManifest,
  hooksValidateHook,
} from '../dev-api/hooks-validate.mjs';
import {
  HOOKS_STORE_SIGIL_ANNOTATION,
  hooksStoreCreate,
  hooksStoreBuildContext,
} from '../dev-api/hooks-store.mjs';
import { HOOKS_GUIDE_VERSION, hooksGuideMarkdown } from '../dev-api/hooks-guide.mjs';
import {
  renderSessionTemplate,
  sessionTemplateValues,
  readSessionValues,
} from '../seed/agent/session-render.mjs';
import { hooksCliRun } from '../seed/hooks-cli.mjs';
import { DIE_WITH_PARENT } from './die-with-parent.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const PKG = path.resolve(here, '..');

const VALID_CHAT_SFC = `<template>
  <UiCard :title="args.title">
    <UiText>{{ args.body }}</UiText>
  </UiCard>
</template>
<script>
import { ref } from 'vue';
import { ui } from '@workbench/hooks';

export default {
  props: ['args', 'conversation'],
  setup() {
    return { ready: ref(true), ui };
  },
};
</script>`;

function makeFakeK8s() {
  const store = new Map();
  let rv = 1;

  async function k8s(urlPath, opts = {}) {
    const method = (opts.method || 'GET').toUpperCase();
    const [pathname, qs = ''] = urlPath.split('?');
    const m = /^\/api\/v1\/namespaces\/([^/]+)\/configmaps(?:\/([^/]+))?$/.exec(pathname);

    if (!m) {
      throw Object.assign(new Error(`Unexpected k8s path: ${ urlPath }`), { status: 404 });
    }
    const ns = m[1];
    const name = m[2] || '';
    const key = (n) => `${ ns }/${ n }`;

    if (method === 'GET' && !name) {
      const params = new URLSearchParams(qs);
      const sel = params.get('labelSelector') || '';
      const [lk, lv] = sel.split('=');
      const items = [...store.values()].filter((cm) => {
        if (cm.metadata?.namespace !== ns) {
          return false;
        }
        if (lk && lv) {
          return cm.metadata?.labels?.[lk] === lv;
        }

        return true;
      });

      return { items };
    }
    if (method === 'GET' && name) {
      const hit = store.get(key(name));

      if (!hit) {
        throw Object.assign(new Error('Not found'), { status: 404 });
      }

      return structuredClone(hit);
    }
    if (method === 'POST') {
      const body = JSON.parse(opts.body);
      const k = key(body.metadata.name);

      if (store.has(k)) {
        throw Object.assign(new Error('Already exists'), { status: 409 });
      }
      const saved = { ...body, metadata: { ...body.metadata, resourceVersion: String(rv++) } };

      store.set(k, saved);

      return structuredClone(saved);
    }
    if (method === 'PUT' && name) {
      const body = JSON.parse(opts.body);
      const saved = { ...body, metadata: { ...body.metadata, resourceVersion: String(rv++) } };

      store.set(key(name), saved);

      return structuredClone(saved);
    }
    if (method === 'DELETE' && name) {
      if (!store.has(key(name))) {
        throw Object.assign(new Error('Not found'), { status: 404 });
      }
      store.delete(key(name));

      return { status: 'Success' };
    }
    throw Object.assign(new Error(`Unsupported k8s ${ method } ${ urlPath }`), { status: 400 });
  }

  return { k8s, store };
}

test('hooks-validate: kind chat schema, sigil grammar, description/context limits, SFC & import checks, unique sigil', () => {
  assert.ok(HOOKS_VALIDATE_KINDS.includes('chat'));
  assert.equal(HOOKS_VALIDATE_CHAT_DESC_MAX, 200);
  assert.equal(HOOKS_VALIDATE_CHAT_CONTEXT_MAX, 4096);
  assert.equal(HOOKS_VALIDATE_CHAT_CONTEXT_BUDGET, 16 * 1024);

  assert.equal(hooksValidateSigil('mock-review').ok, true);
  assert.equal(hooksValidateSigil('a').ok, true);
  assert.equal(hooksValidateSigil('a'.repeat(32)).ok, true);
  assert.equal(hooksValidateSigil('').ok, false);
  assert.equal(hooksValidateSigil('1starts-with-digit').ok, false);
  assert.equal(hooksValidateSigil('UpperCase').ok, false);
  assert.equal(hooksValidateSigil('bad_underscore').ok, false);
  assert.equal(hooksValidateSigil('a'.repeat(33)).ok, false);
  assert.equal(HOOKS_VALIDATE_SIGIL_RE.test('diff-card-2'), true);

  // Manifest defaults injectContext to 'auto'
  const mOk = hooksValidateManifest({
    id:          'mock-review',
    kind:        'chat',
    title:       'Mock Review',
    sigil:       'mock-review',
    description: 'Annotate UI mocks',
    context:     'Emit workbench:mock-review with { title, mocks }.',
  });

  assert.equal(mOk.ok, true);
  assert.equal(mOk.meta.sigil, 'mock-review');
  assert.equal(mOk.meta.injectContext, 'auto');

  // Reject missing title, invalid injectContext, oversized description, oversized UTF-8 context
  const mBad = hooksValidateManifest({
    id:            'bad-chat',
    kind:          'chat',
    title:         '',
    sigil:         'Bad!',
    description:   'x'.repeat(201),
    context:       '€'.repeat(1366), // 1366 * 3 = 4098 > 4096 bytes
    injectContext: 'always',
  });

  assert.equal(mBad.ok, false);
  assert.ok(mBad.errors.length >= 5);

  // Full hook validation: valid SFC, <script setup> rejected, disallowed import rejected, duplicate sigil rejected
  const good = hooksValidateHook({
    id:            'mock-review',
    kind:          'chat',
    title:         'Mock Review',
    sigil:         'mock-review',
    injectContext: 'manual',
    source:        VALID_CHAT_SFC,
  });

  assert.equal(good.ok, true);
  assert.equal(good.meta.injectContext, 'manual');

  const dup = hooksValidateHook({
    id:             'mock-review-2',
    kind:           'chat',
    title:          'Mock Review 2',
    sigil:          'mock-review',
    source:         VALID_CHAT_SFC,
    existingSigils: ['mock-review'],
  });

  assert.equal(dup.ok, false);
  assert.match(dup.errors.join('\n'), /already used/);

  const badSfc = hooksValidateHook({
    id:     'setup-chat',
    kind:   'chat',
    title:  'Setup Chat',
    sigil:  'setup-chat',
    source: '<template><div/></template><script setup>const x = 1;</script>',
  });

  assert.equal(badSfc.ok, false);
  assert.match(badSfc.errors.join('\n'), /script setup/i);

  const badImport = hooksValidateHook({
    id:     'imp-chat',
    kind:   'chat',
    title:  'Bad Import',
    sigil:  'imp-chat',
    source: '<template><div/></template><script>import _ from "lodash"; export default {};</script>',
  });

  assert.equal(badImport.ok, false);
  assert.match(badImport.errors.join('\n'), /not allowed/);
});

test('hooks-store: chat persistence, unique sigil, mirrors, restore, S-6 metadata-only admin list, kill-switch', async() => {
  const { k8s, store } = makeFakeK8s();
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'conv-hooks-store-'));
  let clusterEnabled = true;

  try {
    const hs = hooksStoreCreate({
      k8s,
      hooksRootFor:   (p) => path.join(tmp, p.userId, 'hooks'),
      isHooksEnabled: () => clusterEnabled,
    });
    const alice = { userId: 'u-alice', owner: 'alice', admin: false };
    const admin = { userId: 'u-admin', owner: 'admin', admin: true };

    const saved = await hs.put(alice, 'mock-review', {
      kind:        'chat',
      title:       'Mock Review & Annotate',
      sigil:       'mock-review',
      description: 'Interactive mock annotation cards',
      context:     'Emit ```workbench:mock-review``` with `{ title, mocks }`.',
      source:      VALID_CHAT_SFC,
    });

    assert.equal(saved.meta.kind, 'chat');
    assert.equal(saved.meta.sigil, 'mock-review');
    assert.equal(saved.meta.injectContext, 'auto');

    // ConfigMap carries metadata sigil annotation
    const cm = store.get('dev-u-u-alice/hook-mock-review');

    assert.equal(cm.metadata.annotations[HOOKS_STORE_SIGIL_ANNOTATION], 'mock-review');

    // HOOKS-CONTEXT.md, CONVERSATION-HOOKS.md, and user rules files are mirrored atomically
    const convFile = path.join(tmp, 'u-alice', 'hooks', 'CONVERSATION-HOOKS.md');
    const claudeRule = path.join(tmp, 'u-alice', '.claude', 'rules', 'workbench-hooks.md');
    const agentsRule = path.join(tmp, 'u-alice', '.agents', 'rules', 'workbench-hooks.md');

    for (const f of [convFile, claudeRule, agentsRule]) {
      assert.ok(fs.existsSync(f), `${ f } should exist`);
      const text = fs.readFileSync(f, 'utf8');

      assert.match(text, /workbench:mock-review/);
      assert.match(text, /Interactive mock annotation cards/);
    }

    // Duplicate sigil on a second enabled chat hook is rejected
    await assert.rejects(
      () => hs.put(alice, 'mock-dup', {
        kind:   'chat',
        title:  'Duplicate',
        sigil:  'mock-review',
        source: VALID_CHAT_SFC,
      }),
      /already used/,
    );

    // Disabled chat hook with same sigil can be saved, but enabling it while the first is enabled fails
    await hs.put(alice, 'mock-backup', {
      kind:    'chat',
      title:   'Backup Mock',
      sigil:   'mock-review',
      enabled: false,
      source:  VALID_CHAT_SFC,
    });
    await assert.rejects(() => hs.setEnabled(alice, 'mock-backup', true), /already used/);

    // Manual injectContext hook is stored but excluded from /me/hooks/context
    await hs.put(alice, 'manual-card', {
      kind:          'chat',
      title:         'Manual Card',
      sigil:         'manual-card',
      description:   'Opt-out card',
      context:       'SECRET_MANUAL_CONTEXT',
      injectContext: 'manual',
      source:        VALID_CHAT_SFC,
    });

    const ctx = await hs.context(alice);

    assert.equal(ctx.count, 1);
    assert.equal(ctx.truncated, false);
    assert.deepEqual(ctx.hooks.map((h) => h.sigil), ['mock-review']);
    assert.ok(!ctx.markdown.includes('manual-card'));

    // Version update + restore preserves sigil/description/context/injectContext
    await hs.put(alice, 'mock-review', {
      kind:        'chat',
      title:       'Mock Review v2',
      sigil:       'mock-review',
      description: 'Updated description',
      context:     'Updated context',
      source:      VALID_CHAT_SFC,
    });
    const restored = await hs.restore(alice, 'mock-review', 1);

    assert.equal(restored.meta.description, 'Interactive mock annotation cards');
    assert.equal(restored.meta.sigil, 'mock-review');
    assert.equal(restored.meta.injectContext, 'auto');

    // S-6: adminListForPerson returns metadata + sigil only — NEVER source, context, description, or error text
    await hs.reportStatus(alice, 'mock-review', { state: 'failed', version: 3, error: 'SECRET_STACK_TRACE' });
    const adminView = await hs.adminListForPerson(admin, 'u-alice');
    const row = adminView.hooks.find((h) => h.id === 'mock-review');

    assert.equal(row.kind, 'chat');
    assert.equal(row.sigil, 'mock-review');
    assert.equal(row.state, 'failing');
    const serialized = JSON.stringify(adminView);

    assert.ok(!serialized.includes('UiCard'), 'S-6: source must not leak');
    assert.ok(!serialized.includes('Emit ```workbench:mock-review```'), 'S-6: context must not leak');
    assert.ok(!serialized.includes('SECRET_MANUAL_CONTEXT'), 'S-6: manual context must not leak');
    assert.ok(!serialized.includes('SECRET_STACK_TRACE'), 'S-6: error text must not leak');

    // Cluster kill switch returns empty context
    const offCtx = await hs.context(alice, { hooksEnabled: false });

    assert.equal(offCtx.count, 0);
    assert.equal(offCtx.markdown, '');

    // Admin disable-all clears mirrors and /me/hooks/context
    await hs.adminSetAllEnabled(admin, 'u-alice', false, { reason: 'Investigating issue' });
    const adminOffCtx = await hs.context(alice);

    assert.equal(adminOffCtx.count, 0);
    assert.equal(fs.existsSync(convFile), false);
    assert.equal(fs.existsSync(claudeRule), false);
    assert.equal(fs.existsSync(agentsRule), false);

    // Admin re-enable restores mirrors
    await hs.adminSetAllEnabled(admin, 'u-alice', true, { reason: 'All clear' });
    assert.ok(fs.existsSync(convFile));
    assert.ok(fs.existsSync(claudeRule));

    // Deleting the last auto chat hook removes mirrors
    await hs.remove(alice, 'mock-review');
    assert.equal(fs.existsSync(convFile), false);
    assert.equal(fs.existsSync(claudeRule), false);
    assert.equal(fs.existsSync(agentsRule), false);

    // Unused variable check
    clusterEnabled = false;
    assert.equal(clusterEnabled, false);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('hooksStoreBuildContext: enforces 16 KiB budget with compact index fallback and deterministic order', () => {
  const bigContext = 'A'.repeat(3800);
  const hooks = ['zeta', 'alpha', 'mid-1', 'mid-2', 'mid-3'].map((sigil) => ({
    id:   sigil,
    meta: {
      id:            sigil,
      kind:          'chat',
      sigil,
      title:         `Title ${ sigil }`,
      description:   `Desc for ${ sigil }`,
      context:       bigContext,
      enabled:       true,
      injectContext: 'auto',
    },
  }));
  const ctx = hooksStoreBuildContext(hooks, { budget: 16 * 1024 });

  assert.equal(ctx.count, 5);
  assert.equal(ctx.truncated, true);
  assert.ok(ctx.bytes <= 16 * 1024, `expected ${ ctx.bytes } <= 16384`);
  assert.deepEqual(ctx.hooks.map((h) => h.sigil), ['alpha', 'mid-1', 'mid-2', 'mid-3', 'zeta']);
  assert.match(ctx.markdown, /hooks context alpha/);
  assert.ok(!ctx.markdown.includes(bigContext));
});

test('hooks-guide: documents API v1.1, chat hooks, workbench:<sigil>, conversation handle, and hooks context', () => {
  assert.equal(HOOKS_GUIDE_VERSION, '1.1');
  const md = hooksGuideMarkdown();

  for (const token of ['`chat`', 'workbench:<sigil>', 'conversation', 'hooks context', 'CONVERSATION-HOOKS.md']) {
    assert.ok(md.includes(token), `HOOKS.md should mention ${ token }`);
  }
});

test('state-api: POST /conversations/image supports single-shot, multi-chunk up to 5 MiB, offset mismatch 409, and >5 MiB 413', async(t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'conv-hooks-state-api-'));
  const seed = path.join(dir, 'seed');
  const root = path.join(dir, 'workspace');
  const tokenFile = path.join(dir, 'token');
  const token = 'test-state-token-conv-hooks';

  fs.mkdirSync(seed, { recursive: true });
  fs.mkdirSync(path.join(root, 'sessions', 'agent-1'), { recursive: true });
  fs.mkdirSync(path.join(root, '.images'), { recursive: true });
  fs.writeFileSync(tokenFile, token, { mode: 0o600 });
  fs.copyFileSync(path.join(PKG, 'seed/agent/state-api.mjs'), path.join(seed, 'state-api.mjs'));

  const port = await new Promise((resolve, reject) => {
    const srv = net.createServer();

    srv.listen(0, '127.0.0.1', () => {
      const p = srv.address().port;

      srv.close(() => resolve(p));
    });
    srv.on('error', reject);
  });

  const child = spawn(process.execPath, [...DIE_WITH_PARENT, path.join(seed, 'state-api.mjs')], {
    env: {
      ...process.env,
      STATE_API_PORT:       String(port),
      STATE_API_SEED:       seed,
      STATE_API_TOKEN_FILE: tokenFile,
      STATE_API_AGENT_ROOT: root,
    },
    stdio: 'ignore',
  });

  t.after(() => {
    try {
      child.kill('SIGKILL');
    } catch {}
    fs.rmSync(dir, { recursive: true, force: true });
  });

  // Poll /healthz until ready
  let ready = false;

  for (let i = 0; i < 60; i++) {
    try {
      const ok = await new Promise((resolve, reject) => {
        const req = http.get({
          hostname: '127.0.0.1',
          port,
          path:     '/healthz',
          headers:  { 'x-state-token': token },
        }, (res) => {
          res.resume();
          resolve(res.statusCode === 200);
        });

        req.on('error', reject);
      });

      if (ok) {
        ready = true;
        break;
      }
    } catch {}
    await new Promise((r) => setTimeout(r, 100));
  }
  assert.ok(ready, 'state-api should answer /healthz');

  const postRaw = (query, payload) => new Promise((resolve, reject) => {
    const req = http.request({
      hostname: '127.0.0.1',
      port,
      path:     `/conversations/image?${ query }`,
      method:   'POST',
      headers:  {
        'x-state-token':  token,
        'Content-Length': payload.length,
      },
    }, (res) => {
      const chunks = [];

      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');

        resolve({ status: res.statusCode, json: JSON.parse(text) });
      });
    });

    req.on('error', reject);
    req.end(payload);
  });

  // 1. Single-shot upload (unchanged)
  const single = Buffer.from('hello-png-bytes');
  const rSingle = await postRaw('id=agent-1&name=shot.png', single);

  assert.equal(rSingle.status, 200);
  assert.equal(rSingle.json.bytes, single.length);
  assert.equal(rSingle.json.path, '/workspace/.images/agent-1/shot.png');
  assert.deepEqual(fs.readFileSync(path.join(root, '.images', 'agent-1', 'shot.png')), single);

  // 2. Multi-chunk upload (3 chunks)
  const c1 = Buffer.from('chunk-one-');
  const c2 = Buffer.from('chunk-two-');
  const c3 = Buffer.from('chunk-three');
  const r1 = await postRaw('id=agent-1&name=doc.json&offset=0&final=0', c1);

  assert.equal(r1.status, 200);
  assert.equal(r1.json.bytes, c1.length);
  assert.equal(r1.json.finalized, false);
  assert.equal(fs.existsSync(path.join(root, '.images', 'agent-1', 'doc.json')), false);

  // Offset mismatch rejected with 409
  const rMismatch = await postRaw('id=agent-1&name=doc.json&offset=999&final=0', c2);

  assert.equal(rMismatch.status, 409);
  assert.match(rMismatch.json.error, /offset mismatch/i);

  const r2 = await postRaw(`id=agent-1&name=doc.json&offset=${ c1.length }&final=0`, c2);

  assert.equal(r2.status, 200);
  assert.equal(r2.json.bytes, c1.length + c2.length);

  const r3 = await postRaw(`id=agent-1&name=doc.json&offset=${ c1.length + c2.length }&final=1`, c3);

  assert.equal(r3.status, 200);
  assert.equal(r3.json.bytes, c1.length + c2.length + c3.length);
  assert.equal(r3.json.path, '/workspace/.images/agent-1/doc.json');
  assert.deepEqual(
    fs.readFileSync(path.join(root, '.images', 'agent-1', 'doc.json')),
    Buffer.concat([c1, c2, c3]),
  );

  // 3. >5 MiB rejected with 413
  const rBig = await postRaw('id=agent-1&name=huge.txt&offset=4999990&final=1', Buffer.alloc(100, 65));

  assert.equal(rBig.status, 413);
  assert.match(rBig.json.error, /5000000/);

  // 4. Invalid offset / final rejected with 400
  const rBadOff = await postRaw('id=agent-1&name=bad.txt&offset=-1&final=1', Buffer.from('x'));

  assert.equal(rBadOff.status, 400);
  const rBadFinal = await postRaw('id=agent-1&name=bad.txt&offset=0&final=2', Buffer.from('x'));

  assert.equal(rBadFinal.status, 400);
});

test('session-render.mjs & session-claude.md: injects CONVERSATION-HOOKS.md when present and omits when empty', async() => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'conv-hooks-session-'));
  const template = fs.readFileSync(path.join(PKG, 'seed/agent/session-claude.md'), 'utf8');

  try {
    const emptyVals = await readSessionValues({ home: tmp, pod: { namespace: 'dev-u-a', adoptedPod: false, liveBuild: false } });
    const renderedEmpty = renderSessionTemplate(template, emptyVals);

    assert.equal(emptyVals.conversationHooks, '');
    assert.ok(!renderedEmpty.includes('Active Workbench Conversation Hooks'));

    fs.mkdirSync(path.join(tmp, 'hooks'), { recursive: true });
    fs.writeFileSync(
      path.join(tmp, 'hooks', 'CONVERSATION-HOOKS.md'),
      '# Active Workbench Conversation Hooks\n\n## `workbench:mock-review` — Mock Review\n',
      'utf8',
    );
    const loadedVals = await readSessionValues({ home: tmp, pod: { namespace: 'dev-u-a', adoptedPod: false, liveBuild: false } });
    const renderedLoaded = renderSessionTemplate(template, loadedVals);

    assert.match(loadedVals.conversationHooks, /workbench:mock-review/);
    assert.match(renderedLoaded, /# Active Workbench Conversation Hooks/);
    assert.match(renderedLoaded, /workbench:mock-review/);

    // Direct sessionTemplateValues check
    const direct = sessionTemplateValues({ conversationHooks: '## `workbench:card` — Card' });

    assert.equal(direct.conversationHooks, '## `workbench:card` — Card');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('hooks-cli: `hooks context [sigil]` and `hooks put --kind chat` flags', async() => {
  const calls = [];
  const fakeFetch = async(url, init = {}) => {
    calls.push({ url, method: init.method || 'GET', body: init.body ? JSON.parse(init.body) : null });
    if (url.endsWith('/me/hooks/context')) {
      return {
        ok:     true,
        status: 200,
        text:   async() => JSON.stringify({
          version:   1,
          count:     1,
          truncated: false,
          bytes:     120,
          budget:    16384,
          markdown:  '# Active Workbench Conversation Hooks\n\n## `workbench:mock-review` — Mock Review\n',
          hooks:     [{
            id:          'mock-review',
            sigil:       'mock-review',
            title:       'Mock Review',
            description: 'Review UI mocks',
            context:     'Emit JSON with mocks[].',
          }],
        }),
      };
    }
    if (init.method === 'PUT') {
      return {
        ok:     true,
        status: 200,
        text:   async() => JSON.stringify({ id: 'mock-review', version: 1 }),
      };
    }

    return { ok: false, status: 404, text: async() => JSON.stringify({ error: 'not found' }) };
  };

  // All context
  const all = await hooksCliRun(['context'], { apiBase: 'http://fake', fetchImpl: fakeFetch });

  assert.equal(all.code, 0);
  assert.match(all.stdout, /workbench:mock-review/);

  // Single sigil
  const one = await hooksCliRun(['context', 'mock-review'], { apiBase: 'http://fake', fetchImpl: fakeFetch });

  assert.equal(one.code, 0);
  assert.match(one.stdout, /Review UI mocks/);
  assert.match(one.stdout, /Emit JSON with mocks\[\]\./);

  // Unknown sigil
  const missing = await hooksCliRun(['context', 'nope'], { apiBase: 'http://fake', fetchImpl: fakeFetch });

  assert.equal(missing.code, 1);
  assert.match(missing.stderr, /No active hook/);

  // Put with chat flags
  const putRes = await hooksCliRun([
    'put', 'mock-review',
    '--kind', 'chat',
    '--title', 'Mock Review',
    '--sigil', 'mock-review',
    '--description', 'Review UI mocks',
    '--context', 'Emit JSON',
    '--inject-context', 'manual',
    'mock.vue',
  ], {
    apiBase:   'http://fake',
    fetchImpl: fakeFetch,
    readFile:  () => VALID_CHAT_SFC,
  });

  assert.equal(putRes.code, 0);
  const putCall = calls.find((c) => c.method === 'PUT');

  assert.equal(putCall.body.kind, 'chat');
  assert.equal(putCall.body.sigil, 'mock-review');
  assert.equal(putCall.body.description, 'Review UI mocks');
  assert.equal(putCall.body.context, 'Emit JSON');
  assert.equal(putCall.body.injectContext, 'manual');
});
