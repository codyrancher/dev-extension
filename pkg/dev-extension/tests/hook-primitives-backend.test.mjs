// Backend & pure module unit tests for Hook Primitives v1.2:
//   1. Standing personal `tool` hooks (`scope: personal`)
//   2. Custom hook events ring buffer + owner-scoped Automations + generic session-expired asks
//   3. Custom My Work widgets (`kind: widget` / `type: hook-widget`)
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { personIdNamespace } from '../person-id.mjs';
import {
  TOOL_SCOPES, parseToolYamlToModel, serializeToolModelToYaml, toolStarterYaml,
} from '../hooks/tool-yaml.mjs';
import {
  HOOKS_VALIDATE_KINDS, hooksValidateHook, hooksValidateManifest, hooksValidateToolYaml,
} from '../dev-api/hooks-validate.mjs';
import {
  hooksStoreBuildContext, hooksStoreCreate, hooksStoreParseConfigMap,
} from '../dev-api/hooks-store.mjs';
import {
  USER_TOOL_LABEL,
  USER_TOOL_OWNER_UID_LABEL,
  USER_TOOL_SCOPE_LABEL,
  userToolDeployment,
  userToolIsPersonalNamespace,
  userToolLimitCheck,
  userToolNamespace,
  userToolPersonalNamespace,
  userToolService,
} from '../dev-api/user-tools.mjs';
import {
  HOOK_EVENTS_MAX,
  HOOK_EVENTS_MAX_ASKS,
  hookEventsCreate,
  hookEventsToAutoEvent,
  hookEventsValidateAsk,
  hookEventsValidateEvent,
} from '../dev-api/hook-events.mjs';
import { uiAggDevApiAllowed } from '../ui-aggregator-api/dev-api-writes.mjs';
import { inboxItems, inboxView } from '../inbox-items.mjs';
import {
  WIDGET_TYPES, checkConfig, layoutOf, layoutReadme, titleOf,
} from '../home-layout.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const serverSrc = fs.readFileSync(path.join(here, '..', 'dev-api', 'server.mjs'), 'utf8');

function makeFakeK8s() {
  const cms = new Map();
  let rv = 1;

  return {
    cms,
    async k8s(reqPath, init = {}) {
      const method = (init.method || 'GET').toUpperCase();
      const body = init.body ? JSON.parse(init.body) : null;
      const listMatch = /^\/api\/v1\/namespaces\/([^/]+)\/configmaps(?:\?.*)?$/.exec(reqPath);
      const itemMatch = /^\/api\/v1\/namespaces\/([^/]+)\/configmaps\/([^/?]+)$/.exec(reqPath);

      if (listMatch && method === 'GET') {
        const ns = listMatch[1];
        const items = [...cms.values()].filter((cm) => cm.metadata?.namespace === ns);

        return { items };
      }
      if (listMatch && method === 'POST') {
        const key = `${ listMatch[1] }/${ body.metadata.name }`;
        const stored = { ...body, metadata: { ...body.metadata, resourceVersion: String(rv++) } };

        cms.set(key, stored);

        return stored;
      }
      if (itemMatch) {
        const key = `${ itemMatch[1] }/${ itemMatch[2] }`;

        if (method === 'GET') {
          if (!cms.has(key)) {
            throw Object.assign(new Error('not found'), { status: 404 });
          }

          return cms.get(key);
        }
        if (method === 'PUT') {
          const stored = { ...body, metadata: { ...body.metadata, resourceVersion: String(rv++) } };

          cms.set(key, stored);

          return stored;
        }
        if (method === 'DELETE') {
          cms.delete(key);

          return { status: 'Success' };
        }
      }
      throw Object.assign(new Error(`unhandled ${ method } ${ reqPath }`), { status: 404 });
    },
  };
}

// ── 1. Standing personal `tool` hooks ────────────────────────────────────────────────────────────

