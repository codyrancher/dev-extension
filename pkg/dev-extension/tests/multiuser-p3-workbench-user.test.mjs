// Multi-user phase 3, N=42 (phase3-checks.md; phase3-plan.md decision 16 and 5.1 step 5): who may use Workbench in
// phase 3 is an administrator, or anyone the apiserver lets use Workbench's API (`get devapis/proxy` in its namespace,
// which Workbench's user ClusterRoles grant; on the test Rancher only, B's test-only binding). Such a person gets a
// record, and their own routes (`p:me`: GET /me, their own agent, its credential and usage, their private workspaces
// and conversations); every other person's route stays an administrator's. Before this, B got 403 from both the guard
// and personHere, so B's drawer never opened.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { callerClassFor } from '../dev-api/caller-class.mjs';
import { personScopeFor } from '../dev-api/person-scope.mjs';
import { routeGuardRule, routeGuardParse, ROUTE_GUARD_CLASS } from '../dev-api/route-guard.mjs';

const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const server = fs.readFileSync(path.join(PKG, 'dev-api/server.mjs'), 'utf8');
const failure = (status, message) => Object.assign(new Error(message), { status });

function slice(name) {
  const start = server.search(new RegExp(`^(async )?function ${ name }\\(`, 'm'));
  const end = server.indexOf('\n}\n', start);

  assert.ok(start >= 0 && end > start, `no ${ name }`);

  return server.slice(start, end + 2);
}

const WORKBENCH = {
  verb: 'get', group: 'ui.dev-extension.internal', resource: 'devapis', subresource: 'proxy', namespace: 'dev-system',
};
// u-a an administrator, u-b bound to Workbench's user ClusterRoles, u-n neither.
const ALLOWED = { 'u-a': ['*'], 'u-b': ['devapis'] };
const ADOPTED = {
  owner: 'local---u-a', userId: 'u-a', agentPod: 'dev-agents/agent', state: 'active', adoptedBy: 'person-adopt',
};
const B = { owner: 'local---u-b', userId: 'u-b', agentPod: '', state: 'active' };

/** The classifier as server.mjs wires it, with an apiserver that answers by ALLOWED. */
function classifier({ workbench = async() => WORKBENCH, review = null } = {}) {
  const reviews = [];
  const people = personScopeFor({ storage: { run: (s, fn) => fn(), getStore: () => undefined }, records: async() => [ADOPTED, B] });
  const c = callerClassFor({
    pods:        async(ip) => (ip === '10.0.7.7' ? [{
      metadata: {
        namespace: 'dev-u-u-b', name: 'agent-5f7c9-x2x', uid: 'uid-u-b', labels: { app: 'agent', 'dev.rancher.io/kind': 'agent-pod', 'pod-template-hash': '5f7c9' }, ownerReferences: [{ kind: 'ReplicaSet', name: 'agent-5f7c9', controller: true }],
      },
      spec:   {},
      status: { phase: 'Running' },
    }] : []),
    instance:    async() => null,
    users:       async() => ['u-a', 'u-b', 'u-n'].map((name) => ({ metadata: { name }, principalIds: [`local://${ name }`] })),
    review:      review || (async(spec) => {
      reviews.push([spec.user, spec.resourceAttributes.resource]);

      return { allowed: (ALLOWED[spec.user] || []).includes(spec.resourceAttributes.resource) && (spec.resourceAttributes.resource === '*' || spec.resourceAttributes.subresource === 'proxy') };
    }),
    agentPerson: (placement) => people.agent(String(placement?.userId || '')),
    finish:      async() => '',
    workbench,
  });
  const as = (username) => c.of({ person: { username, groups: ['system:authenticated'], extra: { principalid: [`local://${ username }`] } } });

  return { c, as, reviews };
}

