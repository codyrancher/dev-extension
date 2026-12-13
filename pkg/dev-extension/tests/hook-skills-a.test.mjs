// Hook Skills & Prompts Wave 0 (Builder A) tests:
// - Validation of description, context, skill, injectContext across all 5 hook kinds
// - ConfigMap & version/restore round-trip across all 5 kinds
// - hooksStoreBuildContext for all 5 kinds + 16 KiB compact fallback
// - Agent-home mirroring: HOOKS-CONTEXT.md, CONVERSATION-HOOKS.md, workbench-hooks.md,
//   legacy workbench-conversation-hooks.md cleanup, and .claude/.agents/skills/hook-<id>/SKILL.md
// - Stale hook-* skill dir pruning on disable, delete, manual, clear skill, admin-off
// - S-6 metadata-only adminListForPerson (never leaks source/description/context/skill/error)
// - session-render.mjs HOOKS-CONTEXT.md preference + CONVERSATION-HOOKS.md fallback
// - hooks-cli.mjs --skill/--skill-file/--context-file and `hooks context <id|sigil>`
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  HOOKS_VALIDATE_DESC_MAX,
  HOOKS_VALIDATE_CHAT_DESC_MAX,
  HOOKS_VALIDATE_CONTEXT_MAX,
  HOOKS_VALIDATE_CHAT_CONTEXT_MAX,
  HOOKS_VALIDATE_CONTEXT_BUDGET,
  HOOKS_VALIDATE_CHAT_CONTEXT_BUDGET,
  HOOKS_VALIDATE_SKILL_MAX,
  HOOKS_VALIDATE_INJECT_CONTEXT,
  hooksValidateManifest,
  hooksValidateHook,
} from '../dev-api/hooks-validate.mjs';
import {
  hooksStoreCreate,
  hooksStoreBuildContext,
} from '../dev-api/hooks-store.mjs';
import { hooksGuideMarkdown } from '../dev-api/hooks-guide.mjs';
import { readConversationHooksFile } from '../seed/agent/session-render.mjs';
import { hooksCliRun } from '../seed/hooks-cli.mjs';

const VALID_PAGE_SFC = `<template><div>Report</div></template>
<script>export default { name: 'ReportPage' };</script>`;

const VALID_CHAT_SFC = `<template><div>{{ args.title }}</div></template>
<script>export default { props: ['args'] };</script>`;

const VALID_NAV_JS = 'export default ({ bar, menu }) => ({ bar, menu });';
const VALID_MODULE_JS = 'export const helper = (x) => x + 1;';
const VALID_TOOL_YAML = [
  'kind: tool',
  'apiVersion: 1',
  'name: demo',
  'label: Demo Tool',
  'what: Runs a demo server',
  'image: quay.io/demo/tool:v1',
  'port: 8080',
].join('\n');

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

