// P1 (CC-5; N=2 on c6c71bcd55): a held restart said in the person's own words wherever it is met.
// - UP-4 beside every control that starts a conversation, not only the dialog's Start: the Assistant's +, the
//   Conversations page's +, and the rail's three (the phone's +, the tab row's +, the empty state's button). A held
//   start tries again every few seconds, and said nowhere it looked like nothing.
// - UP-2 and UP-3 on the workspace's setup stage, from the record's `held` alone: a held working step is not "taking
//   longer than usual", and dev-api's UP-0 (a UTC clock, for logs and agents) is never drawn or quoted.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { updateWords } from '../chat-state.mjs';
import { setupStageView, SETUP_STAGE_USUAL } from '../setup-stage.mjs';
import { read } from './chat-p1-page-rig.mjs';

/** Every control in a file that starts a conversation, with the template from it to the next control or the end. */
function startControls(text, starts) {
  const template = text.slice(text.indexOf('<template>'));
  const found = [];

  for (const start of starts) {
    let at = template.indexOf(start);

    while (at >= 0) {
      found.push(at);
      at = template.indexOf(start, at + 1);
    }
  }

  return found.sort((a, b) => a - b).map((at) => ({ at, template }));
}

/** A muted UiText saying UP-4 near the control (within the few lines of its own block), or undefined. */
function heldLineNear({ at, template }, line) {
  const near = [];

  for (let i = template.indexOf('<UiText', Math.max(0, at - 1400)); i >= 0 && i < at + 1400; i = template.indexOf('<UiText', i + 1)) {
    near.push(template.slice(i, template.indexOf('</UiText>', i)));
  }

  return near.find((t) => line.test(t) && /\{\{ startHeld \}\}/.test(t) && /tone="muted"/.test(t));
}

test('UP-4 beside every control that starts a conversation, not only in the dialog', { timeout: 30_000 }, () => {
  for (const [file, starts, line] of [
    ['components/AgentPanel.vue', ['@pick="startNew"'], /v-if="agentOwn && !narrow && startHeld"/],
    ['components/GlobalConversations.vue', ['@pick="startNew"'], /v-if="startHeld"/],
    ['components/WorkspaceRail.vue', ['@pick="newConversation"', '@click="newConversation"'], /v-if="!isViewer && starting && startHeld"/],
  ]) {
    const controls = startControls(read(file), starts);

    assert.ok(controls.length >= 1, `${ file }: its start controls`);
    for (const control of controls) {
      assert.ok(heldLineNear(control, line), `${ file }: a start control at ${ control.at } has no UP-4 line beside it`);
    }
  }
  assert.equal(startControls(read('components/WorkspaceRail.vue'), ['@pick="newConversation"', '@click="newConversation"']).length, 3, 'the rail\'s three');
  // Each line is its own, for a check to find.
  for (const [file, ids] of [
    ['components/AgentPanel.vue', ['agent-start-held']],
    ['components/GlobalConversations.vue', ['conversations-start-held']],
    ['components/WorkspaceRail.vue', ['rail-start-held-phone', 'rail-start-held', 'rail-start-held-first']],
  ]) {
    for (const id of ids) {
      assert.equal(read(file).split(`data-testid="${ id }"`).length - 1, 1, `${ file }: ${ id }`);
    }
  }
  // The Assistant's + is busy while held, as its dialog's Start is: a press then starts nothing (startNew returns).
  assert.match(read('components/AgentPanel.vue'), /label="New conversation"\n\s+:value="defaultCli"\n\s+:options="NEW_CONVERSATION_CHOICES"\n\s+:disabled="!!startHeld"\n\s+@pick="startNew"/);
});

// ── The setup stage ──

const T0 = Date.parse('2026-12-19T10:00:00.000Z');
const UNTIL = '2026-12-19T10:20:00.000Z';
const iso = (s) => new Date(T0 + s * 1000).toISOString();
const UP0 = 'Workbench is updating. It waits for 2 replies to finish first, until 10:20 UTC at the latest.';
const UP0_NULL = 'Workbench is updating. It waits for any running replies to finish first, until 10:20 UTC at the latest.';
const base = (extra) => ({
  repo: 'octocat/reading-list', requestedAt: iso(0), done: { bundle: iso(1), namespace: iso(3), pod: iso(40) }, ...extra,
});
/** Everything the stage draws, as one string. */
const drawn = (view) => [view.heading, view.line, ...view.rows.map((r) => `${ r.label } ${ r.time }`), view.problem?.sentence || '', view.problem?.fix || ''].join('\n');