test('N=42: a holder of Workbench\'s user ClusterRoles is `user`, someone with nothing is not, and an administrator is both', async() => {
  const r = classifier();
  const [a, b, n] = [await r.as('u-a'), await r.as('u-b'), await r.as('u-n')];

  assert.deepEqual([a.admin, a.user], [true, true]);
  assert.deepEqual([b.admin, b.user], [false, true]);
  assert.deepEqual([n.admin, n.user], [false, false]);
  // An administrator is asked once; the others twice, the second time for Workbench's API, then held.
  assert.deepEqual(r.reviews, [['u-a', '*'], ['u-b', '*'], ['u-b', 'devapis'], ['u-n', '*'], ['u-n', 'devapis']]);
  await r.as('u-b');
  assert.equal(r.reviews.length, 5, 'held for the minute');
  // B's own pod acts as B, a user too, so its scripts reach GET /me/agent.
  const pod = await r.c.of({ ip: '10.0.7.7' });

  assert.deepEqual([pod.class, pod.person, pod.admin, pod.user], ['agent', 'local---u-b', false, true]);
  // While the aggregator's group is not known, and when a review fails, who is a user is not known either.
  assert.equal((await classifier({ workbench: async() => null }).as('u-b')).user, null);
  assert.equal((await classifier({ review: async() => Promise.reject(new Error('down')) }).as('u-b')).user, null);
});

test('N=42: the guard lets a user through on their own routes (`p:me`) alone, and an administrator everywhere as before', () => {
  const person = (admin, user) => ({ class: 'person', admin, user, names: ['local---u-b'], finish: '' });
  const me = routeGuardParse('p:me');

  assert.ok(ROUTE_GUARD_CLASS.test('p:me') && !ROUTE_GUARD_CLASS.test('p:me1') && !ROUTE_GUARD_CLASS.test('a:me'));
  assert.deepEqual(me, { kind: 'p', object: '', group: 0, own: true });
  assert.deepEqual(routeGuardRule(person(false, true), me), { pass: true, why: 'their own' });
  assert.deepEqual(routeGuardRule({ ...person(false, true), class: 'agent', person: 'local---u-b' }, me), { pass: true, why: 'their own' });
  assert.equal(routeGuardRule(person(true, true), me).why, 'administrator');
  for (const [caller, err, why] of [
    [person(false, false), 'You do not have access to Workbench.', 'no workbench access'],
    [person(null, null), 'You do not have access to Workbench.', 'administrator unknown'],
    [{ ...person(false, true), class: 'workspace', proof: true }, null, 'their own'],
  ]) {
    const out = routeGuardRule(caller, me);

    if (err === null) {
      assert.deepEqual([out.pass, out.why], [true, why], JSON.stringify(caller));
    } else {
      assert.deepEqual([out.pass, out.status, out.body.error, out.why], [false, 403, err, why], JSON.stringify(caller));
    }
  }
  // Phase 5 (P5.4): non-admin workbench-user passes `p` routes, while `a` stays admin-only.
  assert.equal(routeGuardRule(person(false, true), routeGuardParse('p')).pass, true);
  assert.equal(routeGuardRule(person(false, true), routeGuardParse('a')).status, 403);
  // Before Finish a user gets what is unfinished, as everyone does.
  assert.equal(routeGuardRule({ ...person(false, true), finish: 'setup' }, me).status, 409);
  // Mutation: drop the guard's `own` pass - the first `their own` assertions fail.
});

