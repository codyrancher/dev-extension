// Multi-user phase 2, P2.13 part 3: the setup gate's `finish` view, its R1 cases (design B2, design review R2-B1, R3.1,
// R3-B1; P2.15 adds the R2 cases). GET /me's `finish` is the phase `needs-finish`, which holds every Workbench page for
// anyone waiting on Finish and never for the legacy record's person; the card's words in both forms; Go back only on an
// administrator's card, and only when there is an earlier version; and the setup form, which never says "update".
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { installPhaseNext } from '../install-phase.mjs';
import { gateView } from '../gate-view.mjs';
import { meRecordFinishForm, meRecordFinished } from '../me-record.mjs';
import {
  finishUpdateCard, finishUpdateReadyLine, finishUpdatePanel, finishUpdateVersion, finishUpdateFinishedBy,
} from '../finish-update.mjs';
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

test('GET /me\'s `finish` is the phase `needs-finish`, which the gate holds; the legacy record\'s person never gets it', () => {
  const waiting = {
    owner: 'local---u-dana', userId: 'u-dana', name: 'Dana', agentPod: '', moved: [], agentFor: 'Alex', finish: 'needed',
  };

  assert.equal(phaseFor(waiting), 'needs-finish');
  assert.ok(blocks('needs-finish'));
  assert.equal(phaseFor({ ...waiting, finish: 'setup' }), 'needs-finish');
  // A, the legacy record's person, before Finish. Mutation: give the legacy record `finish`, and A's page is gated.
  const legacy = {
    owner: 'local---u-alex', userId: 'u-alex', name: 'Alex', agentPod: 'dev-agents/agent', moved: [], legacy: true,
  };

  assert.equal(phaseFor(legacy), 'ready');
  assert.equal(phaseFor({ ...legacy, finish: 'needed' }), 'ready', 'whatever else the answer carries');
  assert.equal(meRecordFinished(legacy), false, 'not finished either: its lists stay as they were');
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
  const api = read('api.ts');
  const probe = api.slice(api.indexOf('export async function probeDevApiHealth('), api.indexOf('\n}\n', api.indexOf('export async function probeDevApiHealth(')));

  assert.ok(probe.indexOf('markFinish(meRecordFinishForm(await readMe(!!installState.finish)));') > 0, probe);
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
  assert.equal(setupAdmin.text, 'Workbench keeps each person\'s work separate. For now this Rancher has one agent, and it acts as one person, with their access. This step says who.');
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