test('UP-2: a setup waiting on a held restart says when, in the person\'s time, and never quotes dev-api\'s UTC words', { timeout: 30_000 }, () => {
  const view = setupStageView(base({ state: 'waiting', step: 'prepare', error: UP0, held: { busy: 2, until: UNTIL } }), { now: T0 + 60_000 });

  assert.deepEqual(view.problem, { sentence: updateWords('banner', { busy: 2, until: UNTIL }), fix: '' });
  assert.equal(view.retry, false, 'held is a wait with an end, which UP-2 says: no Retry');
  assert.match(view.line, /^About \d+ minutes?\. You can close this\./, 'UP-2 says it; the line under the heading is the estimate, not UP-3 too');
  assert.equal(view.problem.sentence.startsWith('Workbench will update once 2 replies finish, by '), true);
  assert.doesNotMatch(drawn(view), /UTC|Workbench is updating/);
  const one = setupStageView(base({ state: 'waiting', step: 'prepare', error: UP0, held: { busy: 1, until: UNTIL } }), { now: T0 + 60_000 });

  assert.match(one.problem.sentence, /^Workbench will update once 1 reply finishes, by /);
  const unknown = setupStageView(base({ state: 'waiting', step: 'prepare', error: UP0_NULL, held: { busy: null, until: UNTIL } }), { now: T0 + 60_000 });

  assert.equal(unknown.problem.sentence, updateWords('banner', { busy: null, until: UNTIL }));
  assert.match(unknown.problem.sentence, /^Workbench will update soon, by /);
});

test('UP-3: a working step held on the restart says so in the line, is never slow, and offers no Retry for it', { timeout: 30_000 }, () => {
  const held = { busy: 2, until: UNTIL };
  const late = T0 + 40_000 + 3 * SETUP_STAGE_USUAL.prepare * 1000;
  const view = setupStageView(base({ state: 'working', step: 'prepare', note: UP0, held }), { now: late });

  assert.equal(view.line, `Setting up: ${ updateWords('note', held) }. You can close this. Next up shows it when your agent needs you or when the fix is ready.`);
  assert.equal(view.slow, false, 'not taking longer than usual: it waits, by a time it says');
  assert.equal(view.retry, false);
  assert.equal(view.rows[2].state, 'running');
  assert.doesNotMatch(drawn(view), /Taking longer than usual|UTC|Workbench is updating/);
  // The same step, no hold: slow, as before.
  const slow = setupStageView(base({ state: 'working', step: 'prepare' }), { now: late });

  assert.equal(slow.slow, true);
  assert.match(slow.rows[2].time, /^Taking longer than usual · /);
});

test('only dev-api\'s sentence for a person is drawn or quoted (`said`), never its raw `error`, held or not', { timeout: 30_000 }, () => {
  // UP-0 left in `error` with no `held` (a record from before it, or held cleared): not drawn; the stage's own words.
  const left = setupStageView(base({ state: 'waiting', step: 'prepare', error: UP0 }), { now: T0 + 60_000 });

  assert.deepEqual(left.problem, { sentence: 'Setup is waiting on something before it can go on.', fix: '' });
  assert.equal(left.retry, true, 'no `held` to say it is a wait: Retry, as any waiting setup');
  for (const error of ['Timed out at 10:20 UTC waiting for the pod.', 'Gave up at 10:20:05Z.', 'Stopped 10:20 GMT', 'npm ERR! code ENOTFOUND']) {
    const failed = setupStageView(base({ state: 'failed', step: 'prepare', error, finishedAt: iso(90) }), { now: T0 + 100_000 });

    assert.equal(failed.problem.fix, '', error);
    assert.ok(!drawn(failed).includes(error), error);
  }
  const ordinary = setupStageView(base({ state: 'failed', step: 'prepare', error: 'npm ERR! code ENOTFOUND', said: 'Its dependencies could not be installed.', finishedAt: iso(90) }), { now: T0 + 100_000 });

  assert.equal(ordinary.problem.fix, 'Its dependencies could not be installed.');
  const waiting = setupStageView(base({ state: 'waiting', step: 'prepare', said: 'The pod has no node to run on.' }), { now: T0 + 60_000 });

  assert.deepEqual(waiting.problem, { sentence: 'Setup is waiting on something before it can go on.', fix: 'The pod has no node to run on.' });
  assert.equal(waiting.retry, true);
  // A failed step is failed, held or not.
  const failedHeld = setupStageView(base({ state: 'failed', step: 'prepare', error: 'npm ERR! code ENOTFOUND', held: { busy: 1, until: UNTIL }, finishedAt: iso(90) }), { now: T0 + 100_000 });

  assert.match(failedHeld.problem.sentence, /^Workbench could not /);
  assert.equal(failedHeld.retry, true, 'failed is failed, held or not');
  assert.equal(failedHeld.line, 'Setup stopped.');
});

test('the stage draws dev-api\'s sentence as the problem\'s fix, in words, only when there is one; never as a quote', { timeout: 30_000 }, () => {
  const stage = read('components/WorkspaceSetupStage.vue');

  assert.match(stage, /<template\n\s+v-if="view\.problem\.fix"\n\s+#fix\n\s+>\n\s+\{\{ view\.problem\.fix \}\}/);
  assert.doesNotMatch(stage, /#quote|problem\.quote/);
  assert.doesNotMatch(read('setup-stage.mjs'), /\bquote:/, 'no problem has a quote');
});