test('tool-yaml: round-trips scope: personal, omits lease, enforces scratch mount, keeps workspace default', () => {
  assert.deepEqual(TOOL_SCOPES, ['workspace', 'personal']);
  const wsYaml = toolStarterYaml({ name: 'notebook', image: 'ghcr.io/example/nb:1' });

  assert.doesNotMatch(wsYaml, /^scope:/m);
  assert.match(wsYaml, /^lease: 90$/m);
  assert.equal(parseToolYamlToModel(wsYaml).scope, 'workspace');

  const personalYaml = toolStarterYaml({ name: 'status-feed', image: 'ghcr.io/example/feed:1', scope: 'personal' });

  assert.match(personalYaml, /^scope: personal$/m);
  assert.doesNotMatch(personalYaml, /^lease:/m);
  assert.match(personalYaml, /  - scratch/);
  const parsed = parseToolYamlToModel(personalYaml);

  assert.equal(parsed.scope, 'personal');
  assert.equal(parsed.storage, 'scratch');

  const forcedScratch = serializeToolModelToYaml({
    name:    'status-feed',
    label:   'Status feed',
    scope:   'personal',
    image:   'ghcr.io/example/feed:1',
    port:    '8080',
    storage: 'workspace',
  });

  assert.match(forcedScratch, /  - scratch/);
  assert.doesNotMatch(forcedScratch, /  - workspace/);
  assert.doesNotMatch(forcedScratch, /^lease:/m);
});

test('hooks-validate: validates tool scope, rejects workspace mount on personal tool, preserves scope in meta', () => {
  const validPersonal = [
    'kind: tool',
    'apiVersion: 1',
    'name: status-feed',
    'label: Status feed',
    'scope: personal',
    'image: ghcr.io/example/feed:latest',
    'port: 8080',
    'mounts:',
    '  - scratch',
  ].join('\n');
  const ok = hooksValidateToolYaml(validPersonal);

  assert.equal(ok.ok, true, ok.errors.join('; '));
  assert.equal(ok.spec.scope, 'personal');
  assert.deepEqual(ok.spec.mounts, ['scratch']);

  const badMount = validPersonal.replace('  - scratch', '  - workspace');
  const rejected = hooksValidateToolYaml(badMount);

  assert.equal(rejected.ok, false);
  assert.match(rejected.fields.mounts || '', /Personal tools cannot mount a workspace tree/);

  const badScope = validPersonal.replace('scope: personal', 'scope: cluster');
  const rejectedScope = hooksValidateToolYaml(badScope);

  assert.equal(rejectedScope.ok, false);
  assert.match(rejectedScope.fields.scope || '', /"workspace" or "personal"/);

  const hookCheck = hooksValidateHook({ id: 'status-feed', kind: 'tool', source: validPersonal });

  assert.equal(hookCheck.ok, true);
  assert.equal(hookCheck.meta.scope, 'personal');
});

