// Multi-user P1.6c: a workspace command proves its person to dev-api (phase1-plan-rev1.md, section 2a and P1.6c;
// spec I7). caller-class.mjs checks the session seed/dev-proof's proxy adds as `x-dev-proof`, and route-guard.mjs
// lets a workspace's pod act as that person on a person's route; without a proof that holds it acts as the workspace
// mode says. Real proofs (workspace-proof.mjs) over a fake cluster, and the guard's own tables.
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { callerClassFor } from '../dev-api/caller-class.mjs';
import { routeGuardFor, ROUTE_GUARD_PROOF_HEADER } from '../dev-api/route-guard.mjs';
import { objectOwnerFor } from '../dev-api/object-owner.mjs';
import { systemHealthProofs } from '../dev-api/system-health.mjs';
import {
  proofMint, proofRedeem, proofReplayGuard, proofVerify, proofKeyParse, proofKeyMake, PROOF_HEADER,
} from '../workspace-proof.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const SERVER = fs.readFileSync(path.join(here, '..', 'dev-api', 'server.mjs'), 'utf8');

const A = 'local---u-a';
const B = 'local---u-b';
const KEYS = proofKeyParse({ current: proofKeyMake(crypto) });
const OTHER_KEYS = proofKeyParse({ current: proofKeyMake(crypto) });

const pod = (namespace, name) => ({
  metadata: { namespace, name, uid: `${ namespace }/${ name }`, labels: {} }, spec: { hostNetwork: false }, status: { phase: 'Running' },
});
const installation = (name, owner) => ({ metadata: { name, labels: owner ? { 'dev.rancher.io/owner': owner } : {} }, spec: { namespace: `dev-${ name }` } });

/** A's workspace `lte-a` at 10.0.0.1, B's `lte-b` at 10.0.0.2; `admins` are the Rancher users a review allows. */
function cluster({ admins = [], keys = KEYS, instances: extra = {} } = {}) {
  const instances = { 'lte-a': installation('lte-a', A), 'lte-b': installation('lte-b', B), ...extra };
  const at = { '10.0.0.1': [pod('dev-lte-a', 'p1')], '10.0.0.2': [pod('dev-lte-b', 'p2')] };
  const c = callerClassFor({
    pods:     async(ip) => at[ip] || [],
    instance: async(name) => instances[name] || null,
    users:    async() => [{ metadata: { name: 'u-a' }, principalIds: ['local://u-a'] }, { metadata: { name: 'u-b' }, principalIds: ['local://u-b'] }],
    review:   async(spec) => ({ allowed: admins.includes(spec.user) }),
    verify:   ({ proof, workspace, owner }) => proofVerify({
      crypto, keys, proof, workspace, owner,
    }),
  });

  return { c, instances };
}

/** A session for `person` on `workspace`, as the broker holds it after redeeming dev-shell's ticket. */
function session(workspace, person, { origin = 'dev-shell', keys = KEYS } = {}) {
  const { ticket } = proofMint({
    crypto, keys, workspace, person, origin,
  });

  return proofRedeem({
    crypto, keys, ticket, workspace, owner: person, guard: proofReplayGuard(),
  }).session;
}

const tables = [[
  ['GET', /^\/prefs\/([a-z0-9][a-z0-9.-]{0,200})$/, null, 'p:prefs1'],
  ['GET', /^\/strata\/notes$/, null, 'p'],
  ['POST', /^\/workspaces\/([a-z0-9-]+)\/node-modules$/, null, 'w:ws1'],
]];

function guardOver(c, { mode = 'enforce', workspace = 'enforce' } = {}) {
  return routeGuardFor({
    classify:         (req) => c.of({ ip: req.ip, proof: req.headers?.[PROOF_HEADER] }),
    objectOf:         objectOwnerFor({ instance: async() => null }),
    ownerUser:        (owner) => c.ownerUser(owner),
    tables:           () => tables,
    setting:          () => mode,
    workspaceSetting: () => workspace,
  });
}

