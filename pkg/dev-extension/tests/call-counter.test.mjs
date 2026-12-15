// Step 0 of the data-model refactor: counting calls (call-counter.mjs, GET /system/calls,
// window.__devCalls).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  callCounter, shapeOf, k8sCall, browserCallKey, execCallKey,
} from '../call-counter.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const source = (file) => fs.readFileSync(path.join(here, '..', file), 'utf8');

test('a report sums whole minutes only, and divides by the minutes it covers', () => {
  let t = Date.parse('2026-11-14T10:00:10Z');
  const counter = callCounter(() => t);

  // The minute the counter started in is partial, so it is never reported.
  counter.count('k8s:list pods', 7);
  t += 60_000;
  counter.count('k8s:list pods', 4);
  counter.count('github:graphql', 2);
  t += 60_000;
  counter.count('k8s:list pods', 6);
  t += 60_000;
  // A call in the current, unfinished minute is not reported either.
  counter.count('k8s:list pods', 100);

  const r = counter.report(5);

  assert.equal(r.covered, 2, 'two whole minutes since the one it started in');
  assert.equal(r.perMinute['k8s:list pods'], 5);
  assert.equal(r.perMinute['github:graphql'], 1);
  assert.deepEqual(r.groups, { k8s: 5, github: 1 });
  assert.equal(r.total, 6);
  assert.equal(counter.report(1).perMinute['k8s:list pods'], 6, 'the last whole minute alone');
});

test('a counter keeps half an hour and no more', () => {
  let t = Date.parse('2026-11-14T10:00:00Z');
  const counter = callCounter(() => t);

  for (let i = 0; i < 40; i++) {
    t += 60_000;
    counter.count('x:y');
  }
  t += 60_000;
  assert.equal(counter.report(60).covered, 30);
});

test('paths, Kubernetes calls, page requests and execs each get one stable key', () => {
  assert.equal(shapeOf('/workspaces/lte-pr-19838/setup'), '/workspaces/{name}/setup');
  assert.equal(shapeOf('/my-work/pr/19838?repo=a/b'), '/my-work/pr/{n}');
  assert.equal(shapeOf('/api/v1/namespaces/dev-system/configmaps?watch=1&x=2'), '/api/v1/namespaces/{name}/configmaps?watch');

  assert.equal(k8sCall('GET', '/api/v1/namespaces/dev-agents/pods?labelSelector=a'), 'list pods');
  assert.equal(k8sCall('GET', '/api/v1/namespaces/dev-system/configmaps/dev-prefs'), 'get configmaps');
  assert.equal(k8sCall('GET', '/api/v1/namespaces/dev-system/configmaps?watch=1'), 'watch configmaps');
  assert.equal(k8sCall('PUT', '/api/v1/namespaces/dev-system/configmaps/x'), 'update configmaps');
  assert.equal(k8sCall('GET', '/apis/appsplus.io/v1alpha1/appinstances'), 'list appinstances');
  assert.equal(k8sCall('POST', '/api/v1/namespaces/dev-agents/pods/agent-0/exec?command=sh'), 'create pods/exec');
  assert.equal(k8sCall('GET', '/api/v1/nodes'), 'list nodes');
  assert.equal(k8sCall('GET', '/v1/catalog.cattle.io.uiplugins'), undefined, 'Steve is not the Kubernetes API');

  const origin = 'https://rancher.example';

  assert.equal(browserCallKey('GET', '/k8s/clusters/local/api/v1/namespaces/dev-system/services/http:dev-api:8080/proxy/workspaces/lte-x/setup', origin), 'dev-api:GET /workspaces/{name}/setup');
  assert.equal(browserCallKey('GET', '/k8s/clusters/local/api/v1/namespaces/dev-agents/pods/agent-0:8111/proxy/states', origin), 'state-api:GET /states');
  assert.equal(browserCallKey('GET', '/k8s/clusters/local/api/v1/namespaces/dev-system/configmaps/dev-workspaces', origin), 'k8s:get configmaps');
  assert.equal(browserCallKey('GET', '/v1/catalog.cattle.io.uiplugins?x=1', origin), 'steve:GET catalog.cattle.io.uiplugins');
  assert.equal(browserCallKey('GET', '/v3/clusters', origin), 'norman:GET clusters');
  assert.equal(browserCallKey('POST', 'https://api.github.com/graphql', origin), 'github:graphql');
  assert.equal(browserCallKey('GET', 'https://api.github.com/repos/a/b/pulls/1', origin), 'github:rest GET');
  assert.equal(browserCallKey('GET', 'https://elsewhere.example/x', origin), 'other:elsewhere.example');

  assert.equal(execCallKey('dev-agents', ['sh', '-c', 'exec /seed/agent/sessions.sh states-all']), 'exec:agents sessions.sh states-all');
  assert.equal(execCallKey('dev-lte-pr-9', ['sh', '-c', 'cd $WS && git log -1']), 'exec:workspace git log');
  assert.equal(execCallKey('dev-lte-pr-9', ['sh', '-c', 'cd $WS/dashboard 2>/dev/null || cd $WS; $WS/bin/dev-server stop']), 'exec:workspace dev-server stop');
  assert.equal(execCallKey('dev-agents', ['tmux', 'list-panes', '-a']), 'exec:agents tmux list-panes');
  assert.equal(execCallKey('dev-lte-x', ['sh', '-c', 'sh /workspace/.dev-mwgtw2wg0a7114.sh']), 'exec:workspace .dev-*.sh', 'a script written under a fresh name each run is one key');
  assert.equal(execCallKey('dev-agents', ['sh', '-c', '/seed/shell.sh p-lte-stop-check_stop-check-1']), 'exec:agents shell.sh <conversation>');
  assert.equal(execCallKey('dev-agents', ['sh', '-c', '/seed/shell.sh agent-12']), 'exec:agents shell.sh <conversation>');
  assert.equal(execCallKey('dev-agents', ['sh', '-c', '/seed/sessions.sh list']), 'exec:agents sessions.sh list', 'a verb stays');
  assert.equal(execCallKey('dev-lte-pr-9-storybook', ['cat', '/x']), 'exec:tool cat');
});