test('user-tools: personal tool manifests use dev-u-<uid>-<kind>, personal label, no lease/ownerRef, and share maxRunning', () => {
  const nsName = userToolPersonalNamespace('u-alice123', 'u-status-feed');

  assert.equal(nsName, `${ personIdNamespace('u-alice123') }-u-status-feed`);
  const spec = {
    label:     'Status feed',
    scope:     'personal',
    image:     'ghcr.io/example/feed:latest',
    port:      8080,
    scheme:    'http',
    mounts:    ['scratch', 'workspace'],
    resources: { cpu: '500m', memory: '512Mi' },
  };
  const nsObj = userToolNamespace({
    kind:     'u-status-feed',
    spec,
    owner:    'local---u-alice123',
    ownerUid: 'u-alice123',
    scope:    'personal',
  });

  assert.equal(nsObj.metadata.name, `${ personIdNamespace('u-alice123') }-u-status-feed`);
  assert.equal(userToolIsPersonalNamespace(nsObj), true);
  assert.equal(nsObj.metadata.labels[USER_TOOL_SCOPE_LABEL], 'personal');
  assert.equal(nsObj.metadata.labels['dev.rancher.io/tool-of'], undefined);
  assert.equal(nsObj.metadata.labels['pod-security.kubernetes.io/enforce'], 'restricted');
  assert.equal(nsObj.metadata.annotations['dev.rancher.io/lease-expires'], undefined);
  assert.equal(nsObj.metadata.ownerReferences, undefined);

  const depObj = userToolDeployment({
    kind:     'u-status-feed',
    spec,
    owner:    'local---u-alice123',
    ownerUid: 'u-alice123',
    scope:    'personal',
  });

  assert.equal(depObj.metadata.namespace, nsName);
  assert.equal(depObj.metadata.labels[USER_TOOL_SCOPE_LABEL], 'personal');
  assert.equal(depObj.spec.template.spec.automountServiceAccountToken, false);
  assert.equal(depObj.spec.template.spec.containers[0].securityContext.runAsNonRoot, true);
  assert.deepEqual(depObj.spec.template.spec.volumes.map((v) => v.name), ['scratch']);

  const svcObj = userToolService({
    kind:     'u-status-feed',
    spec,
    ownerUid: 'u-alice123',
    scope:    'personal',
  });

  assert.equal(svcObj.metadata.namespace, nsName);
  assert.equal(svcObj.spec.type, 'ClusterIP');

  const wsNs = {
    metadata: {
      name:        'dev-ws1-u-nb',
      labels:      { 'dev.rancher.io/tool': 'u-nb', 'dev.rancher.io/tool-of': 'ws1', [USER_TOOL_LABEL]: 'true', [USER_TOOL_OWNER_UID_LABEL]: 'u-alice123' },
      annotations: { 'dev.rancher.io/tool-label': 'Notebook' },
    },
  };
  const running = [wsNs, nsObj];

  // Starting a 3rd tool when maxRunning=2 is refused across mixed workspace + personal tools.
  assert.equal(userToolLimitCheck('u-alice123', 'me', 'u-other', running, 2).refused, true);
  // Idempotent restart of the same personal tool is allowed.
  assert.equal(userToolLimitCheck('u-alice123', 'me', 'u-status-feed', running, 2).refused, false);
  // Idempotent restart of the same workspace tool is allowed.
  assert.equal(userToolLimitCheck('u-alice123', 'ws1', 'u-nb', running, 2).refused, false);
});

