import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  HOOK_API_MAJOR,
  HOOK_API_MINOR,
  HOOK_API_VERSION,
  HOOK_API_SURFACE_V1,
  createHookApi,
} from '../hooks/api-adapter.ts';
import { compileHookWidget } from '../hooks/runtime.ts';
import {
  hookKindLabel,
  groupHooksBySection,
  hookDeleteCopy,
  hookStarterTemplate,
  hookUpgradeInboxItems,
} from '../hooks/ui-state.mjs';
import {
  HOOK_PROMPT_KINDS,
  HOOK_EXAMPLE_PROMPTS,
  hookPromptHelp,
} from '../hooks/prompt-help.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PKG_DIR = path.resolve(HERE, '..');

function readPkg(rel) {
  return fs.readFileSync(path.join(PKG_DIR, rel), 'utf8');
}

function fakeVue() {
  return {
    h:                 (tag, props, children) => ({ tag, props, children }),
    ref:               (v) => ({ value: v }),
    onErrorCaptured:   () => undefined,
    openBlock:         () => undefined,
    createElementBlock: () => ({}),
    createVNode:       () => ({}),
    toDisplayString:   (v) => String(v ?? ''),
  };
}

// ── 1. @workbench/hooks v1.2 surface & runtime adapter ───────────────────────────────────────────

test('hooks v1.2: surface.d.ts and api-adapter expose tools, events, sessionAsks, and widget types', () => {
  assert.equal(HOOK_API_MAJOR, 1);
  assert.equal(HOOK_API_MINOR, 2);
  assert.equal(HOOK_API_VERSION, '1.2');
  assert.equal(HOOK_API_SURFACE_V1.version, '1.2');

  const dts = readPkg('hooks/surface.d.ts');

  for (const typeName of [
    'HookEventInput',
    'HookEventRecord',
    'HookEventsApi',
    'HookSessionAskInput',
    'HookSessionAskRecord',
    'HookSessionAsksApi',
    'HookWidgetProps',
    'HookWidgetDescriptor',
  ]) {
    assert.ok(dts.includes(`interface ${ typeName }`), `surface.d.ts missing ${ typeName }`);
  }

  const api = createHookApi();

  assert.equal(api.version, '1.2');
  assert.equal(typeof api.tools.startPersonal, 'function');
  assert.equal(typeof api.tools.stopPersonal, 'function');
  assert.equal(typeof api.tools.fetch, 'function');
  assert.equal(typeof api.events.emit, 'function');
  assert.equal(typeof api.events.list, 'function');
  assert.equal(typeof api.events.watch, 'function');
  assert.equal(typeof api.sessionAsks.raise, 'function');
  assert.equal(typeof api.sessionAsks.ask, 'function');
  assert.equal(typeof api.sessionAsks.list, 'function');
  assert.equal(typeof api.sessionAsks.clear, 'function');
});

test('hooks v1.2: tools.startPersonal, stopPersonal, and tools.fetch proxy through rancherFetch and gate writes', async() => {
  let visitedCalls = 0;
  const calls = [];
  const api = createHookApi({
    visitGate: {
      whenVisited: async() => {
        visitedCalls++;
      },
    },
    tools: {
      list: async(ws) => {
        calls.push(['list', ws]);

        return [
          {
            kind:    'u-status-feed',
            running: true,
            proxy:   '/k8s/clusters/local/api/v1/namespaces/dev-u-abc-u-status-feed/services/http:tool:8080/proxy/',
          },
        ];
      },
      start: async(ws, kind, minutes, values) => {
        calls.push(['start', ws, kind, minutes, values]);

        return { running: true };
      },
      stop: async(ws, kind) => {
        calls.push(['stop', ws, kind]);
      },
    },
    rancherFetch: async(p, init) => {
      calls.push(['rancherFetch', p, init?.method || 'GET']);

      return { ok: true };
    },
  });

  // GET fetch does not require visit gate
  const res = await api.tools.fetch('status-feed', '/items');

  assert.deepEqual(res, { ok: true });
  assert.equal(visitedCalls, 0);
  assert.equal(calls[0][0], 'list');
  assert.equal(calls[0][1], 'me');
  assert.equal(calls[1][0], 'rancherFetch');
  assert.equal(
    calls[1][1],
    '/k8s/clusters/local/api/v1/namespaces/dev-u-abc-u-status-feed/services/http:tool:8080/proxy/items',
  );

  // POST fetch gates on visitGate
  await api.tools.fetch('u-status-feed', 'items', { method: 'POST', body: '{}' });
  assert.equal(visitedCalls, 1);

  // startPersonal & stopPersonal normalize kind and gate writes
  await api.tools.startPersonal('status-feed', { interval: 60 });
  assert.equal(visitedCalls, 2);
  assert.deepEqual(calls[3], ['start', 'me', 'u-status-feed', undefined, { interval: 60 }]);

  await api.tools.stopPersonal('status-feed');
  assert.equal(visitedCalls, 3);
  assert.deepEqual(calls[4], ['stop', 'me', 'u-status-feed']);

  // Stopped tool throws descriptive error
  await assert.rejects(
    () => api.tools.fetch('missing-tool', '/items'),
    /Tool "u-missing-tool" is not running/,
  );
});

