// Multi-user phase 4, Wave 1 (Builder A): unit tests for P4.1 (per-person browser pods & NetworkPolicies),
// P4.3 (VPN admin-only routing allowlist & API lock), P4.6 (`a:defaults` & cluster default layout routes),
// and P4.7 (`GET`/`PATCH /settings`).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  PERSON_BROWSER_NAME, PERSON_BROWSER_ADOPTED, PERSON_BROWSER_IMAGE, PERSON_BROWSER_SERVICES_CM,
  PERSON_BROWSER_KIND, PERSON_BROWSER_PORTS,
  personBrowserAdopted, personBrowserNamespace, personBrowserPlace, personBrowserDeployment,
  personBrowserObjects, personBrowserState, personBrowserActions,
} from '../dev-api/person-browser.mjs';
import {
  NETWORK_POLICIES_LABEL, NETWORK_POLICIES_RULES,
  networkPoliciesPersonBrowser, networkPoliciesWanted, networkPoliciesProbe,
} from '../dev-api/network-policies.mjs';
import {
  VPN_ALLOW_EVERY_MS, vpnAllowIps, vpnAllowLoopFor,
} from '../dev-api/vpn-allow.mjs';
import {
  CALLER_CLASS_DEFAULTS_MS, CALLER_CLASS_DEFAULTS_ATTRS, callerClassFor,
} from '../dev-api/caller-class.mjs';
import {
  ROUTE_GUARD_CLASS, routeGuardParse, routeGuardRule, routeGuardFor,
} from '../dev-api/route-guard.mjs';
import { devApiSource } from './dev-api-shipped.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const serverSrc = fs.readFileSync(path.join(here, '..', 'dev-api', 'server.mjs'), 'utf8');
const NAME_LABEL = 'kubernetes.io/metadata.name';

function policyAdmits(policy, from, to, port) {
  const match = (sel, labels) => Object.entries(sel?.matchLabels || {}).every(([k, v]) => labels?.[k] === v) &&
    (sel?.matchExpressions || []).every((e) => e.operator === 'In' && e.values.includes(labels?.[e.key]));

  if (policy.metadata.namespace !== to.namespace || !match(policy.spec.podSelector, to.labels)) {
    return null;
  }

  return policy.spec.ingress.some((rule) => (!rule.ports || rule.ports.some((p) => p.protocol === 'TCP' && port >= p.port && port <= (p.endPort ?? p.port))) &&
    (rule.from || []).some((peer) => {
      if (peer.ipBlock) {
        return !!from.ip && peer.ipBlock.cidr === `${ from.ip }/32`;
      }
      if (!from.namespace) {
        return false;
      }
      const nsOk = peer.namespaceSelector ? match(peer.namespaceSelector, { [NAME_LABEL]: from.namespace }) : from.namespace === policy.metadata.namespace;

      return nsOk && (!peer.podSelector || match(peer.podSelector, from.labels));
    }));
}

// ── P4.1: Per-person browser pods & NetworkPolicies ───────────────────────────────────────────────────────────

test('P4.1: adopted person keeps dev-system/github-browser untouched; non-adopted gets dev-u-<id>/browser', () => {
  const adoptedByAgent = { owner: 'local---u-admin', userId: 'u-admin', agentPod: 'dev-agents/agent' };
  const adoptedByBrowser = { owner: 'local---u-admin', userId: 'u-admin', browser: 'dev-system/github-browser' };
  const other = { owner: 'local---u-bob', userId: 'u-bob' };

  assert.equal(personBrowserAdopted(adoptedByAgent), true);
  assert.equal(personBrowserAdopted(adoptedByBrowser), true);
  assert.equal(personBrowserAdopted(other), false);

  assert.equal(personBrowserNamespace(adoptedByAgent), '');
  assert.equal(personBrowserNamespace(other), 'dev-u-u-bob');

  assert.equal(personBrowserObjects({ person: adoptedByAgent, nodeRoot: '/var/lib/rancher/dev' }), null);
  assert.deepEqual(personBrowserPlace(adoptedByAgent), {
    namespace:   PERSON_BROWSER_ADOPTED.namespace,
    service:     PERSON_BROWSER_ADOPTED.name,
    adopted:     true,
    cdpUrl:      'http://github-browser.dev-system.svc.cluster.local:9222',
    desktopPath: '/api/v1/namespaces/dev-system/services/http:github-browser:3000/proxy/',
  });
  assert.deepEqual(personBrowserPlace(other), {
    namespace:   'dev-u-u-bob',
    service:     PERSON_BROWSER_NAME,
    adopted:     false,
    cdpUrl:      'http://browser.dev-u-u-bob.svc.cluster.local:9222',
    desktopPath: '/api/v1/namespaces/dev-u-u-bob/services/http:browser:3000/proxy/',
  });
});