test('hooks-validate: constants, aliases, and description/context/skill/injectContext across all 5 kinds', () => {
  assert.equal(HOOKS_VALIDATE_DESC_MAX, 200);
  assert.equal(HOOKS_VALIDATE_CHAT_DESC_MAX, 200);
  assert.equal(HOOKS_VALIDATE_CONTEXT_MAX, 4096);
  assert.equal(HOOKS_VALIDATE_CHAT_CONTEXT_MAX, 4096);
  assert.equal(HOOKS_VALIDATE_CONTEXT_BUDGET, 16 * 1024);
  assert.equal(HOOKS_VALIDATE_CHAT_CONTEXT_BUDGET, 16 * 1024);
  assert.equal(HOOKS_VALIDATE_SKILL_MAX, 16 * 1024);
  assert.deepEqual(HOOKS_VALIDATE_INJECT_CONTEXT, ['auto', 'manual']);

  const samples = [
    { id: 'c1', kind: 'chat', title: 'Chat', sigil: 'c1', source: VALID_CHAT_SFC },
    { id: 'p1', kind: 'page', title: 'Page', path: 'reports', source: VALID_PAGE_SFC },
    { id: 'n1', kind: 'nav', title: 'Nav', source: VALID_NAV_JS },
    { id: 't1', kind: 'tool', title: 'Tool', source: VALID_TOOL_YAML },
    { id: 'm1', kind: 'module', title: 'Mod', source: VALID_MODULE_JS },
  ];

  for (const s of samples) {
    const ok = hooksValidateHook({
      ...s,
      description: 'Short summary',
      context:     'Use this hook when needed.',
      skill:       '# Steps\n1. Do the thing.',
    });

    assert.equal(ok.ok, true, `${ s.kind } should validate: ${ ok.errors.join('; ') }`);
    assert.equal(ok.meta.description, 'Short summary');
    assert.equal(ok.meta.context, 'Use this hook when needed.');
    assert.equal(ok.meta.skill, '# Steps\n1. Do the thing.');
    assert.equal(ok.meta.injectContext, 'auto');
  }

  // Reject oversized description, UTF-8 context (> 4 KiB), UTF-8 skill (> 16 KiB), invalid injectContext on non-chat kind
  const bad = hooksValidateManifest({
    id:            'p-bad',
    kind:          'page',
    title:         'Bad Page',
    path:          'bad',
    description:   'x'.repeat(201),
    context:       '€'.repeat(1366), // 4098 bytes > 4096
    skill:         '€'.repeat(5462), // 16386 bytes > 16384
    injectContext: 'never',
  });

  assert.equal(bad.ok, false);
  assert.ok(bad.errors.some((e) => /description/i.test(e)));
  assert.ok(bad.errors.some((e) => /context/i.test(e)));
  assert.ok(bad.errors.some((e) => /skill/i.test(e)));
  assert.ok(bad.errors.some((e) => /injectContext/i.test(e)));
});

