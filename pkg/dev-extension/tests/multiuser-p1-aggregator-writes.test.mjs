// Multi-user P1, from builder D's verification run (handoffs/p1-verify-d.md, "For builder B"): at enforce dev-api's
// service proxy carries no proof and answers 401, so a write the aggregator does not forward reaches dev-api no way.
//
// - Forwarded since: an administrator's migration plan, apply and restore (dev-api's own class `a` still refuses anyone
//   else), a conversation's queued text taken back, a workspace's or its agent's browser context, and a pull request's
//   address-feedback prompt. Each reaches dev-api as the caller, and dev-api serves each.
// - Not forwarded, on purpose: `POST /workspaces/<name>/proofs`, which only the agent pod sends.
// - dev-api's GET /openapi.json, whose first segment no resource name can be (a dot), is `devapis/openapi/proxy`.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { UI_AGG_GROUP, UI_AGG_VERSION } from '../ui-aggregator-api/names.mjs';
import {
  uiAggDevApiAllowed, uiAggDevApiTarget, uiAggDevApiRefusal, uiAggDevApiWrite,
} from '../ui-aggregator-api/dev-api-writes.mjs';
import { uiAggStreamGet } from '../ui-aggregator-api/streams.mjs';
import { CONV_ID_PATTERN } from '../dev-api/conv-route.mjs';

