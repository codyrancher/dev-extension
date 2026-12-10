// Who is asking (api.ts currentOwner): one read of /v3/users?me=true however many ask at once, the answer
// kept for the page's life, and an empty answer read again next time. A page load asked fourteen times at
// once (2026-11-27) because only the answer was cached, not the read in flight.
//
// Since multi-user P2.1 (I2) the answer is `local---<user id>` whichever provider the person signed in with, the
// name dev-api and the aggregator derive too. A person who signed in with GitHub was their first principal's,
// `github-user---<n>`, and their store may still be under that name until Finish copies it: personDocOwner reads it
// there only while the canonical one is missing, and counts each use.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { uiAggKubeTarget, uiAggKubeWrite } from '../ui-aggregator-api/kube-writes.mjs';
import { uiAggKubePath } from '../ui-aggregator-write.mjs';
import { UI_AGG_SECRET_STORES } from '../ui-aggregator-api/names.mjs';

const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const api = fs.readFileSync(path.join(PKG, 'api.ts'), 'utf8');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'current-owner-'));
let loads = 0;

process.on('exit', () => fs.rmSync(dir, { recursive: true, force: true }));

/**
 * currentOwner, personDocOwner and the state they keep, out of api.ts with the real owner-name rule, run with a fake
 * read: `devFetch(url, n)` answers each request. Returns the two, `secretStoreName` (the store's name as the save
 * fallback forms it from personDocOwner), and the calls and counts seen.
 */
async function ownerWith(devFetch) {
  const from = api.indexOf("let secretOwner = '';");
  const to = api.indexOf('/**\n * The last read of the store, briefly');
  const rig = { reads: [], counted: [] };
  const file = path.join(dir, `owner-${ ++loads }.ts`);

  assert.ok(from > 0 && to > from, 'currentOwner and personDocOwner are where they were');
  globalThis[`currentOwner${ loads }`] = { rig, devFetch };
  fs.writeFileSync(file, `
import { uiAggOwnerName } from ${ JSON.stringify(pathToFileURL(path.join(PKG, 'ui-aggregator-api', 'owner-name.mjs')).href) };
type Json = any;
const it = globalThis.currentOwner${ loads };
const DEFAULT_CLUSTER = 'local';
const DEV_SYSTEM_NAMESPACE = 'dev-system';
const clusterBase = (cluster: string) => \`/k8s/clusters/\${ cluster }\`;
const devFetch = (url: string) => {
  it.rig.reads.push(url);

  return it.devFetch(url, it.rig.reads.length);
};
const countPageCall = (key: string) => it.rig.counted.push(key);
${ api.slice(from, to) }
// The store's name as the save fallback forms it (saveSecretsViaSteve): api.ts has no reader of it since R2.
const secretStoreName = async() => \`dev-secrets-\${ await personDocOwner('secrets', 'dev-secrets-') }\`;
export { personDocOwner, secretStoreName };
`);
  const mod = await import(pathToFileURL(file).href);

  return { ...rig, ...mod };
}

const STORE = '/k8s/clusters/local/v1/secrets/dev-system/dev-secrets-';
const notFound = () => Promise.reject(Object.assign(new Error('HTTP 404'), { status: 404 }));
const GITHUB_USER = { id: 'u-abc', principalIds: ['github_user://583231', 'local://u-abc'] };

// A timeout, not a hang: without the shared read, thirteen of the fourteen asks never settle.
test('fourteen callers at once make one read, and all hear the same owner', { timeout: 3000 }, async() => {
  let answer;
  const owner = await ownerWith(() => new Promise((resolve) => {
    answer = () => resolve({ data: [{ id: 'u-abc12', principalIds: ['local://u-abc12'] }] });
  }));
  const asked = Array.from({ length: 14 }, () => owner.currentOwner());

  answer();
  const owners = await Promise.all(asked);

  assert.equal(owner.reads.length, 1);
  assert.deepEqual([...new Set(owners)], ['local---u-abc12']);
  // Kept: a later ask reads nothing.
  assert.equal(await owner.currentOwner(), 'local---u-abc12');
  assert.equal(owner.reads.length, 1);
});

test('a failed or empty read is not kept: the next ask reads again', async() => {
  const owner = await ownerWith((url, n) => (n === 1 ? Promise.reject(new Error('401')) : Promise.resolve({ data: [{ id: 'u-x' }] })));

  assert.equal(await owner.currentOwner(), '', 'nobody, rather than a name made of nothing');
  assert.equal(await owner.currentOwner(), 'local---u-x');
  assert.equal(owner.reads.length, 2);
});