test('P4.1: non-adopted browser manifest is unprivileged, mounts <nodeRoot>/users/<id>/browser, and scales 0->1->0', () => {
  const bob = { owner: 'local---u-bob', userId: 'u-bob' };
  const srcCm = { data: { 'cdp-proxy': '#!/bin/sh\necho cdp', 'stream-keepalive': '#!/bin/sh\necho keep' } };
  const want = personBrowserObjects({
    person: bob, nodeRoot: '/var/lib/rancher/dev', services: srcCm, apiserverSources: ['172.31.5.10'],
  });

  assert.equal(want.namespace, 'dev-u-u-bob');
  assert.deepEqual(want.objects.map((o) => o.key), ['services', 'service', 'policy', 'deployment']);

  const dep = want.objects.find((o) => o.key === 'deployment').body;
  const container = dep.spec.template.spec.containers[0];

  assert.equal(dep.metadata.namespace, 'dev-u-u-bob');
  assert.equal(dep.metadata.name, 'browser');
  assert.equal(dep.spec.replicas, 0);
  assert.equal(dep.spec.strategy.type, 'Recreate');
  assert.equal(dep.spec.template.spec.hostNetwork, false);
  assert.equal(dep.spec.template.metadata.labels[PERSON_BROWSER_KIND.key], PERSON_BROWSER_KIND.value);
  assert.equal(container.image, PERSON_BROWSER_IMAGE);
  assert.deepEqual(container.securityContext, { privileged: false, allowPrivilegeEscalation: false });
  assert.equal(dep.spec.template.spec.volumes.find((v) => v.name === 'config').hostPath.path, '/var/lib/rancher/dev/users/u-bob/browser');
  assert.equal(dep.spec.template.spec.volumes.find((v) => v.name === 'services').configMap.name, PERSON_BROWSER_SERVICES_CM);

  // Start from scratch creates all 4 objects with deployment scaled to 1.
  const createActions = personBrowserActions({ person: bob, want, have: {}, start: true, version: '0.3.917', now: 1_700_000_000_000 });

  assert.equal(createActions.length, 4);
  assert.equal(createActions[3].method, 'POST');
  assert.equal(createActions[3].body.spec.replicas, 1);

  // Existing deployment at 0 scales to 1 on start.
  const scaleUp = personBrowserActions({
    person: bob, want, have: { exists: ['services', 'service', 'policy', 'deployment'], deployment: { spec: { replicas: 0 } }, services: srcCm }, start: true,
  });

  assert.equal(scaleUp.length, 1);
  assert.equal(scaleUp[0].method, 'PATCH');
  assert.equal(scaleUp[0].body.spec.replicas, 1);

  // Idle stop scales 1 -> 0.
  const scaleDown = personBrowserActions({
    person: bob, want, have: { exists: ['deployment'], deployment: { spec: { replicas: 1 } } }, idle: true,
  });

  assert.equal(scaleDown.length, 1);
  assert.equal(scaleDown[0].method, 'PATCH');
  assert.equal(scaleDown[0].body.spec.replicas, 0);

  // Adopted person never gets actions.
  const adopted = { owner: 'local---u-admin', userId: 'u-admin', agentPod: 'dev-agents/agent' };

  assert.deepEqual(personBrowserActions({ person: adopted, want, have: { deployment: { spec: { replicas: 1 } } }, idle: true }), []);
  assert.deepEqual(personBrowserActions({ person: adopted, want, have: {}, start: true }), []);

  // State machine checks.
  assert.equal(personBrowserState({ deployment: null }).state, 'stopped');
  assert.equal(personBrowserState({ deployment: { spec: { replicas: 0 } } }).state, 'stopped');
  assert.equal(personBrowserState({ deployment: { spec: { replicas: 1 } }, pods: [] }).state, 'starting');
  assert.equal(personBrowserState({
    deployment: { spec: { replicas: 1 } },
    pods:       [{ status: { phase: 'Running', conditions: [{ type: 'Ready', status: 'True' }] } }],
  }).state, 'running');
});

