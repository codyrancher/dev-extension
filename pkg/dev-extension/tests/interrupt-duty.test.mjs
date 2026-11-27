// Next up's interrupt duty (2026-11-27): the pref dev-api keeps, the page's reading of it, the browser
// fallback until the release, and Mark ready shared by the rail and My Work (spec criteria 24, 51, 52, 55).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  PREFS_PATCH_FIELDS, PREFS_PATCH_CHOICES, prefsPatchCheck, prefsPatchApply,
} from '../prefs-patch.mjs';
import { prefsFromStored } from '../prefs-of.mjs';
import { prefsWritesFor } from '../dev-api/prefs-writes.mjs';
import { DUTY_LOCAL_KEY, dutyOf, dutyRefused } from '../home/interrupt-duty-state.mjs';
import { readyPlan, readyNotice, READY_BOARD_STATUSES } from '../mark-ready.mjs';
import { devApiSource } from './dev-api-shipped.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const read = (file) => fs.readFileSync(path.join(here, '..', file), 'utf8');
const set = (value) => ({ op: 'set', path: 'interruptDuty', value });

/** An apiserver of ConfigMaps in memory, as far as prefs-writes.mjs uses one. */
function apiserver() {
  const objects = new Map();
  let version = 0;
  const fail = (status, message) => Object.assign(new Error(message), { status });

  return {
    objects,
    async k8s(p, init = {}) {
      const method = init.method || 'GET';

      if (method === 'GET') {
        if (!objects.has(p)) {
          throw fail(404, 'not found');
        }

        return JSON.parse(JSON.stringify(objects.get(p)));
      }
      const body = JSON.parse(init.body);
      const key = method === 'POST' ? `${ p }/${ body.metadata.name }` : p;

      body.metadata.resourceVersion = String(++version);
      objects.set(key, body);

      return body;
    },
  };
}

test('interruptDuty is a value pref: set on, set off and delete are accepted, anything but on or off is refused', () => {
  assert.equal(PREFS_PATCH_FIELDS.interruptDuty, 'value');
  assert.deepEqual(PREFS_PATCH_CHOICES.interruptDuty, ['on', 'off']);
  assert.equal(prefsPatchCheck([set('on')]), '');
  assert.equal(prefsPatchCheck([set('off')]), '');
  assert.equal(prefsPatchCheck([{ op: 'delete', path: 'interruptDuty' }]), '');
  for (const wrong of ['yes', 'ON', '', 1, true, null]) {
    assert.notEqual(prefsPatchCheck([set(wrong)]), '', `${ JSON.stringify(wrong) } is refused`);
  }
  assert.match(prefsPatchCheck([set('maybe')]), /takes one of on, off/);
  assert.deepEqual(prefsPatchApply({ cli: 'claude' }, [set('on')]), { cli: 'claude', interruptDuty: 'on' });
  assert.deepEqual(prefsPatchApply({ interruptDuty: 'on' }, [set('off')]), { interruptDuty: 'off' });
  assert.deepEqual(prefsPatchApply({ interruptDuty: 'on' }, [{ op: 'delete', path: 'interruptDuty' }]), {});
});

test('dev-api\'s PATCH /prefs/<owner> keeps interruptDuty, and answers 400 to a value that is not a choice', async() => {
  const api = apiserver();
  const failure = (status, message) => Object.assign(new Error(message), { status });
  const writes = prefsWritesFor({ k8s: api.k8s, namespace: 'dev-system', failure });
  const req = { devCaller: { username: 'user-x', via: 'ui-aggregator-api' } };

  assert.equal((await writes.patch('user-x', { ops: [set('on')] }, req)).prefs.interruptDuty, 'on');
  assert.equal((await writes.patch('user-x', { ops: [set('off')] }, req)).prefs.interruptDuty, 'off');
  assert.equal((await writes.read('user-x')).prefs.interruptDuty, 'off');
  await assert.rejects(writes.patch('user-x', { ops: [set('sometimes')] }, req), (e) => e.status === 400 && /takes one of on, off/.test(e.message));
  assert.equal((await writes.read('user-x')).prefs.interruptDuty, 'off', 'a refused write changes nothing');
});

test('the shipped dev-api knows the pref and its choices', () => {
  const source = devApiSource();

  assert.match(source, /interruptDuty:\s*'value'/);
  assert.match(source, /PREFS_PATCH_CHOICES/);
});

test('prefsOf passes on and off through, and reads anything else as never set (off)', () => {
  assert.equal(prefsFromStored({ interruptDuty: 'on' }).interruptDuty, 'on');
  assert.equal(prefsFromStored({ interruptDuty: 'off' }).interruptDuty, 'off');
  for (const wrong of ['yes', 1, true, null, {}]) {
    assert.equal('interruptDuty' in prefsFromStored({ interruptDuty: wrong }), false, `${ JSON.stringify(wrong) } is dropped`);
  }
  assert.equal('interruptDuty' in prefsFromStored({}), false);
});