test('a person who signed in with GitHub is local---<id>, as a local user is, and the aggregator writes that store for them', async() => {
  const github = await ownerWith(() => Promise.resolve({ data: [GITHUB_USER] }));
  const local = await ownerWith(() => Promise.resolve({ data: [{ id: 'u-abc', principalIds: ['local://u-abc'] }] }));

  assert.equal(await github.currentOwner(), 'local---u-abc', 'not github-user---583231, the principal Rancher lists first');
  assert.equal(await local.currentOwner(), 'local---u-abc');

  // Rancher forwards only the session's own provider's principals: a GitHub session arrives with the GitHub one alone,
  // and the aggregator adds the local one from the username the apiserver authenticated.
  const identity = { user: { username: 'u-abc', extra: { principalid: ['github_user://583231'] } } };
  const store = (name) => uiAggKubeWrite({
    method:      'PATCH',
    target:      uiAggKubeTarget(uiAggKubePath(UI_AGG_SECRET_STORES, { namespace: 'dev-system', name })),
    query:       new URLSearchParams(),
    contentType: 'application/merge-patch+json',
    text:        JSON.stringify({ data: { GH_TOKEN: Buffer.from('FAKE').toString('base64') } }),
    identity,
    asCaller:    async() => ({ status: 200, body: {} }),
  });

  assert.equal((await store('local---u-abc')).status, 200);
  assert.equal((await store('local---u-other')).status, 403, 'and nobody else\'s');
});

test('a store kept under the name from before phase 2 is used only while the canonical one is missing, and each use is counted', async() => {
  // A local user's names agree, so nothing is looked for.
  const local = await ownerWith(() => Promise.resolve({ data: [{ id: 'u-abc', principalIds: ['local://u-abc'] }] }));

  assert.equal(await local.secretStoreName(), 'dev-secrets-local---u-abc');
  assert.deepEqual(local.reads, ['/v3/users?me=true']);
  assert.deepEqual(local.counted, []);

  // Only the old store: it is the one read and written, until Finish copies it, and each ask is counted.
  const legacyOnly = await ownerWith((url) => (url.startsWith(`${ STORE }local---`) ? notFound() : Promise.resolve({ data: [GITHUB_USER] })));

  assert.equal(await legacyOnly.secretStoreName(), 'dev-secrets-github-user---583231');
  assert.equal(await legacyOnly.secretStoreName(), 'dev-secrets-github-user---583231');
  assert.deepEqual(legacyOnly.reads, ['/v3/users?me=true', `${ STORE }local---u-abc`, `${ STORE }github-user---583231`], 'looked for once per page');
  assert.deepEqual(legacyOnly.counted, ['borrowed:legacyPlace dev-secrets-', 'borrowed:legacyPlace dev-secrets-']);

  // The canonical store exists: the old one is never read.
  const both = await ownerWith(() => Promise.resolve({ data: [GITHUB_USER] }));

  assert.equal(await both.secretStoreName(), 'dev-secrets-local---u-abc');
  assert.deepEqual(both.reads, ['/v3/users?me=true', `${ STORE }local---u-abc`]);
  assert.deepEqual(both.counted, []);

  // Neither exists: the canonical name, where the first save makes it.
  const neither = await ownerWith((url) => (url.startsWith(STORE) ? notFound() : Promise.resolve({ data: [GITHUB_USER] })));

  assert.equal(await neither.secretStoreName(), 'dev-secrets-local---u-abc');
  assert.deepEqual(neither.counted, []);

  // A read that failed for another reason decides nothing: the canonical name now, and the next ask looks again.
  const blinked = await ownerWith((url, n) => (url.startsWith(STORE) && n === 2 ? Promise.reject(Object.assign(new Error('HTTP 503'), { status: 503 })) : (url.startsWith(`${ STORE }local---`) ? notFound() : Promise.resolve({ data: [GITHUB_USER] }))));

  assert.equal(await blinked.secretStoreName(), 'dev-secrets-local---u-abc');
  assert.equal(await blinked.secretStoreName(), 'dev-secrets-github-user---583231');
  assert.deepEqual(blinked.counted, ['borrowed:legacyPlace dev-secrets-']);
});

test('the store is read only where Finish moved it; a save on a dev-api without /me/secrets, and the Steve fallback\'s owner label, use the name personDocOwner chose', () => {
  const body = (head) => api.slice(api.indexOf(head), api.indexOf('\n}\n', api.indexOf(head)));

  assert.match(body('async function readSecretStoreNow('), /= await personDocPlace\('secrets'\);/);
  // Since R2 (P2.15) there is no place but the moved one: before Finish the read answers 409 (multiuser-p2-page).
  assert.match(body('export async function personDocPlace('), /if \(!namespace\) \{\n\s+throw notMovedYet\(\);\n\s+\}/);
  assert.doesNotMatch(api, /secretStoreName/);
  assert.match(body('export async function saveSecrets('), /const owner = await personDocOwner\('secrets', 'dev-secrets-'\);/);
  assert.match(body('async function saveSecretsViaSteve('), /const owner = await personDocOwner\('secrets', 'dev-secrets-'\);\n {2}const name = `dev-secrets-\$\{ owner \}`;/);
  assert.match(body('async function saveSecretsViaSteve('), /\[SECRET_OWNER_LABEL\]: owner \}/);
  assert.doesNotMatch(api, /principalIds\?\.\[0\] \|\|/, 'the first principal never names the owner again');
});