test('hooks v1.2: events and sessionAsks hit /me/hook-events and /me/session-asks with visit-gate on writes', async() => {
  let visitedCalls = 0;
  const reqs = [];
  let watchedPath = '';
  let watchedCb = null;

  const api = createHookApi({
    visitGate: {
      whenVisited: async() => {
        visitedCalls++;
      },
    },
    devApi: async(p, init) => {
      reqs.push([p, init?.method || 'GET', init?.body || '']);
      if (p.startsWith('/me/hook-events') && init?.method === 'POST') {
        return { event: { id: 'hev-1', source: 'feed', type: 'updated', title: 'Updated', eventName: 'hook.feed.updated', at: '2026-12-14T00:00:00Z' } };
      }
      if (p.startsWith('/me/hook-events')) {
        return { events: [{ id: 'hev-1', source: 'feed', type: 'updated', title: 'Updated' }] };
      }
      if (p === '/me/session-asks' && init?.method === 'POST') {
        return { ask: { id: 'feed-session', source: 'feed', label: 'Status feed', url: 'https://portal.example/login', mode: 'browser', at: '2026-12-14T00:00:00Z' } };
      }
      if (p === '/me/session-asks') {
        return { asks: [{ id: 'feed-session', source: 'feed', label: 'Status feed', url: 'https://portal.example/login', mode: 'browser' }] };
      }

      return { ok: true };
    },
    watch: (p, cb) => {
      watchedPath = p;
      watchedCb = cb;

      return () => undefined;
    },
  });

  const emitted = await api.events.emit({ source: 'feed', type: 'updated', title: 'Updated' });

  assert.equal(emitted.id, 'hev-1');
  assert.equal(visitedCalls, 1);

  const listed = await api.events.list({ source: 'feed', limit: 10 });

  assert.equal(listed.length, 1);
  assert.equal(visitedCalls, 1);
  assert.equal(reqs[1][0], '/me/hook-events?source=feed&limit=10');

  let received = null;

  api.events.watch((evts) => {
    received = evts;
  }, { source: 'feed' });
  assert.equal(watchedPath, '/me/hook-events?source=feed');
  watchedCb({ events: [{ id: 'hev-2' }] });
  assert.deepEqual(received, [{ id: 'hev-2' }]);

  const raised = await api.sessionAsks.raise({ source: 'feed', label: 'Status feed', url: 'https://portal.example/login' });

  assert.equal(raised.id, 'feed-session');
  assert.equal(visitedCalls, 2);

  const asks = await api.sessionAsks.list();

  assert.equal(asks.length, 1);
  assert.equal(visitedCalls, 2);

  await api.sessionAsks.clear('feed-session');
  assert.equal(visitedCalls, 3);
  assert.deepEqual(reqs[reqs.length - 1], ['/me/session-asks/feed-session', 'DELETE', '']);
});

// ── 2. Widget hook compilation ───────────────────────────────────────────────────────────────────

test('hooks runtime: compileHookWidget compiles SFC, auto-registers api.ui, scopes CSS, and wraps boundary', () => {
  const vue = fakeVue();
  const FakeUiText = { name: 'FakeUiText' };
  const api = createHookApi({ vue, ui: { UiText: FakeUiText } });

  const compiled = compileHookWidget({
    id:     'status-feed',
    kind:   'widget',
    title:  'Status feed',
    source: [
      '<template><UiText>{{ widgetId }}</UiText></template>',
      '<script>',
      'export default { props: ["api", "config", "widgetId"], emits: ["count"] };',
      '</script>',
      '<style>.card { padding: 4px; }</style>',
    ].join('\n'),
  }, { vue, api });

  assert.equal(compiled.component.name, 'HookBoundary_status-feed');
  assert.equal(compiled.rawComponent.components.UiText, FakeUiText);
  assert.match(compiled.scopedCss, /\[data-hook-scope="status-feed"\] \.card/);
});

// ── 3. UI state & prompt-help metadata for widget kind ───────────────────────────────────────────

