// Multi-user phase 2, R2 (phase2-checks.md round 2 step 7.2, N=21; design review R4-M3): after a Finish that stopped
// part way, the gate's card stays until every migration R2 needs is applied (phase2-plan.md section 1 item 4). dev-api's
// guard answers GET /me 409 with the form until then; this is the page's half. api.ts's readMe and probeDevApiHealth
// run as they ship over a tab's answers, finish-update.ts's finished() over the same tab, and the card, the panel and
// the sheet's carried-on plan come from the plain .mjs the page draws them with. R1's half is mu/phase2's own test.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { installPhaseNext } from '../install-phase.mjs';
import { finishUpdateCard, finishUpdatePanel, finishUpdatePending } from '../finish-update.mjs';
import { meRecordPanel, meRecordPanelCopy } from '../me-record.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const read = (file) => fs.readFileSync(path.join(here, '..', file), 'utf8');
const LINK = 'https://rancher.example/dashboard/dev/c/_/my-work';
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mu-p2-gate-stopped-'));

process.on('exit', () => fs.rmSync(dir, { recursive: true, force: true }));

/** The five R2 needs, as GET /system/migrations answers them after a Finish that stopped at step 4 (N=21). */
const STOPPED_AT_4 = ['person-adopt', 'owners', 'secret-store', 'person-docs', 'automation-defs'].map((name, k) => ({ name, applied: k < 3, state: k < 3 ? 'applied' : 'restored' }));
/** dev-api's 409 to every person route, GET /me included, until all five are applied (route-guard.mjs `unfinished`). */
const UNFINISHED = { fail: 409, body: { error: 'Workbench\'s update isn\'t finished, so it shows nobody\'s work yet. An administrator finishes it on any Workbench page.', finish: 'needed' } };
/**
 * Each kind of person who reaches Workbench (phase2-checks.md "Roles for phase 2"): D, an administrator who pressed
 * Finish; A, an administrator whose is the agent; C, an administrator with no agent of their own; and someone with
 * access who is not an administrator (none before phase 5), to whom /live answers 403. B, refused by Rancher before
 * dev-api, is the no-access state (design review R4-M1), not this card.
 */
const PEOPLE = {
  D:      { admin: true, live: {} },
  A:      { admin: true, live: {} },
  C:      { admin: true, live: {} },
  member: { admin: false, live: { fail: 403 } },
};

let tabs = 0;

/**
 * One tab: api.ts's meNow, readMe and probeDevApiHealth and finish-update.ts's finished(), as they ship, over `answers`
 * by path. markFinish is install-state.ts's, onto the tab's own installState, so readMe is forced while it waits.
 */
async function tab(answers) {
  const api = read('api.ts');
  const fin = read('finish-update.ts');
  const slice = (src, head, end = '\n}\n') => {
    const at = src.indexOf(head);

    assert.ok(at >= 0, head);

    return src.slice(at, src.indexOf(end, at) + end.length);
  };
  const T = { answers, reads: [], marks: [], installState: { finish: '', reachable: null } };
  const n = ++tabs;
  const file = path.join(dir, `tab-${ n }.ts`);

  globalThis[`muGateStopped${ n }`] = T;
  fs.writeFileSync(file, [
    `import { meRecordFinishForm } from ${ JSON.stringify(pathToFileURL(path.join(here, '..', 'me-record.mjs')).href) };`,
    `import { installHealthFinish } from ${ JSON.stringify(pathToFileURL(path.join(here, '..', 'install-phase.mjs')).href) };`,
    'type Json = any;',
    'type MeRecord = any;',
    `const T = (globalThis as any).muGateStopped${ n };`,
    'const DEV_API = \'/api\';',
    'const reactive = <O>(o: O): O => o;',
    'const installState = T.installState;',
    'const finishOfHealth = installHealthFinish;',
    'const markFinish = (form: string) => { T.marks.push([\'finish\', form]); installState.finish = form === \'needed\' || form === \'setup\' ? form : \'\'; };',
    'const markDevApiReachable = (ok: boolean, status = 0) => { T.marks.push(ok ? [\'reachable\', true] : [\'reachable\', false, status]); installState.reachable = ok; };',
    'const readMigrations = async() => null;',
    // devFetch's failure as api.ts throws it: the status, and the 409's `finish` when its body has one.
    'const devFetch = async(url: string) => { const path = url.slice(DEV_API.length); T.reads.push(path); const a = T.answers[path];',
    '  if (a && a.fail) { throw Object.assign(new Error(\'HTTP \' + a.fail), { status: a.fail }, typeof a.body?.finish === \'string\' ? { finish: a.body.finish } : {}); }',
    '  return a; };',
    slice(api, 'export const meNow = reactive<', '\nlet meReading: Promise<MeRecord | null> | null = null;\n'),
    slice(api, 'export async function readMe('),
    slice(api, 'export async function probeDevApiHealth('),
    slice(fin, 'async function finished(): Promise<void> {'),
    'export { finished };',
  ].join('\n'));

  return { T, ...await import(pathToFileURL(file).href) };
}

