// external-services-api itself, over an apiserver that lets its account do what the installer's rules and the Role in a
// person's own namespace let it, and nothing else. It asked who a project is shared with and had no right to: the refusal
// was taken for "no member", so every collaborator's commands ran with no credentials at all (V85).
import { after, afterEach, test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { extApiObjects } from '../ext-api-install.mjs';
import { personNamespaceObjects } from '../dev-api/person-namespace.mjs';
import { CALLER_AUTH_AUDIENCE } from '../ext-api/caller-auth.mjs';
import { personIdCanonical, personIdNamespace } from '../person-id.mjs';
import { secretStoreOwnerName } from '../secret-stores.mjs';
import {
  proofKeyMake, proofKeyParse, proofMint, PROOF_HEADER, PROOF_KEY_MOUNT,
} from '../workspace-proof.mjs';
import { read } from './sfc-mount-rig.mjs';
import { cluster } from './rbac-rig.mjs';

const ROOT = 'https://kubernetes.default.svc';
const KEY = proofKeyMake(crypto);
const PROJECTS = '/apis/management.cattle.io/v3/namespaces';
const b64 = (text) => Buffer.from(text).toString('base64');

const objects = extApiObjects({ namespace: 'dev-system', workspacesHostPath: '/var/lib/rancher/dev-workspaces' });
const personRole = (userId) => personNamespaceObjects({ userId, reader: { namespace: 'dev-system', name: 'external-services-api' } }).role.rules;
const clusterWide = [...objects.clusterRole.rules, ...objects.installationsRole.rules];
const within = { 'dev-system': objects.role.rules, [personIdNamespace('u-dana')]: personRole('u-dana'), [personIdNamespace('u-kai')]: personRole('u-kai') };
const api = cluster(clusterWide, within);
const put = (at, object = {}) => api.objects.set(at, { ...object, metadata: { name: at.split('/').pop(), ...object.metadata } });

/** Somebody with a record, a GitHub token and a Rancher token of their own. `signsIn` is how their provider names them. */
function person(userId, signsIn) {
  const namespace = `/api/v1/namespaces/${ personIdNamespace(userId) }`;
  const labels = (kind) => ({ 'dev.rancher.io/kind': kind, 'dev.rancher.io/user': userId });

  put(`/apis/management.cattle.io/v3/users/${ userId }`, { principalIds: [`local://${ userId }`, signsIn] });
  put(namespace, { metadata: { labels: labels('person') } });
  put(`${ namespace }/configmaps/person`, { metadata: { labels: labels('person-record') }, data: { 'person.json': JSON.stringify({
    v: 1, userId, owner: personIdCanonical(userId), state: 'active', moved: ['secrets'], paths: {},
  }) } });
  put(`${ namespace }/secrets/secrets`, { data: { GH_TOKEN: b64(`FAKE-github-${ userId }`) } });
  put(`${ namespace }/secrets/workspace-token`, { data: { token: b64(`token-${ userId.slice(2) }:aaaa1111`) } });
}

/** A workspace of u-dana's in a project of its own, shared as `roles` says, in the namespace `backing`. */
function workspace(name, project, roles, backing = `local-${ project }`) {
  put(`/apis/appsplus.io/v1alpha1/appinstances/${ name }`, { metadata: { labels: { 'dev.rancher.io/owner': personIdCanonical('u-dana') } }, spec: { namespace: `dev-${ name }` } });
  put(`/api/v1/namespaces/dev-${ name }`, { metadata: { annotations: { 'field.cattle.io/projectId': `local:${ project }` } } });
  for (const [userName, roleTemplateName] of roles) {
    put(`${ PROJECTS }/${ backing }/projectroletemplatebindings/${ userName }`, { userName, roleTemplateName });
  }
}

const MEMBERS = [['u-dana', 'workbench-owner'], ['u-kai', 'workbench-collaborator'], ['u-bo', 'workbench-viewer'], ['u-sam', 'project-member']];
const KAI_SIGNS_IN = 'github_user://77';

put('/api/v1/namespaces/dev-system/configmaps/dev-settings');
person('u-dana', 'github_user://11');
person('u-kai', KAI_SIGNS_IN);

// ── The service, in this process: its account's token, its proof key, the apiserver and GitHub are stand-ins ─────────

const asked = new Set();
const logged = [];
/** What the apiserver fails with now, by path; 0 for no answer at all. */
let fails = () => null;
let ahead = 0;
let service = null;
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'ext-rights-'));
const real = { fetch: globalThis.fetch, readFileSync: fs.readFileSync, createServer: http.createServer, now: Date.now, error: console.error };
const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