test('N=42: the caller\'s own routes, and nothing else, are `p:me`', () => {
  const own = [...server.matchAll(/\['(GET|POST|PUT|PATCH|DELETE)', \/\^([^\n]*?)\$\/, [^\n]*'p:me'\],?\n/g)].map((m) => `${ m[1] } ${ m[2] }`);
  const ownHandler = [...server.matchAll(/\{ method: '(\w+)', pattern: \/\^([^\n]*?)\$\/, cls: 'p:me' \}/g)].map((m) => `${ m[1] } ${ m[2] }`);
  // The usage route's handler spans lines; its class closes it.
  const usage = /\['GET', \/\^\\\/me\\\/usage\$\/, async\(m, url, body, req\) => \{\n[\s\S]{0,600}?\n {2}\}, 'p:me'\],/.test(server);

  assert.deepEqual(own.sort(), [
    'DELETE \\/browser\\/tabs\\/([A-Za-z0-9]+)',
    'DELETE \\/me\\/machine-workspaces\\/([a-z0-9][a-z0-9-]{0,62})',
    'DELETE \\/me\\/machine-workspaces\\/([a-z0-9][a-z0-9-]{0,62})\\/terminals\\/([a-z0-9]{1,16})',
    'DELETE \\/me\\/machines\\/([a-z0-9][a-z0-9-]{0,62})',
    'GET \\/assistant',
    'GET \\/browser\\/contexts',
    'GET \\/conversations',
    'GET \\/defaults\\/layout',
    'GET \\/github\\/signin',
    'GET \\/me',
    'GET \\/me\\/agent',
    'GET \\/me\\/browser',
    'GET \\/me\\/hooks',
    'GET \\/me\\/hooks\\/([a-z0-9][a-z0-9-]{0,62})',
    'GET \\/me\\/hooks\\/([a-z0-9][a-z0-9-]{0,62})\\/versions',
    'GET \\/me\\/hooks\\/repo',
    'GET \\/me\\/hooks\\/status',
    'GET \\/me\\/machine-workspaces\\/([a-z0-9][a-z0-9-]{0,62})',
    'GET \\/me\\/machine-workspaces\\/([a-z0-9][a-z0-9-]{0,62})\\/terminals\\/([a-z0-9]{1,16})\\/terminal(?:\\/[A-Za-z0-9_-]{1,2048})?',
    'GET \\/me\\/machines',
    'GET \\/me\\/machines\\/([a-z0-9][a-z0-9-]{0,62})\\/folders',
    'GET \\/me\\/private-workspaces',
    'GET \\/me\\/ranchers\\/ec2',
    'GET \\/me\\/session-asks',
    'GET \\/me\\/token-ends',
    'GET \\/settings',
    'GET \\/tools\\/me',
    'GET \\/tools\\/me\\/([a-z0-9-]+)',
    'GET \\/tools\\/me\\/([a-z0-9-]+)\\/logs',
    'GET \\/workspaces\\/me\\/pause',
    'PATCH \\/me\\/machine-workspaces\\/([a-z0-9][a-z0-9-]{0,62})\\/terminals\\/([a-z0-9]{1,16})',
    'POST \\/conversations',
    'POST \\/github\\/signin\\/cancel',
    'POST \\/github\\/signin\\/login',
    'POST \\/github\\/signin\\/otp',
    'POST \\/github\\/signin\\/request',
    'POST \\/github\\/signin\\/signout',
    'POST \\/me\\/agent\\/restart',
    'POST \\/me\\/agent\\/start',
    'POST \\/me\\/browser\\/start',
    'POST \\/me\\/hooks\\/([a-z0-9][a-z0-9-]{0,62})\\/storage',
    'POST \\/me\\/hooks\\/repo\\/pull',
    'POST \\/me\\/hooks\\/repo\\/push',
    'POST \\/me\\/hooks\\/workspace',
    'POST \\/me\\/machine-workspaces\\/([a-z0-9][a-z0-9-]{0,62})\\/terminals',
    'POST \\/me\\/machines',
    'POST \\/me\\/machines\\/([a-z0-9][a-z0-9-]{0,62})\\/check',
    'POST \\/me\\/machines\\/([a-z0-9][a-z0-9-]{0,62})\\/password',
    'POST \\/me\\/machines\\/([a-z0-9][a-z0-9-]{0,62})\\/pin',
    'POST \\/me\\/machines\\/([a-z0-9][a-z0-9-]{0,62})\\/scan',
    'POST \\/me\\/machines\\/([a-z0-9][a-z0-9-]{0,62})\\/use-key',
    'POST \\/me\\/machines\\/([a-z0-9][a-z0-9-]{0,62})\\/workspaces',
    'PUT \\/me\\/agent-credential',
    'PUT \\/me\\/hooks\\/repo',
    'PUT \\/me\\/ranchers\\/ec2',
  ]);
  // N=44: the drawer's and browser CDP relay, each the caller's own (multiuser-p3-user-routes.test.mjs holds the page's whole list).
  assert.deepEqual(ownHandler, [
    'GET \\/events\\/stream\\/?',
    'GET \\/agents-api\\/([a-z-]+)',
    'GET \\/me\\/owner',
    'GET \\/browser\\/cdp(?:\\/.*)?',
    'PUT \\/browser\\/cdp(?:\\/.*)?',
    'POST \\/browser\\/cdp(?:\\/.*)?',
    'DELETE \\/browser\\/cdp(?:\\/.*)?',
    'GET \\/events\\/?',
  ]);
  assert.ok(usage, 'GET /me/usage');
  // Several lines each since a start of one may wait in line: it asks for room, and Stop takes it out of line.
  assert.match(server, /\['POST', \/\^\\\/tools\\\/me\\\/\(\[a-z0-9-\]\+\)\$\/, [\s\S]{0,500}?\n {2}\}, 'p:me'\],/);
  assert.match(server, /\['DELETE', \/\^\\\/tools\\\/me\\\/\(\[a-z0-9-\]\+\)\$\/, [\s\S]{0,500}?\n {2}\}, 'p:me'\],/);
  assert.match(server, /\['GET', \/\^\\\/system\\\/agent-tools\$\/, [\s\S]{0,200}?\n {2}\}, 'p:me'\],/);
  assert.match(server, /\['POST', \/\^\\\/conversations\\\/refresh\$\/, [\s\S]{0,300}?\n {2}\}, 'p:me'\],/);
  // Phase 6 (P6.3, P6.4) added 6 multi-line `p:me` routes: /members, /members/search, /members/notify, /members/notifications, /members/notifications/read, /share.
  assert.match(server, /\['GET', \/\^\\\/members\$\/, [\s\S]{0,2000}?\n {2}\}, 'p:me'\],/);
  assert.match(server, /\['GET', \/\^\\\/members\\\/search\$\/, [\s\S]{0,600}?\n {2}\}, 'p:me'\],/);
  assert.match(server, /\['POST', \/\^\\\/members\\\/notify\$\/, [\s\S]{0,2000}?\n {2}\}, 'p:me'\],/);
  assert.match(server, /\['GET', \/\^\\\/members\\\/notifications\$\/, [\s\S]{0,400}?\n {2}\}, 'p:me'\],/);
  assert.match(server, /\['POST', \/\^\\\/members\\\/notifications\\\/read\$\/, [\s\S]{0,400}?\n {2}\}, 'p:me'\],/);
  assert.match(server, /\['POST', \/\^\\\/share\$\/, [\s\S]{0,2000}?\n {2}\}, 'p:me'\],/);
  // Live Hooks Phase 4 (LH4.0) opened 16 `/me/hooks*`, `/hooks/guide`, and `/hooks/stock/:path` routes to `p:me` (43 + 16 = 59),
  // Conversation Hooks Phase 1 added `GET /me/hooks/context` (+1 = 60), Hook Primitives v1.2 added 10 `/me/hook-events`,
  // `/me/session-asks*`, and `/tools/me*` routes (+10 = 70), and hooks private repo sync added 4 `/me/hooks/repo*` routes (+4 = 74).
  // Machines (step B1) added 11 `/me/machines*` and `/me/machine-workspaces/:name` routes (+11 = 85), and step B2 a
  // machine workspace's four terminal-tab routes (+4 = 89). Open a folder reads a machine's folders (+1 = 90).
  // The guard on room added two: what pausing one of the caller's own tools loses, and the pause itself (+2 = 92).
  assert.match(server, /\['POST', \/\^\\\/workspaces\\\/me\\\/running\$\/, [\s\S]{0,700}?\n {2}\}, 'p:me'\],/);
  // When a person's saved tokens end (2026-12-27): their own list alone (+1 = 93).
  // Somebody's first share makes their project (V74, +1 = 94).
  // Putting away a conversation that ended with a share (+1 = 95).
  assert.match(server, /\['DELETE', \/\^\\\/me\\\/ended-conversations\\\/[\s\S]{0,600}?\n {2}\}, 'p:me'\],/);
  assert.equal((server.match(/'p:me'/g) || []).length, 95, 'and no other');
});