/** The phase the page is in, from what the tab marked. */
const phaseOf = (T) => installPhaseNext({
  phase: 'ready', reachable: T.installState.reachable === true, checked: true, steps: [], problems: {}, writing: false, failingSince: 0, setUp: true, finish: T.installState.finish,
}, Date.now()).phase;

/** DevShell's blockingSetup list, and that the gate is drawn in place of every page while it holds. */
function gateHolds(phase) {
  const shell = read('pages/DevShell.vue');
  const list = /blockingSetup\(\) \{[\s\S]*?\[([^\]]*)\]\.includes\(this\.install\.phase\)/.exec(shell);

  assert.ok(list, 'blockingSetup names its phases');
  assert.match(shell, /v-if="blockingSetup"[\s\S]*?<ClusterSetup :preview="setupPreview" \/>[\s\S]*?<RouterView v-else \/>/);
  assert.match(read('components/setup/ClusterSetup.vue'), /if \(this\.install\.phase === 'needs-finish'\) \{\n\s+return 'finish';/, 'the card is the gate\'s view');

  return list[1].split(',').map((p) => p.trim().replace(/'/g, '')).includes(phase);
}

test('after a Finish stopped at step 4, a fresh page of each person draws the card from GET /me\'s 409, and no page', async() => {
  for (const [who, p] of Object.entries(PEOPLE)) {
    const { T, probeDevApiHealth, meNow } = await tab({ '/live': p.live, '/me': UNFINISHED });

    await probeDevApiHealth();
    assert.deepEqual(T.marks, [['finish', 'needed'], ['reachable', true]], `${ who }: the form before the page is told dev-api answers`);
    assert.deepEqual(T.reads, ['/live', '/me'], `${ who }: nothing else is read for it`);
    assert.equal(phaseOf(T), 'needs-finish', who);
    assert.ok(gateHolds(phaseOf(T)), `${ who }: the card, in place of every page`);
    // The card: an administrator's carries on Finish (D, A and C alike), anyone else's asks one (design 2.2, R2 B rows).
    const card = finishUpdateCard({ form: T.installState.finish, admin: p.admin, link: LINK });

    assert.deepEqual([card.heading, card.face.label], p.admin ? ['One step left to finish this update', 'Finish the update'] : ['Workbench is finishing an update', 'Try again'], who);
    // The panel, which opens over any page: its waiting state, for each of them (design review R2-B2).
    const panel = meRecordPanel({ me: meNow.record, known: meNow.known, tried: true, finish: meNow.finish });

    assert.equal(panel.state, 'waiting', who);
    assert.equal(meRecordPanelCopy(panel).line, finishUpdatePanel('needed').text, who);
    assert.equal(finishUpdatePanel('needed').text, 'The agent is waiting for Workbench\'s update to be finished.');
  }
  // The panel reads the same 409's form when the person cannot read /system/health.
  assert.match(read('components/AgentPanel.vue'), /finish: String\(this\.cliHealth\?\.update\?\.finish \|\| this\.meNow\.finish \|\| ''\)/);
});

test('the tab the Finish stopped in keeps the card: its next probe, and the sheet\'s end, read the 409 again', async() => {
  // D's tab before the press: the card, from the 409.
  const d = await tab({ '/live': {}, '/me': UNFINISHED });

  await d.probeDevApiHealth();
  assert.equal(phaseOf(d.T), 'needs-finish');
  // The press stopped at step 4: GET /me still answers 409, so each probe while the card is up asks again and keeps it.
  for (let k = 0; k < 2; k++) {
    await d.probeDevApiHealth();
  }
  assert.deepEqual(d.T.reads.filter((r) => r === '/me').length, 3, 'asked again while it waits');
  assert.equal(phaseOf(d.T), 'needs-finish', 'still the card');
  assert.ok(!d.T.marks.some(([k, v]) => k === 'finish' && v === ''), 'never lifted');
  // The sheet's end reads GET /me again too (finished()): a 409 there keeps the card as well.
  await d.finished();
  assert.deepEqual(d.T.marks.at(-1), ['finish', 'needed']);
  assert.equal(phaseOf(d.T), 'needs-finish');
  // Once all five are applied, GET /me answers the record and the card lifts, from the probe and from the sheet's end.
  d.T.answers['/me'] = { owner: 'local---u-mg272', userId: 'u-mg272', agentPod: '', moved: ['secrets', 'prefs', 'docs', 'automations'] };
  await d.finished();
  assert.deepEqual(d.T.marks.at(-1), ['finish', '']);
  assert.equal(phaseOf(d.T), 'ready');
  assert.ok(!gateHolds(phaseOf(d.T)), 'the pages draw');
});

test('from D\'s card, the sheet carries on from the step that stopped: only the two left are planned', () => {
  assert.deepEqual(finishUpdatePending(STOPPED_AT_4).map((e) => e.name), ['person-docs', 'automation-defs']);
  // What the sheet plans is that list (finish-update.ts planFinish), so nothing applied is applied again.
  assert.match(read('finish-update.ts'), /finishUpdatePending\(/);
});
