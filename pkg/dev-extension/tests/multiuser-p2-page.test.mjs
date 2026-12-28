// Multi-user phase 2, P2.13 part 1: the page reads and writes the person's own copies. GET /me's `moved` says which
// kinds Finish has moved into their namespace (`dev-u-<id>`): the store, preferences and automation definitions are
// read there once moved and where they were before otherwise; Settings' writes go to dev-api's `/me/*` and an
// automation's by its owner, falling back to the route from before phase 2 only on a 404 or 405; the store's write
// sends no value back into the page; and My Work's layout is dev-api's topic, the ConfigMap's poll only without one.
// api.ts, agent-defs.ts and home/layout-source.ts run over stubs, sliced or with their imports replaced.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { meRecordNamespace, meRecordPlace, meRecordFinishForm, meRecordFinished } from '../me-record.mjs';
import { personIdNamespace } from '../person-id.mjs';

const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (file) => fs.readFileSync(path.join(PKG, file), 'utf8');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mu-p2-page-'));
const url = (file) => JSON.stringify(pathToFileURL(path.join(PKG, file)).href);
let loads = 0;

process.on('exit', () => fs.rmSync(dir, { recursive: true, force: true }));

const fail = (status) => Promise.reject(Object.assign(new Error(`HTTP ${ status }`), { status }));
/** What a read of the person's own answers until the setup is finished, as dev-api's person routes. */
const NOT_MOVED = 'Workbench\'s setup isn\'t finished. An administrator finishes it by opening Workbench. Nothing is lost.';
const ME = {
  owner: 'local---u-abc12', userId: 'u-abc12', name: 'Dana', agentPod: '', moved: [],
};

/** The text of api.ts from `from` up to `to`, each found once. */
function apiSlice(from, to) {
  const api = read('api.ts');
  const a = api.indexOf(from);
  const b = api.indexOf(to, a);

  assert.ok(a > 0 && b > a, `api.ts has ${ from.slice(0, 40) }`);

  return api.slice(a, b);
}

/**
 * GET /me's reader, personDocPlace, viaMe, the store's read and saveSecrets, out of api.ts, over `answer(url, init)`.
 * personDocOwner is a stand-in that records what it was asked: the name from before phase 2 is its (current-owner),
 * and since R2 only a save on a dev-api without /me/secrets asks it.
 */
async function apiRig(answer, { owner = ME.owner, legacyName = '' } = {}) {
  const n = ++loads;
  const rig = {
    calls: [], docOwners: [], forgot: 0, kube: [], notes: [], answer,
  };

  globalThis[`muP2Page${ n }`] = rig;
  const file = path.join(dir, `api-${ n }.ts`);

  fs.writeFileSync(file, `
import { meRecordFinishForm, meRecordPlace } from ${ url('me-record.mjs') };
type Json = any;
const it = globalThis.muP2Page${ n };
const reactive = <T>(o: T): T => o;
const DEV_API = '/api';
const DEFAULT_CLUSTER = 'local';
const DEV_SYSTEM_NAMESPACE = 'dev-system';
const clusterBase = (c: string) => '/k8s/clusters/' + c;
const devFetch = (u: string, init: Json = {}) => { it.calls.push([init.method || 'GET', u, init.body ? JSON.parse(init.body) : undefined]); return it.answer(u, init); };
const currentOwner = async() => ${ JSON.stringify(owner) };
const personDocOwner = async(kind: string, prefix: string) => { it.docOwners.push(kind + ' ' + prefix); return ${ JSON.stringify(legacyName || owner) }; };
const forgetSecretStore = () => { it.forgot++; };
const devApiSaid = (e: Json, status: number) => e?.status === status && e?.answeredBy === 'dev-api';
const note = (k: string, t: string) => it.notes.push(t);
const encodeSecret = (v: string) => 'b64:' + v;
const decodeSecret = (v: string) => v.replace(/^b64:/, '');
const notePageWrite = () => {};
const saveSecretsViaSteve = async(changes: Json) => { it.kube.push(['steve', changes]); };
${ apiSlice('/** GET /me\'s answer (multi-user P2.2)', '/** Forget the cached store.') }
${ apiSlice('async function readSecretStoreNow(', '\n}\n') }
}
${ apiSlice('export async function saveSecrets(', '\n}\n') }
}
export { readSecretStoreNow };
`);

  return { rig, ...await import(pathToFileURL(file).href) };
}