Date.now = () => real.now() + ahead;
console.error = (...line) => logged.push(line.join(' '));
fs.readFileSync = (file, ...rest) => {
  if (String(file).endsWith('/serviceaccount/token')) {
    return 'its-own-token';
  }

  return String(file) === path.join(PROOF_KEY_MOUNT, 'current') ? Buffer.from(KEY, 'base64') : real.readFileSync(file, ...rest);
};
http.createServer = (...args) => (service = real.createServer(...args));
globalThis.fetch = async(input, init = {}) => {
  const url = String(input?.url || input);

  if (!url.startsWith(ROOT)) {
    return json(200, { login: 'kai-gh' });
  }
  const at = url.slice(ROOT.length);
  const status = fails(at);

  asked.add(at.split('?')[0]);
  if (status !== null) {
    if (!status) {
      throw new TypeError('fetch failed');
    }

    return json(status, { message: `cannot read ${ at }` });
  }
  try {
    const answer = await api.k8s(at, init);

    if (at.endsWith('/tokenreviews')) {
      api.objects.delete(`${ at }/undefined`);
      const { token } = JSON.parse(init.body).spec;

      return json(201, { status: { authenticated: true, user: { username: `system:serviceaccount:dev-${ token }:dev-workspace` }, audiences: [CALLER_AUTH_AUDIENCE] } });
    }

    return json(200, answer);
  } catch (e) {
    return json(e.status || 500, { message: e.message });
  }
};
Object.assign(process.env, { PORT: '0', GITHUB_STORE_DIR: path.join(home, 'items'), DEV_CRED_GITHUB_PROOF: 'enforce' });
await import('../ext-api/server.mjs');
if (!service.listening) {
  await new Promise((resolve) => service.once('listening', resolve));
}
after(() => {
  Object.assign(console, { error: real.error });
  process.emit('SIGTERM');
  service.closeAllConnections();
  fs.rmSync(home, { recursive: true, force: true });
});

afterEach(() => {
  fails = () => null;
});

/** One request of the workspace `name`'s own account. */
async function ask(name, route, { body, proof } = {}) {
  const res = await real.fetch(`http://127.0.0.1:${ service.address().port }${ route }`, {
    method: body === undefined ? 'GET' : 'POST', body, headers: { authorization: `Bearer ${ name }`, ...(proof ? { [PROOF_HEADER]: proof } : {}) },
  });

  return { status: res.status, text: (await res.text()).trim() };
}

/** What a command of `who` in the workspace is told when it trades its ticket: a session, or why not. */
const redeem = (name, who) => ask(name, '/credentials/proofs/redeem', { body: proofMint({
  crypto, keys: proofKeyParse({ current: KEY }), workspace: name, person: who, origin: 'dev-shell',
}).ticket });

/** Past everything the service holds. */
const later = () => (ahead += 61_000);

// ── The tests ────────────────────────────────────────────────────────────────────────────────────────────────────────

test('a collaborator\'s commands get their own credentials, by whichever name their provider gives them, and nobody else\'s', async() => {
  workspace('lte-one', 'p-one', MEMBERS);
  for (const who of [personIdCanonical('u-kai'), secretStoreOwnerName(KAI_SIGNS_IN)]) {
    const session = await redeem('lte-one', who);

    assert.equal(session.status, 200, session.text);
    assert.deepEqual(await ask('lte-one', '/credentials/gh', { proof: session.text }), { status: 200, text: 'FAKE-github-u-kai' });
    assert.deepEqual(await ask('lte-one', '/credentials/rancher', { proof: session.text }), { status: 200, text: 'token-kai:aaaa1111' });
  }
  for (const [who, why] of [['u-bo', /viewer may not run commands/], ['u-sam', /may not run commands/], ['u-eve', /may not run commands/]]) {
    const refused = await redeem('lte-one', personIdCanonical(who));

    assert.equal(refused.status, 403, who);
    assert.match(refused.text, why);
  }
});