test('hooksStoreBuildContext: includes all 5 kinds, deterministic sort, headings, skill notes, and compact fallback', () => {
  const hooks = [
    {
      id:   'my-tool',
      meta: {
        id: 'my-tool', kind: 'tool', title: 'Demo Tool', toolKind: 'u-demo', description: 'Run demo', context: 'Start u-demo.', skill: '# Demo Skill', enabled: true, injectContext: 'auto',
      },
    },
    {
      id:   'plain-page',
      meta: {
        id: 'plain-page', kind: 'page', title: 'Plain Page', path: 'plain', description: 'No context or skill', context: '', skill: '', enabled: true, injectContext: 'auto',
      },
    },
    {
      id:   'reports',
      meta: {
        id: 'reports', kind: 'page', title: 'Reports', path: 'reports/daily', description: 'Daily reports', context: 'Link users to /reports/daily.', skill: '', enabled: true, injectContext: 'auto',
      },
    },
    {
      id:   'nav-bar',
      meta: {
        id: 'nav-bar', kind: 'nav', title: 'Bar and menu', description: 'Custom nav', context: '', skill: '# Nav Skill\nSteps here.', enabled: true, injectContext: 'auto',
      },
    },
    {
      id:   'helper-mod',
      meta: {
        id: 'helper-mod', kind: 'module', title: 'Helper', description: 'Shared utils', context: 'Import from ./helper-mod.', skill: '', enabled: true, injectContext: 'auto',
      },
    },
    {
      id:   'mock-review',
      meta: {
        id: 'mock-review', kind: 'chat', sigil: 'mock-review', title: 'Mock Review', description: 'Annotate mocks', context: 'Emit JSON.', skill: '# Mock Skill', enabled: true, injectContext: 'auto',
      },
    },
    {
      id:   'manual-mod',
      meta: {
        id: 'manual-mod', kind: 'module', title: 'Manual', context: 'Should not appear', skill: '# Manual', enabled: true, injectContext: 'manual',
      },
    },
  ];

  const ctx = hooksStoreBuildContext(hooks);

  assert.equal(ctx.count, 5); // plain-page and manual-mod excluded
  assert.equal(ctx.truncated, false);
  // Deterministic order: chat first by sigil, then non-chat by (kind, id): module, nav, page, tool
  assert.deepEqual(ctx.hooks.map((h) => `${ h.kind }:${ h.id }`), [
    'chat:mock-review',
    'module:helper-mod',
    'nav:nav-bar',
    'page:reports',
    'tool:my-tool',
  ]);
  assert.equal(ctx.hooks[0].hasSkill, true);
  assert.equal(ctx.hooks[1].hasSkill, false);
  assert.equal(ctx.hooks[2].hasSkill, true);
  assert.match(ctx.markdown, /# Active Workbench Hooks/);
  assert.match(ctx.markdown, /## `workbench:mock-review` — Mock Review/);
  assert.match(ctx.markdown, /## Reports \(`page`: `reports`, `\/reports\/daily`\)/);
  assert.match(ctx.markdown, /## Demo Tool \(`tool`: `my-tool`, `u-demo`\)/);
  assert.match(ctx.markdown, /Full instructions are installed as skill `hook-my-tool`\./);
  assert.match(ctx.markdown, /Full instructions are installed as skill `hook-nav-bar`\./);

  // Compact fallback when budget is exceeded
  const compactBudget = Math.max(500, ctx.bytes - 10);
  const compact = hooksStoreBuildContext(hooks, { budget: compactBudget });

  assert.equal(compact.truncated, true);
  assert.ok(compact.bytes <= compactBudget, `expected ${ compact.bytes } <= ${ compactBudget }`);
  assert.match(compact.markdown, /hooks context mock-review/);
  assert.match(compact.markdown, /skill `hook-mock-review`/);
});

test('hooks-store: mirrors rules + SKILL.md across all 5 kinds, strips frontmatter, prunes stale dirs, enforces S-6', async() => {
  const { k8s } = makeFakeK8s();
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hook-skills-store-'));

  try {
    const hs = hooksStoreCreate({
      k8s,
      hooksRootFor: (p) => path.join(tmp, p.userId, 'hooks'),
    });
    const alice = { userId: 'u-alice', owner: 'alice', admin: false };
    const admin = { userId: 'u-admin', owner: 'admin', admin: true };
    const home = path.join(tmp, 'u-alice');
    const dotHome = path.join(home, '.home');

    // Create .home and pre-existing legacy rule files + an unrelated user skill dir
    fs.mkdirSync(path.join(home, '.claude', 'rules'), { recursive: true });
    fs.mkdirSync(path.join(home, '.agents', 'rules'), { recursive: true });
    fs.mkdirSync(path.join(dotHome, '.claude', 'rules'), { recursive: true });
    fs.mkdirSync(path.join(home, '.claude', 'skills', 'user-own-skill'), { recursive: true });
    fs.writeFileSync(path.join(home, '.claude', 'rules', 'workbench-conversation-hooks.md'), 'legacy', 'utf8');
    fs.writeFileSync(path.join(home, '.agents', 'rules', 'workbench-conversation-hooks.md'), 'legacy', 'utf8');
    fs.writeFileSync(path.join(dotHome, '.claude', 'rules', 'workbench-conversation-hooks.md'), 'legacy', 'utf8');
    fs.writeFileSync(path.join(home, '.claude', 'skills', 'user-own-skill', 'SKILL.md'), 'keep me', 'utf8');

    // Save a page hook with context + skill (including leading frontmatter to be stripped)
    const savedPage = await hs.put(alice, 'daily-report', {
      kind:        'page',
      title:       'Daily Report',
      path:        'reports/daily',
      description: 'Daily "ops" summary\nline two',
      context:     'Direct users to /reports/daily.',
      skill:       '---\nname: old-name\ndescription: old\n---\n\n# Daily Report Skill\nFollow these steps.',
      source:      VALID_PAGE_SFC,
    });

    assert.equal(savedPage.meta.description, 'Daily "ops" summary\nline two');
    assert.equal(savedPage.meta.context, 'Direct users to /reports/daily.');
    assert.match(savedPage.meta.skill, /Daily Report Skill/);

    // Legacy rule files are unlinked
    assert.equal(fs.existsSync(path.join(home, '.claude', 'rules', 'workbench-conversation-hooks.md')), false);
    assert.equal(fs.existsSync(path.join(home, '.agents', 'rules', 'workbench-conversation-hooks.md')), false);
    assert.equal(fs.existsSync(path.join(dotHome, '.claude', 'rules', 'workbench-conversation-hooks.md')), false);

    // New rules files exist and match HOOKS-CONTEXT.md and CONVERSATION-HOOKS.md
    const hooksCtxFile = path.join(home, 'hooks', 'HOOKS-CONTEXT.md');
    const convCtxFile = path.join(home, 'hooks', 'CONVERSATION-HOOKS.md');
    const claudeRule = path.join(home, '.claude', 'rules', 'workbench-hooks.md');
    const agentsRule = path.join(home, '.agents', 'rules', 'workbench-hooks.md');
    const dotClaudeRule = path.join(dotHome, '.claude', 'rules', 'workbench-hooks.md');

    for (const f of [hooksCtxFile, convCtxFile, claudeRule, agentsRule, dotClaudeRule]) {
      assert.ok(fs.existsSync(f), `${ f } should exist`);
      assert.match(fs.readFileSync(f, 'utf8'), /Direct users to \/reports\/daily\./);
    }
    assert.equal(fs.readFileSync(hooksCtxFile, 'utf8'), fs.readFileSync(convCtxFile, 'utf8'));

    // Auto-discovered SKILL.md files exist with valid YAML frontmatter and stripped user frontmatter
    const skillFiles = [
      path.join(home, '.claude', 'skills', 'hook-daily-report', 'SKILL.md'),
      path.join(home, '.agents', 'skills', 'hook-daily-report', 'SKILL.md'),
      path.join(dotHome, '.claude', 'skills', 'hook-daily-report', 'SKILL.md'),
      path.join(dotHome, '.agents', 'skills', 'hook-daily-report', 'SKILL.md'),
    ];

    for (const sf of skillFiles) {
      assert.ok(fs.existsSync(sf), `${ sf } should exist`);
      const text = fs.readFileSync(sf, 'utf8');

      assert.ok(text.startsWith('---\nname: hook-daily-report\ndescription: "Daily \\"ops\\" summary line two"\n---\n\n# Daily Report Skill\n'));
      assert.ok(!text.includes('name: old-name'));
    }

    // Unrelated user skill directory is untouched
    assert.ok(fs.existsSync(path.join(home, '.claude', 'skills', 'user-own-skill', 'SKILL.md')));

    // S-6: adminListForPerson never leaks source, description, context, skill, or error
    await hs.reportStatus(alice, 'daily-report', { state: 'failed', version: 1, error: 'SECRET_ERR' });
    const adminView = await hs.adminListForPerson(admin, 'u-alice');
    const serialized = JSON.stringify(adminView);

    assert.ok(!serialized.includes('ReportPage'), 'S-6: source must not leak');
    assert.ok(!serialized.includes('Daily \\"ops\\"'), 'S-6: description must not leak');
    assert.ok(!serialized.includes('Direct users to /reports/daily'), 'S-6: context must not leak');
    assert.ok(!serialized.includes('Daily Report Skill'), 'S-6: skill must not leak');
    assert.ok(!serialized.includes('SECRET_ERR'), 'S-6: error must not leak');

    // Version update + restore preserves skill
    await hs.put(alice, 'daily-report', {
      kind:        'page',
      title:       'Daily Report v2',
      path:        'reports/daily',
      description: 'v2 desc',
      context:     'v2 ctx',
      skill:       '',
      source:      VALID_PAGE_SFC,
    });
    // Clearing skill prunes hook-daily-report skill dir
    assert.equal(fs.existsSync(skillFiles[0]), false);
    assert.equal(fs.existsSync(skillFiles[1]), false);

    // Restoring v1 restores skill and re-creates SKILL.md
    const restored = await hs.restore(alice, 'daily-report', 1);

    assert.match(restored.meta.skill, /Daily Report Skill/);
    assert.ok(fs.existsSync(skillFiles[0]));

    // Switching injectContext to 'manual' prunes skill dir and rule files
    await hs.put(alice, 'daily-report', {
      kind:          'page',
      title:         'Daily Report',
      path:          'reports/daily',
      description:   'desc',
      context:       'ctx',
      skill:         '# Skill body',
      injectContext: 'manual',
      source:        VALID_PAGE_SFC,
    });
    assert.equal(fs.existsSync(skillFiles[0]), false);
    assert.equal(fs.existsSync(hooksCtxFile), false);

    // Switching back to 'auto' restores SKILL.md
    await hs.put(alice, 'daily-report', {
      kind:          'page',
      title:         'Daily Report',
      path:          'reports/daily',
      description:   'desc',
      context:       'ctx',
      skill:         '# Skill body',
      injectContext: 'auto',
      source:        VALID_PAGE_SFC,
    });
    assert.ok(fs.existsSync(skillFiles[0]));

    // Disabling hook prunes skill dir
    await hs.setEnabled(alice, 'daily-report', false);
    assert.equal(fs.existsSync(skillFiles[0]), false);

    // Re-enabling restores skill dir
    await hs.setEnabled(alice, 'daily-report', true);
    assert.ok(fs.existsSync(skillFiles[0]));

    // Admin disable-one prunes skill dir
    await hs.adminSetHookEnabled(admin, 'u-alice', 'daily-report', false, { reason: 'Pause for audit' });
    assert.equal(fs.existsSync(skillFiles[0]), false);

    // Admin enable-one restores skill dir
    await hs.adminSetHookEnabled(admin, 'u-alice', 'daily-report', true, { reason: 'Resume' });
    assert.ok(fs.existsSync(skillFiles[0]));

    // Admin disable-all prunes skill dir + rules, keeps user-own-skill
    await hs.adminSetAllEnabled(admin, 'u-alice', false, { reason: 'Emergency off' });
    assert.equal(fs.existsSync(skillFiles[0]), false);
    assert.equal(fs.existsSync(hooksCtxFile), false);
    assert.ok(fs.existsSync(path.join(home, '.claude', 'skills', 'user-own-skill', 'SKILL.md')));

    // Admin re-enable-all restores skill dir
    await hs.adminSetAllEnabled(admin, 'u-alice', true, { reason: 'Back on' });
    assert.ok(fs.existsSync(skillFiles[0]));

    // Deleting hook prunes skill dir
    await hs.remove(alice, 'daily-report');
    assert.equal(fs.existsSync(skillFiles[0]), false);
    assert.equal(fs.existsSync(hooksCtxFile), false);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('session-render.mjs: prefers HOOKS-CONTEXT.md and falls back to CONVERSATION-HOOKS.md', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hook-skills-session-'));

  try {
    fs.mkdirSync(path.join(tmp, 'hooks'), { recursive: true });
    fs.writeFileSync(path.join(tmp, 'hooks', 'CONVERSATION-HOOKS.md'), '# Legacy Conv Hooks\n', 'utf8');
    assert.equal(readConversationHooksFile({ home: tmp }), '# Legacy Conv Hooks');

    fs.writeFileSync(path.join(tmp, 'hooks', 'HOOKS-CONTEXT.md'), '# Active Workbench Hooks\n', 'utf8');
    assert.equal(readConversationHooksFile({ home: tmp }), '# Active Workbench Hooks');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('hooks-cli: --skill, --skill-file, --context-file and `hooks context <id|sigil>`', async() => {
  const calls = [];
  const files = {
    'page.vue':  VALID_PAGE_SFC,
    'ctx.md':    'Context from file.',
    'SKILL.md':  '# Skill from file\nStep 1.',
  };
  const fakeFetch = async(url, init = {}) => {
    calls.push({ url, method: init.method || 'GET', body: init.body ? JSON.parse(init.body) : null });
    if (url.endsWith('/me/hooks/context')) {
      return {
        ok:     true,
        status: 200,
        text:   async() => JSON.stringify({
          version:   1,
          count:     2,
          truncated: false,
          bytes:     200,
          budget:    16384,
          markdown:  '# Active Workbench Hooks\n',
          hooks:     [
            {
              id: 'mock-review', kind: 'chat', sigil: 'mock-review', title: 'Mock Review', description: 'Review mocks', context: 'Emit JSON.', hasSkill: true,
            },
            {
              id: 'daily-report', kind: 'page', sigil: '', title: 'Daily Report', description: 'Ops report', context: 'Open /reports/daily.', hasSkill: true,
            },
          ],
        }),
      };
    }
    if (init.method === 'PUT') {
      return { ok: true, status: 200, text: async() => JSON.stringify({ id: 'daily-report', version: 1 }) };
    }

    return { ok: false, status: 404, text: async() => JSON.stringify({ error: 'not found' }) };
  };

  // Put with --context-file and --skill-file on a page hook
  const putRes = await hooksCliRun([
    'put', 'daily-report',
    '--kind', 'page',
    '--title', 'Daily Report',
    '--path', 'reports/daily',
    '--description', 'Ops report',
    '--context-file', 'ctx.md',
    '--skill-file', 'SKILL.md',
    'page.vue',
  ], {
    apiBase:   'http://fake',
    fetchImpl: fakeFetch,
    readFile:  (p) => files[p],
  });

  assert.equal(putRes.code, 0);
  const putCall = calls.find((c) => c.method === 'PUT');

  assert.equal(putCall.body.context, 'Context from file.');
  assert.equal(putCall.body.skill, '# Skill from file\nStep 1.');

  // Put with inline --skill
  const putInline = await hooksCliRun([
    'put', 'daily-report',
    '--kind', 'page',
    '--title', 'Daily Report',
    '--path', 'reports/daily',
    '--skill', '# Inline skill',
    'page.vue',
  ], {
    apiBase:   'http://fake',
    fetchImpl: fakeFetch,
    readFile:  (p) => files[p],
  });

  assert.equal(putInline.code, 0);
  assert.equal(calls[calls.length - 1].body.skill, '# Inline skill');

  // `hooks context <id>` for non-chat hook
  const byId = await hooksCliRun(['context', 'daily-report'], { apiBase: 'http://fake', fetchImpl: fakeFetch });

  assert.equal(byId.code, 0);
  assert.match(byId.stdout, /Daily Report \(`page`: `daily-report`\)/);
  assert.match(byId.stdout, /Open \/reports\/daily\./);
  assert.match(byId.stdout, /hook-daily-report/);

  // `hooks context <sigil>` for chat hook
  const bySigil = await hooksCliRun(['context', 'mock-review'], { apiBase: 'http://fake', fetchImpl: fakeFetch });

  assert.equal(bySigil.code, 0);
  assert.match(bySigil.stdout, /workbench:mock-review/);
  assert.match(bySigil.stdout, /hook-mock-review/);
});

test('hooks-guide: documents generalized agent instructions, skill limits, HOOKS-CONTEXT.md, and SKILL.md paths', () => {
  const md = hooksGuideMarkdown();

  for (const token of [
    '<= 200 chars',
    '<= 4 KiB',
    '<= 16 KiB',
    'HOOKS-CONTEXT.md',
    'CONVERSATION-HOOKS.md',
    '.claude/skills/hook-<id>/SKILL.md',
    '.agents/skills/hook-<id>/SKILL.md',
    '--skill-file',
  ]) {
    assert.ok(md.includes(token), `HOOKS.md should mention ${ token }`);
  }
});