/** personHere as server.mjs has it: `person` with no record yet, `caller` as the guard classified them. */
function personHere({ person, caller }) {
  const made = [];
  const fn = new Function('personOf', 'personFinished', 'routeGuard', 'personMade', 'failure', 'adoptAsked', `${ slice('personHere') }\nreturn personHere;`)(
    async() => person, async() => {}, { caller: async() => caller }, (p) => {
      made.push(p.owner);

      return { ...p, record: true };
    }, failure, async() => false,
  );

  return fn({}).then((p) => ({ p, made }), (e) => ({ status: e.status, error: e.message, made }));
}

test('N=42: personHere makes a record for a binding holder as for an administrator, and refuses someone with neither', async() => {
  const noRecord = (owner) => ({ owner, record: false });
  const b = await personHere({ person: noRecord('local---u-b'), caller: { class: 'person', admin: false, user: true } });

  assert.deepEqual([b.made, b.p.record], [['local---u-b'], true]);
  const a = await personHere({ person: noRecord('local---u-a'), caller: { class: 'person', admin: true } });

  assert.deepEqual(a.made, ['local---u-a'], 'an administrator unchanged, with or without `user`');
  for (const caller of [{ class: 'person', admin: false, user: false }, { class: 'person', admin: null, user: null }, { class: 'person', admin: false }]) {
    const n = await personHere({ person: noRecord('local---u-n'), caller });

    assert.deepEqual([n.status, n.error, n.made], [403, 'Only an administrator can use this yet.', []], JSON.stringify(caller));
  }
  // A record already there is theirs whoever they are.
  const kept = await personHere({ person: { owner: 'local---u-b', record: true }, caller: { class: 'person', admin: false, user: false } });

  assert.deepEqual(kept.made, []);
  // Mutation: administrators only again (`caller?.admin !== true`) - B's first assertion fails.
});

test('N=42: a conversation in a workspace nobody owns is still an administrator\'s to start, though POST /conversations is `p:me`', async() => {
  const start = (caller) => new Function(
    'conversationRequest', 'wsDeletingNames', 'personOf', 'agentIsTheirs', 'agentPodNamespaceOf', 'agentNotYours', 'privateOwn', 'workspaceRoleOf', 'failure',
    'agentPlacesAdopted', 'LABEL_CLUSTER',
    `${ slice('conversationCreate') }\nreturn conversationCreate;`,
  )(
    () => ({ workspace: 'lte-live' }), () => new Set(), async() => ({ owner: 'local---u-b', names: ['local---u-b'] }), () => false, () => 'dev-u-u-b', async() => '', async() => {},
    async() => ({ caller, inst: { metadata: { labels: {} } }, role: '' }), failure, () => false, 'dev.rancher.io/cluster',
  )({}, {}).then(() => 'passed', (e) => (e.status === 403 ? e.message : 'passed'));

  assert.equal(await start({ class: 'person', admin: false, user: true }), 'This workspace is nobody\'s, so only an administrator starts a conversation in it.');
  assert.equal(await start({ class: 'person', admin: true, user: true }), 'passed', 'past the check, wherever it fails after');
});