test('P4.1: dev-u-<id>/dev-browser NetworkPolicy admits only dev-api (9222/3000) and apiserver (3000)', () => {
  assert.ok(NETWORK_POLICIES_RULES.includes('person-browser'));
  const wanted = networkPoliciesWanted({
    workspaces:       [{ name: 'ws-a', namespace: 'dev-ws-a', owner: 'local---u-a' }],
    tools:            [],
    browserOwner:     'local---u-a',
    apiserverSources: ['172.31.5.10'],
    personNamespaces: ['dev-u-u-bob'],
  });
  const policy = wanted.find((p) => p.metadata.namespace === 'dev-u-u-bob' && p.metadata.name === 'dev-browser');

  assert.ok(policy, 'dev-u-u-bob/dev-browser is in networkPoliciesWanted');
  assert.equal(policy.metadata.labels[NETWORK_POLICIES_LABEL], 'person-browser');

  const bobBrowser = { namespace: 'dev-u-u-bob', labels: { app: 'browser' } };
  const devApi = { namespace: 'dev-system', labels: { app: 'dev-api' } };
  const apiserver = { ip: '172.31.5.10' };
  const bobAgent = { namespace: 'dev-u-u-bob', labels: { app: 'agent' } };
  const otherPerson = { namespace: 'dev-u-u-alice', labels: { app: 'agent' } };
  const workspace = { namespace: 'dev-ws-a', labels: { app: 'dev-ws-a' } };

  assert.equal(policyAdmits(policy, devApi, bobBrowser, PERSON_BROWSER_PORTS.cdp), true);
  assert.equal(policyAdmits(policy, devApi, bobBrowser, PERSON_BROWSER_PORTS.http), true);
  assert.equal(policyAdmits(policy, apiserver, bobBrowser, PERSON_BROWSER_PORTS.http), true);
  assert.equal(policyAdmits(policy, apiserver, bobBrowser, PERSON_BROWSER_PORTS.cdp), false);

  for (const from of [bobAgent, otherPerson, workspace]) {
    assert.equal(policyAdmits(policy, from, bobBrowser, PERSON_BROWSER_PORTS.cdp), false, `deny ${ from.namespace } on 9222`);
    assert.equal(policyAdmits(policy, from, bobBrowser, PERSON_BROWSER_PORTS.http), false, `deny ${ from.namespace } on 3000`);
  }

  assert.deepEqual(networkPoliciesProbe(policy), {
    via: 'proxy', namespace: 'dev-u-u-bob', service: 'browser', port: 3000, path: '/',
  });
  assert.equal(networkPoliciesPersonBrowser('dev-u-u-bob').spec.ingress.length, 1, 'no empty ipBlock rule when apiserverSources is empty');
});

// ── P4.3: VPN admin-only allowlist & API lock ─────────────────────────────────────────────────────────────────