test('dev-api counts every fetch, every exec and the hub, and serves them on GET /system/calls', () => {
  const server = source('dev-api/server.mjs');

  assert.match(server, /globalThis\.fetch = \(input, init = \{\}\) => \{/);
  assert.match(server, /function podExec\(namespace, pod, container, command, waitMs = EXEC_WAIT_MS\) \{\n\s*outboundCalls\.count\(execCallKey\(namespace, command\)\);/);
  assert.match(server, /outboundCalls\.count\(`hub:read \$\{ shapeOf\(watch\.path\) \}`\);/);
  assert.match(server, /outboundCalls\.count\(`hub:frame \$\{ shapeOf\(watch\.path\) \}`, watch\.subs\.size\);/);
  assert.match(server, /outboundCalls\.count\(`hub:publish \$\{ shapeOf\(watch\.path\) \}`\);/);
  // Since step C3 the same route also says what this process answered, by who sent it (inbound).
  assert.match(server, /\['GET', \/\^\\\/system\\\/calls\$\/, async\(m, url\) => \{\s+const minutes = [^\n]+\s+return \{ \.\.\.outboundCalls\.report\(minutes\), inbound: inboundCalls\.report\(minutes\),/);
  assert.match(source('dev-api/openapi.mjs'), /'\/system\/calls': \{/, 'and it is in the OpenAPI document');
});

test('the page counts what it calls from the moment the extension loads, and each pushed frame', () => {
  // The product starts in main.ts since the entry gate (live dev Phase 2); index.ts only decides whether it does.
  assert.match(source('main.ts'), /export default function\(plugin: IPlugin(?:,\s*internal\?: any)?\): void \{\n\s*\/\/ [^\n]*\n\s*countPageCalls\(\);/);
  assert.match(source('events.ts'), /countPageCall\(`push:\$\{ shapeOf\(String\(message\.t\)\) \}`\);/);
  assert.match(source('page-calls.ts'), /w\.__devCalls = \{ report: /);
});
