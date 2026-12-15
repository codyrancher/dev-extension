// Multi-user phase 3, P3.8 (designs/multi-user/phase3-plan.md, S20, S21): a command's proof carries its actor.
// workspace-proof.mjs's checks take `may`, whether the person a ticket or session names may run commands in the
// workspace now (ext-api's mayRun), and keep phase 1's rule, that person is the owner, when they are not given it. What
// is answered names the person the proof was minted for, the caller, never the owner the check was handed. ext-api's
// side (which store it reads) is C's, in multiuser-p3-actor-ext.test.mjs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';

import {
  proofMint, proofVerify, proofSessionCheck, proofRedeem, proofReplayGuard, proofKeyParse, proofKeyMake, PROOF_HEADER,
} from '../workspace-proof.mjs';

const KEYS = proofKeyParse({ current: proofKeyMake(crypto) });
const NOW = Date.parse('2026-12-11T10:00:00Z');
const A = 'local---u-a';
const C = 'local---u-c';
const WORKSPACE = 'lte-issue-1';
const refused = (pattern) => (e) => e.status === 403 && pattern.test(e.message);

/** A ticket minted for `person`, and the session it redeems for, checked with `may`. */
function ticketOf(person) {
  return proofMint({
    crypto, keys: KEYS, workspace: WORKSPACE, person, origin: 'dev-shell', now: NOW,
  }).ticket;
}

function redeem(person, { owner = A, may } = {}) {
  return proofRedeem({
    crypto, keys: KEYS, ticket: ticketOf(person), workspace: WORKSPACE, owner, ...(may ? { may } : {}), guard: proofReplayGuard({ now: () => NOW }), now: NOW,
  });
}

test('with `may`, each check takes whoever it allows and refuses whoever it does not, whoever the owner is', () => {
  // A member stand-in: C may run commands in A's workspace, somebody else may not.
  const may = (person) => person === A || person === C;
  const { session } = redeem(C, { may });
  const at = NOW + 1_000;
  const checked = [];
  const asked = (person) => {
    checked.push(person);

    return may(person);
  };

  assert.equal(proofVerify({
    crypto, keys: KEYS, proof: session, workspace: WORKSPACE, owner: A, may: asked, now: at,
  }).p, C, 'proofVerify');
  assert.equal(proofSessionCheck({
    crypto, keys: KEYS, headers: { [PROOF_HEADER]: session }, workspace: WORKSPACE, owner: A, may: asked, now: at,
  }).p, C, 'proofSessionCheck');
  assert.deepEqual(checked, [C, C], '`may` is asked of the person the proof names');
  // Somebody `may` does not allow is refused by all three, even naming the owner.
  const nobody = () => false;

  assert.throws(() => redeem(A, { may: nobody }), refused(/may not run commands in this workspace now/));
  assert.throws(() => proofVerify({
    crypto, keys: KEYS, proof: session, workspace: WORKSPACE, owner: C, may: nobody, now: at,
  }), refused(/may not run commands/));
  assert.throws(() => proofSessionCheck({
    crypto, keys: KEYS, headers: { [PROOF_HEADER]: session }, workspace: WORKSPACE, owner: C, may: nobody, now: at,
  }), refused(/may not run commands/));
  // `may` replaces only the person's rule: the workspace and the time are still checked.
  assert.throws(() => proofVerify({
    crypto, keys: KEYS, proof: session, workspace: 'lte-issue-2', owner: A, may, now: at,
  }), refused(/another workspace/));
});

test('without `may`, the owner rule holds: only a proof naming the owner now is taken', () => {
  const { session } = redeem(A);

  assert.equal(proofVerify({
    crypto, keys: KEYS, proof: session, workspace: WORKSPACE, owner: A, now: NOW,
  }).p, A);
  assert.throws(() => redeem(C), refused(/not this workspace's owner now/), 'a ticket naming somebody else');
  assert.throws(() => proofVerify({
    crypto, keys: KEYS, proof: session, workspace: WORKSPACE, owner: C, now: NOW,
  }), refused(/not this workspace's owner now/), 'a workspace handed over since');
  assert.throws(() => proofSessionCheck({
    crypto, keys: KEYS, headers: { [PROOF_HEADER]: session }, workspace: WORKSPACE, owner: C, now: NOW,
  }), refused(/not this workspace's owner now/));
  // `may: null` is no `may`.
  assert.throws(() => proofSessionCheck({
    crypto, keys: KEYS, headers: { [PROOF_HEADER]: session }, workspace: WORKSPACE, owner: C, may: null, now: NOW,
  }), refused(/not this workspace's owner now/));
});

test('the proof names the caller it was minted for, never the owner it was checked against', () => {
  const may = (person) => person === A || person === C;
  const redeemed = redeem(C, { may });

  assert.equal(redeemed.claims.p, C, 'the session made for C\'s ticket is C\'s');
  const at = NOW + 1_000;
  const verified = proofVerify({
    crypto, keys: KEYS, proof: redeemed.session, workspace: WORKSPACE, owner: A, may, now: at,
  });
  const checked = proofSessionCheck({
    crypto, keys: KEYS, headers: { [PROOF_HEADER]: redeemed.session }, workspace: WORKSPACE, owner: A, may, now: at,
  });

  assert.equal(verified.p, C);
  assert.equal(checked.p, C);
  // And the owner's own command stays the owner's.
  assert.equal(redeem(A, { may }).claims.p, A);
});