test('P4.3: vpnAllowIps includes admin & system pods and excludes non-admin & scratch pods', async() => {
  const pods = [
    { metadata: { namespace: 'dev-system', labels: { app: 'dev-api' } }, status: { phase: 'Running', podIP: '10.42.0.10' } },
    { metadata: { namespace: 'dev-system', labels: { app: 'external-services-api' } }, status: { phase: 'Running', podIP: '10.42.0.11' } },
    { metadata: { namespace: 'dev-agents', labels: { app: 'agent' } }, status: { phase: 'Running', podIP: '10.42.0.12' } },
    { metadata: { namespace: 'dev-u-u-admin2', labels: { app: 'agent' } }, status: { phase: 'Running', podIP: '10.42.0.20' } },
    { metadata: { namespace: 'dev-u-u-admin2', labels: { app: 'browser' } }, status: { phase: 'Running', podIP: '10.42.0.21' } },
    { metadata: { namespace: 'dev-ws-admin', labels: {} }, status: { phase: 'Running', podIP: '10.42.0.30' } },
    { metadata: { namespace: 'dev-ws-admin-e2e', labels: {} }, status: { phase: 'Running', podIP: '10.42.0.31' } },
    // Non-admin and unmanaged pods: MUST be excluded.
    { metadata: { namespace: 'dev-u-u-bob', labels: { app: 'agent' } }, status: { phase: 'Running', podIP: '10.42.0.40' } },
    { metadata: { namespace: 'dev-u-u-bob', labels: { app: 'browser' } }, status: { phase: 'Running', podIP: '10.42.0.41' } },
    { metadata: { namespace: 'dev-ws-bob', labels: {} }, status: { phase: 'Running', podIP: '10.42.0.42' } },
    { metadata: { namespace: 'dev-ws-bob-rancher', labels: {} }, status: { phase: 'Running', podIP: '10.42.0.43' } },
    { metadata: { namespace: 'c-scratch', labels: { app: 'curl' } }, status: { phase: 'Running', podIP: '10.42.0.99' } },
    // HostNetwork or terminating pod: MUST be excluded.
    { metadata: { namespace: 'dev-system', labels: { app: 'dev-api' } }, spec: { hostNetwork: true }, status: { phase: 'Running', podIP: '192.168.1.5' } },
    { metadata: { namespace: 'dev-u-u-admin2', deletionTimestamp: '2026-12-12T00:00:00Z' }, status: { phase: 'Running', podIP: '10.42.0.22' } },
  ];
  const instances = [
    { metadata: { name: 'ws-admin', labels: { 'dev.rancher.io/owner': 'local---u-admin2' } } },
    { metadata: { name: 'ws-bob', labels: { 'dev.rancher.io/owner': 'local---u-bob' } } },
  ];
  const toolNamespaces = [
    { metadata: { name: 'dev-ws-admin-e2e', labels: { 'dev.rancher.io/tool-of': 'ws-admin' } } },
    { metadata: { name: 'dev-ws-bob-rancher', labels: { 'dev.rancher.io/tool-of': 'ws-bob' } } },
  ];

  const ips = vpnAllowIps({
    pods, instances, toolNamespaces, adminOwners: new Set(['local---u-admin2']), adminUsers: new Set(['u-admin2']),
  });

  assert.deepEqual(ips, ['10.42.0.10', '10.42.0.11', '10.42.0.12', '10.42.0.20', '10.42.0.21', '10.42.0.30', '10.42.0.31']);

  // Loop pushes only on change or force, and skips when not Lease holder.
  const pushed = [];
  let isHolder = false;
  const loop = vpnAllowLoopFor({
    inputs: async() => ({
      pods, instances, toolNamespaces, adminOwners: new Set(['local---u-admin2']), adminUsers: new Set(['u-admin2']),
    }),
    push:   async(list) => pushed.push(list),
    holder: () => isHolder,
  });

  await loop.tick();
  assert.equal(pushed.length, 0, 'non-holder never pushes');
  isHolder = true;
  await loop.tick();
  assert.equal(pushed.length, 1);
  assert.deepEqual(pushed[0], ips);
  await loop.tick();
  assert.equal(pushed.length, 1, 'unchanged list does not re-push');
  await loop.tick(true);
  assert.equal(pushed.length, 2, 'force re-pushes');
  assert.equal(VPN_ALLOW_EVERY_MS, 15_000);
});

// ── P4.6: `a:defaults` caller class, SAR cache & route guard ──────────────────────────────────────────────────