test('hooks ui-state and prompt-help support widget kind and personal tool delete copy', () => {
  assert.equal(hookKindLabel('widget'), 'Widget');
  assert.ok(HOOK_PROMPT_KINDS.includes('widget'));
  assert.ok(HOOK_EXAMPLE_PROMPTS.some((p) => p.kind === 'widget'));

  const createHelp = hookPromptHelp({ kind: 'widget', mode: 'create' });

  assert.match(createHelp.label, /widget hook/i);
  assert.match(createHelp.prompt, /My Work widget/i);

  const editHelp = hookPromptHelp({ kind: 'widget', mode: 'edit', hookId: 'status-feed' });

  assert.match(editHelp.prompt, /status-feed/);

  const grouped = groupHooksBySection([
    { id: 'w1', kind: 'widget' },
    { id: 'p1', kind: 'page' },
  ]);

  assert.equal(grouped.widgets.length, 1);
  assert.equal(grouped.widgets[0].id, 'w1');

  const delWidget = hookDeleteCopy({ id: 'w1', kind: 'widget', title: 'Status feed' });

  assert.match(delWidget.title, /Delete your Status feed widget\?/);
  assert.match(delWidget.message, /My Work layout/);

  const delPersonal = hookDeleteCopy({ id: 't1', kind: 'tool', title: 'Feed bridge', scope: 'personal' }, { runningWorkspaces: ['me'] });

  assert.match(delPersonal.message, /running personal instance stops now/);

  const starter = hookStarterTemplate({ kind: 'widget', id: 'status-feed', title: 'Status feed' });

  assert.match(starter, /emits:\s*\['count'\]/);

  const upgradeItems = hookUpgradeInboxItems({
    hooks:    [{ id: 'w1', kind: 'widget', title: 'Status feed', enabled: true }],
    statuses: { w1: { state: 'failed', reason: 'unstable-removed', workbenchVersion: '0.3.999' } },
  }, '0.3.999');

  assert.equal(upgradeItems.length, 1);
  assert.match(upgradeItems[0].title, /Status feed widget/);
});

// ── 4. UI structure & primitive compliance checks ────────────────────────────────────────────────

test('HookWidget, widgets registry, HooksPage, Tools, and inbox wiring match spec & design', () => {
  const hookWidgetSrc = readPkg('components/home/widgets/HookWidget.vue');

  assert.match(hookWidgetSrc, /home-hook-widget-loading/);
  assert.match(hookWidgetSrc, /home-hook-widget-error/);
  assert.match(hookWidgetSrc, /home-hook-widget-disabled/);
  assert.match(hookWidgetSrc, /home-hook-widget-missing/);
  assert.match(hookWidgetSrc, /home\.counts\[this\.widget\.id\]/);
  assert.match(hookWidgetSrc, /UiQuote/);
  assert.match(hookWidgetSrc, /UiSplitButton/);
  assert.doesNotMatch(hookWidgetSrc, /<style\b/i);

  const widgetsReg = readPkg('home/widgets.ts');

  assert.match(widgetsReg, /'hook-widget':/);
  assert.match(widgetsReg, /HookWidget\.vue/);

  const hooksPageSrc = readPkg('pages/HooksPage.vue');
  const pagesIdx = hooksPageSrc.indexOf('data-testid="dev-hooks-section-pages"');
  const widgetsIdx = hooksPageSrc.indexOf('data-testid="dev-hooks-section-widgets"');
  const chatIdx = hooksPageSrc.indexOf('data-testid="dev-hooks-section-chat"');

  assert.ok(pagesIdx > 0 && widgetsIdx > pagesIdx && chatIdx > widgetsIdx, 'Widgets section must sit directly after Pages');
  assert.match(hooksPageSrc, /No custom widgets yet\./);
  assert.match(hooksPageSrc, /Open My Work/);
  assert.match(hooksPageSrc, /'Personal'/);

  const toolsSrc = readPkg('pages/Tools.vue');

  assert.match(toolsSrc, /isPersonalTool\(hook\)/);
  assert.match(toolsSrc, /startTool\('me', tk\)/);
  assert.match(toolsSrc, /!isPersonalTool\(hook\) && userToolInstances\(hook\)\.length > 0/);
  assert.match(toolsSrc, /Personal/);

  const inboxSrc = readPkg('inbox.ts');

  assert.match(inboxSrc, /watchApi\('\/me\/session-asks'/);
  assert.match(inboxSrc, /sessionAsks:\s*src\.sessionAsks/);
  assert.match(inboxSrc, /case 'session-ask':/);
  assert.match(inboxSrc, /\/me\/session-asks\/\$\{\s*encodeURIComponent\(askId\)\s*\}/);

  const modalSrc = readPkg('components/SessionSigninModal.vue');

  assert.match(modalSrc, /Starting your browser/);
  assert.match(modalSrc, /Open in new tab/);
  assert.match(modalSrc, /UiFrame/);
  assert.doesNotMatch(modalSrc, /<style\b/i);

  const shellSrc = readPkg('pages/DevShell.vue');

  assert.match(shellSrc, /SessionSigninModal/);
});
