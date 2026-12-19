// P1, D20 and surprise 5 of 10011: the setup stage says dev-api's sentence for a person (`said`) and never its `error`,
// which is for logs and agents. A step that failed and is tried again stays `working`, and the stage said only "Taking
// longer than usual" over why (B4's: an agent that did not get its first message). Filtering `error` for raw words was
// always one pattern short: 10011 drew "agents-api: it does not serve that path yet (404)".
import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  setupStageView, setupNeedsWords, firstWaitsWords, keepsFirstMessage, SETUP_STAGE_USUAL, SETUP_NEEDS_WORDS,
} from '../setup-stage.mjs';
import { updateWords } from '../chat-state.mjs';
import { read } from './chat-p1-page-rig.mjs';

const T0 = Date.parse('2026-12-19T10:00:00.000Z');
const iso = (s) => new Date(T0 + s * 1000).toISOString();
const MISSED = 'fake-ws did not get its first message, so it is still waiting.';
const at = (extra) => ({
  repo: 'octocat/reading-list', requestedAt: iso(0), state: 'working', step: 'delivered',
  done: { bundle: iso(1), namespace: iso(3), pod: iso(40), prepare: iso(60), conversation: iso(70) }, ...extra,
});
const LATE = T0 + 70_000 + 3 * SETUP_STAGE_USUAL.start * 1000;
const drawn = (view) => [view.line, ...view.rows.map((r) => r.time), view.problem?.sentence || '', view.problem?.quote || ''].join('\n');

test('D20: a working step\'s sentence for a person is said, slow or not, as the stage\'s problem', () => {
  const slow = setupStageView(at({ said: MISSED, attempts: 1, retryAt: LATE + 60_000 }), { now: LATE });

  assert.deepEqual(slow.problem, { sentence: MISSED, quote: '' });
  assert.equal(slow.slow, true, 'and still taking longer than usual');
  assert.equal(slow.retry, true);
  assert.ok(drawn(slow).includes(MISSED));

  const soon = setupStageView(at({ step: 'conversation', done: { ...at({}).done, conversation: undefined }, said: MISSED, attempts: 1 }), { now: T0 + 62_000 });

  assert.deepEqual(soon.problem, { sentence: MISSED, quote: '' }, 'before it is slow too');
  assert.equal(soon.retry, false, 'dev-api tries again itself');
  assert.equal(setupStageView(at({}), { now: LATE }).problem, null, 'nothing said, no problem');
  assert.equal(setupStageView(at({ said: '' }), { now: LATE }).problem, null);
  assert.equal(setupStageView(at({ said: MISSED, held: { busy: 1, until: iso(900) } }), { now: LATE }).problem, null, 'UP-3 says a held step');
  // Failed and waiting: their own sentence, and dev-api's sentence as the quote.
  assert.deepEqual(setupStageView(at({ state: 'waiting', said: MISSED }), { now: LATE }).problem, { sentence: 'Setup is waiting on something before it can go on.', quote: MISSED });
  assert.equal(setupStageView(at({ state: 'failed', said: MISSED, finishedAt: iso(90) }), { now: LATE }).problem.quote, MISSED);
});