test('P4.6: a:defaults passes admins and workbench-defaults-editor, refuses others, and revokes within 30s TTL', async() => {
  assert.match('a:defaults', ROUTE_GUARD_CLASS);
  assert.deepEqual(routeGuardParse('a:defaults'), { kind: 'a', object: '', group: 0, defaults: true });

  let now = 1_000_000;
  let bobHasBinding = false;
  let defaultsSarCalls = 0;

  const cc = callerClassFor({
    pods:   async() => [],
    review: async(spec) => {
      if (spec.resourceAttributes?.resource === '*') {
        return { allowed: spec.user === 'u-admin' };
      }
      if (spec.resourceAttributes?.group === CALLER_CLASS_DEFAULTS_ATTRS.group &&
          spec.resourceAttributes?.resource === CALLER_CLASS_DEFAULTS_ATTRS.resource &&
          spec.resourceAttributes?.verb === CALLER_CLASS_DEFAULTS_ATTRS.verb) {
        defaultsSarCalls += 1;

        return { allowed: spec.user === 'u-bob' && bobHasBinding };
      }

      return { allowed: spec.user === 'u-bob' || spec.user === 'u-admin' };
    },
    workbench: async() => ({ verb: 'get', group: 'ui.dev-extension.internal', resource: 'devapis', subresource: 'proxy', namespace: 'dev-system' }),
    now:       () => now,
  });

  const guard = routeGuardFor({
    classify:       (req) => cc.of({ person: req.person }),
    objectOf:       async() => null,
    defaultsEditor: cc.defaultsOf,
    tables:         () => [[
      ['GET', /^\/defaults\/layout$/, null, 'p:me'],
      ['PUT', /^\/defaults\/layout$/, null, 'a:defaults'],
      ['DELETE', /^\/defaults\/layout$/, null, 'a:defaults'],
      ['PUT', /^\/agent-defaults$/, null, 'a:defaults'],
      ['PUT', /^\/comment-style$/, null, 'a:defaults'],
      ['PUT', /^\/actions$/, null, 'a:defaults'],
      ['PUT', /^\/skills\/([a-z0-9-]+)$/, null, 'a:defaults'],
      ['POST', /^\/skills\/([a-z0-9-]+)\/reset$/, null, 'a:defaults'],
      ['PUT', /^\/tours\/([a-z0-9-]+)$/, null, 'a:defaults'],
      ['GET', /^\/settings$/, null, 'p:me'],
      ['PATCH', /^\/settings$/, null, 'a'],
      ['POST', /^\/vpn\/logout$/, null, 'a'],
    ]],
    setting: () => 'enforce',
    now:     () => now,
  });

  const bobReq = () => ({ person: { username: 'u-bob', groups: ['system:authenticated'] } });
  const adminReq = () => ({ person: { username: 'u-admin', groups: ['system:authenticated'] } });

  const defaultRoutes = [
    ['PUT', '/defaults/layout'],
    ['DELETE', '/defaults/layout'],
    ['PUT', '/agent-defaults'],
    ['PUT', '/comment-style'],
    ['PUT', '/actions'],
    ['PUT', '/skills/my-skill'],
    ['POST', '/skills/my-skill/reset'],
    ['PUT', '/tours/intro'],
  ];

  // Without binding: Bob gets 403 on all cluster default routes and PATCH /settings, 200 on GET /defaults/layout & GET /settings.
  assert.equal(await guard.check(bobReq(), 'GET', '/defaults/layout'), null);
  assert.equal(await guard.check(bobReq(), 'GET', '/settings'), null);
  for (const [m, p] of defaultRoutes) {
    assert.equal((await guard.check(bobReq(), m, p))?.status, 403, `Bob without binding refused on ${ m } ${ p }`);
  }
  assert.equal((await guard.check(bobReq(), 'PATCH', '/settings'))?.status, 403);
  assert.equal((await guard.check(bobReq(), 'POST', '/vpn/logout'))?.status, 403);
  assert.equal(defaultsSarCalls, 1, 'cached across all 8 checks');

  // Grant binding and advance past 30 s TTL: Bob passes on all a:defaults routes, still 403 on PATCH /settings & POST /vpn/logout.
  bobHasBinding = true;
  now += CALLER_CLASS_DEFAULTS_MS + 1;
  for (const [m, p] of defaultRoutes) {
    assert.equal(await guard.check(bobReq(), m, p), null, `Bob with binding passes on ${ m } ${ p }`);
  }
  assert.equal((await guard.check(bobReq(), 'PATCH', '/settings'))?.status, 403, 'defaults editor cannot PATCH /settings');
  assert.equal((await guard.check(bobReq(), 'POST', '/vpn/logout'))?.status, 403, 'defaults editor cannot POST /vpn/logout');

  // Revoke binding and advance past 30 s TTL (well under F40.5 60 s requirement): Bob gets 403 again.
  bobHasBinding = false;
  now += CALLER_CLASS_DEFAULTS_MS + 1;
  assert.equal((await guard.check(bobReq(), 'PUT', '/defaults/layout'))?.status, 403, 'revoked within 30 s');

  // Admin passes everything without needing defaults SAR.
  for (const [m, p] of [...defaultRoutes, ['PATCH', '/settings'], ['POST', '/vpn/logout']]) {
    assert.equal(await guard.check(adminReq(), m, p), null, `admin passes on ${ m } ${ p }`);
  }

  // Direct routeGuardRule check.
  assert.equal(routeGuardRule({ class: 'person', admin: false, defaultsEditor: true }, routeGuardParse('a:defaults')).pass, true);
  assert.equal(routeGuardRule({ class: 'person', admin: false, defaultsEditor: false }, routeGuardParse('a:defaults')).status, 403);
});