test('a project from before Rancher named its namespace for the cluster too is shared all the same', async() => {
  workspace('lte-old', 'p-old', MEMBERS, 'p-old');
  assert.equal((await redeem('lte-old', personIdCanonical('u-kai'))).status, 200);
  assert.equal((await redeem('lte-old', personIdCanonical('u-eve'))).status, 403);
});

test('every read the service makes is one it has a right to, and it has no right it does not use', () => {
  assert.deepEqual(api.refused, []);
  // Each address in the service's own files, so a read added later fails here until a test above makes it.
  const files = fs.readdirSync(new URL('../ext-api/', import.meta.url)).map((f) => `ext-api/${ f }`);
  const written = files.flatMap((f) => [...read(f).matchAll(/(?:`|')(\/apis?\/[^`'\n]+)(?:`|')/g)].map((m) => m[1]));
  const shape = (at) => new RegExp(`^${ at.split(/\$\{[^}]*\}/).map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('[^/]+') }$`);

  assert.ok(written.length >= 8, written.join('\n'));
  assert.deepEqual(written.filter((at) => ![...asked].some((one) => shape(at).test(one))), []);
  assert.ok(asked.has('/api/v1/namespaces/dev-system/configmaps/dev-settings'), 'and the settings, which dev-settings.mjs reads');

  const used = [...asked].map((at) => at.split('/').filter(Boolean));
  const uses = (resource, named) => used.some((parts) => parts.at(named ? -2 : -1) === resource);

  for (const { resources, verbs } of [...clusterWide, ...objects.role.rules]) {
    assert.deepEqual([resources.length, verbs.length], [1, 1]);
    assert.ok(uses(resources[0], verbs[0] === 'get'), `${ verbs[0] } ${ resources[0] }`);
  }
});

test('a read that failed is not "no member": they are asked to ask again, and the next one is answered', async() => {
  const reads = {
    members: { at: (at) => at.endsWith('/projectroletemplatebindings'), who: personIdCanonical('u-kai') },
    place:   { at: (at) => at.startsWith('/api/v1/namespaces/dev-lte-'), who: personIdCanonical('u-kai') },
    users:   { at: (at) => at.endsWith('/v3/users') },
  };

  for (const [what, { at, who }] of Object.entries(reads)) {
    for (const status of [403, 500, 0]) {
      const name = `lte-${ what }-${ status }`;
      const late = `u-late-${ what }-${ status }`;

      later();
      // Somebody who came after the last list of users: those in it are still known while it can't be read.
      person(late, `github_user://${ late }`);
      workspace(name, `p-${ what }-${ status }`, [...MEMBERS, [late, 'workbench-collaborator']]);
      fails = (url) => (at(url) ? status : null);
      for (let n = 0; n < 2; n++) {
        const told = await redeem(name, who || secretStoreOwnerName(`github_user://${ late }`));

        assert.equal(told.status, 503, `${ name }: ${ told.text }`);
        assert.match(told.text, /could not be read \((?:403|500|no answer)\); ask again\./);
      }
      if (what === 'users') {
        assert.equal((await redeem(name, secretStoreOwnerName(KAI_SIGNS_IN))).status, 200, 'known from the list before');
        // Read again after five seconds, whoever asks; the other two at once.
        ahead += 6_000;
      }
      fails = () => null;
      assert.equal((await redeem(name, who || secretStoreOwnerName(`github_user://${ late }`))).status, 200, `${ name } is not held`);
    }
  }
  const said = logged.filter((line) => line.includes('could not be read'));

  assert.equal(said.length, 9, said.join('\n'));
  assert.equal(new Set(said).size, 9, 'each cause once');
  assert.doesNotMatch(said.join('\n'), /lte-|p-|u-kai|github/, 'and no name in it');
});

test('somebody Rancher\'s users do not have, and a cluster without projects, are still a no', async() => {
  later();
  workspace('lte-two', 'p-two', MEMBERS);
  assert.equal((await redeem('lte-two', secretStoreOwnerName('github_user://99'))).status, 403);
  later();
  fails = (at) => (at.includes('/management.cattle.io/') ? 404 : null);
  workspace('lte-three', 'p-three', MEMBERS);
  for (const who of [personIdCanonical('u-kai'), secretStoreOwnerName('github_user://99')]) {
    assert.equal((await redeem('lte-three', who)).status, 403, who);
  }
});