test('the header is the one the guard reserves', () => {
  assert.equal(PROOF_HEADER, ROUTE_GUARD_PROOF_HEADER);
});

test('a workspace pod with a proof that holds is the person it names, with that person\'s rights; without one it is nobody', async() => {
  const { c } = cluster({ admins: ['u-a'] });
  const bare = await c.of({ ip: '10.0.0.1' });

  assert.equal(bare.class, 'workspace');
  assert.equal(bare.proof, null);
  assert.deepEqual(bare.names, []);
  assert.equal(bare.admin, false);
  assert.equal(bare.proofRefused, undefined, 'no proof is not a refused proof');

  const proven = await c.of({ ip: '10.0.0.1', proof: session('lte-a', A) });

  assert.deepEqual(proven.proof, { person: A, origin: 'dev-shell' });
  assert.deepEqual(proven.names, [A]);
  assert.equal(proven.admin, true, 'u-a is an administrator here');
  assert.deepEqual(proven.asOwner, { names: [A], admin: true, user: true });
  assert.deepEqual(c.report().proofs, 1);
});

test('a proof that does not hold is no proof, and why is kept', async() => {
  const { c } = cluster();
  const refused = async(ip, proof) => {
    const caller = await c.of({ ip, proof });

    assert.equal(caller.proof, null);
    assert.deepEqual(caller.names, []);
    assert.equal(caller.admin, false);

    return caller.proofRefused;
  };

  assert.match(await refused('10.0.0.2', session('lte-a', A)), /workspace/i, 'A\'s proof copied into B\'s pod');
  assert.match(await refused('10.0.0.1', session('lte-a', A, { keys: OTHER_KEYS })), /signed/);
  assert.match(await refused('10.0.0.1', 'anything at all'), /not a proof/);
  const { ticket } = proofMint({
    crypto, keys: KEYS, workspace: 'lte-a', person: A, origin: 'dev-shell',
  });

  assert.match(await refused('10.0.0.1', ticket), /not a proof/, 'a ticket is not a session');
  // The workspace changed hands: the proof names who owned it then, not now. A new pod address, as the held
  // placement (and the owner with it) lasts its 15 s.
  const { c: moved } = cluster({ instances: { 'lte-a': installation('lte-a', B) } });

  assert.match((await moved.of({ ip: '10.0.0.1', proof: session('lte-a', A) })).proofRefused, /owner/i);
  assert.equal(c.report().proofsRefused, 4);

  const blind = callerClassFor({
    pods:     async() => [pod('dev-lte-a', 'p1')],
    instance: async() => installation('lte-a', A),
    users:    async() => [],
    review:   async() => ({ allowed: false }),
  });

  assert.match((await blind.of({ ip: '10.0.0.1', proof: session('lte-a', A) })).proofRefused, /checks no proofs/);
});

test('I7: a bare exec in A\'s pod gets 403 on A\'s person routes; a dev-shell command gets through', async() => {
  // A is an administrator here, so the phase 1 rule for a route that names nothing (administrators only) passes A.
  const { c } = cluster({ admins: ['u-a'] });
  const g = guardOver(c);
  const bare = { ip: '10.0.0.1', headers: {} };
  const shell = { ip: '10.0.0.1', headers: { [PROOF_HEADER]: session('lte-a', A) } };
  const nobody = { status: 403, body: { error: 'A workspace\'s command acts for nobody without a proof: run it through dev-shell.' } };

  assert.deepEqual(await g.check({ ...bare }, 'GET', `/prefs/${ A }`), nobody);
  assert.deepEqual(await g.check({ ...bare }, 'GET', '/strata/notes'), nobody);
  assert.equal(await g.check({ ...shell }, 'GET', `/prefs/${ A }`), null);
  assert.equal(await g.check({ ...shell }, 'GET', '/strata/notes'), null);
  // The proof is A's and no more: B's preferences stay B's.
  assert.equal((await g.check({ ...shell }, 'GET', `/prefs/${ B }`))?.status, 403);
  // A proof copied into B's pod holds nothing there, and says so.
  const copied = await g.check({ ip: '10.0.0.2', headers: { [PROOF_HEADER]: session('lte-a', A) } }, 'GET', `/prefs/${ B }`);

  assert.equal(copied.status, 403);
  assert.match(copied.body.error, /does not hold/);
  // A pod's own routes need no proof.
  assert.equal(await g.check({ ...bare }, 'POST', '/workspaces/lte-a/node-modules'), null);

  const report = g.report();

  assert.equal(report.workspaceCompat.proven, 3);
  assert.equal(report.workspaceCompat.refused, 1);
  assert.equal(report.workspaceCompat.count, 0, 'nothing passed as its owner without a proof');
  assert.ok(!JSON.stringify(report).includes(shell.headers[PROOF_HEADER].slice(3, 40)), 'the proof is never kept');
});

