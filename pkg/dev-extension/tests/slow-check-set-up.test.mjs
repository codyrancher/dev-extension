// A cluster set up before this load never shows "Setting up Workbench…" because dev-api's check has not answered (the
// person, 2026-12-07, on a phone in London with the cluster in Phoenix: "I now sometimes see this page when I reload",
// over eight rows all Ready). The load's install pass marks its rows running while it checks them, and one check that
// took longer than its eight seconds made the phase `bootstrapping`, which held the whole page until a later check
// answered. A row that really fails still says so, in the bell.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { installPhaseNext } from '../install-phase.mjs';
import { inboxItems } from '../inbox-items.mjs';

const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (file) => fs.readFileSync(path.join(PKG, file), 'utf8');
const row = (id, status, extra = {}) => ({
  id, label: id, status, startedAt: 1, ...extra,
});

test('on a set-up cluster an unanswered check never makes the phase bootstrapping', () => {
  const steps = [row('rbac', 'running'), row('devApi', 'running'), row('apps', 'ready')];
  const base = {
    reachable: false, checked: true, steps, problems: {}, writing: false, failingSince: 0,
  };

  assert.equal(installPhaseNext({ ...base, phase: 'idle' }, 2).phase, 'bootstrapping', 'a cluster not known to be set up: as before');
  assert.equal(installPhaseNext({ ...base, phase: 'idle', setUp: true }, 2).phase, 'idle', 'the load pass\'s running rows');
  assert.equal(installPhaseNext({ ...base, phase: 'ready', setUp: true }, 2).phase, 'ready');
  assert.equal(installPhaseNext({ ...base, phase: 'bootstrapping', setUp: true }, 2).phase, 'idle', 'a page already held lets go');
  assert.equal(installPhaseNext({ ...base, phase: 'idle', setUp: true, steps: [row('devApi', 'failed')] }, 2).phase, 'idle', 'a failure is the bell\'s, not the page\'s');
  assert.equal(installPhaseNext({ ...base, phase: 'needs-admin', setUp: true }, 2).phase, 'needs-admin', 'the waiting phases hold');
  assert.equal(installPhaseNext({ ...base, reachable: true, phase: 'idle', setUp: true, steps: [row('devApi', 'ready')] }, 2).phase, 'ready', 'answered: ready');
});

test('the bell still says a row stopped, with Open setup', () => {
  const items = inboxItems({
    now:     2,
    install: {
      checked: true, phase: 'idle', devApiReachable: false, steps: [row('devApi', 'failed', { label: 'Workbench\'s API', reason: 'ImagePullBackOff' })],
    },
  });
  const setup = items.find((i) => i.id === 'setup-devApi');

  assert.ok(setup, 'a failed row is in the bell');
  assert.equal(setup.group, 'blocking');
  assert.equal(setup.action.id, 'setup');
});

test('the gate records a set-up cluster, the load pass respects it, and the shell checks again every five seconds', () => {
  const gate = read('install-gate.ts');

  assert.match(gate, /if \(found\.kind === 'set-up'\) \{\s+(?:releaseSetupHold\(\);\s+)?installState\.setUp = true;\s+return true;/);
  assert.match(gate, /const before = installNames\.known && await setUpBefore\(\);\s+installState\.setUp = before;/, 'a set-up cluster found by its dev-api Deployment, when the facts could not be read');

  const state = read('install-state.ts');

  assert.match(state, /if \(!installState\.devApiReachable && installState\.phase !== 'needs-consent' && !installState\.setUp\) \{\s+installState\.phase = 'bootstrapping';/);
  assert.match(state, /setUp:\s+installState\.setUp,\n\s+\}, now\);/, 'syncPhase passes it to the rule');
  assert.match(state, /setUp:\s+false,/);

  const shell = read('pages/DevShell.vue');

  assert.match(shell, /const unanswered = this\.install\.setUp && this\.install\.checked && !this\.install\.devApiReachable;/);
  assert.match(shell, /\|\| unanswered \|\| this\.install\.phase === 'upgrading'/);
});
