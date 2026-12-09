// Multi-user P1.6a: the command proof (phase1-plan-rev1.md, section 2a), workspace-proof.mjs on its own and as
// external-services-api answers with it over HTTP.
//
// What is pinned here:
//   - a ticket minted, redeemed for a session, and the session verified; each for ten seconds and twelve hours;
//   - a ticket or session for another workspace, or naming somebody who is not the owner now, is refused;
//   - a ticket redeemed twice is a 409, and the session the first redeem made is revoked and counted;
//   - after a rotation `previous` still holds and anything older is refused;
//   - the Rancher route answers with a session only, and nothing logs or reports a ticket or a session.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import crypto from 'node:crypto';
import { AsyncLocalStorage } from 'node:async_hooks';
import { fileURLToPath } from 'node:url';
import {
  proofMint, proofRedeem, proofVerify, proofSessionCheck, proofReplayGuard, proofKeyParse, proofKeyMake, proofKeyRotate,
  PROOF_TICKET_MS, PROOF_SESSION_MS, PROOF_NONCE_MS, PROOF_HEADER, PROOF_KEY_BYTES, PROOF_ORIGINS,
} from '../workspace-proof.mjs';
import {
  credentialService, CRED_RANCHER_PATH, CRED_REDEEM_PATH, CRED_REUSE_DEV_API,
} from '../ext-api/credential-service.mjs';
import { callerAuth, CALLER_AUTH_AUDIENCE } from '../ext-api/caller-auth.mjs';
import { extHttpHandler } from '../ext-api/ext-http.mjs';
import { EXT_OPENAPI } from '../ext-api/ext-openapi.mjs';
import { callCounter } from '../call-counter.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const read = (file) => fs.readFileSync(path.join(here, '..', file), 'utf8');
const sha = (text) => crypto.createHash('sha256').update(text).digest('hex');

const ALICE = 'local---user-alice1';
const BOB = 'local---user-bob22';
// Not a real token's shape beyond what the route checks: a name and a key, both made up.
const RANCHER = { [ALICE]: 'token-alice:aaaa1111', [BOB]: 'token-bob:bbbb2222' };
const T0 = Date.parse('2026-12-08T12:00:00Z');

const keysOf = (data) => proofKeyParse(data);
const KEY_DATA = { current: proofKeyMake(crypto) };
const KEYS = keysOf(KEY_DATA);

function mint(over = {}) {
  return proofMint({
    crypto, keys: KEYS, workspace: 'lte-alice', person: ALICE, origin: 'dev-shell', now: T0, ...over,
  });
}

/** What a call throws, for assert.throws: the status, and whatever is asked of the error. */
const fails = (status, more = {}) => (e) => e.status === status && Object.entries(more).every(([k, v]) => (v instanceof RegExp ? v.test(e[k]) : e[k] === v));

// ── The module ──────────────────────────────────────────────────────────────────────────────────

test('a ticket is minted, redeemed once for a session, and the session verifies', () => {
  const { ticket, expires } = mint({ conversation: 'a1b2c3' });

  assert.match(ticket, /^t1\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/);
  assert.equal(Date.parse(expires), T0 + PROOF_TICKET_MS);
  const claims = JSON.parse(Buffer.from(ticket.split('.')[1], 'base64url').toString('utf8'));

  assert.deepEqual(Object.keys(claims).sort(), ['c', 'n', 'o', 'p', 'w', 'x']);
  assert.equal(Buffer.from(claims.n, 'base64url').length, 16, 'a 16-byte nonce');
  const guard = proofReplayGuard({ now: () => T0 });
  const made = proofRedeem({
    crypto, keys: KEYS, ticket, workspace: 'lte-alice', owner: ALICE, guard, now: T0 + 50,
  });

  assert.match(made.session, /^s1\./);
  assert.deepEqual(made.claims, {
    w: 'lte-alice', p: ALICE, o: 'dev-shell', c: 'a1b2c3', x: T0 + 50 + PROOF_SESSION_MS, n: claims.n,
  });
  assert.deepEqual(proofVerify({
    crypto, keys: KEYS, proof: made.session, workspace: 'lte-alice', owner: ALICE, guard, now: T0 + 60_000,
  }), made.claims);
  assert.deepEqual(proofSessionCheck({
    crypto, keys: KEYS, headers: { [PROOF_HEADER]: made.session }, workspace: 'lte-alice', owner: ALICE, guard, now: T0 + 60_000,
  }), made.claims);

  // Each kind is only itself: a session is not a ticket, nor a ticket a session.
  assert.throws(() => proofRedeem({
    crypto, keys: KEYS, ticket: made.session, workspace: 'lte-alice', owner: ALICE, guard: proofReplayGuard(), now: T0,
  }), fails(403));
  assert.throws(() => proofVerify({
    crypto, keys: KEYS, proof: ticket, workspace: 'lte-alice', owner: ALICE, now: T0,
  }), fails(403));
  // A signature that does not match, or a payload changed under it.
  const [kind, payload, mac] = made.session.split('.');
  const other = Buffer.from(JSON.stringify({ ...made.claims, p: BOB })).toString('base64url');

  for (const forged of [`${ kind }.${ payload }.${ mac.slice(0, -2) }AA`, `${ kind }.${ other }.${ mac }`, `${ kind }.${ payload }`, '', 'nonsense']) {
    assert.throws(() => proofVerify({
      crypto, keys: KEYS, proof: forged, workspace: 'lte-alice', owner: ALICE, now: T0,
    }), fails(403), forged.slice(0, 12));
  }
  // An unowned workspace's proof names nobody, and holds while it stays unowned.
  const unowned = proofMint({
    crypto, keys: KEYS, workspace: 'lte-free', person: '', origin: 'page', now: T0,
  });

  assert.equal(proofRedeem({
    crypto, keys: KEYS, ticket: unowned.ticket, workspace: 'lte-free', owner: '', guard: proofReplayGuard(), now: T0,
  }).claims.p, '');
});