test('dev-api server wiring: reapTools skips personal tools, /tools/me routes exist, and hook events are owner-scoped', () => {
  assert.match(serverSrc, /if \(ns\.metadata\?\.deletionTimestamp \|\| userToolIsPersonalNamespace\(ns\)\)/);
  assert.match(serverSrc, /\['GET', \/\^\\\/tools\\\/me\$\/,/);
  assert.match(serverSrc, /\['POST', \/\^\\\/tools\\\/me\\\/\(\[a-z0-9-\]\+\)\$\/,/);
  assert.match(serverSrc, /\['DELETE', \/\^\\\/tools\\\/me\\\/\(\[a-z0-9-\]\+\)\$\/,/);
  assert.match(serverSrc, /\['GET', \/\^\\\/me\\\/hook-events\$\/,/);
  assert.match(serverSrc, /\['POST', \/\^\\\/me\\\/hook-events\$\/,/);
  assert.match(serverSrc, /\['GET', \/\^\\\/me\\\/session-asks\$\/,/);
  assert.match(serverSrc, /\['POST', \/\^\\\/me\\\/session-asks\$\/,/);
  assert.match(serverSrc, /\['DELETE', \/\^\\\/me\\\/session-asks\\\/\(\[a-z0-9\]\[a-z0-9-\]\{0,62\}\)\$\/,/);
  assert.match(serverSrc, /if \(!event\.owner \|\| def\.owner !== event\.owner\)/);
});

// ── 2. Custom hook events & generic session-expired asks ─────────────────────────────────────────

test('hook-events: validates events, enforces 16 KiB cap, 200-event ring buffer, persistence, filtering, and rate limit', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hook-events-test-'));

  try {
    let clock = Date.parse('2026-12-14T22:00:00.000Z');
    const store = hookEventsCreate({
      rootFor:   (p) => path.join(tmpDir, p.userId),
      now:       () => clock,
      rateLimit: 500,
    });
    const alice = { userId: 'u-alice', owner: 'local---u-alice' };
    const bob = { userId: 'u-bob', owner: 'local---u-bob' };

    assert.throws(() => hookEventsValidateEvent({ source: 'Bad Source', type: 'ok', title: 'Hi' }), { status: 400 });
    assert.throws(() => hookEventsValidateEvent({ source: 'feed', type: 'new', title: 'Hi', url: 'javascript:alert(1)' }), { status: 400 });
    assert.throws(() => hookEventsValidateEvent({ source: 'feed', type: 'new', title: 'Hi', data: { big: 'x'.repeat(17 * 1024) } }), { status: 413 });

    for (let i = 0; i < HOOK_EVENTS_MAX + 5; i++) {
      clock += 1000;
      store.emit(alice, {
        source:  i % 2 === 0 ? 'team-feed' : 'alerts',
        type:    'item-added',
        title:   `Item ${ i }`,
        summary: `Detail ${ i }`,
        url:     `/dashboard/dev/c/_/feed/${ i }`,
        data:    { seq: i },
      });
    }
    store.emit(bob, { source: 'team-feed', type: 'item-added', title: 'Bob item' });

    const allAlice = store.list(alice, { limit: 250 });

    assert.equal(allAlice.total, HOOK_EVENTS_MAX);
    assert.equal(allAlice.events.length, HOOK_EVENTS_MAX);
    assert.equal(allAlice.events[0].title, `Item ${ HOOK_EVENTS_MAX + 4 }`);
    assert.equal(allAlice.events[HOOK_EVENTS_MAX - 1].title, 'Item 5');

    const filtered = store.list(alice, { source: 'alerts', limit: 10 });

    assert.equal(filtered.events.length, 10);
    assert.ok(filtered.events.every((e) => e.source === 'alerts'));

    const bobList = store.list(bob);

    assert.equal(bobList.total, 1);
    assert.equal(bobList.events[0].title, 'Bob item');

    const autoEv = hookEventsToAutoEvent(bobList.events[0]);

    assert.equal(autoEv.source, 'hook');
    assert.equal(autoEv.name, 'hook.team-feed.item-added');
    assert.equal(autoEv.owner, 'local---u-bob');

    // Reload from disk in a fresh store instance.
    const reloaded = hookEventsCreate({ rootFor: (p) => path.join(tmpDir, p.userId) });

    assert.equal(reloaded.list(alice, { limit: 5 }).total, HOOK_EVENTS_MAX);

    // Rate limiter triggers 429.
    const tight = hookEventsCreate({ rateLimit: 2, now: () => clock });

    tight.emit(alice, { source: 'a', type: 'b', title: '1' });
    tight.emit(alice, { source: 'a', type: 'b', title: '2' });
    assert.throws(() => tight.emit(alice, { source: 'a', type: 'b', title: '3' }), { status: 429 });
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('hook-events session asks: validates browser/route modes, upserts idempotently, caps at 20, deletes cleanly', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'session-asks-test-'));

  try {
    let clock = Date.parse('2026-12-14T22:00:00.000Z');
    const store = hookEventsCreate({
      rootFor:   (p) => path.join(tmpDir, p.userId),
      now:       () => clock,
      rateLimit: 100,
    });
    const alice = { userId: 'u-alice', owner: 'local---u-alice' };

    assert.throws(() => hookEventsValidateAsk({ source: 'portal', label: 'Portal', url: 'javascript:void(0)', mode: 'browser' }), { status: 400 });
    assert.throws(() => hookEventsValidateAsk({ source: 'portal', label: 'Portal', url: '../escape', mode: 'route' }), { status: 400 });
    assert.throws(() => hookEventsValidateAsk({ source: 'portal', label: 'Portal', url: 'https://example.test', mode: 'route' }), { status: 400 });

    const first = store.upsertAsk(alice, {
      source: 'portal',
      label:  'Internal Portal',
      reason: 'Background sync paused.',
      url:    'https://portal.example.test/login',
    });

    assert.equal(first.ask.id, 'portal-session');
    assert.equal(first.ask.mode, 'browser');

    clock += 5000;
    const updated = store.upsertAsk(alice, {
      id:     'portal-session',
      source: 'portal',
      label:  'Internal Portal',
      reason: 'Token expired again.',
      url:    'https://portal.example.test/login',
    });

    assert.equal(store.listAsks(alice).asks.length, 1);
    assert.notEqual(updated.ask.fingerprint, first.ask.fingerprint);
    assert.equal(updated.ask.createdAt, first.ask.createdAt);

    // Fill up to HOOK_EVENTS_MAX_ASKS and confirm the 21st fails with 409.
    for (let i = 1; i < HOOK_EVENTS_MAX_ASKS; i++) {
      store.upsertAsk(alice, {
        id:     `ask-${ i }`,
        source: 'portal',
        label:  `Portal ${ i }`,
        url:    `portal/page-${ i }`,
        mode:   'route',
      });
    }
    assert.equal(store.listAsks(alice).asks.length, HOOK_EVENTS_MAX_ASKS);
    assert.throws(() => store.upsertAsk(alice, {
      id: 'ask-overflow', source: 'portal', label: 'Too many', url: 'https://portal.example.test',
    }), { status: 409 });

    assert.deepEqual(store.deleteAsk(alice, 'portal-session'), { ok: true, deleted: true });
    assert.deepEqual(store.deleteAsk(alice, 'portal-session'), { ok: true, deleted: false });
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('ui-aggregator-api allowlist permits hook-events, session-asks, and /tools/me mutations', () => {
  assert.equal(uiAggDevApiAllowed('POST', '/me/hook-events'), true);
  assert.equal(uiAggDevApiAllowed('POST', '/me/session-asks'), true);
  assert.equal(uiAggDevApiAllowed('DELETE', '/me/session-asks/portal-session'), true);
  assert.equal(uiAggDevApiAllowed('POST', '/tools/me/u-status-feed'), true);
  assert.equal(uiAggDevApiAllowed('DELETE', '/tools/me/u-status-feed'), true);
  assert.equal(uiAggDevApiAllowed('POST', '/tools/me/u-status-feed/stop'), true);
});

test('inbox-items: renders sessionAsks under Needs you for all users and resurfaces on new fingerprint', () => {
  const ask = {
    id:          'portal-auth',
    source:      'portal',
    label:       'Internal Portal',
    reason:      'Sync paused until you sign in.',
    url:         'https://portal.example.test/login',
    mode:        'browser',
    at:          '2026-12-14T22:00:00.000Z',
    fingerprint: 'portal-auth:1000',
  };
  const routeAsk = {
    id:          'feed-route',
    source:      'feed',
    label:       'Status Feed',
    reason:      'Check settings.',
    url:         'status-feed/settings',
    mode:        'route',
    at:          '2026-12-14T22:01:00.000Z',
    fingerprint: 'feed-route:2000',
  };
  const items = inboxItems({
    sessionAsks: [ask, routeAsk],
    isAdmin:     false,
    agentOwn:    false,
  });

  assert.equal(items.length, 2);
  const browserItem = items.find((i) => i.id === 'session-ask-portal-auth');

  assert.equal(browserItem.group, 'needs');
  assert.equal(browserItem.icon, 'icon-warning');
  assert.equal(browserItem.tone, 'attention');
  assert.equal(browserItem.dismissible, true);
  assert.equal(browserItem.action.id, 'session-ask');
  assert.equal(browserItem.action.label, 'Sign in');
  assert.equal(browserItem.action.mode, 'browser');

  const routeItem = items.find((i) => i.id === 'session-ask-feed-route');

  assert.equal(routeItem.action.label, 'Open Status Feed');
  assert.equal(routeItem.action.mode, 'route');

  const dismissedView = inboxView([browserItem], {
    'session-ask-portal-auth': { fp: 'portal-auth:1000', dismissed: Date.now() },
  });

  assert.equal(dismissedView.shown.length, 0);
  assert.equal(dismissedView.dismissed.length, 1);

  const reExpired = inboxItems({ sessionAsks: [{ ...ask, fingerprint: 'portal-auth:9999' }] });
  const resurfaced = inboxView(reExpired, {
    'session-ask-portal-auth': { fp: 'portal-auth:1000', dismissed: Date.now() },
  });

  assert.equal(resurfaced.shown.length, 1);
});

// ── 3. Custom My Work widgets (`kind: widget` / `type: hook-widget`) ─────────────────────────────

test('hooks-validate & hooks-store: widget kind validates SFC like page, mirrors as .vue, and renders in context', async() => {
  assert.ok(HOOKS_VALIDATE_KINDS.includes('widget'));
  assert.ok(HOOKS_VALIDATE_KINDS.includes('module'));

  const badManifest = hooksValidateManifest({ id: 'status-card', kind: 'widget', title: '' });

  assert.equal(badManifest.ok, false);
  const okManifest = hooksValidateManifest({ id: 'status-card', kind: 'widget', title: 'Status card', path: '/ignored' });

  assert.equal(okManifest.ok, true);
  assert.equal(okManifest.meta.path, '');

  const badSfc = hooksValidateHook({
    id:     'status-card',
    kind:   'widget',
    title:  'Status card',
    source: '<template><div/></template><script setup>export default {}</script>',
  });

  assert.equal(badSfc.ok, false);

  const goodSfc = '<template><UiText>Hello</UiText></template><script>export default { props: ["api", "config", "widgetId"] };</script>';
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hooks-widget-store-'));

  try {
    const fake = makeFakeK8s();
    const store = hooksStoreCreate({
      k8s:          fake.k8s,
      hooksRootFor: (p) => path.join(tmpDir, p.userId, 'hooks'),
    });
    const caller = { userId: 'u-alice', owner: 'local---u-alice', admin: true };

    await store.put(caller, 'status-card', {
      kind:    'widget',
      title:   'Status card',
      context: 'Shows live service status.',
      source:  goodSfc,
    });
    assert.equal(fs.existsSync(path.join(tmpDir, 'u-alice', 'hooks', 'work', 'status-card.vue')), true);

    const personalToolYaml = toolStarterYaml({ name: 'feed-bridge', image: 'ghcr.io/example/feed:1', scope: 'personal' });

    await store.put(caller, 'feed-bridge', { kind: 'tool', source: personalToolYaml });
    const parsedTool = hooksStoreParseConfigMap(fake.cms.get(`${ personIdNamespace('u-alice') }/hook-feed-bridge`));

    assert.equal(parsedTool.meta.scope, 'personal');

    const ctx = hooksStoreBuildContext(await store.list(caller).then((r) => r.hooks));

    assert.match(ctx.markdown, /## Status card \(`widget`: `status-card`\)/);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('home-layout: hook-widget passes openConfig keys through, validates hook id, and documents itself in layoutReadme', () => {
  assert.ok(WIDGET_TYPES['hook-widget']);
  assert.equal(WIDGET_TYPES['hook-widget'].openConfig, true);

  const good = checkConfig('hook-widget', {
    hook:   'status-card',
    limit:  5,
    filter: { urgent: true },
  });

  assert.deepEqual(good.problems, []);
  assert.deepEqual(good.config, { hook: 'status-card', limit: 5, filter: { urgent: true } });

  const bad = checkConfig('hook-widget', { hook: 'BAD ID!', limit: 3 });

  assert.equal(bad.problems.length, 1);
  assert.equal(bad.config.hook, '');
  assert.equal(bad.config.limit, 3);

  assert.equal(titleOf('hook-widget', { title: 'My feed', config: { hook: 'status-card' } }), 'My feed');
  assert.equal(titleOf('hook-widget', { config: { hook: 'status-card' } }), 'status-card');
  assert.equal(titleOf('hook-widget', { config: { hook: '' } }), 'Custom widget');

  const laid = layoutOf({
    v:       1,
    widgets: [
      { id: 'feed', type: 'hook-widget', size: 'half', collapsed: true, config: { hook: 'status-card', limit: 10 } },
      { id: 'ws', type: 'workspaces' },
    ],
  }, { setupReady: true });

  assert.deepEqual(laid.problems, []);
  assert.equal(laid.widgets.length, 2);
  assert.equal(laid.widgets[0].config.limit, 10);
  assert.match(layoutReadme(), /hook-widget: Custom widget\./);
  assert.match(layoutReadme(), /Any extra config keys are passed through/);
});
