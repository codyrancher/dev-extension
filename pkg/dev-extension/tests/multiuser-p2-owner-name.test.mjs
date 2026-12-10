// Multi-user P2.1 (I2): one owner name for a person, `local---<Rancher user id>`, whichever provider they sign in with.
//
// Three places derive it, and they must agree: the page names the person's store and preferences after it (api.ts,
// currentOwner), dev-api answers a person as it (dev-api/caller-class.mjs, callerClassNames), and dev-api and
// external-services-api pick a page's store by it (secret-stores.mjs, secretOwnerForPerson). person-id.mjs's
// personIdCanonical is the rule. Before phase 2 the page took the first principal Rancher listed, which for someone who
// signed in with GitHub is `github_user://<n>`, so the page and dev-api named that person differently.
//
// Run against two people: one who signs in with GitHub and one local user. For each, all three places give the same
// name, and the aggregator's store writer accepts a write to the store of that name from them and from nobody else.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { personIdCanonical, personIdOf } from '../person-id.mjs';
import { secretOwnerForPerson } from '../secret-stores.mjs';
import { callerClassNames } from '../dev-api/caller-class.mjs';
import { uiAggKubeTarget, uiAggKubeWrite } from '../ui-aggregator-api/kube-writes.mjs';
import { uiAggKubePath } from '../ui-aggregator-write.mjs';
import { UI_AGG_SECRET_STORES } from '../ui-aggregator-api/names.mjs';

const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'owner-name-'));

process.on('exit', () => fs.rmSync(dir, { recursive: true, force: true }));

/**
 * Each person as Rancher's `/v3/users?me=true` answers the page, and as the aggregator forwards them to dev-api: a
 * GitHub session carries its own provider's principal alone, and `username` is the user id the apiserver authenticated.
 */
const PEOPLE = {
  github: {
    me: { id: 'u-abc', principalIds: ['github_user://583231', 'local://u-abc'] }, caller: { username: 'u-abc', extra: { principalid: ['github_user://583231'] } }, owner: 'local---u-abc',
  },
  local: {
    me: { id: 'u-loc12', principalIds: ['local://u-loc12'] }, caller: { username: 'u-loc12', extra: { principalid: ['local://u-loc12'] } }, owner: 'local---u-loc12',
  },
};

let loads = 0;

/** api.ts's currentOwner and the state it keeps, with the real owner-name rule, answering `me` to its one read. */
async function pageOwner(me) {
  const api = fs.readFileSync(path.join(PKG, 'api.ts'), 'utf8');
  const from = api.indexOf("let secretOwner = '';");
  const to = api.indexOf('/** Which of a person\'s documents personDocOwner has looked for');
  const file = path.join(dir, `owner-${ ++loads }.ts`);

  assert.ok(from > 0 && to > from, 'currentOwner is where it was in api.ts');
  globalThis[`ownerName${ loads }`] = me;
  fs.writeFileSync(file, `
import { uiAggOwnerName } from ${ JSON.stringify(pathToFileURL(path.join(PKG, 'ui-aggregator-api', 'owner-name.mjs')).href) };
const devFetch = (_url: string) => Promise.resolve({ data: [globalThis.ownerName${ loads }] });
${ api.slice(from, to) }
`);

  return (await import(pathToFileURL(file).href)).currentOwner();
}

const store = (owner, keys = { GH_TOKEN: 'FAKE' }) => ({ metadata: { name: `dev-secrets-${ owner }` }, data: Object.fromEntries(Object.entries(keys).map(([k, v]) => [k, Buffer.from(v).toString('base64')])) });

for (const [who, person] of Object.entries(PEOPLE)) {
  test(`${ who }: the page, dev-api and the store rule all name them ${ person.owner }`, async() => {
    assert.equal(personIdCanonical(person.me.id), person.owner, 'the rule');
    assert.equal(personIdOf(person.owner), person.me.id, 'and back to the user it names');
    assert.equal(await pageOwner(person.me), person.owner, 'the page (api.ts currentOwner)');
    assert.equal(callerClassNames(person.caller)[0], person.owner, 'dev-api, first of the names it answers them as');
    assert.equal(secretOwnerForPerson([], person.caller), person.owner, 'the store a page\'s request is answered from, with none yet');
    assert.equal(secretOwnerForPerson([store('local---u-somebody')], person.caller), person.owner, 'somebody else\'s store is never theirs');
  });

  test(`${ who }: the aggregator writes the store of that name for them, and for nobody else`, async() => {
    const write = (name, caller) => uiAggKubeWrite({
      method:      'PATCH',
      target:      uiAggKubeTarget(uiAggKubePath(UI_AGG_SECRET_STORES, { namespace: 'dev-system', name })),
      query:       new URLSearchParams(),
      contentType: 'application/merge-patch+json',
      text:        JSON.stringify({ data: { GH_TOKEN: Buffer.from('FAKE').toString('base64') } }),
      identity:    { user: caller },
      asCaller:    async() => ({ status: 200, body: {} }),
    });
    const other = Object.values(PEOPLE).find((p) => p !== person);

    assert.equal((await write(person.owner, person.caller)).status, 200);
    assert.equal((await write(other.owner, person.caller)).status, 403);
  });
}

test('a store kept under a name from before I2 is still found, and the canonical one wins once it exists', () => {
  const { caller } = PEOPLE.github;

  assert.equal(secretOwnerForPerson([store('github-user---583231')], caller), 'github-user---583231', 'until secret-store copies it');
  assert.equal(secretOwnerForPerson([store('github-user---583231'), store('local---u-abc')], caller), 'local---u-abc');
  assert.deepEqual(callerClassNames(caller), ['local---u-abc', 'github-user---583231'], 'labels under the old name still match their own person');
});

test('something that is not a user id has no owner name', () => {
  for (const bad of ['', 'User-X', '-x', 'x/../y', 'a'.repeat(58)]) {
    assert.equal(personIdCanonical(bad), '', bad);
  }
});
