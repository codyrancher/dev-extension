// Multi-user phase 2, P2.13 part 3: the setup gate's `finish` view, its R1 cases (design B2, design review R2-B1, R3.1,
// R3-B1). GET /me's `finish` is the phase `needs-finish`, which holds every Workbench page for anyone waiting on Finish
// (R1's legacy exemption is gone in R2); the card's words in both forms; Go back only on an administrator's card, and
// only when there is an earlier version; and the setup form, which never says "update".
// P2.15's R2 cases, at the end: GET /me answers 409 before Finish, with the form in its body, and /system/health's
// `update.finish` says it to an administrator; /live's 403 (class `a`) asks GET /me, and someone it refuses too gets no
// gate; nothing behind the gate is drawn; and R2's chart is held until all five phase 2 entries are applied (pm round 3 B2).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { installPhaseNext, installHealthFinish } from '../install-phase.mjs';
import { gateView } from '../gate-view.mjs';
import { meRecordFinishForm, meRecordFinished } from '../me-record.mjs';
import {
  finishUpdateCard, finishUpdateReadyLine, finishUpdatePanel, finishUpdateVersion, finishUpdateFinishedBy,
} from '../finish-update.mjs';
import { releaseUpdatesFromIndex } from '../release-updates.mjs';
import { systemHealthPeople } from '../dev-api/system-health.mjs';
import { SETUP_PREVIEWS } from '../install-previews.mjs';
import { LIVE_SLOT_WAIT_SETUP, LIVE_SLOT_WAIT_UPDATE } from '../dev-api/live-slot.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const read = (file) => fs.readFileSync(path.join(here, '..', file), 'utf8');
const LINK = 'https://rancher.example/dashboard/dev/c/_/my-work';

/** The phase a page reaches once dev-api answers, for GET /me's answer `me`. */
function phaseFor(me, extra = {}) {
  return installPhaseNext({
    phase: 'ready', reachable: true, checked: true, steps: [], problems: {}, writing: false, failingSince: 0, setUp: true, finish: meRecordFinishForm(me), ...extra,
  }, Date.now()).phase;
}

