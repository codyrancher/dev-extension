// Multi-user phase 2, R1 (design review R4-M3; phase2-checks.md N=20 and N=21, `r2-stopped1-*`, `r2-finish1-*`): after a
// Finish that stopped at step 3, the gate's card stays until all five steps are applied. dev-api's GET /me keeps `finish`
// for everyone but the legacy person until then (A's half, tests/multiuser-p2-me.test.mjs); once person-adopt is applied
// there is no legacy person. This is the page's half: api.ts's readMe and probeDevApiHealth and finish-update.ts's
// finished() run as they ship over a tab's answers, and the gate's view is gate-view.mjs's. R2's half, where GET /me
// answers 409 instead, is tests/multiuser-p2-gate-stopped.test.mjs.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { installPhaseNext } from '../install-phase.mjs';
import { gateView } from '../gate-view.mjs';
import { finishUpdateCard, finishUpdatePending } from '../finish-update.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const read = (file) => fs.readFileSync(path.join(here, '..', file), 'utf8');
const LINK = 'https://rancher.example/dashboard/dev/c/_/my-work';
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mu-p2-gate-stopped-r1-'));

process.on('exit', () => fs.rmSync(dir, { recursive: true, force: true }));

/** The five, as GET /system/migrations answers them after a Finish that stopped at step 3 (N=20's `stopped1`). */
const STOPPED_AT_3 = ['person-adopt', 'owners', 'secret-store', 'person-docs', 'automation-defs'].map((name, k) => ({ name, applied: k < 2, state: k < 2 ? 'applied' : 'none' }));

/**
 * GET /me after the stop, for each person on the test site (all three administrators): `finish` for everyone, A's
 * included, since person-adopt made A's record and there is no legacy person any more.
 */
const STOPPED = {
  D: { owner: 'local---u-mg272', name: 'Test D', agentPod: '', moved: [], agentFor: 'Test A', finish: 'needed' },
  A: { owner: 'local---u-4xw7c', name: 'Test A', agentPod: 'dev-agents/agent', moved: ['secrets'], finish: 'needed' },
  C: { owner: 'local---u-hfxl7', name: 'Test C', agentPod: '', moved: [], agentFor: 'Test A', finish: 'needed' },
};

let tabs = 0;

/** One tab: api.ts's meNow, readMe and probeDevApiHealth and finish-update.ts's finished(), as they ship. */
async function tab(answers) {
  const api = `${ read('api.ts') }\n${ read('api-bootstrap.ts') }`;
  const fin = read('finish-update.ts');
  const slice = (src, head, end = '\n}\n') => {
    const at = src.indexOf(head);

    assert.ok(at >= 0, head);

    return src.slice(at, src.indexOf(end, at) + end.length);
  };
  const T = { answers, reads: [], marks: [], installState: { finish: '', reachable: null, noAccess: false } };
  const n = ++tabs;
  const file = path.join(dir, `tab-${ n }.ts`);

  globalThis[`muGateStoppedR1${ n }`] = T;
  fs.writeFileSync(file, [
    `import { meRecordFinishForm } from ${ JSON.stringify(pathToFileURL(path.join(here, '..', 'me-record.mjs')).href) };`,
    'type Json = any;',
    'type MeRecord = any;',
    `const T = (globalThis as any).muGateStoppedR1${ n };`,
    'const DEV_API = \'/api\';',
    'const reactive = <O>(o: O): O => o;',
    'const installState = T.installState;',
    // R2's probe reads an administrator's health when GET /me says nothing; nothing here needs it.
    'const finishOfHealth = () => \'\';',
    'const markFinish = (form: string) => { T.marks.push([\'finish\', form]); installState.finish = form === \'needed\' || form === \'setup\' ? form : \'\'; };',
    'const markDevApiReachable = (ok: boolean, status = 0) => { T.marks.push(ok ? [\'reachable\', true] : [\'reachable\', false, status]); installState.reachable = ok; };',
    'const markNoAccess = () => { installState.noAccess = true; T.marks.push([\'no-access\']); };',
    'const readMigrations = async() => null;',
    'const devFetch = async(url: string) => { const path = url.slice(DEV_API.length); T.reads.push(path); const a = T.answers[path];',
    '  if (a && a.fail) { throw Object.assign(new Error(\'HTTP \' + a.fail), { status: a.fail }); }',
    '  return a; };',
    slice(api, 'export const meNow = reactive<', '\nlet meReading: Promise<MeRecord | null> | null = null;\n'),
    slice(api, 'export async function readMe('),
    slice(api, 'export async function probeDevApiHealth('),
    slice(fin, 'async function finished(): Promise<void> {'),
    'export { finished };',
  ].join('\n'));

  return { T, ...await import(pathToFileURL(file).href) };
}

/** What DevShell draws for the tab: the gate's view, '' for the pages. */
const drawn = (T) => gateView({
  phase: installPhaseNext({
    phase: 'ready', reachable: T.installState.reachable === true, checked: true, steps: [], problems: {}, writing: false, failingSince: 0, setUp: true, finish: T.installState.finish,
  }, Date.now()).phase,
  admin: true,
  checked: true,
});

test('R1, after a Finish stopped at step 3: a fresh page of D, A and C draws the card, from GET /me\'s `finish`', async() => {
  for (const [who, me] of Object.entries(STOPPED)) {
    const { T, probeDevApiHealth } = await tab({ '/live': {}, '/me': me });

    await probeDevApiHealth();
    assert.deepEqual(T.marks, [['finish', 'needed'], ['reachable', true]], `${ who }: the form before the page is told dev-api answers`);
    assert.equal(drawn(T), 'finish', `${ who }: the card, in place of every page`);
    const card = finishUpdateCard({ form: T.installState.finish, admin: true, link: LINK });

    assert.deepEqual([card.heading, card.face.label], ['One step left to finish this update', 'Finish the update'], who);
  }
  // Before Finish the legacy person's record has no `finish`, and their Workbench works as it did (R1's design 2.1).
  const legacy = await tab({ '/live': {}, '/me': { owner: 'local---u-4xw7c', legacy: true, agentPod: 'dev-agents/agent', moved: [] } });

  await legacy.probeDevApiHealth();
  assert.equal(drawn(legacy.T), '', 'the pages');
});

test('R1: the tab the Finish stopped in keeps the card through its probes and the sheet\'s end, and it lifts only once all five are applied', async() => {
  const d = await tab({ '/live': {}, '/me': STOPPED.D });

  await d.probeDevApiHealth();
  await d.probeDevApiHealth();
  await d.finished();
  assert.equal(d.T.reads.filter((r) => r === '/me').length, 3, 'GET /me asked again each time while it waits');
  assert.ok(!d.T.marks.some(([k, v]) => k === 'finish' && v === ''), 'never lifted');
  assert.equal(drawn(d.T), 'finish');
  // From the card the sheet plans only the three left: nothing applied is applied again.
  assert.deepEqual(finishUpdatePending(STOPPED_AT_3).map((e) => e.name), ['secret-store', 'person-docs', 'automation-defs']);
  // All five applied: GET /me without `finish`, and the card lifts at the sheet's end.
  d.T.answers['/me'] = { ...STOPPED.D, finish: undefined, moved: ['secrets', 'prefs', 'docs', 'automations'] };
  await d.finished();
  assert.deepEqual(d.T.marks.at(-1), ['finish', '']);
  assert.equal(drawn(d.T), '', 'the pages draw');
});