test('GET /me\'s namespace is person-id.mjs\'s, and a kind is read from it only once `moved` names it, for the page\'s own owner', () => {
  for (const id of ['u-abc12', 'user-x7k2p', 'p-9', 'U-ABC', '', 'a'.repeat(58), '-x', 'u_a', null]) {
    assert.equal(meRecordNamespace(id), personIdNamespace(id) || '', String(id));
  }
  const moved = { ...ME, moved: ['secrets', 'prefs'] };

  assert.equal(meRecordPlace(moved, ME.owner, 'secrets'), 'dev-u-u-abc12');
  assert.equal(meRecordPlace(moved, ME.owner, 'prefs'), 'dev-u-u-abc12');
  assert.equal(meRecordPlace(moved, ME.owner, 'automations'), '', 'not moved yet');
  assert.equal(meRecordPlace(moved, 'local---u-other', 'secrets'), '', 'an answer for someone else decides nothing');
  assert.equal(meRecordPlace(null, ME.owner, 'secrets'), '', 'a dev-api from before phase 2');
  assert.equal(meRecordPlace({ ...moved, moved: 'secrets' }, ME.owner, 'secrets'), '');
  for (const finish of ['setup', 'whose', 'needed']) {
    assert.equal(meRecordFinishForm({ ...ME, finish }), finish);
  }
  assert.equal(meRecordFinishForm({ ...ME, finish: 'other' }), '');
  assert.equal(meRecordFinished(ME), true);
  assert.equal(meRecordFinished({ ...ME, finish: 'needed' }), false);
});

test('GET /me is read once and kept; a 404 or a 403 is known as nobody\'s; a 5xx or R2\'s 409 keeps what was known and asks again', async() => {
  let status = 0;
  const { rig, readMe, meNow } = await apiRig((u) => (u === '/api/me' ? (status ? fail(status) : Promise.resolve({ ...ME })) : fail(500)));

  assert.equal((await Promise.all([readMe(), readMe(), readMe()]))[0].owner, ME.owner);
  assert.equal(rig.calls.length, 1, 'one read for three asks');
  await readMe();
  assert.equal(rig.calls.length, 1, 'kept');
  status = 409;
  assert.equal((await readMe(true)).owner, ME.owner, 'R2 before Finish: what was known stays');
  status = 503;
  assert.equal((await readMe(true)).owner, ME.owner);
  status = 404;
  assert.equal((await readMe(true)).owner, ME.owner, 'Kubernetes has no such API for a moment: what was known stays');
  rig.answer = () => Promise.reject(Object.assign(new Error('HTTP 404'), { status: 404, answeredBy: 'dev-api' }));
  assert.equal(await readMe(true), null, 'dev-api has no such route');
  assert.equal(meNow.known, true);
  const fresh = await apiRig(() => fail(500));

  assert.equal(await fresh.readMe(), null);
  assert.equal(fresh.meNow.known, false, 'a failure is not an answer: the next ask reads again');
  await fresh.readMe();
  assert.equal(fresh.rig.calls.length, 2);
});