const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const expandConvRoutes = (text) => text.replace(/convRoute\((?:'([^']*)')?\)/g, (_, suffix = '') => `/^\\/conversations\\/${ CONV_ID_PATTERN }${ suffix.replace(/\//g, '\\/') }$/`);
const server = expandConvRoutes(fs.readFileSync(path.join(PKG, 'dev-api/server.mjs'), 'utf8'));
const DEVAPIS = `/apis/${ UI_AGG_GROUP }/${ UI_AGG_VERSION }/namespaces/dev-system/devapis`;
const ME = { user: { username: 'u-d', groups: ['system:authenticated'], extra: {} } };

/** dev-api's table routes: method, pattern, and the class when the route is one line (as the migrations' are). */
const ROUTES = [...server.matchAll(/\['(GET|POST|PUT|PATCH|DELETE)', \/\^([^\n]*?)\$\/,([^\n]*)/g)]
  .map((m) => ({ method: m[1], re: new RegExp(`^${ m[2] }$`), cls: /'([a-z]+(?::[a-z0-9]+)?)'\],?$/.exec(m[3])?.[1] }));
const served = (method, route) => ROUTES.find((r) => r.method === method && r.re.test(route));

/** The aggregator's URL for dev-api's `route`: the first segment is the area. */
const at = (route) => {
  const [, area, rest] = /^\/([^/]+)(.*)$/.exec(route);

  return `${ DEVAPIS }/${ area }/proxy${ rest }`;
};

const NEW_WRITES = [
  ['POST', '/system/migrations/grants/plan'], ['POST', '/system/migrations/grants/apply'], ['POST', '/system/migrations/rancher-tokens/restore'],
  ['DELETE', '/conversations/agent-3/queue'], ['DELETE', '/conversations/p-lte-mu-a-ws1_review-2/queue'],
  ['POST', '/browser/contexts/lte-mu-a-ws1'], ['POST', '/browser/contexts/lte-mu-a-ws1/reviewer-2'],
  ['POST', '/workspaces/lte-mu-a-ws1/address-feedback'],
];

test('the five writes D found unreachable at enforce are forwarded to dev-api as the caller, and dev-api serves each', async() => {
  for (const [method, route] of NEW_WRITES) {
    assert.ok(uiAggDevApiAllowed(method, route), `${ method } ${ route } is forwarded`);
    assert.ok(served(method, route), `dev-api serves ${ method } ${ route }`);
    const asked = [];
    const answer = await uiAggDevApiWrite({
      method, target: uiAggDevApiTarget(at(route)), search: '?x=1', type: 'application/json', from: null, identity: ME, devApi: { write: async(identity, request) => asked.push({ identity, ...request }) && { status: 200, text: '{}' } },
    });

    assert.equal(answer.status, 200, `${ method } ${ route }`);
    assert.deepEqual(asked.map((a) => [a.identity, a.method, a.path]), [[ME, method, `${ route }?x=1`]]);
  }
});

test('the migrations stay an administrator\'s: dev-api\'s own class `a` decides, and the aggregator adds no road around it', () => {
  for (const action of ['plan', 'apply', 'restore']) {
    assert.equal(served('POST', `/system/migrations/grants/${ action }`).cls, 'a', action);
  }
  // Nothing else under /system is forwarded: only the three actions on a migration's name.
  for (const [method, route] of [
    ['POST', '/system/migrations/grants'], ['DELETE', '/system/migrations/grants/plan'], ['POST', '/system/migrations/grants/plan/x'], ['POST', '/system/migrations/Grants/plan'],
    ['POST', '/system/migrations/grants/forget'], ['POST', '/system/proof-key/rotate'], ['POST', '/system/calls'],
  ]) {
    assert.ok(!uiAggDevApiAllowed(method, route), `${ method } ${ route } is not forwarded`);
  }
});

test('not forwarded: a dev-shell ticket (the agent pod\'s alone), and shapes beside the new ones', async() => {
  for (const [method, route] of [
    ['POST', '/workspaces/lte-mu-a-ws1/proofs'], ['PATCH', '/conversations/agent-3/queue'], ['PUT', '/conversations/agent-3/queue'], ['DELETE', '/conversations/agent-3/queue/1'],
    ['POST', '/browser/contexts'], ['POST', '/browser/contexts/lte-x/a/b'], ['PUT', '/browser/contexts/lte-x'], ['POST', '/browser/contexts/LTE'],
    ['DELETE', '/workspaces/lte-x/address-feedback'], ['POST', '/workspaces/lte-x/address-feedback/now'],
  ]) {
    assert.ok(!uiAggDevApiAllowed(method, route), `${ method } ${ route } is not forwarded`);
  }
  const proofs = await uiAggDevApiWrite({
    method: 'POST', target: uiAggDevApiTarget(at('/workspaces/lte-mu-a-ws1/proofs')), identity: ME, devApi: { write: async() => assert.fail('dev-api was asked') },
  });

  assert.equal(proofs.status, 404);
  assert.match(proofs.body.message, /POST \/workspaces\/lte-mu-a-ws1\/proofs is not a write ui-aggregator-api forwards to dev-api/);
});

test('dev-api\'s /openapi.json is devapis/openapi/proxy: read through as dev-api answers it, and nothing written there', async() => {
  assert.ok(served('GET', '/openapi.json'), 'dev-api serves it');
  assert.deepEqual(uiAggDevApiTarget(`${ DEVAPIS }/openapi/proxy`), { namespace: 'dev-system', path: '/openapi.json' });
  // Only the bare name: anything under it is dev-api's own path, as for every other area.
  assert.deepEqual(uiAggDevApiTarget(`${ DEVAPIS }/openapi/proxy/x`), { namespace: 'dev-system', path: '/openapi/x' });
  assert.deepEqual(uiAggDevApiTarget(`${ DEVAPIS }/workspaces/proxy`), { namespace: 'dev-system', path: '/workspaces' });
  assert.equal(uiAggDevApiTarget(`${ DEVAPIS }/openapi.json/proxy`), null, 'the dotted name is still none');

  const target = uiAggDevApiTarget(`${ DEVAPIS }/openapi/proxy`);
  const devApi = { write: async() => assert.fail('a write reached dev-api') };

  assert.equal(uiAggDevApiRefusal({ method: 'GET', target, devApi }), null);
  for (const method of ['POST', 'PUT', 'DELETE']) {
    assert.equal((await uiAggDevApiWrite({
      method, target, identity: ME, devApi,
    })).status, 404, method);
  }
  // The GET as the aggregator makes it (aggregator.mjs: uiAggStreamGet with the write's target): dev-api's path, the query.
  const opened = [];
  const res = {
    writeHead: (status, headers) => Object.assign(res, { status, headers }), end: (text) => Object.assign(res, { text }),
  };
  const status = await uiAggStreamGet({
    req: { method: 'GET', headers: { accept: 'application/json' } }, res, target, search: '?v=1', identity: ME, refusal: null,
    devApi: { open: async(identity, request) => opened.push({ identity, ...request }) && { status: 200, body: { openapi: '3.1.0' } } },
  });

  assert.equal(status, 200);
  assert.deepEqual(opened.map((o) => [o.identity, o.path]), [[ME, '/openapi.json?v=1']]);
  assert.deepEqual(JSON.parse(res.text), { openapi: '3.1.0' });
  const aggregator = fs.readFileSync(path.join(PKG, 'ui-aggregator-api/aggregator.mjs'), 'utf8');

  assert.match(aggregator, /const write = identity\.user \? uiAggDevApiTarget\(url\.pathname\) : null;\n\n\s+if \(write && req\.method === 'GET'\) \{\n\s+uiAggStreamGet\(\{\n\s+req, res, target: write,/);
});