/** DevShell's blockingSetup, for a phase. */
function blocks(phase) {
  const shell = read('pages/DevShell.vue');

  // One rule for the shell and the card (gate-view.mjs, design review R4-M1 and N=21's blank page).
  assert.match(shell, /blockingSetup\(\) \{\n\s+return this\.gate !== '';/, 'blockingSetup is the gate\'s view');

  return gateView({ phase, admin: true, checked: true }) !== '';
}

test('GET /me\'s `finish` is the phase `needs-finish`, which the gate holds, for everyone alike since R2', () => {
  const waiting = {
    owner: 'local---u-dana', userId: 'u-dana', name: 'Dana', agentPod: '', moved: [], agentFor: 'Alex', finish: 'needed',
  };

  assert.equal(phaseFor(waiting), 'needs-finish');
  assert.ok(blocks('needs-finish'));
  assert.equal(phaseFor({ ...waiting, finish: 'setup' }), 'needs-finish');
  // R2 has no legacy record (person-scope.mjs), and installs only once R1's migrations are applied, so R1's `legacy`
  // exempts nobody and a record without `finish` is finished. Mutation: R1's `me.legacy` back in me-record.mjs, and
  // the agent's own person skips the gate while everyone else waits.
  const alex = {
    owner: 'local---u-alex', userId: 'u-alex', name: 'Alex', agentPod: 'dev-agents/agent', moved: [], legacy: true,
  };

  assert.equal(phaseFor({ ...alex, finish: 'needed' }), 'needs-finish');
  assert.equal(meRecordFinished(alex), true);
  assert.doesNotMatch(read('me-record.mjs'), /\.legacy\b/);
  // After Finish, and on a dev-api older than phase 2 (no GET /me).
  assert.equal(phaseFor({ ...waiting, finish: undefined }), 'ready');
  assert.equal(meRecordFinished({ ...waiting, finish: undefined }), true);
  assert.equal(phaseFor(null), 'ready');
  // dev-api not answering keeps today's phases: the gate's needs-admin card, never `finish`.
  assert.equal(installPhaseNext({ phase: 'needs-admin', reachable: false, finish: 'needed' }, Date.now()).phase, 'needs-admin');
  // Consent still comes first, and a roll is still a roll once Finish is done.
  assert.equal(installPhaseNext({ phase: 'needs-consent', reachable: true, finish: 'needed' }, Date.now()).phase, 'needs-consent');
  assert.equal(installPhaseNext({ phase: 'ready', reachable: true, writing: true, finish: '' }, Date.now()).phase, 'upgrading');
});

test('the page knows it before it is told dev-api answers, reads GET /me again while it waits, and draws the `finish` view', () => {
  const api = `${ read('api.ts') }\n${ read('api-bootstrap.ts') }`;
  const probe = api.slice(api.indexOf('export async function probeDevApiHealth('), api.indexOf('\n}\n', api.indexOf('export async function probeDevApiHealth(')));

  assert.ok(probe.indexOf('const me = await readMe(!!installState.finish);\n  const form = meRecordFinishForm(me) || meNow.finish;') > 0, probe);
  assert.ok(probe.indexOf('markFinish(') < probe.indexOf('markDevApiReachable(true)'), 'no flash of the pages before the gate');
  const setup = read('components/setup/ClusterSetup.vue');

  assert.equal(gateView({ phase: 'needs-finish', admin: true, checked: true }), 'finish');
  assert.equal(gateView({ phase: 'needs-finish', admin: false, checked: true }), 'finish', 'anyone\'s card');
  assert.match(setup, /view\(\) \{\n\s+return gateView\(\{/);
  assert.match(setup, /<Card\n\s+v-else-if="view === 'finish'"/);
  assert.match(setup, /\['consent', 'progress', 'ready', 'blocked', 'finish'\]\.includes\(view\)/, 'Back to Rancher above it');
  assert.match(read('install-state.ts'), /export function markFinish\(form: string\) \{/);
  for (const id of ['finish', 'finish-member', 'finish-setup', 'finish-setup-member', 'ready-setup']) {
    assert.ok(SETUP_PREVIEWS.includes(id), id);
  }
});

test('the card\'s words, both forms: an administrator\'s finishes it, anyone else\'s asks one', () => {
  const admin = finishUpdateCard({
    form: 'needed', admin: true, backTo: '', link: LINK,
  });

  assert.equal(admin.heading, 'One step left to finish this update');
  assert.equal(admin.text, 'Workbench now keeps each person\'s work separate. This step says whose the work here is. Until then, Workbench shows you none of it.');
  assert.deepEqual(admin.face, { id: 'finish', label: 'Finish the update' });
  const member = finishUpdateCard({ form: 'needed', admin: false, link: LINK });

  assert.equal(member.heading, 'Workbench is finishing an update');
  assert.equal(member.text, 'An administrator needs to finish it, on any Workbench page.');
  assert.deepEqual(member.face, { id: 'retry', label: 'Try again' });
  assert.deepEqual(member.menu, [{ id: 'copy', label: 'Copy a note for your administrator' }, { id: 'back', label: 'Back to Rancher' }]);
  assert.equal(member.note, `Workbench on this Rancher needs one more step to finish its update. Could you open ${ LINK }? It shows the step.`);
  const setupAdmin = finishUpdateCard({ form: 'setup', admin: true, link: LINK });

  assert.equal(setupAdmin.heading, 'One step left to set up Workbench');
  // Phase 3's words (its design review 6.4).
  assert.equal(setupAdmin.text, 'Workbench keeps each person\'s work and agent separate. This step says whose the agent it set up is.');
  assert.deepEqual(setupAdmin.face, { id: 'finish', label: 'Finish setting up' });
  const setupMember = finishUpdateCard({ form: 'setup', admin: false, link: LINK });

  assert.equal(setupMember.heading, 'Workbench is being set up');
  assert.equal(setupMember.text, 'An administrator needs to finish setting it up, on any Workbench page.');
  assert.equal(setupMember.note, `Workbench on this Rancher needs one more step to finish setting up. Could you open ${ LINK }? It shows the step.`);
  assert.equal(finishUpdateReadyLine('setup'), 'Next, say whose the agent here is. Then connect GitHub so My Work can list your pull requests and issues.');
  assert.equal(finishUpdateReadyLine(''), 'Next, connect GitHub so My Work can list your pull requests and issues.');
});

test('Go back: on an administrator\'s card in both forms whenever there is an earlier version, never without one, never on anyone else\'s', () => {
  for (const form of ['needed', 'setup']) {
    // Mutation: drop the item, and this fails (design review R3.1, pm round 3 S1).
    assert.deepEqual(finishUpdateCard({
      form, admin: true, backTo: '0.3.899', link: LINK,
    }).menu, [{ id: 'go-back', label: 'Go back to 0.3.899…', version: '0.3.899' }], form);
    assert.deepEqual(finishUpdateCard({
      form, admin: true, backTo: '', link: LINK,
    }).menu, [], `${ form }: no caret without an earlier version`);
    assert.ok(!finishUpdateCard({
      form, admin: false, backTo: '0.3.899', link: LINK,
    }).menu.some((r) => r.id === 'go-back'), `${ form }: B's card never offers it`);
  }
  // The card's Go back opens the Go back sheet through the version sheets, which are mounted outside the gate.
  const setup = read('components/setup/ClusterSetup.vue');

  // Only to a version that runs without Finish (design review R4-S2, tests/multiuser-p2-finish-goback.test.mjs).
  assert.match(setup, /runVersionAction\('go-back', updatesViewBeforeFinish\(\), this\.finishCard\.menu\.find\(\(row\) => row\.id === 'go-back'\)\);/);
  assert.match(read('pages/DevShell.vue'), /<VersionSheets/);
});

test('the ready card\'s Continue opens Finish in its setup form, and goes on to My Work once it is done', () => {
  const setup = read('components/setup/ClusterSetup.vue');

  assert.match(setup, /if \(id === 'continue' && this\.install\.finish === 'setup'\) \{\n\s+openFinish\(\{ form: 'setup', after: \(\) => this\.pickReady\('continue'\) \}\);/);
  assert.match(setup, /\{\{ readyLine \}\}/);
});

test('with `setup`, nothing the card, the ready card, the panel, the bell, the FYI item or /live shows says "update", and nothing offers Undo', () => {
  const texts = [
    ...[true, false].flatMap((admin) => {
      const c = finishUpdateCard({ form: 'setup', admin, link: LINK });

      return [c.heading, c.text, c.face.label, c.note, ...c.menu.map((r) => r.label)];
    }),
    finishUpdateReadyLine('setup'), finishUpdatePanel('setup').text, finishUpdatePanel('setup').fix, finishUpdatePanel('setup').face.label,
    finishUpdateVersion('setup', '0.3.900').bell, finishUpdateFinishedBy({ name: 'Dana Shah', setup: true }), LIVE_SLOT_WAIT_SETUP,
  ];

  for (const text of texts) {
    assert.doesNotMatch(text, /\bupdate\b|\bundo\b/i, text);
  }
  // Mutation: the update form for `setup`, and these say "update".
  assert.match(finishUpdateCard({ form: 'needed', admin: true, link: LINK }).heading, /update/);
  assert.match(LIVE_SLOT_WAIT_UPDATE, /update/);
  assert.equal(finishUpdatePanel('needed').text, 'The agent is waiting for Workbench\'s update to be finished.');
  assert.equal(finishUpdatePanel('setup').text, 'The agent is waiting for Workbench\'s setup to be finished.');
  assert.equal(finishUpdateFinishedBy({ name: 'Dana Shah' }), 'Dana Shah finished Workbench\'s update. The work that was here is yours.');
  assert.equal(finishUpdateFinishedBy({ name: 'Dana Shah', setup: true }), 'Dana Shah finished setting up Workbench. The agent here acts as you.');
});

// ── R2 (P2.15): GET /me answers 409 until Finish, and its body or an admin's health says it ──────────────────────────────────────────

/** DevShell's blockingSetup list, as the file has it, and whether the pages (every widget) are drawn in `phase`. */
function shellDraws(phase, state = {}) {
  const shell = read('pages/DevShell.vue');

  // One rule for the shell and the card (gate-view.mjs, design review R4-M1 and N=21's blank page).
  assert.match(shell, /blockingSetup\(\) \{\n\s+return this\.gate !== '';/, 'blockingSetup is the gate\'s view');
  assert.match(shell, /v-if="blockingSetup"[\s\S]*?<ClusterSetup :preview="setupPreview" \/>[\s\S]*?<RouterView v-else \/>/, 'the gate in place of the pages');

  return gateView({
    phase, admin: true, checked: true, ...state,
  }) === '';
}

test('R2: the form, from GET /me\'s 409 or an administrator\'s health, is the phase `needs-finish`; anyone else gets the second form, `setup` the setup form', () => {
  const needed = installHealthFinish({ update: { finish: 'needed' } });

  assert.equal(needed, 'needed');
  // R2's GET /me answered 409, so readMe kept no record, only its form; an administrator's health says the same.
  assert.equal(phaseFor(null, { finish: needed }), 'needs-finish');
  assert.equal(finishUpdateCard({ form: needed, admin: false, link: LINK }).heading, 'Workbench is finishing an update', 'B, the second form');
  assert.equal(finishUpdateCard({ form: needed, admin: true, link: LINK }).heading, 'One step left to finish this update');
  const setup = installHealthFinish({ update: { finish: 'setup' } });

  assert.equal(phaseFor(null, { finish: setup }), 'needs-finish');
  assert.equal(finishUpdateCard({ form: setup, admin: true, link: LINK }).heading, 'One step left to set up Workbench');
  assert.equal(finishUpdateCard({ form: setup, admin: false, link: LINK }).heading, 'Workbench is being set up');
  for (const health of [{ update: { finish: '' } }, { update: {} }, {}, null, { update: { finish: 'later' } }]) {
    assert.equal(installHealthFinish(health), '', JSON.stringify(health));
  }
  assert.equal(phaseFor(null, { finish: installHealthFinish({ update: { finish: '' } }) }), 'ready', 'after Finish');
  assert.match(read('install-state.ts'), /export function finishOfHealth\(health: Json\): string \{\n\s+return installHealthFinish\(health\);/);
});

/**
 * api.ts's probeDevApiHealth as it is, over `answers` by path (a value, or a status to fail with and the 409's body),
 * GET /me read through readMe as api.ts has it. Answers what it marked, in order, and what it read.
 */
async function probeWith(answers) {
  const api = `${ read('api.ts') }\n${ read('api-bootstrap.ts') }`;
  const slice = (head, end = '\n}\n') => api.slice(api.indexOf(head), api.indexOf(end, api.indexOf(head)) + end.length);
  const T = { marks: [], reads: [] };
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'mu-p2-probe-')), 'probe.ts');

  globalThis.muP2Probe = Object.assign(T, { answers });
  fs.writeFileSync(file, [
    `import { meRecordFinishForm } from ${ JSON.stringify(pathToFileURL(path.join(here, '..', 'me-record.mjs')).href) };`,
    `import { installHealthFinish } from ${ JSON.stringify(pathToFileURL(path.join(here, '..', 'install-phase.mjs')).href) };`,
    'type Json = any;',
    'type MeRecord = any;',
    'const T = (globalThis as any).muP2Probe;',
    'const DEV_API = \'/api\';',
    'const reactive = <O>(o: O): O => o;',
    'const installState = { finish: \'\' };',
    'const finishOfHealth = installHealthFinish;',
    'const markFinish = (form: string) => T.marks.push([\'finish\', form]);',
    'const markDevApiReachable = (ok: boolean, status = 0) => T.marks.push(ok ? [\'reachable\', true] : [\'reachable\', false, status]);',
    'const markNoAccess = () => T.marks.push([\'no-access\']);',
    // devFetch's failure as api.ts throws it: the status, and the 409's `finish` when its body has one.
    'const devFetch = async(url: string) => { const path = url.slice(DEV_API.length); T.reads.push(path); const a = T.answers[path];',
    '  if (a && a.fail) { throw Object.assign(new Error(\'HTTP \' + a.fail), { status: a.fail }, typeof a.body?.finish === \'string\' ? { finish: a.body.finish } : {}); }',
    '  return a; };',
    slice('export const meNow = reactive<', '\nlet meReading: Promise<MeRecord | null> | null = null;\n'),
    slice('export async function readMe('),
    slice('export async function probeDevApiHealth('),
  ].join('\n'));
  await (await import(pathToFileURL(file).href)).probeDevApiHealth();

  return T;
}

test('R2: the probe takes the form from GET /me\'s 409, else an administrator\'s /system/health; a 403 from /live asks GET /me', async() => {
  const devFetch = read('api.ts').slice(read('api.ts').indexOf('export async function devFetch('));

  assert.match(devFetch, /const finish = typeof data\?\.finish === 'string' \? \{ finish: data\.finish \} : \{\};\n\n\s+throw Object\.assign\(new Error\(message\), \{ status: resp\.status, \.\.\.finish,/, 'a 409\'s form rides on devFetch\'s failure');
  const unfinished = (finish) => ({ fail: 409, body: { error: 'Workbench\'s update isn\'t finished, so it shows nobody\'s work yet.', finish } });
  const waits = (form) => [['finish', form], ['reachable', true]];
  // /live and /system/health are class `a` (route-guard.mjs): an administrator's, and 403 to anyone else, before
  // Finish and after. GET /me is class `p`: 409 with the form to every person before Finish.
  const cases = [
    // An administrator before Finish: GET /me's 409 says the form, and the health is not read.
    ['admin, R2 before Finish', { '/live': {}, '/me': unfinished('needed') }, waits('needed'), ['/live', '/me']],
    // An administrator whose GET /me's 409 names no form: their health says it.
    ['admin, a 409 with no form', { '/live': {}, '/me': unfinished(undefined), '/system/health': { update: { finish: 'setup' } } }, waits('setup'), ['/live', '/me', '/system/health']],
    // A person with access who is not an administrator, before Finish: only GET /me's 409 says it, and it is the gate.
    ['member, R2 before Finish', { '/live': { fail: 403 }, '/me': unfinished('setup') }, waits('setup'), ['/live', '/me']],
    // The same person after Finish: their record, and dev-api answers them.
    ['member, finished', { '/live': { fail: 403 }, '/me': { owner: 'local---u-m' } }, waits(''), ['/live', '/me']],
    // B, a standard user with no Workbench access: refused everywhere, by the apiserver before dev-api. No form, and
    // the no-access state (design review R4-M1), whether or not Finish is done, which B's page cannot know.
    ['no access', { '/live': { fail: 403 }, '/me': { fail: 403 } }, [['no-access']], ['/live', '/me']],
    // GET /me failing another way after /live's refusal: no more than that refusal says.
    ['refused, GET /me failing', { '/live': { fail: 403 }, '/me': { fail: 503 } }, [['reachable', false, 403]], ['/live', '/me']],
    // R1: GET /me's record says it.
    ['R1 record', { '/live': {}, '/me': { owner: 'local---u-b', finish: 'needed' } }, waits('needed'), ['/live', '/me']],
    // Finished, an administrator: a record, no form, and the health is not read.
    ['admin, finished', { '/live': {}, '/me': { owner: 'local---u-b' } }, waits(''), ['/live', '/me']],
    // GET /me and the health both fail some other way: nothing is said, and the page is not held.
    ['admin, both failing', { '/live': {}, '/me': { fail: 503 }, '/system/health': { fail: 500 } }, waits(''), ['/live', '/me', '/system/health']],
    // dev-api not answering at all: today's card for a non-administrator (product.ts), and nothing else is read.
    ['not answering', { '/live': { fail: 503 } }, [['reachable', false, 503]], ['/live']],
  ];

  for (const [why, answers, marks, reads] of cases) {
    const T = await probeWith(answers);

    assert.deepEqual(T.marks, marks, `${ why }: the form is known before the pages are told dev-api answers`);
    assert.deepEqual(T.reads, reads, why);
  }
  // What B's page then is: the no-access state in place of every page (tests/multiuser-p2-no-access.test.mjs).
  assert.equal(installPhaseNext({ phase: 'idle', reachable: false, checked: true, finish: '' }, Date.now()).phase, 'idle');
  assert.ok(!shellDraws('idle', { noAccess: true }));
  assert.ok(shellDraws('idle'));
  // The agent panel, which opens over any Rancher page, takes the same 409 form when health refuses the person.
  assert.match(read('components/AgentPanel.vue'), /finish: String\(this\.cliHealth\?\.update\?\.finish \|\| this\.meNow\.finish \|\| ''\)/);
});

test('R2: a 409 from a person route never reaches a widget while the phase is `needs-finish`', () => {
  // What a person route, and the page's own reads of a kind Finish has not moved, answer before Finish (design B2).
  const body = 'Workbench\'s update isn\'t finished, so it shows nobody\'s work yet. An administrator finishes it on any Workbench page.';
  const api = read('api.ts');

  assert.ok(api.includes(`export const NOT_MOVED_YET = '${ body.replace(/'/g, '\\\'') }';`));
  const phase = phaseFor(null, { finish: installHealthFinish({ update: { finish: 'needed' } }) });
  // Every widget is in a page; the pages are drawn only when the shell does not block. What one would show of a 409:
  const widgets = shellDraws(phase) ? [body] : [];

  assert.equal(phase, 'needs-finish');
  assert.deepEqual(widgets, [], 'the gate draws, and no widget asked');
  assert.ok(shellDraws('ready'), 'after Finish the pages draw');
});

/** finish-update.mjs, which the hold below imports: a module of its own, so a test may hand it another copy. */
const FINISH_UPDATE = path.join(here, '..', 'finish-update.mjs');

/**
 * release-install.ts's installByPress as it is, with the one hold every install asks (releaseHeld, and chartNeeds
 * under it), up to the point it would install: past the hold it reads the release record, which here answers that it
 * would. The chart index lists `version` with package.json's own annotations, as a published chart carries them, and
 * GET /system/migrations answers `migrations`.
 */
async function pressFor(version, migrations) {
  const install = read('release-install.ts');
  const fn = (head) => {
    const at = install.indexOf(head);

    assert.ok(at >= 0, head);

    return install.slice(at, install.indexOf('\n}\n', at) + 3);
  };
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'mu-p2-gate-')), 'press.ts');

  globalThis.muP2Press = {
    index: { entries: { 'dev-extension': [{ version, annotations: JSON.parse(read('package.json')).rancher.annotations }] } },
    migrations,
  };
  fs.writeFileSync(file, [
    `import { finishUpdateHeld, finishUpdateNeedsOf } from ${ JSON.stringify(pathToFileURL(FINISH_UPDATE).href) };`,
    `import { RELEASE_INSTALL_CHART } from ${ JSON.stringify(pathToFileURL(path.join(here, '..', 'release-install.mjs')).href) };`,
    'type Json = any;',
    'const P = (globalThis as any).muP2Press;',
    'const CHANNEL: string = \'release\';',
    'const DEV_API = \'/dev-api\';',
    'const RELEASE_INSTALL_REFRESH_WAIT_MS = 0;',
    'const sleep = async(_ms: number) => undefined;',
    'const refreshChartRepo = async() => undefined;',
    'const readChartIndex = async(): Promise<Json> => P.index;',
    'const devFetch = async(url: string): Promise<Json> => { if (url === \'/dev-api/system/migrations\') { return { migrations: P.migrations }; } throw new Error(url); };',
    'const step = (_what: string, _detail = \'\') => undefined;',
    'const readReleaseRecord = async(): Promise<any> => { throw Object.assign(new Error(\'installs\'), { installs: true }); };',
    'declare const releaseInstallDecide: any, releaseInstallClaim: any, releaseInstallData: any, writeReleaseRecord: any, installAs: any;',
    'declare let runningFor: string; declare const RELEASE_INSTALL_TAB: string, RELEASE_INSTALL_STALE_MS: number, OUR_VERSION: string;',
    fn('async function chartNeeds('),
    fn('export async function releaseHeld('),
    fn('export async function installByPress('),
  ].join('\n'));
  const { installByPress } = await import(pathToFileURL(file).href);

  return installByPress({ version, purpose: 'release' }, {}).then((out) => out.outcome, (e) => (e.installs ? 'installs' : Promise.reject(e)));
}

test('R2: a Finish that stopped part way holds R2, by the five entries its package.json names', async() => {
  const pkg = JSON.parse(read('package.json'));

  assert.ok('catalog.cattle.io/rancher-version' in pkg.rancher.annotations, 'where catalog.cattle.io/rancher-version is');
  // The chart as the catalog index lists it, with package.json's annotations (release-updates.mjs reads it as rancherRange).
  const [r2] = releaseUpdatesFromIndex({ entries: { 'dev-extension': [{ version: '0.4.0', annotations: pkg.rancher.annotations }] } });
  // Finish stopped at secret-store: person-adopt and owners applied, secret-store failed, the last two never run.
  const phase1 = ['tree-relink', 'grants', 'proof-keys', 'store-labels', 'prefs-labels', 'network'].map((name) => ({ name, applied: true }));
  const stopped = [
    ...phase1, { name: 'person-adopt', applied: true }, { name: 'owners', applied: true }, { name: 'secret-store', applied: false, state: 'failed' },
    { name: 'person-docs', applied: false }, { name: 'automation-defs', applied: false },
  ];

  assert.deepEqual(systemHealthPeople({ migrations: stopped }).update, { finish: 'needed' }, '/system/health says it');
  // Update hands installByPress nothing of its own: the hold is release-install.ts's, asked before anything is claimed.
  assert.match(read('release-updates.ts'), /const out = await installByPress\(\{ version, purpose: 'release' \}, \{ listed: JSON\.stringify\(listed\) \}\);/);
  assert.equal(await pressFor(r2.version, stopped), 'held', 'release-install holds R2');
  assert.equal(pkg.rancher.annotations['dev.rancher.io/needs-migration'], 'person-adopt,owners,secret-store,person-docs,automation-defs');
  assert.deepEqual(r2.needs, ['person-adopt', 'owners', 'secret-store', 'person-docs', 'automation-defs'], 'read as a list');
  const finished = stopped.map((m) => ({ ...m, applied: true }));

  assert.equal(systemHealthPeople({ migrations: finished }).update.finish, '');
  assert.equal(await pressFor(r2.version, finished), 'installs', 'every one applied: it installs');
});