test('which copy the toggle shows: the pref wins and spends the browser\'s copy; the browser\'s copy until then; never set is off', () => {
  assert.equal(DUTY_LOCAL_KEY, 'dev.interruptDuty');
  assert.deepEqual(dutyOf(undefined, ''), { on: false, local: false, dropLocal: false }, 'never set is off');
  assert.deepEqual(dutyOf(undefined, 'on'), { on: true, local: true, dropLocal: false }, 'kept in this browser before the release');
  assert.deepEqual(dutyOf('garbage', 'off'), { on: false, local: true, dropLocal: false });
  assert.deepEqual(dutyOf('off', 'on'), { on: false, local: false, dropLocal: true }, 'once dev-api holds it, the pref wins and the local copy goes');
  assert.deepEqual(dutyOf('on', ''), { on: true, local: false, dropLocal: false });
});

test('a refusal is the deployed dev-api not knowing the pref, or one with no PATCH route; anything else is a real failure', () => {
  assert.equal(dutyRefused({ status: 400, message: 'ops[0]: "interruptDuty" is not a preference: one of defaultRancher, cli' }), true);
  assert.equal(dutyRefused({ status: 404, message: 'Not found' }), true);
  assert.equal(dutyRefused({ status: 400, message: 'ops[0]: set interruptDuty takes one of on, off' }), false);
  assert.equal(dutyRefused({ status: 500, message: 'is not a preference' }), false);
  assert.equal(dutyRefused(new Error('network')), false);
});

test('the toggle writes only from setDuty, one PATCH per press, falls back to this browser on a refusal, and follows other tabs', () => {
  const src = read('home/interrupt-duty.ts');

  assert.equal((src.match(/patchPrefs\(/g) || []).length, 1, 'one write, in setDuty');
  assert.match(src, /export async function setDuty\(on: boolean\)[\s\S]*?patchPrefs\(\[\{ op: 'set', path: 'interruptDuty', value \}\]\)/);
  assert.match(src, /if \(dutyRefused\(e\)\) \{\s*writeLocal\(value\);/);
  assert.match(src, /addEventListener\('storage', onStorage\)/);
  assert.match(src, /export const DUTY_LOCAL_NOTE = 'On this browser only until Dev is updated';/);
  // Every localStorage access is guarded: a private window throws on it.
  for (const use of src.matchAll(/window\.localStorage\.\w+\(/g)) {
    const before = src.slice(0, use.index);

    assert.ok(before.lastIndexOf('try {') > before.lastIndexOf('function '), `localStorage at ${ use.index } is inside a try`);
  }
});

// ── Mark ready, shared (criterion 24) ──

test('mark ready\'s plan: every task box ticked, and the issue whose board moves (the workspace\'s, else the one the description closes)', () => {
  const body = '## Checklist\n- [ ] Tests\n- [x] Docs\n\nFixes #42';
  const plan = readyPlan({ repo: 'rancher/dashboard', issue: 0, body });

  assert.equal(plan.tick, true);
  assert.doesNotMatch(plan.body, /- \[ \]/);
  assert.deepEqual(plan.issueRef, { repo: 'rancher/dashboard', number: 42 });
  assert.deepEqual(readyPlan({ repo: 'rancher/dashboard', issue: 7, body }).issueRef, { repo: 'rancher/dashboard', number: 7 }, 'the workspace\'s own issue first');
  assert.equal(readyPlan({ repo: 'r/r', body: '- [x] done' }).tick, false, 'nothing to tick, nothing written');
  assert.equal(readyPlan({ repo: 'r/r', body: 'no refs' }).issueRef, null);
  assert.deepEqual(READY_BOARD_STATUSES, ['review', 'in review']);
  assert.equal(readyNotice({ number: 5 }), 'PR #5 checklist checked and marked ready for review.');
  assert.equal(
    readyNotice({ number: 5, issueRef: { number: 42 }, board: { changed: true, name: 'Review', project: 'UI' } }),
    'PR #5 checklist checked and marked ready for review. #42 is now Review on UI.',
  );
  assert.match(readyNotice({ number: 5, issueRef: { number: 42 }, boardError: 'no project' }), /Issue #42 board status could not be set to Review: no project$/);
});

test('the rail and My Work both mark ready through markPrReady, which does the three steps', () => {
  const shared = read('mark-ready.ts');
  const rail = read('components/WorkspaceRail.vue');
  const run = read('home/run-action.ts');

  // The three steps, in order: the checklist, out of draft, the board.
  const steps = ['describePr(repo, number, { body: plan.body })', 'markReadyForReview(repo, number)', 'setIssueStatus(plan.issueRef.repo, plan.issueRef.number, READY_BOARD_STATUSES)'];
  const at = steps.map((step) => shared.indexOf(step));

  assert.ok(at.every((i) => i > 0) && at[0] < at[1] && at[1] < at[2], 'checklist, then ready, then the board');
  const railBody = rail.slice(rail.indexOf('    async markReady() {'), rail.indexOf('    async answerFeedback() {'));

  assert.match(railBody, /await markPrReady\(this\.\$store, \{/);
  assert.doesNotMatch(railBody, /markReadyForReview|tickAllTasks|setIssueStatus/, 'the rail does none of it itself any more');
  const runBody = run.slice(run.indexOf("case 'mark-ready':"), run.indexOf("case 'unfollow':"));

  assert.match(runBody, /await markPrReady\(store, \{/);
  assert.doesNotMatch(run, /markReadyForReview/, 'My Work does not mark ready on its own');
});
