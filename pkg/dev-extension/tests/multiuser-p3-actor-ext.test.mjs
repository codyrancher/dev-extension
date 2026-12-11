// Multi-user phase 3, P3.8's ext-api half (designs/multi-user/phase3-plan.md, 2.8): external-services-api answers
// the command's actor. The proof names the person who started the command (dev-api mints it so, builder A's half and
// tests); ext-api checks that this person may run commands in the workspace now, and reads their store, not the
// owner's. In phase 3 that person is the owner; the check is what lets phase 6's members push as themselves.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';

import { credentialService } from '../ext-api/credential-service.mjs';
import {
  proofMint, proofKeyParse, proofKeyMake, PROOF_HEADER,
} from '../workspace-proof.mjs';

const KEYS = proofKeyParse({ current: proofKeyMake(crypto) });
const OWNER = 'fake-owner';
const MEMBER = 'fake-member';
const TOKENLESS = 'fake-tokenless';
const GITHUB = { [OWNER]: 'FAKE-github-of-owner', [MEMBER]: 'FAKE-github-of-member' };
const RANCHER = { [OWNER]: 'token-fakeowner:FAKEowner1', [MEMBER]: 'token-fakemember:FAKEmember1' };
const INSTALLATIONS = {
  'fake-ws':      { metadata: { name: 'fake-ws', labels: { 'dev.rancher.io/owner': OWNER } }, spec: { namespace: 'dev-fake-ws' } },
  'fake-nobodys': { metadata: { name: 'fake-nobodys', labels: {} }, spec: { namespace: 'dev-fake-nobodys' } },
};
const GIT_ASK = 'protocol=https\nhost=github.com\n\n';

function service({ mode = 'enforce', mayRun } = {}) {
  return credentialService({
    installation: async(name) => INSTALLATIONS[name] || null,
    token:        async(person) => GITHUB[person] || '',
    viewer:       async(person) => `${ person }-gh`,
    rancherToken: async(person) => RANCHER[person] || '',
    proofKeys:    () => KEYS,
    crypto,
    githubProof:  () => mode,
    ...(mayRun ? { mayRun } : {}),
  });
}

/** A session for `person`'s command in `workspace`, redeemed as the workspace's pod does. */
async function sessionFor(credentials, workspace, person) {
  const { ticket } = proofMint({
    crypto, keys: KEYS, workspace, person, origin: 'dev-shell',
  });

  return { [PROOF_HEADER]: (await credentials.redeem(workspace, ticket)).trim() };
}

test('ext-api answers the proof\'s person\'s token once they may run commands there, not the owner\'s', async() => {
  // Phase 6's rule, stood in here: the owner, and one member of the workspace.
  const credentials = service({ mayRun: (where, person) => person === where.owner || (where.workspace === 'fake-ws' && [MEMBER, TOKENLESS].includes(person)) });
  const member = await sessionFor(credentials, 'fake-ws', MEMBER);
  const owner = await sessionFor(credentials, 'fake-ws', OWNER);

  assert.equal(await credentials.git('fake-ws', GIT_ASK, { headers: member }), `protocol=https\nhost=github.com\nusername=${ MEMBER }-gh\npassword=${ GITHUB[MEMBER] }\n`);
  assert.equal(await credentials.gh('fake-ws', { headers: member }), `${ GITHUB[MEMBER] }\n`);
  assert.equal(await credentials.rancher('fake-ws', { headers: member }), `${ RANCHER[MEMBER] }\n`);
  assert.deepEqual(await credentials.whoami('fake-ws', { headers: member }), {
    workspace: 'fake-ws', owner: OWNER, actor: MEMBER, login: `${ MEMBER }-gh`, hasToken: true, proof: 'dev-shell',
  });
  assert.deepEqual({ ...credentials.report().lastAnswer, at: '' }, {
    workspace: 'fake-ws', owner: OWNER, actor: MEMBER, route: 'whoami', at: '',
  });

  // One who saved no token is given nobody's, the owner's least of all.
  const tokenless = await sessionFor(credentials, 'fake-ws', TOKENLESS);

  await assert.rejects(credentials.gh('fake-ws', { headers: tokenless }), (e) => e.status === 404 && e.message.includes(TOKENLESS));
  assert.equal((await credentials.whoami('fake-ws', { headers: tokenless })).hasToken, false);

  assert.equal(await credentials.gh('fake-ws', { headers: owner }), `${ GITHUB[OWNER] }\n`);
  assert.equal(await credentials.rancher('fake-ws', { headers: owner }), `${ RANCHER[OWNER] }\n`);
  assert.deepEqual(await credentials.whoami('fake-ws', { headers: owner }), {
    workspace: 'fake-ws', owner: OWNER, login: `${ OWNER }-gh`, hasToken: true, proof: 'dev-shell',
  }, 'the owner\'s own command names no actor apart');
  // Mutation: answer the owner's (tokenFor and rancherToken read where.owner) - the member is given the owner's token.
});

test('phase 3\'s rule: only the owner may, so a proof naming anybody else is refused, and nobody\'s workspace gives no one a token', async() => {
  const credentials = service();
  const { ticket } = proofMint({
    crypto, keys: KEYS, workspace: 'fake-ws', person: MEMBER, origin: 'dev-shell',
  });

  await assert.rejects(credentials.redeem('fake-ws', ticket), (e) => e.status === 403 && /may not run commands/.test(e.message));

  const owner = await sessionFor(credentials, 'fake-ws', OWNER);

  assert.equal(await credentials.gh('fake-ws', { headers: owner }), `${ GITHUB[OWNER] }\n`);

  // Nobody's workspace takes a proof naming nobody, as phase 1's did (an administrator's command), and no store answers it.
  const nobody = await sessionFor(credentials, 'fake-nobodys', '');
  const { ticket: claimed } = proofMint({
    crypto, keys: KEYS, workspace: 'fake-nobodys', person: MEMBER, origin: 'dev-shell',
  });

  await assert.rejects(credentials.gh('fake-nobodys', { headers: nobody }), (e) => e.status === 404);
  await assert.rejects(credentials.rancher('fake-nobodys', { headers: nobody }), (e) => e.status === 404);
  assert.equal((await credentials.whoami('fake-nobodys', { headers: nobody })).hasToken, false);
  await assert.rejects(credentials.redeem('fake-nobodys', claimed), (e) => e.status === 403, 'nor is it anybody\'s to claim');
  // Mutation: the default mayRun says yes to anybody - the member's ticket is redeemed.
});

test('report mode: a command with no proof is still the owner\'s, as before', async() => {
  const credentials = service({ mode: 'report' });

  assert.equal(await credentials.gh('fake-ws', { headers: {} }), `${ GITHUB[OWNER] }\n`);
  assert.deepEqual(await credentials.whoami('fake-ws', { headers: {} }), {
    workspace: 'fake-ws', owner: OWNER, login: `${ OWNER }-gh`, hasToken: true,
  });
  assert.equal(credentials.report().proofs.noProof, 2);
  await assert.rejects(credentials.gh('fake-nobodys', { headers: {} }), (e) => e.status === 404, 'nobody\'s workspace, nobody\'s token (S18)');
});