test('the tab that sets Workbench up asked before there was a dev-api: Kubernetes\' 404 is no answer, and it has its record without a reload', async() => {
  let answer = () => fail(404);
  const { rig, readMe, meNow, personDocPlace } = await apiRig((u) => (u === '/api/me' ? answer() : Promise.resolve({ data: {} })));

  assert.equal(await readMe(), null);
  assert.equal(meNow.known, false);
  // An ask still under way when setup makes the record must not be the one a forced read is given.
  let end;

  answer = () => new Promise((resolve, reject) => {
    end = () => reject(Object.assign(new Error('HTTP 409'), { status: 409, finish: 'setup' }));
  });
  const early = readMe();

  await Promise.resolve();
  answer = () => Promise.resolve({ ...ME, moved: ['secrets', 'prefs'] });
  const forced = readMe(true);

  end();
  assert.equal(await early, null);
  assert.equal((await forced).owner, ME.owner);
  assert.equal((await personDocPlace('secrets')).namespace, 'dev-u-u-abc12');
  assert.equal(rig.calls.filter(([, u]) => u === '/api/me').length, 3);
  // Setup's end makes the record, then has the page read it and the store again (install-setup.ts adoptInstaller).
  const done = read('install-setup.ts').split('export async function adoptInstaller(')[1].split('\n}\n')[0];

  assert.match(done, /\/system\/adopt`[\s\S]*\n  await readMe\(true\);\n  forgetSecretStore\(\);\n  await keptEnded\(answer, mine, asked\);$/);
});

test('the store and preferences: their own namespace once moved, and before then nowhere: R2 answers 409 (P2.15)', async() => {
  let me = { ...ME };
  const { rig, personDocPlace, readSecretStoreNow } = await apiRig((u) => {
    if (u === '/api/me') {
      return Promise.resolve(me);
    }
    if (u.startsWith('/k8s/clusters/local/v1/secrets/')) {
      return Promise.resolve({ data: { GH_TOKEN: 'b64:ghp_FAKE', EMPTY: '' } });
    }

    return fail(404);
  }, { legacyName: 'github-user---583231' });

  // Not moved: no place to read, under any name. The read answers what a person route answers before Finish (B2).
  const unfinished = (e) => e.status === 409 && e.message === NOT_MOVED;

  await assert.rejects(personDocPlace('secrets'), unfinished);
  await assert.rejects(personDocPlace('prefs'), unfinished);
  await assert.rejects(readSecretStoreNow(), unfinished);
  assert.deepEqual(rig.docOwners, [], 'the old name is never asked for a read');
  assert.ok(!rig.calls.some(([, u]) => u.includes('/dev-system/')), 'nothing in dev-system is read');
  // Moved: theirs, by the canonical owner, with no ask of personDocOwner.
  me = { ...ME, moved: ['secrets', 'prefs'] };
  const moved = await apiRig((u) => (u === '/api/me' ? Promise.resolve(me) : Promise.resolve({ data: {} })), { legacyName: 'github-user---583231' });

  assert.deepEqual(await moved.personDocPlace('secrets'), { owner: ME.owner, namespace: 'dev-u-u-abc12', name: 'secrets' });
  assert.deepEqual(await moved.personDocPlace('prefs'), { owner: ME.owner, namespace: 'dev-u-u-abc12', name: 'prefs' });
  assert.deepEqual(moved.rig.docOwners, []);
  await moved.readSecretStoreNow();
  assert.equal(moved.rig.calls.at(-1)[1], '/k8s/clusters/local/v1/secrets/dev-u-u-abc12/secrets');
  // GET /me answers 409 with what is unfinished. No other failure says that of the setup.
  const unsaid = (e) => e.status === 409 && /^Workbench's API has not said where your settings are kept\./.test(e.message);

  for (const [answer, said] of [...['needed', 'setup', 'whose'].map((finish) => [{ status: 409, finish }, unfinished]), [{ status: 404 }, unsaid], [{ status: 503 }, unsaid]]) {
    const { status } = answer;
    const before = await apiRig((u) => (u === '/api/me' ? Promise.reject(Object.assign(new Error('no'), answer)) : Promise.resolve({ data: {} })));

    await before.readMe();
    await assert.rejects(before.personDocPlace('prefs'), said, String(status));
    await assert.rejects(before.readSecretStoreNow(), said, String(status));
    // R2's 409 is not an answer (readMe asks again next time); a 404 is, and is kept. Nothing but GET /me is read.
    assert.deepEqual([...new Set(before.rig.calls.map(([, u]) => u))], ['/api/me'], 'only GET /me');
  }
  // Moved, and the store missing: an empty one. Any other failure is thrown and noted: unread is not empty.
  const old = await apiRig((u) => (u === '/api/me' ? Promise.resolve(me) : fail(404)));

  assert.deepEqual(await old.readSecretStoreNow(), {}, 'no store is an empty one');
  assert.deepEqual(old.rig.notes, [], 'and is not a problem');
  const broken = await apiRig((u) => (u === '/api/me' ? Promise.resolve(me) : fail(500)));

  await assert.rejects(broken.readSecretStoreNow(), /HTTP 500/);
  assert.deepEqual(broken.rig.notes, ['The store could not be read: 500'], 'any other failure is said');
});

test('saveSecrets: PATCH /me/secrets with the values in plain and null to clear, nothing of its answer kept; Steve only on a 404 or 405, never the aggregator (P3.5)', async() => {
  const { rig, saveSecrets } = await apiRig(() => Promise.resolve({ changed: ['GH_TOKEN', 'JIRA_TOKEN'], at: '2026-12-10T00:00:00Z', data: { GH_TOKEN: 'leaked' } }));

  await saveSecrets({ GH_TOKEN: 'ghp_NEW', JIRA_TOKEN: '' });
  assert.deepEqual(rig.calls, [['PATCH', '/api/me/secrets', { data: { GH_TOKEN: 'ghp_NEW', JIRA_TOKEN: null } }]]);
  assert.deepEqual(rig.kube, [], 'no other road');
  assert.equal(rig.forgot, 2, 'forgotten before and after, so no read keeps the old value');
  await saveSecrets({});
  assert.equal(rig.calls.length, 1, 'nothing to change writes nothing');
  for (const status of [404, 405]) {
    const old = await apiRig((u) => (u === '/api/me/secrets' ? fail(status) : Promise.resolve({})));

    await old.saveSecrets({ GH_TOKEN: 'ghp_NEW', JIRA_TOKEN: '' });
    assert.deepEqual(old.rig.calls.map((c) => c[1]), ['/api/me/secrets'], String(status));
    assert.deepEqual(old.rig.kube, [['steve', { GH_TOKEN: 'ghp_NEW', JIRA_TOKEN: '' }]], 'the store as before phase 2, changes as given');
    assert.equal(old.rig.forgot, 2, 'forgotten before and after');
  }
  // Mutation: fall back on any failure, and a refused write (403) would be retried by another road. It is not.
  const refused = await apiRig(() => fail(403));

  await assert.rejects(refused.saveSecrets({ GH_TOKEN: 'ghp_NEW' }), /403/);
  assert.deepEqual(refused.rig.kube, []);
  assert.equal(refused.rig.forgot, 2);
});

test('viaMe: the person\'s copy at /me<path>, the route before phase 2 only on a 404 or 405', async() => {
  const { viaMe } = await apiRig(() => fail(500));
  const sent = [];
  const send = (status) => (p) => {
    sent.push(p);

    return p.startsWith('/me/') && status ? fail(status) : Promise.resolve(p);
  };

  assert.equal(await viaMe('/agent-defaults', send(0)), '/me/agent-defaults');
  assert.equal(await viaMe('/agent-defaults', send(404)), '/agent-defaults');
  assert.equal(await viaMe('/prompts/review', send(405)), '/prompts/review');
  await assert.rejects(viaMe('/actions', send(403)), /403/);
  assert.deepEqual(sent, ['/me/agent-defaults', '/me/agent-defaults', '/agent-defaults', '/me/prompts/review', '/prompts/review', '/me/actions']);
});

test('Settings\' writes: each through viaMe, a skill\'s Save and commit on the cluster\'s route, preferences by their place\'s owner', () => {
  assert.match(read('launch-defaults.ts'), /await devApi\('\/me\/agent-defaults', \{ method: 'PUT'/);
  assert.doesNotMatch(read('comment-style.ts'), /method:/, 'the page only reads it');
  assert.match(read('actions-store.ts'), /viaMe\('\/actions'/);
  const skills = read('skills.ts');

  assert.match(skills, /return commit \? send\(`\/skills\/\$\{ encodeURIComponent\(name\) \}`\) : viaMe\(`\/skills\/\$\{ encodeURIComponent\(name\) \}`, send\);/);
  assert.match(skills, /return viaMe\(`\/skills\/\$\{ encodeURIComponent\(name\) \}\/reset`/);
  assert.match(skills, /await viaMe\(`\/prompts\/\$\{ encodeURIComponent\(key\) \}`, \(path\) => devApi\(path, \{ method: 'DELETE' \}\)\);/);
  const prefs = read('prefs.ts');

  assert.match(prefs, /personDocPlace\('prefs'\)\.then\(follow\)/);
  // Before Finish moved them (R2: 409) a read has none, as a failed read has none; a write is refused by the 409.
  assert.match(prefs, /const place = await personDocPlace\('prefs'\)\.catch\(\(\) => null\);\n\n\s+if \(!place\) \{\n\s+return view\(\{\}\);\n\s+\}/);
  assert.match(prefs, /devFetch\(`\$\{ BASE \}\/v1\/configmaps\/\$\{ place\.namespace \}\/\$\{ place\.name \}`\)/);
  assert.match(prefs, /watchPath\(`\/prefs\/\$\{ place\.owner \}`/);
  assert.doesNotMatch(prefs, /DEV_SYSTEM_NAMESPACE/, 'no read assumes dev-system');
});

/** agent-defs.ts's defsPlace and byOwner, sliced, over a GET /me answer and an owner. */
async function defsRig(me, owner = ME.owner) {
  const source = read('agent-defs.ts');
  const from = source.indexOf('/**\n * Where the person\'s definitions are read');
  const to = source.indexOf('/** Every definition, read through Steve');

  assert.ok(from > 0 && to > from, 'defsPlace and byOwner are where they were');
  const file = path.join(dir, `defs-${ ++loads }.ts`);

  fs.writeFileSync(file, `
import { meRecordFinishForm, meRecordPlace } from ${ url('me-record.mjs') };
type Json = any;
const DEV_SYSTEM_NAMESPACE = 'dev-system';
const defName = (name: string) => 'dev-agent-' + name;
const readMe = async() => (${ JSON.stringify(me) });
const currentOwner = async() => ${ JSON.stringify(owner) };
const notMovedYet = () => Object.assign(new Error(${ JSON.stringify(NOT_MOVED) }), { status: 409 });
${ source.slice(from, to) }
export { defsPlace, byOwner };
`);

  return import(pathToFileURL(file).href);
}

test('automations: definitions from their own namespace once moved, and each write by its owner, the old route only on a 404 or 405', async() => {
  const before = await defsRig({ ...ME });

  // Since R2 (P2.15) not moved is nowhere: the read answers 409, as dev-api's person routes do before Finish.
  await assert.rejects(before.defsPlace(), (e) => e.status === 409 && e.message === NOT_MOVED);
  await assert.rejects((await defsRig(null)).defsPlace(), (e) => e.status === 409);
  const after = await (await defsRig({ ...ME, moved: ['automations'] })).defsPlace();

  assert.equal(after.namespace, 'dev-u-u-abc12');
  assert.equal(after.name('review-mine'), 'automation-review-mine');
  const sent = [];
  const send = (status) => (p) => {
    sent.push(p);

    return /^\/automations\/local---/.test(p) && status ? fail(status) : Promise.resolve(p);
  };

  assert.equal(await before.byOwner('review-mine', '/run', send(0)), '/automations/local---u-abc12/review-mine/run');
  assert.equal(await before.byOwner('review-mine', '', send(404)), '/automations/review-mine');
  assert.equal(await before.byOwner('review-mine', '/runs', send(405)), '/automations/review-mine/runs');
  await assert.rejects(before.byOwner('review-mine', '', send(403)), /403/);
  const nobody = await defsRig(null, '');

  assert.equal(await nobody.byOwner('review-mine', '', send(0)), '/automations/review-mine', 'no owner known: the route before phase 2');
  const defs = read('agent-defs.ts');

  assert.match(defs, /const \{ namespace \} = await defsPlace\(\);\n\s+const cms = await devFetch\(`\$\{ BASE \}\/v1\/configmaps\/\$\{ namespace \}\?labelSelector=\$\{ KIND_LABEL \}%3Dagent`\)/, 'listed by the kind label in either place');
  assert.match(defs, /byOwner\(def\.name, '', \(path\) => devApi\(path, \{ method: 'PUT', body: JSON\.stringify\(def\) \}\)\)/);
  assert.match(defs, /byOwner\(name, '', \(path\) => devApi\(path, \{ method: 'DELETE' \}\)\)/);
  assert.match(defs, /byOwner\(name, '\/run', \(path\) => devApi\(path, \{ method: 'POST'/);
});

// ── My Work's layout ────────────────────────────────────────────────────────────────────────────────────

/**
 * home/layout-source.ts with its imports replaced: `answer(url)` for devFetch, and the socket's `watch` and the page's
 * `everyWhileShown` recorded rather than run.
 */
async function layoutRig(answer, owner = ME.owner) {
  const n = ++loads;
  const rig = {
    calls: [], watched: [], polled: [], kept: [], answer,
  };

  globalThis[`muP2Layout${ n }`] = rig;
  const sub = path.join(dir, `layout-${ n }`);

  fs.mkdirSync(sub);
  fs.writeFileSync(path.join(sub, 'stubs.mjs'), `
const it = globalThis.muP2Layout${ n };
export const DEV_API = '/api';
export const clusterBase = (c) => '/k8s/clusters/' + c;
export const currentOwner = async() => ${ JSON.stringify(owner) };
export const devFetch = (u) => { it.calls.push(u); return it.answer(u); };
export const watch = (topic, take, opts) => { it.watched.push({ topic, take, every: opts.every }); return () => { it.watched.stopped = true; }; };
export const everyWhileShown = (fn, ms) => { it.polled.push(ms); return () => { it.polled.stopped = true; }; };
export const readKept = () => '';
export const writeKept = (k, v) => it.kept.push(v);
`);
  const yaml = `createRequire(${ JSON.stringify(path.join(PKG, 'package.json')) })('js-yaml')`;
  const source = read('home/layout-source.ts')
    .replace("import { reactive } from 'vue';", 'const reactive = <T>(o: T): T => o;')
    .replace("import jsyaml from 'js-yaml';", `import { createRequire } from 'node:module';\nconst jsyaml = ${ yaml };`)
    .replace("from '../api';", "from './stubs.mjs';").replace("from '../events';", "from './stubs.mjs';")
    .replace("from '../read-pacing.mjs';", "from './stubs.mjs';").replace("from '../page-memory.mjs';", "from './stubs.mjs';")
    .replace("from '../home-layout.mjs';", `from ${ url('home-layout.mjs') };`).replace("from '../my-work-cache.mjs';", `from ${ url('my-work-cache.mjs') };`);

  fs.writeFileSync(path.join(sub, 'layout-source.ts'), source);
  const mod = await import(pathToFileURL(path.join(sub, 'layout-source.ts')).href);

  return { rig, ...mod };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 5));

test('My Work\'s layout: dev-api\'s topic for the person, read once and then followed, its source kept; no ConfigMap read', async() => {
  const own = 'v: 1\nwidgets:\n  - type: next-up\n';
  const { rig, watchLayout, layoutSource, LAYOUT_TOPIC_MS } = await layoutRig(() => Promise.resolve({ layout: own, source: 'own' }));
  const stop = watchLayout();

  await settle();
  assert.deepEqual(rig.calls, ['/api/prefs/local---u-abc12/layout']);
  assert.equal(layoutSource.text, own);
  assert.equal(layoutSource.source, 'own');
  assert.equal(layoutSource.known, true);
  assert.deepEqual(layoutSource.doc.widgets, [{ type: 'next-up' }]);
  assert.deepEqual(rig.watched.map((w) => [w.topic, w.every]), [['/prefs/local---u-abc12/layout', LAYOUT_TOPIC_MS]]);
  assert.deepEqual(rig.polled, [], 'no ConfigMap poll');
  // Pushed: the cluster's layout once the person's own is gone, the same text by another source is still taken.
  rig.watched[0].take({ layout: own, source: 'cluster' });
  assert.equal(layoutSource.source, 'cluster');
  assert.equal(layoutSource.rv, 'cluster');
  rig.watched[0].take({ layout: '', source: 'default' });
  assert.equal(layoutSource.doc, undefined, 'the shipped layout');
  // An answer without a layout is a failed read: what was known stays.
  rig.watched[0].take({ source: 'own' });
  assert.equal(layoutSource.source, 'own');
  assert.equal(layoutSource.known, true);
  stop();
  assert.equal(rig.watched.stopped, true);
});

test('My Work\'s layout: a dev-api with no topic (404 or 405) is followed as before, the ConfigMap read every few seconds; a 5xx is a failed read and still follows the topic', async() => {
  for (const status of [404, 405]) {
    const { rig, watchLayout, LAYOUT_READ_MS } = await layoutRig((u) => (u.startsWith('/api/') ? fail(status) : Promise.resolve({ data: {}, metadata: { resourceVersion: '7' } })));

    watchLayout();
    await settle();
    assert.deepEqual(rig.calls, ['/api/prefs/local---u-abc12/layout', '/k8s/clusters/local/v1/configmaps/dev-system/dev-my-work'], String(status));
    assert.deepEqual(rig.polled, [LAYOUT_READ_MS]);
    assert.deepEqual(rig.watched, []);
  }
  const down = await layoutRig(() => fail(503));

  down.watchLayout();
  await settle();
  assert.equal(down.layoutSource.known, false, 'nothing kept and nothing read: the loader waits');
  // Said in plain words, never its reason (design review R4-M2).
  assert.equal(down.layoutSource.error, 'My Work\'s layout could not be read. Trying again.');
  assert.equal(down.rig.watched.length, 1);
  // Nobody known: the ConfigMap, as before.
  const nobody = await layoutRig(() => Promise.resolve({ data: {} }), '');

  nobody.watchLayout();
  await settle();
  assert.deepEqual(nobody.rig.calls, ['/k8s/clusters/local/v1/configmaps/dev-system/dev-my-work']);
  // Stopped before the first answer: nothing is followed.
  let answer;
  const early = await layoutRig(() => new Promise((resolve) => {
    answer = resolve;
  }));
  const stop = early.watchLayout();

  await settle();
  stop();
  answer({ layout: 'v: 1\n', source: 'own' });
  await settle();
  assert.deepEqual(early.rig.watched, []);
  assert.equal(early.layoutSource.source, '');
});