test('surprise 5: `error` is never drawn, whatever it holds and whatever the state', () => {
  const raws = [
    'agents-api: it does not serve that path yet (404)',
    'Session not found: 4f0a9c1e-2b3d-4e5f-6a7b-8c9d0e1f2a3b',
    'agents-api answered {"error":"boom"}',
    'connect ECONNREFUSED 10.0.0.1:8080',
    'Workbench is updating. It waits for 2 replies to finish first, until 10:20 UTC at the latest.',
    MISSED,
  ];
  const states = [
    {}, { state: 'waiting' }, { state: 'failed', finishedAt: iso(90) }, { held: { busy: 1, until: iso(900) } }, { state: 'waiting', held: { busy: 1, until: iso(900) } },
    { step: 'conversation', pending: [{ title: 'Fix #1', at: iso(61) }] }, { step: 'conversation', state: 'waiting', pending: [{ title: 'Fix #1', at: iso(61) }] },
  ];

  for (const error of raws) {
    for (const state of states) {
      const view = setupStageView(at({ ...state, error }), { now: LATE });

      assert.ok(!drawn(view).includes(error), `${ error } in ${ JSON.stringify(state) }`);
      assert.equal(view.problem?.quote || '', '', 'no quote of it');
    }
  }
  assert.doesNotMatch(read('setup-stage.mjs'), /record\.error|\.error\b/, 'the stage does not read it');
  const rail = read('components/WorkspaceRail.vue');
  const banner = rail.slice(rail.indexOf('    setupBanner() {'), rail.indexOf('\n    },\n', rail.indexOf('    setupBanner() {')));

  assert.doesNotMatch(banner, /\.error\b/, 'nor the rail\'s banner');
  assert.match(banner, /const said = own \? '' : String\(setup\.said \|\| ''\);/);
});

test('a hold is said from `held`, in the person\'s own time, never as dev-api words it', () => {
  const held = { busy: 2, until: iso(900) };
  const waiting = setupStageView(at({ state: 'waiting', held, said: 'Workbench is updating.' }), { now: LATE });

  assert.deepEqual(waiting.problem, { sentence: updateWords('banner', held), quote: '' });
  assert.equal(waiting.retry, false);
});

test('a known `needs` is said in the page\'s own sentence alone, on the stage and the banner; `said` only when it has none', () => {
  const rail = read('components/WorkspaceRail.vue');
  const head = rail.indexOf('    setupBanner() {');
  const body = rail.slice(head, rail.indexOf('\n    },\n', head) + 6);
  // eslint-disable-next-line no-new-func
  const banner = new Function('updateWords', 'firstWaitsWords', 'keepsFirstMessage', 'setupNeedsWords', `return { ${ body } }`)(updateWords, firstWaitsWords, keepsFirstMessage, setupNeedsWords).setupBanner;
  const theirs = 'Something dev-api says of it.';

  assert.deepEqual(Object.keys(SETUP_NEEDS_WORDS), ['rancher-token'], 'the needs dev-api names (setupFailed\'s `needs`)');
  for (const [needs, own] of Object.entries(SETUP_NEEDS_WORDS)) {
    const record = at({
      step: 'prepare', state: 'waiting', needs, said: theirs, error: 'No Rancher token works here',
    });
    const view = setupStageView(record, { now: LATE });

    assert.deepEqual(view.problem, { sentence: own, quote: '' }, needs);
    assert.ok(!drawn(view).includes(theirs), `${ needs }: the stage quotes nothing of dev-api's`);
    assert.equal(banner.call({ setup: record }).text, own, `${ needs }: the banner says it alone`);
    assert.equal(setupNeedsWords(record), own);
    const failed = at({ step: 'prepare', state: 'failed', needs, said: theirs, finishedAt: iso(90) });

    assert.equal(setupStageView(failed, { now: LATE }).problem.quote, '', `${ needs }: nor when it failed`);
    assert.ok(!banner.call({ setup: failed }).text.includes(theirs));
  }
  // A need the page has no words for, or none: dev-api's sentence, as for any wait.
  for (const needs of ['', 'something-new', 'constructor']) {
    const record = at({ step: 'prepare', state: 'waiting', needs, said: theirs });

    assert.equal(setupNeedsWords(record), '', needs);
    assert.deepEqual(setupStageView(record, { now: LATE }).problem, { sentence: 'Setup is waiting on something before it can go on.', quote: theirs }, needs);
    assert.equal(banner.call({ setup: record }).text, `Waiting: ${ theirs }`, needs);
  }
  // A hold is said from `held` first, need or not.
  const held = { busy: 1, until: iso(900) };

  assert.equal(banner.call({ setup: at({ state: 'waiting', needs: 'rancher-token', held }) }).text, `Waiting: ${ updateWords('banner', held) }`);
  assert.doesNotMatch(body, /needs === /, 'the banner reads the one table, not a name of its own');
});