// ── P4.7 & server wiring checks ───────────────────────────────────────────────────────────────────────────────

test('P4.1/P4.3/P4.6/P4.7: server.mjs and shipped bundle wire browser lifecycle, VPN lock, defaults layout, and settings', () => {
  const shipped = devApiSource();

  assert.match(serverSrc, /personBrowserApply\(person, \{ start: true \}\)/, 'agent start couples browser start');
  assert.match(serverSrc, /personBrowserApply\(person, \{ idle: true \}\)/, 'agent idle-stop couples browser idle-stop');
  assert.match(serverSrc, /phase: 'unavailable', adminOnly: true, asks: \[\]/, 'GET /vpn locks out non-admins');
  assert.match(serverSrc, /CLUSTER_SETTINGS_ALLOWED/, 'PATCH /settings validates allowed non-secret keys');
  assert.match(serverSrc, /defaultsLayoutWrite/, 'PUT /defaults/layout handler present');
  assert.match(serverSrc, /defaultsLayoutDelete/, 'DELETE /defaults/layout handler present');
  assert.match(shipped, /personBrowserActions/, 'person-browser.mjs inlined into dev-api bundle');
  assert.match(shipped, /vpnAllowIps/, 'vpn-allow.mjs inlined into dev-api bundle');
});

test('P4.1/P4.3: new modules follow server-bundle inlining rules (prefix, local named imports, no import.meta)', () => {
  for (const [file, prefix, upper] of [
    ['person-browser.mjs', 'personBrowser', 'PERSON_BROWSER_'],
    ['vpn-allow.mjs', 'vpnAllow', 'VPN_ALLOW_'],
  ]) {
    const src = fs.readFileSync(path.join(here, '..', 'dev-api', file), 'utf8');

    assert.doesNotMatch(src, /import\.meta|__dirname|__filename/, file);
    for (const [, line] of src.matchAll(/^(import [^\n]+)$/gm)) {
      assert.doesNotMatch(line, /\bas\b/, `${ file }: no aliased import: ${ line }`);
      assert.match(line, /';$/, `${ file }: single-quoted import with semicolon: ${ line }`);
    }
    for (const [, name] of src.matchAll(/^export (?:async )?(?:function|const) ([A-Za-z0-9_]+)/gm)) {
      assert.ok(name.startsWith(prefix) || name.startsWith(upper), `${ file }: export ${ name } must start with ${ prefix } or ${ upper }`);
    }
  }
});