test('a ticket lasts ten seconds and a session twelve hours', () => {
  const { ticket } = mint();
  const redeem = (at) => proofRedeem({
    crypto, keys: KEYS, ticket, workspace: 'lte-alice', owner: ALICE, guard: proofReplayGuard({ now: () => at }), now: at,
  });

  assert.throws(() => redeem(T0 + PROOF_TICKET_MS), fails(403, { message: /expired/ }));
  const { session } = redeem(T0 + PROOF_TICKET_MS - 1);
  const verify = (at) => proofVerify({
    crypto, keys: KEYS, proof: session, workspace: 'lte-alice', owner: ALICE, now: at,
  });

  assert.ok(verify(T0 + PROOF_SESSION_MS));
  assert.throws(() => verify(T0 + PROOF_TICKET_MS - 1 + PROOF_SESSION_MS), fails(403, { message: /expired/ }));
});

test('a ticket or session for another workspace, or naming somebody who is not the owner now, is refused', () => {
  const { ticket } = mint();
  const guard = proofReplayGuard({ now: () => T0 });

  assert.throws(() => proofRedeem({
    crypto, keys: KEYS, ticket, workspace: 'lte-bob', owner: ALICE, guard, now: T0,
  }), fails(403, { message: /another workspace/ }));
  assert.throws(() => proofRedeem({
    crypto, keys: KEYS, ticket, workspace: 'lte-alice', owner: BOB, guard, now: T0,
  }), fails(403, { message: /not this workspace's owner now/ }));
  assert.throws(() => proofRedeem({
    crypto, keys: KEYS, ticket, workspace: 'lte-alice', owner: '', guard, now: T0,
  }), fails(403), 'nor when the workspace has lost its owner');
  // Refused before the nonce is taken: the right workspace can still redeem it.
  const { session } = proofRedeem({
    crypto, keys: KEYS, ticket, workspace: 'lte-alice', owner: ALICE, guard, now: T0,
  });

  assert.throws(() => proofVerify({
    crypto, keys: KEYS, proof: session, workspace: 'lte-bob', owner: ALICE, now: T0,
  }), fails(403, { message: /another workspace/ }));
  assert.throws(() => proofVerify({
    crypto, keys: KEYS, proof: session, workspace: 'lte-alice', owner: BOB, now: T0,
  }), fails(403, { message: /not this workspace's owner now/ }), 'a workspace handed to Bob stops answering Alice\'s command');
});

test('a ticket redeemed twice is a 409, and the session the first redeem made is revoked', () => {
  let at = T0;
  const guard = proofReplayGuard({ now: () => at });
  const { ticket } = mint();
  const redeem = () => proofRedeem({
    crypto, keys: KEYS, ticket, workspace: 'lte-alice', owner: ALICE, guard, now: at,
  });
  const { session } = redeem();

  assert.throws(redeem, fails(409, { reused: true }));
  assert.throws(() => proofVerify({
    crypto, keys: KEYS, proof: session, workspace: 'lte-alice', owner: ALICE, guard, now: at,
  }), fails(403, { message: /revoked/ }));
  assert.deepEqual(guard.report(), { held: 1, revoked: 1 });
  // The nonce is forgotten once no ticket carrying it could still be in time, and the revocation is held as long as a session lives.
  at = T0 + PROOF_NONCE_MS + 1;
  assert.equal(guard.report().held, 0);
  assert.ok(guard.revoked(JSON.parse(Buffer.from(session.split('.')[1], 'base64url').toString()).n));
  at = T0 + PROOF_SESSION_MS + 1;
  assert.deepEqual(guard.report(), { held: 0, revoked: 0 });
});

test('the key: 32 bytes from the Secret or the mount; after a rotation previous holds and anything older is refused', () => {
  assert.equal(Buffer.from(KEY_DATA.current, 'base64').length, PROOF_KEY_BYTES);
  assert.deepEqual(proofKeyParse({ current: Buffer.from(KEY_DATA.current, 'base64') }), { current: Buffer.from(KEY_DATA.current, 'base64'), previous: null }, 'a mounted file is its bytes');
  for (const bad of [null, {}, { current: '' }, { current: 'c2hvcnQ=' }, { current: crypto.randomBytes(31) }, { current: 'not base64!' }]) {
    assert.equal(proofKeyParse(bad), null, JSON.stringify(bad));
  }
  assert.throws(() => proofMint({
    crypto, keys: null, workspace: 'lte-alice', person: ALICE, origin: 'dev-shell',
  }), fails(503), 'no key, no ticket');

  const first = KEY_DATA;
  const second = proofKeyRotate(crypto, first);
  const third = proofKeyRotate(crypto, second);

  assert.equal(second.previous, first.current);
  assert.notEqual(second.current, first.current);
  assert.deepEqual(proofKeyRotate(crypto, {}).previous, undefined, 'a first key has nothing to keep');
  const signedFirst = mint().ticket;
  const signedSecond = mint({ keys: keysOf(second) }).ticket;
  const redeemWith = (data, ticket) => proofRedeem({
    crypto, keys: keysOf(data), ticket, workspace: 'lte-alice', owner: ALICE, guard: proofReplayGuard({ now: () => T0 }), now: T0,
  });

  assert.ok(redeemWith(second, signedFirst).session, 'signed with what is now previous');
  assert.ok(redeemWith(second, signedSecond).session, 'signed with current');
  assert.throws(() => redeemWith(third, signedFirst), fails(403), 'two rotations old');
  // A session is signed with the key current when it was made, and checked the same way.
  const { session } = redeemWith(second, signedSecond);

  assert.ok(proofVerify({
    crypto, keys: keysOf(third), proof: session, workspace: 'lte-alice', owner: ALICE, now: T0,
  }));
  assert.throws(() => proofVerify({
    crypto, keys: keysOf(proofKeyRotate(crypto, third)), proof: session, workspace: 'lte-alice', owner: ALICE, now: T0,
  }), fails(403));
});

test('what a ticket may say: a workspace, an owner name, one of three origins, a conversation id', () => {
  assert.deepEqual(PROOF_ORIGINS, ['dev-shell', 'page', 'setup']);
  for (const over of [{ workspace: '' }, { workspace: 'Not A Name' }, { person: 'two words' }, { origin: 'shell' }, { conversation: 'a b' }]) {
    assert.throws(() => mint(over), fails(400), JSON.stringify(over));
  }
});

// ── Over HTTP, as external-services-api answers ─────────────────────────────────────────────────

const account = (namespace) => `system:serviceaccount:${ namespace }:dev-workspace`;
const REVIEWS = {
  'sa-alice': { authenticated: true, user: { username: account('dev-lte-alice') }, audiences: [CALLER_AUTH_AUDIENCE] },
  'sa-bob':   { authenticated: true, user: { username: account('dev-lte-bob') }, audiences: [CALLER_AUTH_AUDIENCE] },
};

async function service(t) {
  const owners = { 'lte-alice': ALICE, 'lte-bob': BOB };
  let at = T0;
  const credentials = credentialService({
    installation: async(name) => (name in owners ? { metadata: { name, labels: { 'dev.rancher.io/owner': owners[name] } }, spec: { namespace: `dev-${ name }` } } : null),
    token:        async() => '',
    viewer:       async() => '',
    rancherToken: async(owner) => RANCHER[owner] || '',
    proofKeys:    () => KEYS,
    crypto,
    now:          () => at,
  });
  const logs = [];
  const handler = extHttpHandler({
    service: { tokens: () => [], heard() {} }, jira: null, confluence: null, connections: null, credentials, auth: callerAuth({ review: async(token) => REVIEWS[token] || { authenticated: false }, hash: sha }), calls: callCounter(), asking: new AsyncLocalStorage(), openapi: EXT_OPENAPI, log: (line) => logs.push(line),
  });
  const srv = http.createServer(handler);

  await new Promise((resolve) => srv.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => srv.close(resolve)));
  const url = `http://127.0.0.1:${ srv.address().port }`;
  const ask = async(sa, route, { proof, body } = {}) => {
    const res = await fetch(`${ url }${ route }`, {
      method: body === undefined ? 'GET' : 'POST', body, headers: { authorization: `Bearer ${ sa }`, ...(proof ? { [PROOF_HEADER]: proof } : {}) },
    });

    return { status: res.status, text: await res.text() };
  };

  return {
    ask, credentials, logs, owners, tick: (ms) => {
      at += ms;
    },
  };
}

test('over HTTP: redeemed by the workspace\'s own account, a session gets its owner\'s Rancher token and nothing else', async(t) => {
  const at = await service(t);
  const { ticket } = mint({ now: T0 });
  const redeemed = await at.ask('sa-alice', CRED_REDEEM_PATH, { body: ticket });

  assert.equal(redeemed.status, 200);
  const session = redeemed.text.trim();

  assert.match(session, /^s1\./);
  assert.equal((await at.ask('sa-alice', CRED_RANCHER_PATH, { proof: session })).text, `${ RANCHER[ALICE] }\n`);

  const none = await at.ask('sa-alice', CRED_RANCHER_PATH);

  assert.equal(none.status, 403);
  assert.equal(JSON.parse(none.text).error, 'This command carries no proof; run it through dev-shell.');
  // Alice's session from Bob's workspace: the account places it, and it is not the session's.
  assert.equal((await at.ask('sa-bob', CRED_RANCHER_PATH, { proof: session })).status, 403);
  // Bob's workspace cannot redeem Alice's ticket either.
  assert.equal((await at.ask('sa-bob', CRED_REDEEM_PATH, { body: mint().ticket })).status, 403);

  // The workspace handed to Bob: Alice's command stops being answered within the few seconds the owner is believed.
  at.owners['lte-alice'] = BOB;
  at.tick(6_000);
  assert.equal((await at.ask('sa-alice', CRED_RANCHER_PATH, { proof: session })).status, 403);
  at.owners['lte-alice'] = ALICE;
  at.tick(6_000);
  assert.equal((await at.ask('sa-alice', CRED_RANCHER_PATH, { proof: session })).status, 200, 'and is again when it is hers');
});

test('over HTTP: a replay is a 409, revokes the first session, and is counted for /system/health', async(t) => {
  const at = await service(t);
  const { ticket } = mint();
  const session = (await at.ask('sa-alice', CRED_REDEEM_PATH, { body: ticket })).text.trim();
  const again = await at.ask('sa-alice', CRED_REDEEM_PATH, { body: ticket });

  assert.equal(again.status, 409);
  assert.match(JSON.parse(again.text).error, /used already[\s\S]*rotate the proof key \(dev-api.s POST \/system\/proof-key\/rotate\) to end it there/);
  assert.equal((await at.ask('sa-alice', CRED_RANCHER_PATH, { proof: session })).status, 403, 'what the first redeem got is revoked');
  const report = at.credentials.report();

  assert.equal(report.proofs.redeemed, 1);
  assert.equal(report.proofs.reused, 1);
  assert.deepEqual(report.proofs.lastReuse, {
    workspace: 'lte-alice', owner: ALICE, at: new Date(T0).toISOString(), devApi: CRED_REUSE_DEV_API,
  });
  assert.match(CRED_REUSE_DEV_API, /POST \/system\/proof-key\/rotate/, 'dev-api revokes nothing: the key\'s rotation is what ends it there');
  assert.equal(report.proofs.revoked, 1);
});

test('nothing logs or reports a ticket or a session', async(t) => {
  const printed = [];
  const keep = { log: console.log, error: console.error, warn: console.warn };

  for (const name of Object.keys(keep)) {
    console[name] = (...args) => printed.push(args.join(' '));
  }
  t.after(() => Object.assign(console, keep));
  const at = await service(t);
  const { ticket } = mint();
  const session = (await at.ask('sa-alice', CRED_REDEEM_PATH, { body: ticket })).text.trim();

  await at.ask('sa-alice', CRED_REDEEM_PATH, { body: ticket });
  await at.ask('sa-alice', CRED_RANCHER_PATH, { proof: session });
  await at.ask('sa-bob', CRED_RANCHER_PATH, { proof: session });
  await at.ask('sa-alice', CRED_RANCHER_PATH, { proof: `${ session.slice(0, -4) }AAAA` });
  Object.assign(console, keep);
  const said = [...at.logs, ...printed, JSON.stringify(at.credentials.report())].join('\n');
  // Each part of each, so a ticket cut into pieces is caught as well as a whole one.
  const parts = [ticket, session].flatMap((proof) => proof.split('.').slice(1));

  for (const part of parts) {
    assert.ok(!said.includes(part), 'no ticket or session, nor a piece of one, in a log line or the report');
  }
  // And the modules that handle them never print at all.
  for (const file of ['workspace-proof.mjs', 'ext-api/credential-service.mjs']) {
    assert.doesNotMatch(read(file), /console\.|\blog\(/, file);
  }
});