test('a non-administrator\'s proof is that person and no more', async() => {
  const { c } = cluster({ admins: [] });
  const g = guardOver(c);
  const shell = { ip: '10.0.0.1', headers: { [PROOF_HEADER]: session('lte-a', A) } };

  assert.equal(await g.check({ ...shell }, 'GET', `/prefs/${ A }`), null);
  assert.deepEqual((await g.check({ ...shell }, 'GET', '/strata/notes'))?.body, { error: 'You do not have access to Workbench.' });
});

test('compat and report still serve a call with no proof, or a refused one, as the owner; counted apart', async() => {
  const { c } = cluster({ admins: [] });

  for (const workspace of ['compat', 'report']) {
    const g = guardOver(c, { workspace });

    assert.equal(await g.check({ ip: '10.0.0.1', headers: {} }, 'GET', `/prefs/${ A }`), null);
    assert.equal(await g.check({ ip: '10.0.0.1', headers: { [PROOF_HEADER]: 'not one' } }, 'GET', `/prefs/${ A }`), null);
    assert.equal(await g.check({ ip: '10.0.0.1', headers: { [PROOF_HEADER]: session('lte-a', A) } }, 'GET', `/prefs/${ A }`), null);
    const { workspaceCompat, wouldRefuse } = g.report();

    assert.equal(workspaceCompat.count, 2, `${ workspace }: the two without a proof that holds passed as the owner`);
    assert.equal(workspaceCompat.proven, 1);
    assert.equal(workspaceCompat.refused, 1);
    assert.equal(wouldRefuse['workspace GET /prefs/local---u-a dev-lte-a']?.why, workspace === 'report' ? 'proof refused' : undefined);
  }
});

test('server.mjs hands the classifier the request\'s proof and checks it with the cluster\'s proof key', () => {
  assert.match(SERVER, /classify: \(req\) => callerClass\.of\(\{[^}]*proof: req\.headers\?\.\[PROOF_HEADER\]/);
  assert.match(SERVER, /verify: +async\(\{ proof, workspace, owner \}\) => \{[\s\S]{0,600}proofVerify\(\{\s*crypto,\s*keys: wsProofKeys,\s*proof,\s*workspace,\s*owner,\s*may:/);
  // Never passed on to agents-api or the aggregator: no handler copies the caller's headers wholesale.
  assert.doesNotMatch(SERVER, /\.\.\.req\.headers\b|headers: req\.headers\b/);
});

test('P1.6b on the health check: the GitHub path\'s mode as ext-api reports it, report unless it says enforce, and the calls with no proof', () => {
  const of = (githubProof, noProof) => systemHealthProofs({ githubProof, proofs: { redeemed: 3, reused: 0, noProof } }).github;

  assert.deepEqual(of(undefined, 2), { mode: 'report', noProof: 2 }, 'an ext-api from before P1.6b reports no mode');
  assert.deepEqual(of('report', 0), { mode: 'report', noProof: 0 });
  assert.deepEqual(of('enforce', 5), { mode: 'enforce', noProof: 5 });
  assert.deepEqual(of('anything else', 'x'), { mode: 'report', noProof: 0 });
});
